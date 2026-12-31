// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.serve on libhttp: one http::Server attached to the runtime's loop, so a request's handler runs on the
// JavaScript thread with no hop (match-bun.md T2-05, T13-03).
//
//   listen(options, onRequest)  -> [id, port] or throws; options.tls { cert, key, passphrase } as PEM text: HTTPS only; onRequest(requestId, method, target, headers, body, address)
//                                  with headers flat [name, value, ...] and body a Uint8Array or null
//   respond(requestId, status, headers, body)   body: a string, a Uint8Array, or null
//   staticRoutes(id, [method, path, status, headers, body, ...])   the static routes from now on, in place of those
//                                  before: answered in C++ on the loop that has the request, no JavaScript runs
//   With options.websocket { maxPayloadLength, idleTimeout } and listen's third argument { upgrade, open, message,
//   close }: an upgrade request on any path calls upgrade(method, target, headers, address) at once; it gives a
//   socket id (> 0) to accept, 0 to pass the request on to onRequest, or a status (< 0, negated) to refuse. Then
//   open(socketId), message(socketId, data, binary) with data a string or a Uint8Array, close(socketId, code, reason).
//                                  also drain(socketId), control(socketId, data, pong).
//   wsSend(socketId, data, binary) -> the message's bytes, -1 when it waits for a slow peer, 0 when it was dropped
//                                  (closed, or too much waits); wsClose(socketId, code, reason)
//   wsControl(socketId, what, data)   0 pause, 1 resume, 2 ping, 3 pong, 4 terminate, 5 the bytes that wait
//   respondStream(requestId, status, headers, idleSeconds, failed) -> whether a body is wanted; written with
//                                  streamWrite(requestId, data) -> 0, 1: wait for the drain event, -1: the peer is gone;
//                                  streamEnd(requestId, failed)
//   onStream(callback)             callback(requestId, closed): a stream has drained, or its peer has gone
//   watch(requestId)               callback(requestId, true) when the peer goes before the answer
//   drain(id, callback)            no more connections; callback() when those that are open have ended
//   stop(id)    close the listener and the connections
//   ref(id, on) hold the loop open while listening (the default), or not
#include <algorithm>
#include <array>
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>


#include "http/http_parser.hpp"
#include "http/server.hpp"
#include "pechka/native/tls_options.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

struct Pending
{
    http::HttpContext* context = nullptr;
    std::function<void()> done;
    int server = 0;
    /// A request of a helper loop (Served::helpers): answered by a post to this loop, and its address read there.
    net::IoLoop* loop = nullptr;
    std::string address;
};

/// A request of a helper loop's connection, made on that loop's thread for the JavaScript thread.
struct Arrived
{
    http::HttpContext* context;
    std::function<void()> done;
    int server;
    http::HttpMethod method;
    std::string target;
    std::string head;  ///< the header lines as Bun.serve's onRequest takes them
    std::string body;
    std::string address;
};

/// An answer for a helper loop's connection, made on the JavaScript thread.
struct Answer
{
    http::HttpContext* context;
    std::function<void()> done;
    int server;
    http::HttpResponse response;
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

/// Connections the JavaScript thread serves itself before helper loops take the next: a request on one of them
/// crosses no thread, which is what a client of few connections (a test, a proxy, the same process) waits on.
constexpr std::size_t kLocalConnections = 4;

/// A static Response of Bun.serve's routes, for one method or for any ("*").
struct StaticRoute
{
    bool any = false;
    http::HttpMethod method = http::HttpMethod::Get;
    http::HttpResponse response;
};
/// The static routes by path. Never changed once published: a reload publishes another.
using StaticTable = std::unordered_map<std::string, std::vector<StaticRoute>>;
struct Statics
{
    std::atomic<const StaticTable*> current{nullptr};
    /// How many threads read `current` now, by thread: a count of each one's own costs no other thread a cache line.
    struct alignas(64) Readers
    {
        std::atomic<unsigned> count{0};
    };
    mutable std::array<Readers, 16> readers;

