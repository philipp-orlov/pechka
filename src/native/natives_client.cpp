// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// fetch's transport: http::Client (libhttp) on the runtime's loop.
//   request(options, onHead, onBody, onEnd, onError) -> id
//     options: { method, host, port, tls, insecure, target, headers: [name, value, ...], body: string | Uint8Array | null,
//                timeout }
//     onHead(status, reason, headers flat), onBody(Uint8Array), onEnd(), onError(errno, message)
//     An exchange with `insecure` (no certificate check) goes through a client of its own; its ids are negative.
//   cancel(id)
//   webSocket(options, onOpen, onMessage, onClose, onError) -> id     options as request's, the method and body aside
//     onOpen(headers flat), onMessage(data: string | Uint8Array), onClose(code, reason), onError(errno, message)
//   wsSend(id, data: string | Uint8Array) -> bool, wsClose(id, code, reason), wsBuffered(id) -> bytes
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
    std::unique_ptr<http::Client> insecure;  ///< for `tls: { rejectUnauthorized: false }`; made when first needed
};

}  // namespace

void installClientNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    auto state = std::make_shared<ClientState>();
    Value n = ctx.object();
    native.set("client", n);
    rt.atShutdown([state] {
        state->client.reset();
        state->insecure.reset();
    });

    def(ctx, n, "request", [&rt, state](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        const bool insecure = o.get("insecure").toBool();
        std::unique_ptr<http::Client>& client = insecure ? state->insecure : state->client;
        if (!client) {
            http::ClientOptions options;
            options.verifyPeer = !insecure;
            client = std::make_unique<http::Client>(rt.loop(), options);
        }
        script::Context& cx = rt.context();
        http::ClientRequest r;
        r.method = o.get("method").toString();
        r.host = o.get("host").toString();
        r.port = std::uint16_t(o.get("port").toInt());
        r.tls = o.get("tls").toBool();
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
        const double id = double(client->request(std::move(r), std::move(h)));
        return Value(insecure ? -id : id);
    }, 5);
    // A WebSocket keeps the loop alive from its start to its end, as in Bun.
    def(ctx, n, "webSocket", [&rt, state](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        const bool insecure = o.get("insecure").toBool();
        std::unique_ptr<http::Client>& client = insecure ? state->insecure : state->client;
        if (!client) {
            http::ClientOptions options;
            options.verifyPeer = !insecure;
            client = std::make_unique<http::Client>(rt.loop(), options);
        }
        http::ClientRequest r;
        r.host = o.get("host").toString();
        r.port = std::uint16_t(o.get("port").toInt());
        r.tls = o.get("tls").toBool();
        r.target = o.get("target").toString();
        const Value headers = o.get("headers");
        for (std::uint32_t i = 0, len = headers.length(); i + 1 < len; i += 2)
            r.headers.emplace_back(headers.get(i).toString(), headers.get(i + 1).toString());
        auto fns = std::make_shared<std::vector<Value>>(std::vector<Value>{ci.arg(1), ci.arg(2), ci.arg(3), ci.arg(4)});
        Runtime* rtp = &rt;
        http::ClientWebSocketHandlers h;
        h.onOpen = [rtp, fns](http::ClientResponseHead&& head) {
            script::Context& c = rtp->context();
            std::vector<Value> flat;
            for (const auto& [k, v] : head.headers) {
                flat.push_back(c.str(k));
                flat.push_back(c.str(v));
            }
            if (!fns->empty())
                rtp->callback((*fns)[0], {c.array(flat)});
        };
        h.onMessage = [rtp, fns](std::string_view data, bool binary) {
            if (fns->empty())
                return;
            script::Context& c = rtp->context();
            Value payload;
            if (binary) {
                payload = c.newUint8Array(data.size());
                if (!data.empty())
                    std::memcpy(payload.bytes().data, data.data(), data.size());
            } else {
                payload = c.str(std::string(data));
            }
            rtp->callback((*fns)[1], {payload});
        };
        h.onClose = [rtp, fns](int code, std::string reason) {
            rtp->unref();
            if (fns->empty())
                return;
            const Value cb = (*fns)[2];
            fns->clear();
            rtp->callback(cb, {Value(code), rtp->context().str(reason)});
        };
        h.onError = [rtp, fns](int code, std::string message) {
            rtp->unref();
            if (fns->empty())
                return;
            const Value cb = (*fns)[3];
            fns->clear();
            rtp->callback(cb, {Value(code), rtp->context().str(message)});
        };
        rt.ref();
        const double id = double(client->webSocket(std::move(r), std::move(h)));
        return Value(insecure ? -id : id);
    }, 5);
    auto clientFor = [state](double id) -> http::Client* {
        return id < 0 ? state->insecure.get() : state->client.get();
    };
    def(ctx, n, "wsSend", [clientFor](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        http::Client* client = clientFor(id);
        if (!client)
            return Value(false);
        const Value data = ci.arg(1);
        const std::uint64_t key = std::uint64_t(id < 0 ? -id : id);
        if (data.isString())
            return Value(client->webSocketSend(key, data.toString(), false));
        const Value::Bytes b = data.bytes();
        return Value(client->webSocketSend(key, std::string_view(reinterpret_cast<const char*>(b.data), b.size), true));
    }, 2);
    def(ctx, n, "wsClose", [clientFor](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        if (http::Client* client = clientFor(id))
            client->webSocketClose(std::uint64_t(id < 0 ? -id : id), ci.arg(1).isNumber() ? ci.arg(1).toInt() : 1000,
                                   ci.arg(2).isString() ? ci.arg(2).toString() : std::string());
        return Value::undefined();
    }, 3);
    def(ctx, n, "wsBuffered", [clientFor](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        http::Client* client = clientFor(id);
        return Value(client ? double(client->webSocketBuffered(std::uint64_t(id < 0 ? -id : id))) : 0.0);
    }, 1);
    def(ctx, n, "cancel", [state](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        if (id < 0 && state->insecure)
            state->insecure->cancel(std::uint64_t(-id));
        else if (id > 0 && state->client)
            state->client->cancel(std::uint64_t(id));
        return Value::undefined();
    }, 1);
}

}  // namespace pechka
