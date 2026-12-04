// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// fetch's transport: http::Client (libhttp) on the runtime's loop.
//   request(options, onHead, onBody, onEnd, onError) -> id
//     options: { method, host, port, tls, insecure, target, headers: [name, value, ...], body: string | Uint8Array | null,
//                timeout }
//     onHead(status, reason, headers flat), onBody(Uint8Array), onEnd(), onError(errno, message)
//     An exchange with `insecure` (no certificate check) goes through a client of its own; its ids are negative.
//   cancel(id)
// While an exchange is under way, the next ones go to a client on a thread of its own (ClientThread below), as Bun's
// fetch does: the program's thread then runs only the callbacks. One exchange at a time stays on the runtime's loop,
// which has no hand-over to pay.
//   webSocket(options, onOpen, onMessage, onClose, onError) -> id     options as request's, the method and body aside
//     onOpen(headers flat), onMessage(data: string | Uint8Array), onClose(code, reason), onError(errno, message)
//   wsSend(id, data: string | Uint8Array) -> bool, wsClose(id, code, reason), wsBuffered(id) -> bytes
#include <condition_variable>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <vector>

#include "http/client.hpp"
#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// Tasks for a loop's thread from another thread, in order and with no bound: a vector under a lock, and at most one
/// task in the loop's own (bounded) queue that runs them.
class Mailbox : public std::enable_shared_from_this<Mailbox>
{
public:
    explicit Mailbox(net::IoLoop& loop) : loop_(loop) {}
    void send(std::function<void()> task)
    {
        bool schedule;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            tasks_.push_back(std::move(task));
            schedule = !scheduled_;
            scheduled_ = true;
        }
        if (schedule)
            loop_.postControl([self = shared_from_this()] { self->drain(); });
    }

private:
    void drain()
    {
        std::vector<std::function<void()>> now;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            now.swap(tasks_);
            scheduled_ = false;
        }
        for (auto& task : now)
            task();
    }

    net::IoLoop& loop_;
    std::mutex mutex_;
    std::vector<std::function<void()>> tasks_;
    bool scheduled_ = false;
};

/// A loop on a thread of its own with the clients that run there. Only that thread touches `client`, `insecure` and
/// `ids`; it reports to the program's thread through `toProgram`.
struct ClientThread
{
    net::IoLoop loop;
    std::shared_ptr<Mailbox> toThread = std::make_shared<Mailbox>(loop), toProgram;
    std::unique_ptr<http::Client> client, insecure;
    std::unordered_map<double, std::pair<http::Client*, std::uint64_t>> ids;  ///< the program's id -> the client's
    std::thread thread;

    explicit ClientThread(net::IoLoop& program) : toProgram(std::make_shared<Mailbox>(program))
    {
        thread = std::thread([this] { loop.run(); });
    }
    ~ClientThread()
    {
        // The clients close their connections on their own thread, then the loop ends.
        std::mutex m;
        std::condition_variable cv;
        bool done = false;
        toThread->send([&] {
            client.reset();
            insecure.reset();
            ids.clear();
            std::lock_guard<std::mutex> lock(m);
            done = true;
            cv.notify_one();
        });
        {
            std::unique_lock<std::mutex> lock(m);
            cv.wait(lock, [&] { return done; });
        }
        loop.stop();
        thread.join();
    }
};

struct ClientState
{
    std::unique_ptr<http::Client> client;
    std::unique_ptr<http::Client> insecure;  ///< for `tls: { rejectUnauthorized: false }`; made when first needed
    std::unique_ptr<ClientThread> thread;     ///< made when two exchanges are first under way at once
    std::size_t local = 0;  ///< exchanges under way on the runtime's loop
    std::size_t moved = 0;  ///< and on the thread
    /// The callbacks of the thread's exchanges, by id: JavaScript values stay on the program's thread.
    std::unordered_map<double, std::vector<Value>> callbacks;
    double nextMoved = kMovedIds;
    /// The pools of the Bun.FetchSession objects, by id: clients on the runtime's loop, made when first needed.
    struct Session
    {
        std::chrono::milliseconds idle{0};  ///< 0: the client's own idle time
        std::unique_ptr<http::Client> client, insecure;
    };
    std::unordered_map<double, Session> sessions;
    double nextSession = 1;
    /// Whether each open WebSocket holds the loop, by id (wsRef).
    std::unordered_map<double, std::shared_ptr<bool>> socketHolds;
    static constexpr double kMovedIds = double(std::uint64_t(1) << 40);  ///< ids from here on are the thread's
};

