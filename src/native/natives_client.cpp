// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// fetch's transport: http::Client (libhttp) on the runtime's loop.
//   request(options, onHead, onBody, onEnd, onError) -> id
//     options: { method, host, port, tls, insecure, target, headers: [name, value, ...], body: string | Uint8Array | null,
//                timeout }
//     onHead(status, reason, headers flat), onBody(Uint8Array), onEnd(), onError(errno, message)
//     An exchange with `insecure` (no certificate check) goes through a client of its own; its ids are negative.
//     `session`: the pool it goes through (below), whose ids are its own.
//   cancel(id)
// While an exchange is under way, the next ones go to a client on a thread of its own (ClientThread below), as Bun's
// fetch does: the program's thread then runs only the callbacks. One exchange at a time stays on the runtime's loop,
// which has no hand-over to pay.
//   session(idle ms, tls?) -> a pool of connections; tls: settings (tls_options.hpp) with `serverName` and
//     check(host, certificate in DER) -> '' or an error text
//   webSocket(options, onOpen, onMessage, onClose, onError) -> id     options as request's, the method and body aside
//     onOpen(headers flat), onMessage(data: string | Uint8Array), onClose(code, reason), onError(errno, message)
//   wsSend(id, data: string | Uint8Array) -> bool, wsClose(id, code, reason), wsBuffered(id) -> bytes
#if !defined(_WIN32)
#include <openssl/evp.h>
#endif

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <vector>

#include "base/encoding.hpp"
#include "hash/digests.hpp"
#include "http/client.hpp"
#include "http/http_types.hpp"
#include "pechka/native/packages.hpp"
#include "pechka/native/tls_options.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "sched/thread_pool.hpp"
#include "sys/fs.hpp"
#include "zip/zip.hpp"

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
    /// The client outside of sessions.
    http::Client* plain(net::IoLoop& loop, bool unchecked)
    {
        std::unique_ptr<http::Client>& c = unchecked ? insecure : client;
        if (!c) {
            http::ClientOptions options;
            options.verifyPeer = !unchecked;
            c = std::make_unique<http::Client>(loop, options);
        }
        return c.get();
    }
    /// The pools of the Bun.FetchSession objects, by id: clients on the runtime's loop, made when first needed.
    struct Session
    {
        http::ClientOptions options;
        std::unique_ptr<http::Client> client, insecure;
        /// The client for requests with or without the check of the server's certificate, made when first needed.
        http::Client* get(net::IoLoop& loop, bool unchecked)
        {
            std::unique_ptr<http::Client>& c = unchecked ? insecure : client;
            if (!c) {
                options.verifyPeer = !unchecked;
                c = std::make_unique<http::Client>(loop, options);
            }
            return c.get();
        }
    };
    std::unordered_map<double, Session> sessions;
    double nextSession = 1;
    /// The open WebSockets, by id: the client of each with its id there, and whether it holds the loop (wsRef).
    struct Socket
    {
        http::Client* client = nullptr;
        std::uint64_t key = 0;
        std::shared_ptr<bool> hold;
    };
    std::unordered_map<double, Socket> sockets;
    double nextSocket = 1;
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

