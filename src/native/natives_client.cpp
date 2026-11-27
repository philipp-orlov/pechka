// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// fetch's transport: http::Client (libhttp) on the runtime's loop.
//   request(options, onHead, onBody, onEnd, onError) -> id
//     options: { method, host, port, target, headers: [name, value, ...], body: string | Uint8Array | null, timeout }
//     onHead(status, reason, headers flat), onBody(Uint8Array), onEnd(), onError(errno, message)
//   cancel(id)
#include <cstring>
#include <memory>

#include "http/client.hpp"
#include "rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

struct ClientState
{
    std::unique_ptr<http::Client> client;
};

}  // namespace

void installClientNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    auto state = std::make_shared<ClientState>();
    Value n = ctx.object();
    native.set("client", n);
    rt.atShutdown([state] { state->client.reset(); });

    def(ctx, n, "request", [&rt, state](CallInfo& ci) -> Value {
        if (!state->client)
            state->client = std::make_unique<http::Client>(rt.loop());
        script::Context& cx = rt.context();
        const Value o = ci.arg(0);
        http::ClientRequest r;
        r.method = o.get("method").toString();
        r.host = o.get("host").toString();
        r.port = std::uint16_t(o.get("port").toInt());
        r.target = o.get("target").toString();
        const Value headers = o.get("headers");
        for (std::uint32_t i = 0, len = headers.length(); i + 1 < len; i += 2)
            r.headers.emplace_back(headers.get(i).toString(), headers.get(i + 1).toString());
        const Value body = o.get("body");
        if (body.isString()) {
            r.body = body.toString();
        } else if (!body.isNullish()) {
            const Value::Bytes b = body.bytes();
            r.body.assign(reinterpret_cast<const char*>(b.data), b.size);
        }
        if (o.get("timeout").isNumber())
            r.timeout = std::chrono::milliseconds(std::int64_t(o.get("timeout").toDouble()));
        r.keepAlive = !o.get("keepAlive").isBool() || o.get("keepAlive").toBool();
        // The callbacks hold the JavaScript functions; the client lets go of them when the exchange ends.
        auto fns = std::make_shared<std::vector<Value>>(std::vector<Value>{ci.arg(1), ci.arg(2), ci.arg(3), ci.arg(4)});
        http::ClientHandlers h;
        Runtime* rtp = &rt;
        h.onHead = [rtp, fns](http::ClientResponseHead&& head) {
            script::Context& c = rtp->context();
            std::vector<Value> flat;
            flat.reserve(head.headers.size() * 2);
            for (const auto& [k, v] : head.headers) {
                flat.push_back(c.str(k));
                flat.push_back(c.str(v));
            }
            rtp->callback((*fns)[0], {Value(head.status), c.str(head.reason), c.array(flat)});
        };
        h.onBody = [rtp, fns](std::string_view bytes) {
            Value u8 = rtp->context().newUint8Array(bytes.size());
            std::memcpy(u8.bytes().data, bytes.data(), bytes.size());
            rtp->callback((*fns)[1], {u8});
        };
        h.onEnd = [rtp, fns] {
            rtp->unref();
            const Value cb = (*fns)[2];
            fns->clear();
            rtp->callback(cb);
        };
        h.onError = [rtp, fns](int code, std::string message) {
            rtp->unref();
            const Value cb = (*fns)[3];
            fns->clear();
            rtp->callback(cb, {Value(code), rtp->context().str(message)});
        };
        rt.ref();
        return Value(double(state->client->request(std::move(r), std::move(h))));
    }, 5);
    def(ctx, n, "cancel", [state](CallInfo& ci) -> Value {
        if (state->client)
            state->client->cancel(std::uint64_t(ci.arg(0).toDouble()));
        return Value::undefined();
    }, 1);
}

}  // namespace pechka