    ~Statics() { delete current.load(std::memory_order_relaxed); }
    /// `table` is the one from now on. The one before goes when no thread copies a response out of it any more.
    void publish(std::unique_ptr<const StaticTable> table)
    {
        const std::unique_ptr<const StaticTable> before(current.exchange(table.release()));
        for (const Readers& r : readers)
            while (before && r.count.load() != 0)
                std::this_thread::yield();
    }
    /// On any loop's thread: whether `req` has a static response, which is then copied to `out`.
    bool answer(const http::HttpRequest& req, http::HttpResponse& out) const
    {
        if (!current.load(std::memory_order_relaxed))
            return false;
        static std::atomic<unsigned> threads{0};
        thread_local const unsigned thread = threads.fetch_add(1);
        struct Reading
        {
            std::atomic<unsigned>& count;
            explicit Reading(std::atomic<unsigned>& c) : count(c) { ++count; }
            ~Reading() { --count; }
        } reading(readers[thread % readers.size()].count);
        const StaticTable* t = current.load();
        if (!t)
            return false;
        thread_local std::string key;  // the path's bytes, with no allocation once it has grown
        key.assign(req.path);
        const auto it = t->find(key);
        if (it == t->end())
            return false;
        for (const StaticRoute& r : it->second)
            if (r.any || r.method == req.method || (r.method == http::HttpMethod::Get && req.method == http::HttpMethod::Head)) {
                out.status = r.response.status;
                for (const auto& h : r.response.headers.items())
                    out.headers.add(h.first, h.second);
                out.body = r.response.body;
                return true;
            }
        return false;
    }
};

struct Served
{
    std::unique_ptr<http::Server> server;
    Value onRequest;
    Value wsHooks;  ///< { upgrade, open, message, close }, or undefined
    Value wsMessage;  ///< wsHooks.message: one call for each message, so it is not looked up by name
    std::shared_ptr<Value> onDrained;  ///< drain()'s callback, held here so that it ends with the server
    bool refHeld = false;
    /// Connections past the first few are served on loops of their own threads (attach with helpers): Bun.serve with
    /// no WebSocket, whose hooks must answer at once on the JavaScript thread.
    bool helpers = false;
    std::shared_ptr<Statics> statics = std::make_shared<Statics>();
};

/// The header lines of a request as one string: name, value, name, ... with a line feed between, which no header holds.
void joinHead(const http::HttpRequest& req, std::string& head)
{
    head.clear();
    for (const auto& [name, value] : req.headers.items()) {
        if (!head.empty())
            head += '\n';
        head += name;
        head += '\n';
        head += value;
    }
}

/// An open WebSocket, and what may wait for its peer (Bun.serve's backpressureLimit).
struct Socket
{
    std::shared_ptr<http::WebSocketConnection> connection;
    std::size_t limit = 0;
    bool closeAtLimit = false;
};

/// An answer whose body is still being written.
struct Streamed
{
    std::shared_ptr<http::ResponseStream> stream;
    net::IoLoop* loop = nullptr;  ///< a helper loop's: written by posts to it
    int server = 0;
    bool gone = false;  ///< the server was stopped: its loops may be no more
};

struct Serve
{
    Runtime& rt;
    std::unordered_map<double, Streamed> streams;
    Value onStream;
    std::map<int, Value> methodNames;  ///< "GET", "POST", ...: made once, not for each request
    std::string headScratch;
    std::string lastTarget;  ///< the target of the request before, with its string: a busy path is asked for again
    Value lastTargetValue;
    std::map<int, std::unique_ptr<Served>> servers;
    PendingTable pending;
    std::map<double, Socket> sockets;
    int nextServer = 1;
    /// Requests of the helper loops, filled on their threads, emptied on the JavaScript thread in one task.
    std::mutex inboxLock;
    std::vector<Arrived> inbox;
    bool drainPosted = false;
    std::vector<Arrived> batch;  ///< the inbox taken by drain(), kept for its capacity
    bool draining = false;
    /// Answers for the helper loops, sent at the end of a drain or of the turn: one post to each loop.
    std::vector<Answer> outbox;
    bool flushArmed = false;
    explicit Serve(Runtime& r) : rt(r) {}

