// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.serve on libhttp: one http::Server attached to the runtime's loop, so a request's handler runs on the
// JavaScript thread with no hop (match-bun.md T2-05, T13-03).
//
//   listen(options, onRequest)  -> [id, port] or throws; options.tls { cert, key, passphrase } as PEM text: HTTPS only; onRequest(requestId, method, target, headers, body, address)
//                                  with headers flat [name, value, ...] and body a Uint8Array or null
//   respond(requestId, status, headers, body)   body: a string, a Uint8Array, or null
//   staticRoute(id, method, path, status, headers, body)   answered in C++, no JavaScript runs
//   With options.websocket { maxPayloadLength, idleTimeout } and listen's third argument { upgrade, open, message,
//   close }: an upgrade request on any path calls upgrade(method, target, headers, address) at once; it gives a
//   socket id (> 0) to accept, 0 to pass the request on to onRequest, or a status (< 0, negated) to refuse. Then
//   open(socketId), message(socketId, data, binary) with data a string or a Uint8Array, close(socketId, code, reason).
//   wsSend(socketId, data, binary) -> bytes queued, 0 when closed; wsClose(socketId, code, reason)
//   With options.raw and listen's fourth argument { open, data, end, close }: a request with an Upgrade header, while
//   rawOn(id, true), leaves HTTP and is a raw connection: open(rawId, head, address), then data(rawId, Uint8Array) for
//   every byte after the head, end(rawId) when the client stops sending, close(rawId). rawWrite(rawId, data) -> bool,
//   rawEnd(rawId) closes once written, rawDestroy(rawId), rawPause(rawId, on). node:http's 'upgrade' event.
//   stop(id)    close the listener and the connections
//   ref(id, on) hold the loop open while listening (the default), or not
#include <algorithm>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <utility>

#include "http/raw_connection.hpp"
#include "http/server.hpp"
#include "rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

struct Pending
{
    http::HttpContext* context = nullptr;
    std::function<void()> done;
    int server = 0;
};

/// The requests the program has not answered yet, in slots used again. An id is a slot and how many times it was
/// taken, so the id of a request that was answered finds nothing even when its slot holds another one.
class PendingTable
{
public:
    double add(Pending p)
    {
        std::uint32_t slot;
        if (!free_.empty()) {
            slot = free_.back();
            free_.pop_back();
        } else {
            slot = std::uint32_t(slots_.size());
            slots_.emplace_back();
        }
        Slot& s = slots_[slot];
        s.pending = std::move(p);
        s.used = true;
        ++live_;
        return double((std::uint64_t(++s.generation) << kSlotBits) | slot);
    }
    Pending* find(double id)
    {
        Slot* s = slotOf(id);
        return s ? &s->pending : nullptr;
    }
    /// Takes the request out into `out`; its slot is free again. False for an id that names none.
    bool take(double id, Pending& out)
    {
        Slot* s = slotOf(id);
        if (!s)
            return false;
        release(*s, out);
        return true;
    }
    template <class F>
    void eraseIf(F&& f)
    {
        Pending gone;
        for (Slot& s : slots_)
            if (s.used && f(s.pending))
                release(s, gone);
    }
    void clear()
    {
        slots_.clear();
        free_.clear();
        live_ = 0;
    }
    std::size_t size() const { return live_; }

private:
    static constexpr unsigned kSlotBits = 24;  // (and up to 28 bits of generation: an id stays an exact double)
    struct Slot
    {
        Pending pending;
        std::uint64_t generation = 0;
        bool used = false;
    };
    Slot* slotOf(double id)
    {
        if (!(id >= 0))
            return nullptr;
        const std::uint64_t bits = std::uint64_t(id);
        const std::uint64_t slot = bits & ((std::uint64_t(1) << kSlotBits) - 1);
        if (slot >= slots_.size())
            return nullptr;
        Slot& s = slots_[slot];
        return s.used && s.generation == (bits >> kSlotBits) ? &s : nullptr;
    }
    void release(Slot& s, Pending& out)
    {
        out = std::move(s.pending);
        s.pending = Pending();
        s.used = false;
        free_.push_back(std::uint32_t(&s - slots_.data()));
        --live_;
    }

