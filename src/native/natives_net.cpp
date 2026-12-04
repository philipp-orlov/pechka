// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// node:net's sockets and servers on libnet (match-bun.md T5-10): TcpConnect for connects (a name resolved on the
// pool), TcpListener for servers, TcpConnection for the bytes. Every callback runs on the loop thread. A socket or
// server holds the loop open until it closes or is unref'd.
//   connect(host, port, timeoutMs, done(error, message)) -> socketId     error 0 on success
//   listen(host, port, onConnection(socketId), tls?) -> [serverId, port], or [-errno] when it cannot listen; with tls
//     { cert, key, passphrase } as PEM text each connection is a TLS server's (tls.createServer), or [-1, message]
//   read(socketId, onData)    onData(Uint8Array) for bytes, onData(null) at the end, onData(-errno) on an error
//   pause(socketId), resume(socketId)
//   write(socketId, data, done(error)), shutdown(socketId, done(error)) after the writes before it
//   close(socketId), closeServer(serverId), ref(id, on, isServer)
//   addresses(socketId) -> [localAddress, localPort, remoteAddress, remotePort, family]
//   setNoDelay(socketId, on), setKeepAlive(socketId, on, delaySeconds)
//   startTls(socketId, serverName, insecure) -> true, or an error message: from now on the socket's bytes go through
//   libhttp's TLS client (SNI, the system's roots, the name checked unless insecure); for tls.connect, also over a
//   socket that spoke plain TCP first (STARTTLS)
#if defined(_WIN32)
#include "sys/errno.hpp"
#include "sys/fs.hpp"
#include "sys/net.hpp"
#define SHUT_WR SD_SEND
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netdb.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

#include <cerrno>
#include <cstring>
#include <deque>
#include <map>
#include <memory>
#include <string>

#include "http/internal/tls_stream.hpp"
#include "net/connect.hpp"
#include "pechka/rt/runtime.hpp"
#include "resp.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

#if defined(_WIN32)
int socketError() { return sys::errnoOfWin32(WSAGetLastError()); }
void closeSocket(int fd) { ::closesocket(SOCKET(fd)); }
/// What C's strerror says on Linux (the C runtime of Windows has no text for the network's errors).
std::string errorMessage(int e)
{
    std::string text = sys::fs::errorText(e);
    if (!text.empty())
        text[0] = char(text[0] - 'a' + 'A');
    return text;
}
#else
int socketError() { return errno; }
void closeSocket(int fd) { ::close(fd); }
std::string errorMessage(int e) { return std::strerror(e); }
#endif

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

struct Write
{
    std::string bytes;
    Value done;
    bool shutdown = false;  ///< not bytes: the end of the writing side
    bool quiet = false;     ///< 'done' is called only when the write failed
};

struct Sock
{
    std::shared_ptr<net::TcpConnection> conn;
    std::shared_ptr<http::internal::TlsStream> tls;  ///< after startTls: the bytes go through it
    bool verifies = false;  ///< a TLS client that checks the certificate: a failed read may be its refusal
    bool shutdownSent = false;  ///< this side ended its writing (TLS: close_notify, and the connection goes)
    std::unique_ptr<net::TcpConnect> connecting;
    Value onData;
    Value respQueue;        ///< Bun.redis: the replies in a read settle its commands here (resp.hpp)
    bool respHeld = false;  ///< the JavaScript holds bytes of a reply not complete: it reads what comes
    bool reading = false, paused = false, readPending = false;
    bool refHeld = false;
    std::deque<Write> writes;
    bool writing = false;
};

struct Server
{
    std::unique_ptr<net::TcpListener> listener;
    Value onConnection;
    bool refHeld = false;
    http::internal::TlsContext tls;  ///< set: each accepted connection speaks TLS as its server
};

struct NetState
{
    Runtime& rt;
    http::internal::TlsContext secure, insecure;  ///< client contexts, made when first needed
    std::map<double, std::shared_ptr<Sock>> sockets;
    std::map<double, std::unique_ptr<Server>> servers;
    double next = 1;
    explicit NetState(Runtime& r) : rt(r) {}

    void hold(bool& refHeld)
    {
        if (!refHeld) {
            refHeld = true;
            rt.ref();
        }
    }
    void letGo(bool& refHeld)
    {
        if (refHeld) {
            refHeld = false;
            rt.unref();
        }
    }