    /// On a helper loop's thread.
    void arrive(Arrived a)
    {
        bool post;
        {
            std::lock_guard<std::mutex> hold(inboxLock);
            inbox.push_back(std::move(a));
            post = !drainPosted;
            drainPosted = true;
        }
        if (post)
            rt.loop().tryPost([this] { drain(); });
    }

    void drain();
    void call(const Value& cb, double requestId, http::HttpMethod m, std::string_view target, const std::string& head,
              const Value& body);
    void flush()
    {
        flushArmed = false;
        while (!outbox.empty()) {
            // One task for each loop, with that loop's answers.
            net::IoLoop* loop = &outbox.front().context->loop();
            auto mine = std::make_shared<std::vector<Answer>>();
            std::size_t kept = 0;
            for (Answer& a : outbox) {
                if (&a.context->loop() == loop)
                    mine->push_back(std::move(a));
                else
                    outbox[kept++] = std::move(a);
            }
            outbox.resize(kept);
            loop->tryPost([mine] {
                for (Answer& a : *mine) {
                    http::HttpResponse& r = a.context->response();
                    r.status = a.response.status;
                    r.headers = std::move(a.response.headers);
                    r.body = std::move(a.response.body);
                    r.stream = std::move(a.response.stream);
                    a.done();
                }
            });
        }
    }

    /// From any thread, for the JavaScript thread, and never inside the call that caused it.
    void streamEvent(double requestId, bool closed)
    {
        rt.loop().post([this, requestId, closed] {
            if (closed)
                streams.erase(requestId);
            if (onStream.isFunction())
                rt.callback(onStream, {Value(requestId), Value(closed)});
        });
    }