    std::vector<Slot> slots_;
    std::vector<std::uint32_t> free_;
    std::size_t live_ = 0;
};

struct Served
{
    std::unique_ptr<http::Server> server;
    Value onRequest;
    Value wsHooks;  ///< { upgrade, open, message, close }, or undefined
    Value wsMessage;  ///< wsHooks.message: one call for each message, so it is not looked up by name
    Value rawHooks;  ///< { open, data, end, close }, or undefined
    bool rawOn = false;  ///< upgrade requests become raw connections (node:http has 'upgrade' listeners)
    bool lazyHead = false;  ///< onRequest gets the header lines as one string and no address (Bun.serve)
    bool refHeld = false;
};

struct Serve
{
    Runtime& rt;
    std::map<int, Value> methodNames;  ///< "GET", "POST", ...: made once, not for each request
    std::string headScratch;
    std::string lastTarget;  ///< the target of the request before, with its string: a busy path is asked for again
    Value lastTargetValue;
    std::map<int, std::unique_ptr<Served>> servers;
    PendingTable pending;
    std::map<double, std::shared_ptr<http::WebSocketConnection>> sockets;
    std::map<double, std::shared_ptr<http::RawConnection>> raws;
    double nextRequest = 1;
    int nextServer = 1;
    explicit Serve(Runtime& r) : rt(r) {}

    void stop(int id)
    {
        const auto it = servers.find(id);
        if (it == servers.end())
            return;
        it->second->server->detach();
        if (it->second->refHeld)
            rt.unref();
        // Its requests still unanswered go with it: an answer that comes later finds nothing to answer.
        pending.eraseIf([id](const Pending& p) { return p.server == id; });
        // The server object goes at the end of this round of the loop: a connection being served may still refer to it.
        std::shared_ptr<Served> keep(it->second.release());
        servers.erase(it);
        rt.loop().post([keep] {});
    }
};

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

void setHeaders(http::HttpResponse& response, const Value& headers)
{
    if (headers.isNullish())
        return;
    if (headers.isBool()) {  // only the type of a string body
        response.headers.add("content-type", "text/plain;charset=utf-8");
        return;
    }
    if (headers.isString()) {  // only the body's type
        response.headers.add("content-type", headers.toString());
        return;
    }
    for (std::uint32_t i = 0, n = headers.length(); i + 1 < n; i += 2)
        response.headers.add(headers.get(i).toString(), headers.get(i + 1).toString());
}

void setBody(http::HttpResponse& response, const Value& body)
{
    if (body.isNullish())
        return;
    if (body.isString()) {
        response.body = wellFormedUtf8(body);  // as TextEncoder: U+FFFD for a surrogate with no partner
        return;
    }
    const Value::Bytes b = body.bytes();
    response.body.assign(reinterpret_cast<const char*>(b.data), b.size);
}

}  // namespace

void installServeNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    auto serve = std::make_shared<Serve>(rt);
    Value n = ctx.object();
    native.set("serve", n);
    rt.atShutdown([serve] {
        for (auto& [id, s] : serve->servers) {
            s->server->detach();
            s->onRequest = Value();
            s->wsHooks = Value();
            s->wsMessage = Value();
            s->rawHooks = Value();
        }
        serve->servers.clear();
        serve->methodNames.clear();
        serve->lastTargetValue = Value();
        serve->pending.clear();
        serve->sockets.clear();
        serve->raws.clear();
    });

    def(ctx, n, "listen", [serve, &ctx](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        http::ServerConfig config;
        config.host = o.get("hostname").isString() ? o.get("hostname").toString() : "0.0.0.0";
        config.port = std::uint16_t(o.get("port").isNumber() ? o.get("port").toInt() : 3000);
        config.ioThreads = 1;
        config.reusePort = o.get("reusePort").toBool();
        if (o.get("maxRequestBodySize").isNumber())
            config.maxBodyBytes = std::size_t(o.get("maxRequestBodySize").toDouble());
        if (o.get("idleTimeout").isNumber())
            config.keepAliveTimeoutSeconds = o.get("idleTimeout").toInt();
        // What may wait for a slow peer. libhttp closes a connection that would pass the limit; Bun does that only with
        // closeOnBackpressureLimit (at backpressureLimit, 16 MiB), and without it keeps every message. Here the limit
        // without it is 256 MiB, so that memory stays bounded. Never less than one message of the largest size.
        {
            const Value ws = o.get("websocket");
            std::size_t queued = std::size_t(256) << 20;
            if (ws.isObject() && ws.get("closeOnBackpressureLimit").toBool())
                queued = ws.get("backpressureLimit").isNumber() ? std::size_t(ws.get("backpressureLimit").toDouble()) : std::size_t(16) << 20;
            config.maxWebSocketQueuedBytes = std::max(queued, (std::size_t(16) << 20) + 1024);
            config.maxWebSocketQueuedFrames = std::size_t(1) << 20;  // the bytes are the limit, as in Bun
            config.validateOutgoingWebSocketText = false;  // text comes from the engine's strings: always UTF-8
        }
        const Value tls = o.get("tls");
        if (tls.isObject()) {
            // HTTPS only, on the port asked for.
            http::TlsConfig t;
            t.port = config.port;
            t.certificatePem = tls.get("cert").toString();
            t.privateKeyPem = tls.get("key").toString();
            t.passphrase = tls.get("passphrase").toString();
            config.tls = std::move(t);
            config.httpEnabled = false;
        }
        auto served = std::make_unique<Served>();
        try {
            served->server = std::make_unique<http::Server>(config);
        } catch (const std::exception& e) {
            ci.fail(script::ErrorCode::Exception, std::string("Failed to start server: ") + e.what());
        }
        served->onRequest = ci.arg(1);
        served->wsHooks = ci.arg(2);
        if (served->wsHooks.isObject())
            served->wsMessage = served->wsHooks.get("message");
        served->rawOn = o.get("upgradeListeners").toBool();
        served->lazyHead = o.get("lazyHead").toBool();
        const int id = serve->nextServer++;
        Serve* s = serve.get();
        served->server->onRequest([s, id](http::HttpContext& c, std::function<void()> done) {
            const auto it = s->servers.find(id);
            if (it == s->servers.end()) {
                c.status(503);
                done();
                return;
            }
            script::Context& cx = s->rt.context();
            const http::HttpRequest& req = c.request();
            const double requestId = s->pending.add(Pending{&c, std::move(done), id});
            Value body = Value::null();
            if (req.body.size()) {
                body = cx.newUint8Array(req.body.size());
                std::memcpy(body.bytes().data, req.body.data(), req.body.size());
            }
            const Value cb = it->second->onRequest;
            if (it->second->lazyHead) {
                // Bun.serve: most handlers read no header, or one. The lines go over as one string (name, value, name,
                // ... with a line feed between, which no header holds), split when `headers` or `url` is read; the
                // address is asked for by `remoteAddress`.
                std::string& head = s->headScratch;
                head.clear();
                for (const auto& [name, value] : req.headers.items()) {
                    if (!head.empty())
                        head += '\n';
                    head += name;
                    head += '\n';
                    head += value;
                }
                Value& method = s->methodNames[int(req.method)];
                if (!method.isString())
                    method = cx.str(http::methodName(req.method));
                if (!s->lastTargetValue.isString() || s->lastTarget != req.rawTarget) {
                    s->lastTarget = req.rawTarget;
                    s->lastTargetValue = cx.str(req.rawTarget);
                }
                // ASCII (nearly every request): a string kept as bytes, with nothing converted until it is read.
                bool ascii = true;
                for (const char ch : head)
                    ascii = ascii && static_cast<unsigned char>(ch) < 0x80;
                // A short one is made as data (Context::text): a string of a few dozen bytes would be looked up in the
                // table of names, and swept from it later.
                const Value lines = !ascii || head.size() <= 64 ? cx.text(head)
                                  : cx.strFill8(head.size(), [&head](std::uint8_t* to) { std::memcpy(to, head.data(), head.size()); });
                const Value args[5] = {Value(requestId), method, s->lastTargetValue, lines, body};
                s->rt.callback(cb, args, 5);
                return;
            }
            std::vector<Value> headers;
            headers.reserve(req.headers.size() * 2);
            for (const auto& [name, value] : req.headers.items()) {
                headers.push_back(cx.str(name));
                headers.push_back(cx.str(value));
            }
            s->rt.callback(cb, {Value(requestId), cx.str(http::methodName(req.method)), cx.str(req.rawTarget), cx.array(headers),
                                body, cx.str(c.remoteAddress())});
        });
        try {
            served->server->attach(s->rt.loop());
        } catch (const std::exception& e) {
            ci.fail(script::ErrorCode::Exception, std::string("Failed to start server. Is port ") + std::to_string(config.port) +
                                                      " in use? (" + e.what() + ")");
        }
        if (served->wsHooks.isObject()) {
            http::WebSocketRouteOptions options;
            options.idleTimeoutSeconds = o.get("websocket").get("idleTimeout").isNumber() ? o.get("websocket").get("idleTimeout").toInt() : 120;
            options.maxMessageBytes = std::size_t(16) << 20;  // Bun's default (libhttp's is 1 MiB, and 16 MiB its most)
            if (o.get("websocket").get("maxPayloadLength").isNumber())
                options.maxMessageBytes = std::size_t(o.get("websocket").get("maxPayloadLength").toDouble());
            // The fetch handler decides, at once (server.upgrade), on the loop thread this runs on.
            options.accept = [s, id](const http::WebSocketHandshakeRequest& h) {
                http::WebSocketAccept decision;
                decision.status = 0;
                const auto it = s->servers.find(id);
                if (it == s->servers.end())
                    return decision;
                script::Context& cx = s->rt.context();
                std::vector<Value> headers;
                for (const auto& [name, value] : h.request.headers.items()) {
                    headers.push_back(cx.str(name));
                    headers.push_back(cx.str(value));
                }
                Value r;
                try {
                    r = it->second->wsHooks.get("upgrade").call({cx.str(http::methodName(h.request.method)),
                                                                 cx.str(h.request.rawTarget), cx.array(headers),
                                                                 cx.str(std::string(h.remoteAddress))});
                } catch (const script::Exception& e) {
                    s->rt.hooks.get("onUncaught").call({e.value()});
                    decision.status = 500;
                    return decision;
                }
                // What the handler queued runs after this hook, not inside the server's handshake.
                Runtime* rt = &s->rt;
                s->rt.loop().post([rt] { rt->afterCallback(); });
                const double v = r.toDouble();
                if (v > 0) {
                    decision.status = 101;
                    decision.userData = std::make_shared<double>(v);
                } else {
                    decision.status = int(-v);
                }
                return decision;
            };
            served->server->onWebSocketFallback([s, id](std::shared_ptr<http::WebSocketConnection> c) {
                const auto data = std::static_pointer_cast<double>(c->userData());
                const auto it = s->servers.find(id);
                if (!data || it == s->servers.end()) {
                    c->close(1011, "server stopped");
                    return;
                }
                const double socketId = *data;
                s->sockets[socketId] = c;
                // The hooks are looked up at each call, not kept here: a connection may outlive the server and the
                // context.
                c->onMessage([s, id, socketId](std::string_view message, bool binary) {
                    const auto served = s->servers.find(id);
                    if (served == s->servers.end())
                        return;
                    script::Context& cx = s->rt.context();
                    Value payload;
                    if (binary) {
                        payload = cx.newUint8Array(message.size());
                        if (!message.empty())
                            std::memcpy(payload.bytes().data, message.data(), message.size());
                    } else {
                        payload = cx.str(message);
                    }
                    s->rt.callback(served->second->wsMessage, {Value(socketId), payload, Value(binary)});
                });
                http::WebSocketConnection* raw = c.get();
                c->onClose([s, id, socketId, raw] {
                    s->sockets.erase(socketId);
                    const auto served = s->servers.find(id);
                    if (served != s->servers.end())
                        s->rt.callback(served->second->wsHooks.get("close"),
                                       {Value(socketId), Value(int(raw->closeCode())), s->rt.context().str(raw->closeReason())});
                });
                s->rt.callback(it->second->wsHooks.get("open"), {Value(socketId)});
            }, options);
        }
        served->rawHooks = ci.arg(3);
        if (served->rawHooks.isObject()) {
            // Decided per request, on the loop thread: an Upgrade header, while JavaScript listens for it.
            served->server->onRaw(
                [s, id](std::string_view head) {
                    const auto it = s->servers.find(id);
                    return it != s->servers.end() && it->second->rawOn && !http::rawHeader(head, "upgrade").empty();
                },
                [s, id](std::string_view head, std::shared_ptr<http::RawConnection> c) {
                    const auto it = s->servers.find(id);
                    if (it == s->servers.end()) {
                        c->abort();
                        return;
                    }
                    const double rawId = s->nextRequest++;
                    s->raws[rawId] = c;
                    // The first bytes are the head itself: they are skipped, it went to open.
                    auto skip = std::make_shared<std::size_t>(head.size());
                    c->onData([s, id, rawId, skip](std::string_view data) {
                        if (*skip) {
                            const std::size_t n = std::min(*skip, data.size());
                            *skip -= n;
                            data.remove_prefix(n);
                            if (data.empty())
                                return;
                        }
                        const auto served = s->servers.find(id);
                        if (served == s->servers.end())
                            return;
                        script::Context& cx = s->rt.context();
                        Value chunk = cx.newUint8Array(data.size());
                        std::memcpy(chunk.bytes().data, data.data(), data.size());
                        s->rt.callback(served->second->rawHooks.get("data"), {Value(rawId), chunk});
                    });
                    c->onEof([s, id, rawId] {
                        const auto served = s->servers.find(id);
                        if (served != s->servers.end())
                            s->rt.callback(served->second->rawHooks.get("end"), {Value(rawId)});
                    });
                    c->onClose([s, id, rawId] {
                        s->raws.erase(rawId);
                        const auto served = s->servers.find(id);
                        if (served != s->servers.end())
                            s->rt.callback(served->second->rawHooks.get("close"), {Value(rawId)});
                    });
                    script::Context& cx = s->rt.context();
                    s->rt.callback(it->second->rawHooks.get("open"), {Value(rawId), cx.str(std::string(head)), cx.str(c->remoteAddress())});
                });
        }
        const int port = config.tls ? served->server->boundTlsPort() : served->server->boundPort();
        served->refHeld = true;
        s->rt.ref();
        s->servers[id] = std::move(served);
        return ctx.array({Value(id), Value(port)});
    }, 4);

    def(ctx, n, "rawOn", [serve](CallInfo& ci) -> Value {
        const auto it = serve->servers.find(ci.arg(0).toInt());
        if (it != serve->servers.end())
            it->second->rawOn = ci.arg(1).toBool();
        return Value::undefined();
    }, 2);
    def(ctx, n, "rawWrite", [serve](CallInfo& ci) -> Value {
        const auto it = serve->raws.find(ci.arg(0).toDouble());
        if (it == serve->raws.end())
            return Value(false);
        const Value data = ci.arg(1);
        if (data.isString())
            return Value(it->second->write(data.toString()));
        const Value::Bytes b = data.bytes();
        return Value(it->second->write(std::string_view(reinterpret_cast<const char*>(b.data), b.size)));
    }, 2);
    def(ctx, n, "rawEnd", [serve](CallInfo& ci) -> Value {
        const auto it = serve->raws.find(ci.arg(0).toDouble());
        if (it != serve->raws.end())
            it->second->close();
        return Value::undefined();
    }, 1);
    def(ctx, n, "rawDestroy", [serve](CallInfo& ci) -> Value {
        const auto it = serve->raws.find(ci.arg(0).toDouble());
        if (it != serve->raws.end())
            it->second->abort();
        return Value::undefined();
    }, 1);
    def(ctx, n, "rawPause", [serve](CallInfo& ci) -> Value {
        const auto it = serve->raws.find(ci.arg(0).toDouble());
        if (it != serve->raws.end()) {
            if (ci.arg(1).toBool())
                it->second->pauseReading();
            else
                it->second->resumeReading();
        }
        return Value::undefined();
    }, 2);

    def(ctx, n, "wsSend", [serve](CallInfo& ci) -> Value {
        const auto it = serve->sockets.find(ci.arg(0).toDouble());
        if (it == serve->sockets.end())
            return Value(0);
        const Value data = ci.arg(1);
        if (data.isString()) {
            const std::string text = wellFormedUtf8(data);
            it->second->send(text, ci.arg(2).toBool());
            return Value(double(text.size()));
        }
        const Value::Bytes b = data.bytes();
        it->second->send(std::string_view(reinterpret_cast<const char*>(b.data), b.size), true);
        return Value(double(b.size));
    }, 3);
    def(ctx, n, "wsClose", [serve](CallInfo& ci) -> Value {
        const auto it = serve->sockets.find(ci.arg(0).toDouble());
        if (it != serve->sockets.end())
            it->second->close(std::uint16_t(ci.arg(1).isNumber() ? ci.arg(1).toInt() : 1000), ci.arg(2).isString() ? ci.arg(2).toString() : std::string());
        return Value::undefined();
    }, 3);

    def(ctx, n, "remoteAddress", [serve, &ctx](CallInfo& ci) -> Value {
        const Pending* p = serve->pending.find(ci.arg(0).toDouble());
        return p ? ctx.str(p->context->remoteAddress()) : Value::null();
    }, 1);
    def(ctx, n, "respond", [serve](CallInfo& ci) -> Value {
        Pending p;
        if (!serve->pending.take(ci.arg(0).toDouble(), p))
            return Value(false);
        http::HttpResponse& response = p.context->response();
        response.status = ci.arg(1).toInt();
        setHeaders(response, ci.arg(2));
        setBody(response, ci.arg(3));
        p.done();
        return Value(true);
    }, 4);

    def(ctx, n, "staticRoute", [serve](CallInfo& ci) -> Value {
        const auto it = serve->servers.find(ci.arg(0).toInt());
        if (it == serve->servers.end())
            return Value::undefined();
        const std::string method = ci.arg(1).toString();
        const std::string path = ci.arg(2).toString();
        auto fixed = std::make_shared<http::HttpResponse>();
        fixed->status = ci.arg(3).toInt();
        setHeaders(*fixed, ci.arg(4));
        setBody(*fixed, ci.arg(5));
        auto answer = [fixed](http::HttpContext& c) {
            http::HttpResponse& r = c.response();
            r.status = fixed->status;
            for (const auto& h : fixed->headers.items())
                r.headers.add(h.first, h.second);
            r.body = fixed->body;
        };
        http::Server& server = *it->second->server;
        if (method == "GET" || method == "*")
            server.onGet(path, answer);
        if (method == "HEAD" || method == "*" || method == "GET")
            server.onHead(path, answer);
        if (method == "POST" || method == "*")
            server.onPost(path, answer);
        if (method == "PUT" || method == "*")
            server.onPut(path, answer);
        if (method == "PATCH" || method == "*")
            server.onPatch(path, answer);
        if (method == "DELETE" || method == "*")
            server.onDelete(path, answer);
        return Value::undefined();
    }, 6);

    def(ctx, n, "stop", [serve](CallInfo& ci) -> Value {
        serve->stop(ci.arg(0).toInt());
        return Value::undefined();
    }, 1);

    def(ctx, n, "ref", [serve](CallInfo& ci) -> Value {
        const auto it = serve->servers.find(ci.arg(0).toInt());
        if (it == serve->servers.end())
            return Value::undefined();
        const bool on = ci.arg(1).toBool();
        if (on != it->second->refHeld) {
            on ? serve->rt.ref() : serve->rt.unref();
            it->second->refHeld = on;
        }
        return Value::undefined();
    }, 2);

    def(ctx, n, "pendingRequests", [serve](CallInfo&) -> Value { return Value(double(serve->pending.size())); }, 0);
}

}  // namespace pechka