    void closeSocket(double id)
    {
        const auto it = sockets.find(id);
        if (it == sockets.end())
            return;
        std::shared_ptr<Sock> s = it->second;
        sockets.erase(it);
        if (s->connecting)
            s->connecting->cancel();
        if (s->tls)
            s->tls->close();
        else if (s->conn)
            s->conn->close();
        letGo(s->refHeld);
        s->onData = Value();
        s->respQueue = Value();
        s->writes.clear();
    }

    void readMore(double id)
    {
        const auto it = sockets.find(id);
        if (it == sockets.end())
            return;
        Sock& s = *it->second;
        if (!s.conn || !s.reading || s.paused || s.readPending)
            return;
        s.readPending = true;
        auto onRead = [this, id](net::IoResult r) {
            const auto found = sockets.find(id);
            if (found == sockets.end())
                return;
            std::shared_ptr<Sock> sock = found->second;
            sock->readPending = false;
            script::Context& ctx = rt.context();
            if (!r.ok && sock->tls && sock->shutdownSent) {
                // TLS has no half-close: after this side's close_notify the connection ends, and a read that fails
                // then is the end of the stream, not an error.
                sock->reading = false;
                rt.callback(sock->onData, {Value::null()});
                return;
            }
            if (!r.ok) {
                if (sock->tls && sock->verifies) {
                    const std::string why = sock->tls->verifyError();
                    if (!why.empty()) {
                        rt.callback(sock->onData, {ctx.str("certificate verify failed: " + why)});
                        return;
                    }
                }
                rt.callback(sock->onData, {Value(-(r.errorCode ? r.errorCode : ECONNRESET))});
                return;
            }
            if (r.bytes == 0) {
                sock->reading = false;
                rt.callback(sock->onData, {Value::null()});
                return;
            }
            std::size_t used = 0;
            if (sock->respQueue.isArray() && !sock->respHeld) {
                // A client's replies: settled from these bytes; the JavaScript gets only what is left for it.
                bool more = false;
                used = respSettle(ctx, reinterpret_cast<const std::uint8_t*>(r.data), r.bytes, 0, sock->respQueue, more);
                if (used == r.bytes && !more) {
                    rt.afterCallback();
                    readMore(id);
                    return;
                }
            }
            Value chunk = ctx.newUint8Array(r.bytes - used);
            std::memcpy(chunk.bytes().data, reinterpret_cast<const char*>(r.data) + used, r.bytes - used);
            rt.callback(sock->onData, {chunk});
            readMore(id);
        };
        if (s.tls)
            s.tls->asyncRead(nullptr, 0, std::move(onRead));
        else
            s.conn->asyncRead(nullptr, 0, std::move(onRead));
    }

    void writeNext(double id)
    {
        const auto it = sockets.find(id);
        if (it == sockets.end())
            return;
        Sock& s = *it->second;
        if (s.writing || s.writes.empty() || !s.conn)
            return;
        Write& w = s.writes.front();
        if (w.shutdown) {
            int err = 0;
            s.shutdownSent = true;
            if (s.tls) {
                s.tls->close();  // close_notify: TLS has no half-close
            } else if (::shutdown(s.conn->nativeHandle(), SHUT_WR) != 0) {
                err = socketError();
            }
            Value done = w.done;
            s.writes.pop_front();
            rt.callback(done, {Value(err)});
            writeNext(id);
            return;
        }
        s.writing = true;
        auto onWritten = [this, id](net::IoResult r) {
            const auto found = sockets.find(id);
            if (found == sockets.end())
                return;
            std::shared_ptr<Sock> sock = found->second;
            sock->writing = false;
            Value done = sock->writes.front().done;
            const bool quiet = sock->writes.front().quiet;
            sock->writes.pop_front();
            // A quiet write (a client's command) calls back only when it failed.
            if (!quiet || !r.ok)
                rt.callback(done, {Value(r.ok ? 0 : (r.errorCode ? r.errorCode : EPIPE))});
            writeNext(id);
        };
        const auto* data = reinterpret_cast<const unsigned char*>(w.bytes.data());
#if defined(_WIN32)
        // As epoll's loop and libuv's try-write: what the socket takes now completes now, not at an IOCP completion
        // after the reads that came in meanwhile. (A limit on the depth: each completion starts the next write.)
        static thread_local int depth = 0;
        if (!s.tls && depth < 16) {
            const std::size_t sent = s.conn->tryWrite(data, w.bytes.size(), nullptr, 0);
            if (sent == w.bytes.size()) {
                ++depth;
                onWritten(net::IoResult{sent, true, 0});
                --depth;
                return;
            }
            if (sent) {
                w.bytes.erase(0, sent);
                data = reinterpret_cast<const unsigned char*>(w.bytes.data());
            }
        }
#endif
        if (s.tls)
            s.tls->asyncWrite(data, w.bytes.size(), std::move(onWritten));
        else
            s.conn->asyncWrite(data, w.bytes.size(), std::move(onWritten));
    }