    void stop(int id)
    {
        const auto it = servers.find(id);
        if (it == servers.end())
            return;
        for (auto& [request, streamed] : streams)
            if (streamed.server == id)
                streamed.gone = true;
        // (With helpers: they are stopped when this returns, and what they queued is not answered.)
        it->second->server->detach();
        if (it->second->refHeld)
            rt.unref();
        // Its requests still unanswered go with it: an answer that comes later finds nothing to answer.
        pending.eraseIf([id](const Pending& p) { return p.server == id; });
        outbox.erase(std::remove_if(outbox.begin(), outbox.end(), [id](const Answer& a) { return a.server == id; }), outbox.end());
        // The server object goes at the end of this round of the loop: a connection being served may still refer to it.
        std::shared_ptr<Served> keep(it->second.release());
        servers.erase(it);
        rt.loop().post([keep] {});
    }
};

/// Bun.serve's onRequest(requestId, method, target, head, body).
void Serve::call(const Value& cb, double requestId, http::HttpMethod m, std::string_view target, const std::string& head,
                 const Value& body)
{
    script::Context& cx = rt.context();
    Value& method = methodNames[int(m)];
    if (!method.isString())
        method = cx.str(http::methodName(m));
    if (!lastTargetValue.isString() || lastTarget != target) {
        lastTarget = target;
        lastTargetValue = cx.str(target);
    }
    // ASCII (nearly every request): a string kept as bytes, with nothing converted until it is read.
    bool ascii = true;
    for (const char ch : head)
        ascii = ascii && static_cast<unsigned char>(ch) < 0x80;
    // A short one is made as data (Context::text): a string of a few dozen bytes would be looked up in the table of
    // names, and swept from it later.
    const Value lines = !ascii || head.size() <= 64 ? cx.text(head)
                      : cx.strFill8(head.size(), [&head](std::uint8_t* to) { std::memcpy(to, head.data(), head.size()); });
    const Value args[5] = {Value(requestId), method, lastTargetValue, lines, body};
    rt.callback(cb, args, 5);
}

void Serve::drain()
{
    {
        std::lock_guard<std::mutex> hold(inboxLock);
        batch.swap(inbox);
        drainPosted = false;
    }
    draining = true;
    script::Context& cx = rt.context();
    for (Arrived& a : batch) {
        // A request of a server stopped since: its helper loops are gone, and it is not answered.
        const auto it = servers.find(a.server);
        if (it == servers.end())
            continue;
        const double requestId = pending.add(Pending{a.context, std::move(a.done), a.server, &a.context->loop(), std::move(a.address)});
        Value body = Value::null();
        if (!a.body.empty()) {
            body = cx.newUint8ArrayUncleared(a.body.size());
            std::memcpy(body.bytes().data, a.body.data(), a.body.size());
        }
        call(it->second->onRequest, requestId, a.method, a.target, a.head, body);
    }
    batch.clear();
    draining = false;
    flush();
}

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
        // As TextEncoder: U+FFFD for a surrogate with no partner. (ASCII that is not long goes into the memory of the
        // connection's last body.)
        const std::size_t size = body.stringLength();
        if (size && size <= 16384 && response.body.capacity() >= size && response.body.capacity() <= 65536) {
            response.body.resize(size);
            if (!body.putAscii(response.body.data()))
                response.body = wellFormedUtf8(body);
        } else {
            response.body = wellFormedUtf8(body);
        }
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
            s->onDrained.reset();
            s->wsHooks = Value();
            s->wsMessage = Value();
        }
        serve->servers.clear();
        serve->methodNames.clear();
        serve->lastTargetValue = Value();
        serve->pending.clear();
        serve->sockets.clear();
        serve->streams.clear();
        serve->onStream = Value();
    });

    def(ctx, n, "listen", [serve, &ctx](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        http::ServerConfig config;
        config.host = o.get("hostname").isString() ? o.get("hostname").toString() : "0.0.0.0";
        config.port = std::uint16_t(o.get("port").isNumber() ? o.get("port").toInt() : 3000);
        config.ioThreads = 1;
        config.reusePort = o.get("reusePort").toBool();
        config.http2 = o.get("http2").toBool();
        if (o.get("maxRequestBodySize").isNumber())
            config.maxBodyBytes = std::size_t(o.get("maxRequestBodySize").toDouble());
        if (o.get("idleTimeout").isNumber())
            config.keepAliveTimeoutSeconds = o.get("idleTimeout").toInt();
        // What may wait for a slow peer: once backpressureLimit (16 MiB) is passed, wsSend drops the message, or closes the
        // connection with closeOnBackpressureLimit. libhttp's own limit is above that, by one message of the largest size.
        std::size_t backpressureLimit = std::size_t(16) << 20;
        const bool closeAtLimit = o.get("websocket").isObject() && o.get("websocket").get("closeOnBackpressureLimit").toBool();
        {
            const Value ws = o.get("websocket");
            if (ws.isObject() && ws.get("backpressureLimit").isNumber())
                backpressureLimit = std::size_t(std::max(0.0, ws.get("backpressureLimit").toDouble()));
            config.maxWebSocketQueuedBytes = backpressureLimit + (std::size_t(32) << 20);
            config.maxWebSocketQueuedFrames = std::size_t(1) << 20;  // the bytes are the limit, as in Bun
            config.validateOutgoingWebSocketText = false;  // text comes from the engine's strings: always UTF-8
        }
        const Value tls = o.get("tls");
        if (tls.isObject()) {
            // HTTPS only, on the port asked for.
            http::TlsConfig t;
            t.port = config.port;
            t.settings = tlsSettingsOf(tls);
            const Value names = tls.get("names");
            for (std::uint32_t i = 0; names.isArray() && i < names.length(); ++i)
                t.names.emplace_back(names.get(i).get("serverName").toString(), tlsSettingsOf(names.get(i)));
            config.tls = std::move(t);
            config.httpEnabled = false;
        }
        auto served = std::make_unique<Served>();
        try {
            served->server = std::make_unique<http::Server>(config);
        } catch (const std::exception& e) {
            ci.fail(script::ErrorCode::Exception, std::string("Failed to start server: ") + e.what());
        }
        served->onRequest = serve->rt.kept(ci.arg(1));
        served->wsHooks = ci.arg(2);
        if (served->wsHooks.isObject()) {
            for (const char* name : {"upgrade", "open", "message", "drain", "control", "close"})
                served->wsHooks.set(name, serve->rt.kept(served->wsHooks.get(name)));
            served->wsMessage = served->wsHooks.get("message");
        }
        const int id = serve->nextServer++;
        Serve* s = serve.get();
        served->server->onRequest([s, id, statics = served->statics](http::HttpContext& c, std::function<void()> done) {
            if (statics->answer(c.request(), c.response())) {
                done();
                return;
            }
            if (&c.loop() != &s->rt.loop()) {
                // A helper loop's thread: nothing of the runtime is touched here but the inbox.
                const http::HttpRequest& req = c.request();
                Arrived a{&c, std::move(done), id, req.method, std::string(req.rawTarget),
                          {}, std::string(reinterpret_cast<const char*>(req.body.data()), req.body.size()), c.remoteAddress()};
                joinHead(req, a.head);
                s->arrive(std::move(a));
                return;
            }
            const auto it = s->servers.find(id);
            if (it == s->servers.end()) {
                c.status(503);
                done();
                return;
            }
            script::Context& cx = s->rt.context();
            const http::HttpRequest& req = c.request();
            const double requestId = s->pending.add(Pending{&c, std::move(done), id, nullptr, {}});
            Value body = Value::null();
            if (req.body.size()) {
                body = cx.newUint8ArrayUncleared(req.body.size());
                std::memcpy(body.bytes().data, req.body.data(), req.body.size());
            }
            const Value cb = it->second->onRequest;
            // Most handlers read no header, or one. The lines go over as one string (name, value, name, ... with a line
            // feed between, which no header holds), split when `headers` or `url` is read; the address is asked for by
            // `remoteAddress`.
            joinHead(req, s->headScratch);
            s->call(cb, requestId, req.method, req.rawTarget, s->headScratch, body);
        });
        // Bun.serve with no hook that must answer at once on this thread: connections past the first few are served by
        // helper loops, which pass each request here and send its answer (one thread for the kernel's part of a
        // request, which is most of it, and this one for the JavaScript). PECHKA_SERVE_THREADS sets their number
        // (0: none).
        unsigned helpers = 0;
        if (!served->wsHooks.isObject()) {
            // The CPUs this process may run on: with one, a helper only takes turns with this thread.
            // macOS: none. Its loopback sends and receives of several threads wait for one another: a server of one
            // thread answers more requests there, for a third of the CPU time (bench/serve.md).
#ifndef __APPLE__
            const int cpus = int(os::usableCores());
            helpers = cpus > 1 ? unsigned(std::min(4, cpus - 1)) : 0;
#endif
            if (const char* e = std::getenv("PECHKA_SERVE_THREADS"))
                helpers = unsigned(std::min(64, std::max(0, std::atoi(e))));
        }
        served->helpers = helpers > 0;
        try {
            served->server->attach(s->rt.loop(), helpers, kLocalConnections);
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
            options.sendPings = !o.get("websocket").get("sendPings").isBool() || o.get("websocket").get("sendPings").toBool();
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
            served->server->onWebSocketFallback([s, id, backpressureLimit, closeAtLimit](std::shared_ptr<http::WebSocketConnection> c) {
                const auto data = std::static_pointer_cast<double>(c->userData());
                const auto it = s->servers.find(id);
                if (!data || it == s->servers.end()) {
                    c->close(1011, "server stopped");
                    return;
                }
                const double socketId = *data;
                s->sockets[socketId] = Socket{c, backpressureLimit, closeAtLimit};
                const auto hook = [s, id, socketId](const char* name, std::vector<Value> args) {
                    const auto served = s->servers.find(id);
                    if (served == s->servers.end())
                        return;
                    args.insert(args.begin(), Value(socketId));
                    s->rt.callback(served->second->wsHooks.get(name), args);
                };
                c->onDrained([hook] { hook("drain", {}); });
                c->onControl([s, hook](std::string_view data, bool pong) {
                    const Value payload = s->rt.context().newUint8ArrayUncleared(data.size());
                    if (!data.empty())
                        std::memcpy(payload.bytes().data, data.data(), data.size());
                    hook("control", {payload, Value(pong)});
                });
                // The hooks are looked up at each call, not kept here: a connection may outlive the server and the
                // context.
                c->onMessage([s, id, socketId](std::string_view message, bool binary) {
                    const auto served = s->servers.find(id);
                    if (served == s->servers.end())
                        return;
                    script::Context& cx = s->rt.context();
                    Value payload;
                    if (binary) {
                        payload = cx.newUint8ArrayUncleared(message.size());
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
        const int port = config.tls ? served->server->boundTlsPort() : served->server->boundPort();
        served->refHeld = true;
        s->rt.ref();
        s->servers[id] = std::move(served);
        return ctx.array({Value(id), Value(port)});
    }, 3);

    def(ctx, n, "wsSend", [serve](CallInfo& ci) -> Value {
        const auto it = serve->sockets.find(ci.arg(0).toDouble());
        if (it == serve->sockets.end())
            return Value(0);
        const Socket socket = it->second;  // (kept: a send may close the connection)
        if (socket.connection->bufferedBytes() > socket.limit) {
            if (socket.closeAtLimit)
                socket.connection->terminate();
            return Value(0);
        }
        const Value data = ci.arg(1);
        std::size_t size;
        if (data.isString()) {
            const std::string text = wellFormedUtf8(data);
            size = text.size();
            socket.connection->send(text, ci.arg(2).toBool());
        } else {
            const Value::Bytes b = data.bytes();
            size = b.size;
            socket.connection->send(std::string_view(reinterpret_cast<const char*>(b.data), b.size), true);
        }
        return Value(socket.connection->bufferedBytes() ? -1.0 : double(size));
    }, 3);
    def(ctx, n, "wsControl", [serve](CallInfo& ci) -> Value {
        const auto it = serve->sockets.find(ci.arg(0).toDouble());
        if (it == serve->sockets.end())
            return Value(0);
        const std::shared_ptr<http::WebSocketConnection> c = it->second.connection;
        const Value data = ci.arg(2);
        const std::string payload = data.isString() ? wellFormedUtf8(data)
                                  : data.isObject() ? std::string(reinterpret_cast<const char*>(data.bytes().data), data.bytes().size)
                                                    : std::string();
        switch (ci.arg(1).toInt()) {
            case 0: c->pauseReading(); break;
            case 1: c->resumeReading(); break;
            case 2: return Value(c->ping(payload) ? double(payload.size()) : 0.0);
            case 3: return Value(c->pong(payload) ? double(payload.size()) : 0.0);
            case 4: c->terminate(); break;
            case 5: return Value(double(c->bufferedBytes()));
        }
        return Value(0);
    }, 3);
    def(ctx, n, "wsClose", [serve](CallInfo& ci) -> Value {
        const auto it = serve->sockets.find(ci.arg(0).toDouble());
        if (it != serve->sockets.end())
            it->second.connection->close(std::uint16_t(ci.arg(1).isNumber() ? ci.arg(1).toInt() : 1000), ci.arg(2).isString() ? ci.arg(2).toString() : std::string());
        return Value::undefined();
    }, 3);

    def(ctx, n, "remoteAddress", [serve, &ctx](CallInfo& ci) -> Value {
        const Pending* p = serve->pending.find(ci.arg(0).toDouble());
        return p ? ctx.str(p->loop ? p->address : p->context->remoteAddress()) : Value::null();
    }, 1);
    def(ctx, n, "respond", [serve](CallInfo& ci) -> Value {
        Pending p;
        if (!serve->pending.take(ci.arg(0).toDouble(), p))
            return Value(false);
        if (p.loop) {
            // A helper loop's request: the answer goes back to its thread with the others of this drain or turn.
            Answer a{p.context, std::move(p.done), p.server, {}};
            a.response.status = ci.arg(1).toInt();
            setHeaders(a.response, ci.arg(2));
            setBody(a.response, ci.arg(3));
            serve->outbox.push_back(std::move(a));
            if (!serve->draining && !serve->flushArmed) {
                serve->flushArmed = true;
                Serve* s = serve.get();
                serve->rt.atTurnEnd([s] { s->flush(); });
            }
            return Value(true);
        }
        http::HttpResponse& response = p.context->response();
        response.status = ci.arg(1).toInt();
        setHeaders(response, ci.arg(2));
        setBody(response, ci.arg(3));
        p.done();
        return Value(true);
    }, 4);

    def(ctx, n, "onStream", [serve](CallInfo& ci) -> Value {
        serve->onStream = serve->rt.kept(ci.arg(0));
        return Value::undefined();
    }, 1);
    def(ctx, n, "respondStream", [serve](CallInfo& ci) -> Value {
        const double requestId = ci.arg(0).toDouble();
        Pending p;
        if (!serve->pending.take(requestId, p))
            return Value(false);
        Serve* s = serve.get();
        auto stream = std::make_shared<http::ResponseStream>();
        stream->onDrained([s, requestId] { s->streamEvent(requestId, false); });
        stream->onClose([s, requestId] { s->streamEvent(requestId, true); });
        const int idle = ci.arg(3).isNumber() ? ci.arg(3).toInt() : -1;
        if (ci.arg(4).toBool())
            stream->abort();
        if (!p.loop) {
            http::HttpResponse& response = p.context->response();
            response.status = ci.arg(1).toInt();
            setHeaders(response, ci.arg(2));
            response.stream = stream;
            p.done();
            if (!stream->open())
                return Value(false);
            if (idle >= 0)
                stream->idleTimeout(idle);
            serve->streams[requestId] = Streamed{stream, nullptr, p.server, false};
            return Value(true);
        }
        Answer a{p.context, std::move(p.done), p.server, {}};
        a.response.status = ci.arg(1).toInt();
        setHeaders(a.response, ci.arg(2));
        a.response.stream = stream;
        serve->outbox.push_back(std::move(a));
        serve->flush();  // now: what is written next follows it on that loop
        serve->streams[requestId] = Streamed{stream, p.loop, p.server, false};
        p.loop->post([s, stream, idle, requestId] {
            if (!stream->open())
                s->streamEvent(requestId, true);
            else if (idle >= 0)
                stream->idleTimeout(idle);
        });
        return Value(true);
    }, 5);
    def(ctx, n, "streamWrite", [serve](CallInfo& ci) -> Value {
        const double requestId = ci.arg(0).toDouble();
        const auto it = serve->streams.find(requestId);
        if (it == serve->streams.end() || it->second.gone)
            return Value(-1);
        const Value::Bytes b = ci.arg(1).bytes();
        const std::string_view data(reinterpret_cast<const char*>(b.data), b.size);
        const std::shared_ptr<http::ResponseStream> stream = it->second.stream;
        if (!it->second.loop) {
            if (!stream->write(data))
                return Value(-1);
            return Value(stream->bufferedBytes() ? 1 : 0);
        }
        Serve* s = serve.get();
        it->second.loop->post([s, stream, requestId, text = std::string(data)] {
            // (Closed, the stream has told already. What waits tells when it has drained.)
            if (stream->write(text) && !stream->bufferedBytes())
                s->streamEvent(requestId, false);
        });
        return Value(1);
    }, 2);
    def(ctx, n, "streamEnd", [serve](CallInfo& ci) -> Value {
        const auto it = serve->streams.find(ci.arg(0).toDouble());
        if (it == serve->streams.end())
            return Value::undefined();
        const Streamed streamed = it->second;
        serve->streams.erase(it);
        const auto end = [stream = streamed.stream, failed = ci.arg(1).toBool()] { failed ? stream->abort() : stream->end(); };
        if (streamed.gone)
            return Value::undefined();
        if (streamed.loop)
            streamed.loop->post(end);
        else
            end();
        return Value::undefined();
    }, 2);
    def(ctx, n, "streamTimeout", [serve](CallInfo& ci) -> Value {
        const auto it = serve->streams.find(ci.arg(0).toDouble());
        if (it == serve->streams.end() || it->second.gone)
            return Value::undefined();
        const auto set = [stream = it->second.stream, seconds = ci.arg(1).toInt()] { stream->idleTimeout(seconds); };
        if (it->second.loop)
            it->second.loop->post(set);
        else
            set();
        return Value::undefined();
    }, 2);
    def(ctx, n, "watch", [serve](CallInfo& ci) -> Value {
        const double requestId = ci.arg(0).toDouble();
        const Pending* p = serve->pending.find(requestId);
        if (!p)
            return Value(false);
        Serve* s = serve.get();
        const auto watch = [s, requestId, context = p->context] {
            context->onDisconnect([s, requestId] { s->streamEvent(requestId, true); });
        };
        if (p->loop)
            p->loop->post(watch);  // (before the answer, which is posted to that loop later)
        else
            watch();
        return Value(true);
    }, 1);

    def(ctx, n, "staticRoutes", [serve](CallInfo& ci) -> Value {
        const auto it = serve->servers.find(ci.arg(0).toInt());
        if (it == serve->servers.end())
            return Value::undefined();
        // A new table for the routes as they are now.
        auto table = std::make_unique<StaticTable>();
        const Value list = ci.arg(1);
        for (std::uint32_t i = 0, count = list.length(); i + 4 < count; i += 5) {
            StaticRoute& r = (*table)[list.get(i + 1).toString()].emplace_back();
            const std::string method = list.get(i).toString();
            r.any = method == "*";
            if (!r.any && (r.method = http::parseMethod(method)) == http::HttpMethod::Unknown)
                continue;
            r.response.status = list.get(i + 2).toInt();
            setHeaders(r.response, list.get(i + 3));
            setBody(r.response, list.get(i + 4));
        }
        if (table->empty())
            table.reset();
        it->second->statics->publish(std::move(table));
        return Value::undefined();
    }, 2);

    def(ctx, n, "stop", [serve](CallInfo& ci) -> Value {
        serve->stop(ci.arg(0).toInt());
        return Value::undefined();
    }, 1);

    def(ctx, n, "drain", [serve](CallInfo& ci) -> Value {
        const auto it = serve->servers.find(ci.arg(0).toInt());
        if (it == serve->servers.end())
            return Value::undefined();
        Serve* s = serve.get();
        auto done = std::make_shared<Value>(ci.arg(1));
        it->second->onDrained = done;
        it->second->server->drain([s, weak = std::weak_ptr<Value>(done)] {
            if (const auto callback = weak.lock())
                s->rt.callback(*callback, {});
        });
        return Value::undefined();
    }, 2);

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