/// The names a request is read by, made once: a name given as text is looked up in the table of names at each read.
struct RequestKeys
{
    Value method, host, port, tls, target, headers, body, timeout, keepAlive, insecure, session;
    /// Holding nothing (when the runtime ends).
    explicit RequestKeys(const Value&) {}
    explicit RequestKeys(script::Context& c)
        : method(c.str("method")), host(c.str("host")), port(c.str("port")), tls(c.str("tls")), target(c.str("target")),
          headers(c.str("headers")), body(c.str("body")), timeout(c.str("timeout")), keepAlive(c.str("keepAlive")),
          insecure(c.str("insecure")), session(c.str("session"))
    {}
};

http::ClientRequest requestOf(const Value& o, const RequestKeys& k)
{
    http::ClientRequest r;
    r.method = o.get(k.method).toString();
    r.host = o.get(k.host).toString();
    r.port = std::uint16_t(o.get(k.port).toInt());
    r.tls = o.get(k.tls).toBool();
    r.target = o.get(k.target).toString();
    const Value headers = o.get(k.headers);
    for (std::uint32_t i = 0, len = headers.length(); i + 1 < len; i += 2)
        r.headers.emplace_back(headers.get(i).toString(), headers.get(i + 1).toString());
    const Value body = o.get(k.body);
    if (body.isString()) {
        r.body = body.toString();
    } else if (!body.isNullish()) {
        const Value::Bytes b = body.bytes();
        r.body.assign(reinterpret_cast<const char*>(b.data), b.size);
    }
    const Value timeout = o.get(k.timeout);
    if (timeout.isNumber())
        r.timeout = std::chrono::milliseconds(std::int64_t(timeout.toDouble()));
    const Value keepAlive = o.get(k.keepAlive);
    r.keepAlive = !keepAlive.isBool() || keepAlive.toBool();
    return r;
}

Value headValue(script::Context& c, const http::ClientResponseHead& head)
{
    std::vector<Value> flat;
    flat.reserve(head.headers.size() * 2);
    for (const auto& [k, v] : head.headers) {
        flat.push_back(c.str(k));   // a name: the same ones again and again
        flat.push_back(c.text(v));  // a value (a date, a length): data
    }
    return c.array(flat.data(), flat.size());
}

}  // namespace

void installClientNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    auto state = std::make_shared<ClientState>();
    auto keys = std::make_shared<RequestKeys>(ctx);
    Value n = ctx.object();
    native.set("client", n);
    rt.atShutdown([state, keys] {
        state->thread.reset();
        state->callbacks.clear();
        state->client.reset();
        state->insecure.reset();
        state->sessions.clear();
        *keys = RequestKeys(Value());
    });

    def(ctx, n, "request", [&rt, state, keys](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        const bool insecure = o.get(keys->insecure).toBool();
        const Value sid = o.get(keys->session);
        const auto sit = sid.isNumber() ? state->sessions.find(sid.toDouble()) : state->sessions.end();
        ClientState::Session* session = sit == state->sessions.end() ? nullptr : &sit->second;
        Runtime* rtp = &rt;
        rt.ref();
        // (A session's exchanges stay on the runtime's loop, where its clients are.)
        if (!session && state->local + state->moved > 0) {
            // Another exchange is under way: this one goes to the client thread.
            if (!state->thread)
                state->thread = std::make_unique<ClientThread>(rt.loop());
            ClientThread* t = state->thread.get();
            const double id = state->nextMoved++;
            ++state->moved;
            state->callbacks.emplace(id, std::vector<Value>{ci.arg(1), ci.arg(2), ci.arg(3), ci.arg(4)});
            // What the client reports is posted to the program's thread, where the callback is looked up by id.
            const auto finish = [rtp, state, id](std::size_t which, std::vector<Value> args) {
                const auto it = state->callbacks.find(id);
                if (it == state->callbacks.end())
                    return;
                const Value cb = it->second[which];
                if (which >= 2) {  // the end, or an error: the exchange is over
                    state->callbacks.erase(it);
                    --state->moved;
                    rtp->unref();
                }
                rtp->callback(cb, args.data(), args.size());
            };
            http::ClientHandlers h;
            std::shared_ptr<Mailbox> back = t->toProgram;
            h.onHead = [back, rtp, finish](http::ClientResponseHead&& head) {
                back->send([rtp, finish, head = std::move(head)] {
                    script::Context& c = rtp->context();
                    finish(0, {Value(head.status), c.str(head.reason), headValue(c, head)});
                });
            };
            h.onBody = [back, rtp, finish](std::string_view bytes) {
                back->send([rtp, finish, data = std::string(bytes)] {
                    Value u8 = rtp->context().newUint8Array(data.size());
                    if (!data.empty())
                        std::memcpy(u8.bytes().data, data.data(), data.size());
                    finish(1, {u8});
                });
            };
            h.onEnd = [back, finish] { back->send([finish] { finish(2, {}); }); };
            h.onError = [back, rtp, finish](int code, std::string message) {
                back->send([rtp, finish, code, message = std::move(message)] {
                    finish(3, {Value(code), rtp->context().str(message)});
                });
            };
            t->toThread->send([t, id, insecure, r = requestOf(o, *keys), h = std::move(h)]() mutable {
                std::unique_ptr<http::Client>& client = insecure ? t->insecure : t->client;
                if (!client) {
                    http::ClientOptions options;
                    options.verifyPeer = !insecure;
                    client = std::make_unique<http::Client>(t->loop, options);
                }
                // The end or an error forgets the id (the handlers run later, never from inside `request`).
                const auto forget = [t, id] { t->ids.erase(id); };
                auto end = std::move(h.onEnd);
                auto error = std::move(h.onError);
                h.onEnd = [forget, end] { forget(); end(); };
                h.onError = [forget, error](int code, std::string message) { forget(); error(code, std::move(message)); };
                t->ids[id] = {client.get(), client->request(std::move(r), std::move(h))};
            });
            return Value(insecure ? -id : id);
        }
        std::unique_ptr<http::Client>& client = session ? (insecure ? session->insecure : session->client)
                                                : (insecure ? state->insecure : state->client);
        if (!client) {
            http::ClientOptions options;
            options.verifyPeer = !insecure;
            if (session && session->idle.count() > 0)
                options.idleTimeout = session->idle;
            client = std::make_unique<http::Client>(rt.loop(), options);
        }
        // The callbacks hold the JavaScript functions; the client lets go of them when the exchange ends.
        auto fns = std::make_shared<std::vector<Value>>(std::vector<Value>{ci.arg(1), ci.arg(2), ci.arg(3), ci.arg(4)});
        http::ClientHandlers h;
        h.onHead = [rtp, fns](http::ClientResponseHead&& head) {
            script::Context& c = rtp->context();
            const Value args[3] = {Value(head.status), c.str(head.reason), headValue(c, head)};
            rtp->callback((*fns)[0], args, 3);
        };
        h.onBody = [rtp, fns](std::string_view bytes) {
            Value u8 = rtp->context().newUint8Array(bytes.size());
            std::memcpy(u8.bytes().data, bytes.data(), bytes.size());
            rtp->callback((*fns)[1], &u8, 1);
        };
        h.onEnd = [rtp, state, fns] {
            --state->local;
            rtp->unref();
            const Value cb = (*fns)[2];
            fns->clear();
            rtp->callback(cb);
        };
        h.onError = [rtp, state, fns](int code, std::string message) {
            --state->local;
            rtp->unref();
            const Value cb = (*fns)[3];
            fns->clear();
            const Value args[2] = {Value(code), rtp->context().str(message)};
            rtp->callback(cb, args, 2);
        };
        ++state->local;
        const double id = double(client->request(requestOf(o, *keys), std::move(h)));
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
        auto hold = std::make_shared<bool>(true);
        auto key = std::make_shared<double>(0);
        ClientState* sp = state.get();
        // The end of the socket: it holds the loop no longer.
        auto ended = [rtp, hold, key, sp] {
            if (*hold)
                rtp->unref();
            *hold = false;
            sp->socketHolds.erase(*key);
        };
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
                payload = c.str(data);
            }
            rtp->callback((*fns)[1], {payload});
        };
        h.onClose = [rtp, fns, ended](int code, std::string reason) {
            ended();
            if (fns->empty())
                return;
            const Value cb = (*fns)[2];
            fns->clear();
            rtp->callback(cb, {Value(code), rtp->context().str(reason)});
        };
        h.onError = [rtp, fns, ended](int code, std::string message) {
            ended();
            if (fns->empty())
                return;
            const Value cb = (*fns)[3];
            fns->clear();
            rtp->callback(cb, {Value(code), rtp->context().str(message)});
        };
        rt.ref();
        const double id = double(client->webSocket(std::move(r), std::move(h)));
        *key = insecure ? -id : id;
        state->socketHolds[*key] = hold;
        return Value(*key);
    }, 5);
    // Whether an open WebSocket holds the loop (Bun.WebView's link to a browser does not).
    def(ctx, n, "wsRef", [&rt, state](CallInfo& ci) -> Value {
        const auto it = state->socketHolds.find(ci.arg(0).toDouble());
        const bool on = ci.arg(1).toBool();
        if (it != state->socketHolds.end() && *it->second != on) {
            on ? rt.ref() : rt.unref();
            *it->second = on;
        }
        return Value::undefined();
    }, 2);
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
            return Value(client->webSocketSend(key, wellFormedUtf8(data), false));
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
        if ((id < 0 ? -id : id) >= ClientState::kMovedIds) {
            if (ClientThread* t = state->thread.get()) {
                const double key = id < 0 ? -id : id;
                t->toThread->send([t, key] {
                    const auto it = t->ids.find(key);
                    if (it != t->ids.end())
                        it->second.first->cancel(it->second.second);
                });
            }
            return Value::undefined();
        }
        if (ci.arg(1).isNumber()) {
            const auto it = state->sessions.find(ci.arg(1).toDouble());
            if (it != state->sessions.end())
                if (http::Client* client = (id < 0 ? it->second.insecure : it->second.client).get())
                    client->cancel(std::uint64_t(id < 0 ? -id : id));
            return Value::undefined();
        }
        if (id < 0 && state->insecure)
            state->insecure->cancel(std::uint64_t(-id));
        else if (id > 0 && state->client)
            state->client->cancel(std::uint64_t(id));
        return Value::undefined();
    }, 1);
    // session(idle ms) -> id: a pool of connections of its own for the requests that name it (Bun.FetchSession).
    def(ctx, n, "session", [state](CallInfo& ci) -> Value {
        const double id = state->nextSession++;
        state->sessions[id].idle = std::chrono::milliseconds(std::int64_t(ci.arg(0).toDouble()));
        return Value(id);
    }, 1);
    // sessionClose(id): the session's idle connections close. A client with no exchange under way goes too; the next
    // request makes it again.
    def(ctx, n, "sessionClose", [state](CallInfo& ci) -> Value {
        const auto it = state->sessions.find(ci.arg(0).toDouble());
        if (it == state->sessions.end())
            return Value::undefined();
        for (std::unique_ptr<http::Client>* client : {&it->second.client, &it->second.insecure}) {
            if (!*client)
                continue;
            if ((*client)->stats().active == 0)
                client->reset();
            else
                (*client)->closeIdle();
        }
        return Value::undefined();
    }, 1);
}

}  // namespace pechka