    double adopt(int fd)
    {
        auto s = std::make_shared<Sock>();
        s->conn = std::make_shared<net::TcpConnection>(rt.loop(), fd);
        const double id = next++;
        sockets[id] = s;
        hold(s->refHeld);
        return id;
    }
};

void addressOf(const sockaddr_storage& a, std::string& host, int& port, std::string& family)
{
    char buf[INET6_ADDRSTRLEN] = {};
    if (a.ss_family == AF_INET) {
        const auto* v4 = reinterpret_cast<const sockaddr_in*>(&a);
        ::inet_ntop(AF_INET, &v4->sin_addr, buf, sizeof buf);
        port = ntohs(v4->sin_port);
        family = "IPv4";
    } else if (a.ss_family == AF_INET6) {
        const auto* v6 = reinterpret_cast<const sockaddr_in6*>(&a);
        ::inet_ntop(AF_INET6, &v6->sin6_addr, buf, sizeof buf);
        port = ntohs(v6->sin6_port);
        family = "IPv6";
    }
    host = buf;
}

}  // namespace

void installNetNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    auto st = std::make_shared<NetState>(rt);
    Value n = ctx.object();
    native.set("net", n);
    rt.atShutdown([st] {
        for (auto& [id, s] : st->sockets) {
            if (s->connecting)
                s->connecting->cancel();
            if (s->conn)
                s->conn->close();
            s->tls.reset();
            s->onData = Value();
            s->writes.clear();
        }
        st->sockets.clear();
        for (auto& [id, s] : st->servers)
            s->onConnection = Value();
        st->servers.clear();
    });

    def(ctx, n, "connect", [st](CallInfo& ci) -> Value {
        const std::string host = ci.arg(0).toString();
        const std::uint16_t port = std::uint16_t(ci.arg(1).toInt());
        const std::chrono::milliseconds timeout(ci.arg(2).isNumber() ? std::int64_t(ci.arg(2).toDouble()) : 0);
        const Value done = ci.arg(3);
        auto s = std::make_shared<Sock>();
        s->connecting = std::make_unique<net::TcpConnect>(st->rt.loop());
        const double id = st->next++;
        st->sockets[id] = s;
        st->hold(s->refHeld);
        auto start = [st, id, timeout, done](const sockaddr_storage& address, socklen_t length) {
            const auto it = st->sockets.find(id);
            if (it == st->sockets.end())
                return;
            it->second->connecting->start(address, length, timeout, [st, id, done](int fd, int error) {
                const auto found = st->sockets.find(id);
                if (found == st->sockets.end()) {
                    if (fd >= 0)
                        closeSocket(fd);
                    return;
                }
                if (error) {
                    st->rt.callback(done, {Value(error), st->rt.context().str(errorMessage(error))});
                    return;
                }
                found->second->conn = std::make_shared<net::TcpConnection>(st->rt.loop(), fd);
                found->second->connecting.reset();
                st->rt.callback(done, {Value(0), Value::undefined()});
                st->writeNext(id);
            });
        };
        sockaddr_storage address;
        socklen_t length = 0;
        // A path: a unix domain socket. (On Windows a path starts with a drive: C:\x.)
        bool isPath = !host.empty() && host[0] == '/';
#if defined(_WIN32)
        isPath = isPath || (host.size() > 2 && host[1] == ':' && (host[2] == '\\' || host[2] == '/'));
#endif
        if (isPath) {
            if (!net::unixAddress(host, address, length)) {
                st->rt.loop().post([st, done] { st->rt.callback(done, {Value(ENAMETOOLONG), st->rt.context().str("the socket path is too long")}); });
                return Value(id);
            }
            start(address, length);
            return Value(id);
        }
        if (net::numericAddress(host, port, address, length)) {
            start(address, length);
            return Value(id);
        }
        // A name: resolved on the pool.
        auto result = std::make_shared<std::pair<sockaddr_storage, socklen_t>>();
        auto rc = std::make_shared<int>(0);
        st->rt.runBlocking([host, port, result, rc] { *rc = net::resolveAddress(host, port, result->first, result->second); },
                           [st, id, result, rc, start, done] {
                               if (st->sockets.find(id) == st->sockets.end())
                                   return;
                               if (*rc != 0) {
                                   done.call({Value(-3008), st->rt.context().str(::gai_strerror(*rc))});  // ENOTFOUND
                                   return;
                               }
                               start(result->first, result->second);
                           });
        return Value(id);
    }, 4);

    def(ctx, n, "listen", [st](CallInfo& ci) -> Value {
        auto server = std::make_unique<Server>();
        const Value tls = ci.arg(3);
        if (tls.isObject()) {
            try {
                server->tls = http::internal::makeTlsContextFromPem(tls.get("cert").toString(), tls.get("key").toString(),
                                                                    tls.get("passphrase").isString() ? tls.get("passphrase").toString() : std::string());
            } catch (const std::exception& e) {
                return st->rt.context().array({Value(-1), st->rt.context().str(e.what())});
            }
        }
        try {
            server->listener = std::make_unique<net::TcpListener>(st->rt.loop(), ci.arg(0).toString(),
                                                                  std::uint16_t(ci.arg(1).toInt()), false);
        } catch (const std::exception&) {
            return st->rt.context().array({Value(-(errno ? errno : EADDRINUSE))});
        }
        server->onConnection = ci.arg(2);
        const double id = st->next++;
        Server* raw = server.get();
        raw->listener->asyncAccept([st, id](net::socket_t fd) {
            const auto it = st->servers.find(id);
            if (it == st->servers.end()) {
                closeSocket(int(fd));
                return;
            }
            const double socketId = st->adopt(fd);
            if (it->second->tls) {
                Sock& sock = *st->sockets[socketId];
                sock.tls = std::make_shared<http::internal::TlsStream>(sock.conn, it->second->tls);
            }
            st->rt.callback(it->second->onConnection, {Value(socketId)});
        });
        const int port = raw->listener->localPort();
        st->hold(raw->refHeld);
        st->servers[id] = std::move(server);
        return st->rt.context().array({Value(id), Value(port)});
    }, 3);

    def(ctx, n, "read", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        it->second->onData = ci.arg(1);
        it->second->reading = true;
        st->readMore(id);
        return Value(true);
    }, 2);
    def(ctx, n, "pause", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end())
            it->second->paused = true;
        return Value::undefined();
    }, 1);
    def(ctx, n, "resume", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it != st->sockets.end()) {
            it->second->paused = false;
            st->readMore(id);
        }
        return Value::undefined();
    }, 1);
    def(ctx, n, "write", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        Write w;
        const Value data = ci.arg(1);
        if (data.isString()) {
            w.bytes = data.toString();
        } else {
            const Value::Bytes b = data.bytes();
            w.bytes.assign(reinterpret_cast<const char*>(b.data), b.size);
        }
        w.done = ci.arg(2);
        w.quiet = ci.arg(3).toBool();
        it->second->writes.push_back(std::move(w));
        st->writeNext(id);
        return Value(true);
    }, 4);
    // Bun.redis. respRead(socketId, queue): the replies read settle the commands of 'queue'. respHold(socketId, on):
    // while on, the bytes read go to onData as they are. respWrite(socketId, list, done): a turn's commands,
    // [name, args, ...]; done(error) only when the write failed.
    def(ctx, n, "respRead", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end())
            it->second->respQueue = ci.arg(1);
        return Value::undefined();
    }, 2);
    def(ctx, n, "respHold", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end())
            it->second->respHeld = ci.arg(1).toBool();
        return Value::undefined();
    }, 2);
    def(ctx, n, "respWrite", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        Write w;
        respEncodeTo(w.bytes, ci.arg(1));
        w.done = ci.arg(2);
        w.quiet = true;
        it->second->writes.push_back(std::move(w));
        st->writeNext(id);
        return Value(true);
    }, 3);
    def(ctx, n, "shutdown", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        Write w;
        w.shutdown = true;
        w.done = ci.arg(1);
        it->second->writes.push_back(std::move(w));
        st->writeNext(id);
        return Value(true);
    }, 2);
    def(ctx, n, "close", [st](CallInfo& ci) -> Value {
        st->closeSocket(ci.arg(0).toDouble());
        return Value::undefined();
    }, 1);
    def(ctx, n, "closeServer", [st](CallInfo& ci) -> Value {
        const auto it = st->servers.find(ci.arg(0).toDouble());
        if (it == st->servers.end())
            return Value::undefined();
        st->letGo(it->second->refHeld);
        it->second->onConnection = Value();
        // The listener goes at the end of this round: an accept being handled may still refer to it.
        std::shared_ptr<Server> keep(it->second.release());
        st->servers.erase(it);
        keep->listener->close();
        st->rt.loop().post([keep] {});
        return Value::undefined();
    }, 1);
    def(ctx, n, "ref", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const bool on = ci.arg(1).toBool();
        if (ci.arg(2).toBool()) {
            const auto it = st->servers.find(id);
            if (it != st->servers.end())
                on ? st->hold(it->second->refHeld) : st->letGo(it->second->refHeld);
        } else {
            const auto it = st->sockets.find(id);
            if (it != st->sockets.end())
                on ? st->hold(it->second->refHeld) : st->letGo(it->second->refHeld);
        }
        return Value::undefined();
    }, 3);
    def(ctx, n, "addresses", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        script::Context& c = st->rt.context();
        if (it == st->sockets.end() || !it->second->conn)
            return Value::undefined();
        const int fd = it->second->conn->nativeHandle();
        sockaddr_storage local{}, remote{};
        socklen_t ll = sizeof local, rl = sizeof remote;
        ::getsockname(fd, reinterpret_cast<sockaddr*>(&local), &ll);
        const bool peer = ::getpeername(fd, reinterpret_cast<sockaddr*>(&remote), &rl) == 0;
        std::string lh, rh, lf, rf;
        int lp = 0, rp = 0;
        addressOf(local, lh, lp, lf);
        if (peer)
            addressOf(remote, rh, rp, rf);
        return c.array({c.str(lh), Value(lp), peer ? c.str(rh) : Value::undefined(), peer ? Value(rp) : Value::undefined(), c.str(lf)});
    }, 1);
    def(ctx, n, "startTls", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it == st->sockets.end() || !it->second->conn)
            return st->rt.context().str("the socket is not connected");
        Sock& s = *it->second;
        // A plain read waiting for bytes is withdrawn: the TLS stream reads from now on (readMore starts it again).
        if (s.readPending) {
            if (!s.conn->cancelRead())
                return st->rt.context().str("the socket is busy: its read cannot be withdrawn");
            s.readPending = false;
        }
        if (s.writing)
            return st->rt.context().str("the socket is busy writing: TLS starts once the writes are done");
        const bool insecure = ci.arg(2).toBool();
        try {
            http::internal::TlsContext& context = insecure ? st->insecure : st->secure;
            if (!context)
                context = http::internal::makeClientTlsContext(!insecure, std::string());
            std::string name = ci.arg(1).isString() ? ci.arg(1).toString() : std::string();
            if (name.empty())
                name = "localhost";
            s.tls = std::make_shared<http::internal::TlsStream>(s.conn, context, name);
            s.verifies = !insecure;
        } catch (const std::exception& e) {
            return st->rt.context().str(e.what());
        }
        return Value(true);
    }, 3);
    def(ctx, n, "setNoDelay", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end() && it->second->conn) {
            int on = ci.arg(1).toBool() ? 1 : 0;
            ::setsockopt(it->second->conn->nativeHandle(), IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&on), sizeof on);
        }
        return Value::undefined();
    }, 2);
    def(ctx, n, "setKeepAlive", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end() && it->second->conn) {
            const int fd = it->second->conn->nativeHandle();
            int on = ci.arg(1).toBool() ? 1 : 0;
            ::setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, reinterpret_cast<const char*>(&on), sizeof on);
            if (on && ci.arg(2).isNumber() && ci.arg(2).toInt() > 0) {
                int idle = ci.arg(2).toInt();
#if defined(__APPLE__)  // the name of the option on macOS
                ::setsockopt(fd, IPPROTO_TCP, TCP_KEEPALIVE, reinterpret_cast<const char*>(&idle), sizeof idle);
#else
                ::setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, reinterpret_cast<const char*>(&idle), sizeof idle);
#endif
            }
        }
        return Value::undefined();
    }, 3);
}

}  // namespace pechka
