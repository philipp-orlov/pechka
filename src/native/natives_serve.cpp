// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.serve on libhttp: one http::Server attached to the runtime's loop, so a request's handler runs on the
// JavaScript thread with no hop (match-bun.md T2-05, T13-03).
//
//   listen(options, onRequest)  -> [id, port] or throws; onRequest(requestId, method, target, headers, body, address)
//                                  with headers flat [name, value, ...] and body a Uint8Array or null
//   respond(requestId, status, headers, body)   body: a string, a Uint8Array, or null
//   staticRoute(id, method, path, status, headers, body)   answered in C++, no JavaScript runs
//   stop(id)    close the listener and the connections
//   ref(id, on) hold the loop open while listening (the default), or not
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <utility>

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

struct Served
{
    std::unique_ptr<http::Server> server;
    Value onRequest;
    bool refHeld = false;
};

struct Serve
{
    Runtime& rt;
    std::map<int, std::unique_ptr<Served>> servers;
    std::map<double, Pending> pending;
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
        for (auto p = pending.begin(); p != pending.end();)
            p = p->second.server == id ? pending.erase(p) : std::next(p);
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
    for (std::uint32_t i = 0, n = headers.length(); i + 1 < n; i += 2)
        response.headers.add(headers.get(i).toString(), headers.get(i + 1).toString());
}

void setBody(http::HttpResponse& response, const Value& body)
{
    if (body.isNullish())
        return;
    if (body.isString()) {
        response.body = body.toString();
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
        }
        serve->servers.clear();
        serve->pending.clear();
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
        auto served = std::make_unique<Served>();
        served->server = std::make_unique<http::Server>(config);
        served->onRequest = ci.arg(1);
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
            const double requestId = s->nextRequest++;
            s->pending[requestId] = Pending{&c, std::move(done), id};
            std::vector<Value> headers;
            headers.reserve(req.headers.size() * 2);
            for (const auto& [name, value] : req.headers.items()) {
                headers.push_back(cx.str(name));
                headers.push_back(cx.str(value));
            }
            Value body = Value::null();
            if (req.body.size()) {
                body = cx.newUint8Array(req.body.size());
                std::memcpy(body.bytes().data, req.body.data(), req.body.size());
            }
            const Value cb = it->second->onRequest;
            s->rt.callback(cb, {Value(requestId), cx.str(http::methodName(req.method)), cx.str(req.rawTarget), cx.array(headers),
                                body, cx.str(c.remoteAddress())});
        });
        try {
            served->server->attach(s->rt.loop());
        } catch (const std::exception& e) {
            ci.fail(script::ErrorCode::Exception, std::string("Failed to start server. Is port ") + std::to_string(config.port) +
                                                      " in use? (" + e.what() + ")");
        }
        const int port = served->server->boundPort();
        served->refHeld = true;
        s->rt.ref();
        s->servers[id] = std::move(served);
        return ctx.array({Value(id), Value(port)});
    }, 2);

    def(ctx, n, "respond", [serve](CallInfo& ci) -> Value {
        const auto it = serve->pending.find(ci.arg(0).toDouble());
        if (it == serve->pending.end())
            return Value(false);
        Pending p = std::move(it->second);
        serve->pending.erase(it);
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