/// Starts an exchange on the client thread, as the program's `id`.
void startOnThread(ClientThread* t, double id, bool insecure, http::ClientRequest request, http::ClientHandlers handlers)
{
    t->toThread->send([t, id, insecure, r = std::move(request), h = std::move(handlers)]() mutable {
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
}

/// Whether the digest of `bytes` is the one that `integrity` names first (`sha512-<base64>`), or it names none.
bool integrityHolds(std::string_view bytes, std::string_view integrity)
{
    while (!integrity.empty()) {
        const std::string_view part = integrity.substr(0, integrity.find(' '));
        integrity.remove_prefix(std::min(integrity.size(), part.size() + 1));
        const std::size_t dash = part.find('-');
        const std::string_view name = part.substr(0, dash);
        if (dash == std::string_view::npos || (name != "sha512" && name != "sha256" && name != "sha1"))
            continue;
        std::uint8_t digest[64];
        std::size_t size = 0;
#if defined(_WIN32)
        const auto digestOf = [&](auto&& h, std::size_t n) {
            h.update(bytes.data(), bytes.size());
            h.finish(digest);
            size = n;
        };
        if (name == "sha512")
            digestOf(hash::Sha512(), 64);
        else if (name == "sha256")
            digestOf(hash::Sha256(), 32);
        else
            digestOf(hash::Sha1(), 20);
#else
        unsigned made = 0;
        if (EVP_Digest(bytes.data(), bytes.size(), digest, &made, name == "sha512" ? EVP_sha512() : name == "sha256" ? EVP_sha256() : EVP_sha1(),
                       nullptr) == 1)
            size = made;
#endif
        return size && base::base64Encode(digest, size) == part.substr(dash + 1);
    }
    return true;
}

/// A file of a registry that `install` fetches: what `download` takes, and what came of it. The program's thread fills it in,
/// then the client thread, then a thread of the pool.
struct Download
{
    std::string dir, scratch, integrity;  ///< a tarball: where its files go, unpacked in `scratch` first
    std::string file;                     ///< or a packument: where its slim manifest is kept
    int status = 0;
    std::string coding, etag, body;
    bool ok = false;
    std::unique_ptr<SlimManifest> manifest;

    void work()
    {
        std::string plain;
        if (!coding.empty() && !http::equalsIgnoreCase(coding, "identity")) {
            const auto is = [&](std::string_view name) { return http::equalsIgnoreCase(coding, name); };
            const zip::Format format = is("deflate") ? zip::Format::Auto : is("zstd") ? zip::Format::Zstd : is("br") ? zip::Format::Brotli : zip::Format::Gzip;
            if (zip::inflate(format, body, plain) != zip::Status::Ok)
                return;
            body.swap(plain);
        }
        if (!dir.empty()) {
            ok = integrityHolds(body, integrity) && extractTarball(body, scratch).empty() && sys::fs::rename(scratch.c_str(), dir.c_str()) == 0;
            return;
        }
        // The head line says when it came, and its ETag.
        std::string more = ",\"fetched\":" + std::to_string(std::chrono::duration_cast<std::chrono::milliseconds>(
                                                              std::chrono::system_clock::now().time_since_epoch()).count()) + ",\"etag\":";
        if (etag.empty()) {
            more += "null";
        } else {
            more += '"';
            for (const char c : etag) {
                if (c == '"' || c == '\\')
                    more += '\\';
                more += c;
            }
            more += '"';
        }
        manifest = slimManifest(body, more);
        if (!manifest)
            return;
        const std::string part = file + ".tmp";
        if (FILE* f = std::fopen(part.c_str(), "wb")) {
            const bool whole = std::fwrite(manifest->text.data(), 1, manifest->text.size(), f) == manifest->text.size();
            if (std::fclose(f) == 0 && whole)
                sys::fs::rename(part.c_str(), file.c_str());
        }
    }
};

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
            startOnThread(t, id, insecure, requestOf(o, *keys), std::move(h));
            return Value(insecure ? -id : id);
        }
        http::Client* client = session ? session->get(rt.loop(), insecure) : state->plain(rt.loop(), insecure);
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
    // download(options, dir | null, scratch | file, integrity, done): a file of a registry for `install`, fetched, checked
    // and unpacked (or made a slim manifest and written) with the program's thread in no part of it. done(status, result):
    // whether the files are in place, or the manifest's handle; status 0 for an exchange that failed.
    def(ctx, n, "download", [&rt, state, keys](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        auto d = std::make_shared<Download>();
        if (ci.arg(1).isString()) {
            d->dir = ci.arg(1).toString();
            d->scratch = ci.arg(2).toString();
            d->integrity = ci.arg(3).toString();
        } else {
            d->file = ci.arg(2).toString();
        }
        rt.ref();
        if (!state->thread)
            state->thread = std::make_unique<ClientThread>(rt.loop());
        ClientThread* t = state->thread.get();
        const double id = state->nextMoved++;
        ++state->moved;
        state->callbacks.emplace(id, std::vector<Value>{ci.arg(4)});
        std::shared_ptr<Mailbox> back = t->toProgram;
        const std::function<void()> finish = [&rt, state, id, d] {
            const auto it = state->callbacks.find(id);
            if (it == state->callbacks.end())
                return;
            const Value cb = it->second[0];
            state->callbacks.erase(it);
            --state->moved;
            rt.unref();
            const Value args[2] = {Value(d->status), d->manifest ? manifestHandle(rt.context(), std::move(d->manifest)) : Value(d->ok)};
            rt.callback(cb, args, 2);
        };
        http::ClientHandlers h;
        h.onHead = [d](http::ClientResponseHead&& head) {
            d->status = head.status;
            for (const auto& [k, v] : head.headers)
                if (http::equalsIgnoreCase(k, "content-encoding"))
                    d->coding = v;
                else if (http::equalsIgnoreCase(k, "etag"))
                    d->etag = v;
        };
        h.onBody = [d](std::string_view bytes) { d->body.append(bytes); };
        sched::ThreadPool* const pool = &rt.pool(std::clamp<std::size_t>(os::usableCores(), 2, 8));
        h.onEnd = [d, back, finish, pool] {
            const auto last = [d, back, finish] {
                if (d->status == 200)
                    d->work();
                back->send(finish);
            };
            // (A packument is read at once: what it names is asked for next, and the pool may have many tarballs to unpack.)
            const bool quick = d->dir.empty() && d->body.size() < (std::size_t(1) << 20);
            if (quick || !pool->tryEnqueueBoxed(last))
                last();
        };
        h.onError = [d, back, finish](int, std::string) {
            d->status = 0;
            back->send(finish);
        };
        startOnThread(t, id, o.get(keys->insecure).toBool(), requestOf(o, *keys), std::move(h));
        return Value::undefined();
    }, 5);
    // A WebSocket keeps the loop alive from its start to its end, as in Bun.
    def(ctx, n, "webSocket", [&rt, state](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        const bool insecure = o.get("insecure").toBool();
        const Value sid = o.get("session");
        const auto sit = sid.isNumber() ? state->sessions.find(sid.toDouble()) : state->sessions.end();
        http::Client* client = sit != state->sessions.end() ? sit->second.get(rt.loop(), insecure) : state->plain(rt.loop(), insecure);
        http::ClientRequest r;
        r.host = o.get("host").toString();
        r.port = std::uint16_t(o.get("port").toInt());
        r.tls = o.get("tls").toBool();
        r.target = o.get("target").toString();
        const Value headers = o.get("headers");
        for (std::uint32_t i = 0, len = headers.length(); i + 1 < len; i += 2)
            r.headers.emplace_back(headers.get(i).toString(), headers.get(i + 1).toString());
        auto fns = std::make_shared<std::vector<Value>>(std::vector<Value>{ci.arg(1), ci.arg(2), ci.arg(3), ci.arg(4), ci.arg(5)});
        Runtime* rtp = &rt;
        auto hold = std::make_shared<bool>(true);
        const double id = state->nextSocket++;
        ClientState* sp = state.get();
        // The end of the socket: it holds the loop no longer.
        auto ended = [rtp, hold, id, sp] {
            if (*hold)
                rtp->unref();
            *hold = false;
            sp->sockets.erase(id);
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
        h.onControl = [rtp, fns](std::string_view data, bool pong) {
            if (fns->empty())
                return;
            const Value payload = rtp->context().newUint8Array(data.size());
            if (!data.empty())
                std::memcpy(payload.bytes().data, data.data(), data.size());
            rtp->callback((*fns)[4], {payload, Value(pong)});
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
        state->sockets[id] = {client, client->webSocket(std::move(r), std::move(h)), hold};
        return Value(id);
    }, 5);
    // Whether an open WebSocket holds the loop (Bun.WebView's link to a browser does not).
    def(ctx, n, "wsRef", [&rt, state](CallInfo& ci) -> Value {
        const auto it = state->sockets.find(ci.arg(0).toDouble());
        const bool on = ci.arg(1).toBool();
        if (it != state->sockets.end() && *it->second.hold != on) {
            on ? rt.ref() : rt.unref();
            *it->second.hold = on;
        }
        return Value::undefined();
    }, 2);
    auto socketOf = [state](const Value& id) {
        const auto it = state->sockets.find(id.toDouble());
        return it == state->sockets.end() ? ClientState::Socket{} : it->second;
    };
    def(ctx, n, "wsSend", [socketOf](CallInfo& ci) -> Value {
        const auto [client, key, hold] = socketOf(ci.arg(0));
        if (!client)
            return Value(false);
        const Value data = ci.arg(1);
        if (data.isString())
            return Value(client->webSocketSend(key, wellFormedUtf8(data), false));
        const Value::Bytes b = data.bytes();
        return Value(client->webSocketSend(key, std::string_view(reinterpret_cast<const char*>(b.data), b.size), true));
    }, 2);
    def(ctx, n, "wsClose", [socketOf](CallInfo& ci) -> Value {
        const auto [client, key, hold] = socketOf(ci.arg(0));
        if (client)
            client->webSocketClose(key, ci.arg(1).isNumber() ? ci.arg(1).toInt() : 1000,
                                   ci.arg(2).isString() ? ci.arg(2).toString() : std::string());
        return Value::undefined();
    }, 3);
    // 0: pause, 1: resume, 2: ping, 3: pong (with at most 125 bytes).
    def(ctx, n, "wsControl", [socketOf](CallInfo& ci) -> Value {
        const auto [client, key, hold] = socketOf(ci.arg(0));
        if (!client)
            return Value(false);
        const int what = ci.arg(1).toInt();
        if (what < 2)
            return Value(client->webSocketPause(key, what == 0));
        const Value::Bytes b = ci.arg(2).bytes();
        return Value(client->webSocketControl(key, what == 3, std::string_view(reinterpret_cast<const char*>(b.data), b.size)));
    }, 3);
    def(ctx, n, "wsTerminate", [socketOf](CallInfo& ci) -> Value {
        const auto [client, key, hold] = socketOf(ci.arg(0));
        if (client)
            client->webSocketTerminate(key);
        return Value::undefined();
    }, 1);
    def(ctx, n, "wsBuffered", [socketOf](CallInfo& ci) -> Value {
        const auto [client, key, hold] = socketOf(ci.arg(0));
        return Value(client ? double(client->webSocketBuffered(key)) : 0.0);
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
    // session(idle ms, tls) -> id: a pool of connections of its own for the requests that name it (Bun.FetchSession,
    // and requests with TLS settings of their own). idle 0: the client's own idle time.
    def(ctx, n, "session", [&rt, state](CallInfo& ci) -> Value {
        const double id = state->nextSession++;
        http::ClientOptions& options = state->sessions[id].options;
        if (const double idle = ci.arg(0).toDouble(); idle > 0)
            options.idleTimeout = std::chrono::milliseconds(std::int64_t(idle));
        const Value tls = ci.arg(1);
        if (tls.isObject()) {
            options.tls = tlsSettingsOf(tls);
            const Value name = tls.get("serverName");
            if (name.isString())
                options.tlsServerName = name.toString();
            const Value check = tls.get("check");
            if (check.isFunction())
                options.checkServer = [&rt, check](const std::string& host, const std::string& der) -> std::string {
                    script::Context& c = rt.context();
                    Value certificate = c.newUint8Array(der.size());
                    if (!der.empty())
                        std::memcpy(certificate.bytes().data, der.data(), der.size());
                    const Value answer = check.call({c.str(host), certificate});
                    return answer.isString() ? answer.toString() : std::string("the certificate's name was not checked");
                };
        }
        return Value(id);
    }, 2);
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
