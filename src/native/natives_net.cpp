// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// node:net's sockets and servers on libnet (match-bun.md T5-10): TcpConnect for connects (a name resolved on the
// pool), TcpListener for servers, TcpConnection for the bytes. Every callback runs on the loop thread. A socket or
// server holds the loop open until it closes or is unref'd.
//   connect(host, port, timeoutMs, done(error, message)) -> socketId     error 0 on success
//   listen(host, port, onConnection(socketId), tls?) -> [serverId, port], or [-errno] when it cannot listen; with tls
//     (settings: tls_options.hpp) each connection is a TLS server's (tls.createServer), or [-1, message]
//   read(socketId, onData)    onData(Uint8Array) for bytes, onData(null) at the end, onData(-errno) on an error
//   httpHeads(socketId, onHead(method, target, flags, headers, contentLength, rest, bytes), maxBytes, prototype): node:http's server. A read
//     that starts with a whole head of a request goes to onHead (rest: the bytes behind it, an array with this prototype, or null) unless that does not give true;
//     undefined for onHead ends it. parseHead(bytes, maxBytes): the same from a byte array
//   pause(socketId), resume(socketId)
//   write(socketId, data, done(error)), shutdown(socketId, done(error)) after the writes before it
//   writeParts(socketId, head, body, tail, done(error)): one write of latin1 text, text or bytes or null, and ASCII text;
//     gives its error (0: none) when it is done at once, else true
//   close(socketId), closeServer(serverId), ref(id, on, isServer)
//   addresses(socketId) -> [localAddress, localPort, remoteAddress, remotePort, family]
//   setNoDelay(socketId, on), setKeepAlive(socketId, on, delaySeconds)
//   startTls(socketId, serverName, settings, asServer, onSession(bytes), session) -> true, or an error message: from now on the socket's bytes go
//   through libhttp's TLS (the certificate is checked, its name is not: the JavaScript does that); for tls.connect, also
//   over a socket that spoke plain TCP first (STARTTLS)
//   tlsInfo(socketId) -> what the handshake settled, or null; tlsCheck(settings, asServer) -> '' or OpenSSL's error
//   tlsNames(socketId, hook(name)): the handshake waits after the client's hello until tlsUse(socketId, settings | null)
//   readPfx(bytes, passphrase) -> [cert, key, ca] in PEM, or null
//   A failed TLS connection gives onData a string: "CODE\nmessage".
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

#include <algorithm>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <map>
#include <memory>
#include <string>

#include "http/http_parser.hpp"
#include "http/internal/tls_stream.hpp"
#if !defined(HTTP_TLS_SCHANNEL)
#include <openssl/err.h>
#include <openssl/pem.h>
#include <openssl/pkcs12.h>
#endif
#include "net/connect.hpp"
#include "pechka/native/tls_options.hpp"
#include "pechka/rt/runtime.hpp"
#include "pechka/rt/slot_table.hpp"
#include "resp.hpp"
#include "text_codec.hpp"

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

/// Appends a string of characters up to U+00FF as latin1.
void appendLatin1(std::string& out, const Value& text)
{
    if (const std::string_view bytes = text.latin1(); bytes.data()) {
        out += bytes;
        return;
    }
    const std::u16string_view units = text.units();
    const std::size_t at = out.size();
    out.resize(at + units.size());
    for (std::size_t i = 0; i < units.size(); ++i)
        out[at + i] = char(units[i]);
}

/// Appends a string as UTF-8.
void appendUtf8(std::string& out, const Value& text)
{
    if (const std::string_view bytes = text.latin1(); bytes.data() || text.stringLength() > 4096) {
        out += wellFormedUtf8(text);
        return;
    }
    const std::u16string_view units = text.units();
    char16_t all = 0;
    for (const char16_t unit : units)
        all |= unit;
    if (all < 0x80)
        appendLatin1(out, text);
    else
        out += wellFormedUtf8(text);
}

/// The head of an HTTP request.
struct Head
{
    std::size_t size = 0;  ///< its bytes; 0: not all of it is there
    int error = 0;         ///< the status that answers a head that is wrong, and why it is
    std::string why;
    std::string_view method;
    int flags = 0;         ///< 1 HTTP/1.1, 2 keep-alive, 4 Transfer-Encoding, 8 Upgrade, 16 Expect
    double length = 0;     ///< Content-Length
};

struct Write
{
    std::string bytes;
    std::size_t offset = 0;
    Value done;
    bool shutdown = false;  ///< not bytes: the end of the writing side
    bool quiet = false;     ///< 'done' is called only when the write failed
    int* result = nullptr;  ///< during the call that makes the write: where its error goes, in place of 'done'
};

struct Sock
{
    std::shared_ptr<net::TcpConnection> conn;
    std::shared_ptr<http::internal::TlsStream> tls;  ///< after startTls: the bytes go through it
    bool shutdownSent = false;  ///< this side ended its writing (TLS: close_notify, and the connection goes)
    std::unique_ptr<net::TcpConnect> connecting;
    Value onData;
    Value onHead;           ///< node:http: takes the head of a request (httpHeads)
    Value bufferProto;      ///< its prototype for the bytes behind the head
    std::size_t maxHead = 0;
    Value respQueue;        ///< Bun.redis: the replies in a read settle its commands here (resp.hpp)
    bool respHeld = false;  ///< the JavaScript holds bytes of a reply not complete: it reads what comes
    bool framed = false;    ///< Bun.sql: onData(buffer, size) reads whole messages, in place, and gives the bytes it used
    std::string rest;       ///< the start of a message that is not complete
    std::string staged;     ///< Bun.redis: RESP bytes staged before the end-of-turn flush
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

/// Why a TLS connection ended, as "CODE\nmessage" in the form of Bun's errors; empty: not by TLS.
std::string tlsFailure(const http::internal::TlsStream& tls)
{
    unsigned long number = 0;
    std::string reason = tls.failure(&number);
    if (reason.empty())
        return {};
    if (reason == "certificate verify failed") {
        const http::TlsDetails details = tls.details();
        if (!details.verifyCode.empty())
            return details.verifyCode + "\n" + details.verifyReason;
    }
    for (char& c : reason)
        c = c == ' ' || c == '-' ? '_' : c >= 'a' && c <= 'z' ? char(c - 32) : c;
    if (reason.compare(0, 13, "TLSV13_ALERT_") == 0)
        reason.replace(0, 13, "TLSV1_ALERT_");
    char head[32];
    std::snprintf(head, sizeof head, "error:%08lx", 0x10000000ul | (number & 0xfff));
    return "ERR_SSL_" + reason + "\n" + head + ":SSL routines:OPENSSL_internal:" + reason;
}

struct NetState
{
    Runtime& rt;
    std::map<std::string, http::internal::TlsContext> contexts;  ///< by their settings (contextFor)
    SlotTable<std::shared_ptr<Sock>> sockets;  ///< (their ids are not those of `servers`: 2^24 and more)
    std::map<double, std::unique_ptr<Server>> servers;
    double next = 1;
    Value frames;  ///< (giveFrames)
    std::string out;  ///< the bytes of writeParts; kept for its room
    http::HttpParser parser;  ///< of readHead
    http::HttpRequest request;
    std::string lines;
    std::string lastMethod, lastTarget;  ///< of the head before, with their strings: most heads have them again
    Value lastMethodValue, lastTargetValue;
    explicit NetState(Runtime& r) : rt(r) {}

    /// Reads the head at the start of `bytes`. Its target is in `request`; its headers are in `lines`: name, value, name,
    /// ... with a line feed between, which no header holds. JavaScript takes them apart when the program asks for them.
    Head readHead(std::string_view bytes, std::size_t maxBytes)
    {
        Head head;
        const std::size_t end = bytes.find("\r\n\r\n");
        if (end != std::string_view::npos)
            bytes = bytes.substr(0, end + 4);
        parser.reset();
        parser.setMaxHeaderBytes(maxBytes);
        parser.setMaxBodyBytes(SIZE_MAX);
        std::size_t consumed = 0;
        if (parser.parse(bytes, consumed, request, head.why) == http::ParseStatus::Error) {
            head.error = parser.errorStatus();
            return head;
        }
        if (parser.inHead())
            return head;
        for (const char ch : request.rawTarget)
            if (static_cast<unsigned char>(ch) >= 0x80) {
                head.error = 400;
                head.why = "invalid request target";
                return head;
            }
        lines.clear();
        head.flags = (request.versionMinor ? 1 : 0) | (request.keepAlive ? 2 : 0);
        for (const auto& [name, value] : request.headers.items()) {
            if (!lines.empty())
                lines += '\n';
            const std::size_t at = lines.size();
            lines += name;
            for (std::size_t i = at; i < lines.size(); ++i)
                lines[i] = lines[i] >= 'A' && lines[i] <= 'Z' ? char(lines[i] + 32) : lines[i];
            const std::string_view lower = std::string_view(lines).substr(at);
            if (lower == "content-length")
                head.length = std::strtod(std::string(value).c_str(), nullptr);
            else if (lower == "transfer-encoding")
                head.flags |= 4;
            else if (lower == "upgrade")
                head.flags |= 8;
            else if (lower == "expect")
                head.flags |= 16;
            lines += '\n';
            lines += value;
        }
        head.size = bytes.size();
        head.method = bytes.substr(0, bytes.find(' '));
        return head;
    }
    const Value& methodText(const Head& head)
    {
        if (!lastMethodValue.isString() || lastMethod != head.method) {
            lastMethod = head.method;
            lastMethodValue = rt.context().str(lastMethod);
        }
        return lastMethodValue;
    }
    const Value& targetText()
    {
        if (!lastTargetValue.isString() || lastTarget != request.rawTarget) {
            lastTarget = request.rawTarget;
            lastTargetValue = rt.context().str(lastTarget);
        }
        return lastTargetValue;
    }
    /// Text as latin1, as Node reads it. (Short ASCII is made as data: see Serve::call.)
    Value linesText()
    {
        const bool ascii = std::none_of(lines.begin(), lines.end(), [](char ch) { return static_cast<unsigned char>(ch) >= 0x80; });
        return ascii && lines.size() <= 64 ? rt.context().text(lines)
             : rt.context().strFill8(lines.size(), [this](std::uint8_t* to) { std::memcpy(to, lines.data(), lines.size()); });
    }
    /// Gives a head that came in one piece to the socket's onHead, with no byte array between. False: it is not such a
    /// head, or JavaScript does not take one now (it answers a request, or it holds bytes): the bytes go to onData.
    bool giveHead(Sock& sock, std::string_view bytes)
    {
        if (bytes.empty() || bytes[0] < 'A' || bytes[0] > 'Z')
            return false;
        const Head head = readHead(bytes, sock.maxHead);
        if (head.size == 0)
            return false;
        Value rest = Value::null();
        if (head.size < bytes.size()) {
            rest = rt.context().newUint8ArrayUncleared(bytes.size() - head.size, sock.bufferProto);
            std::memcpy(rest.bytes().data, bytes.data() + head.size, bytes.size() - head.size);
        }
        const Value args[] = {methodText(head), targetText(), Value(head.flags), linesText(), Value(head.length), rest, Value(double(bytes.size()))};
        return rt.callback(sock.onHead, args, std::size(args)).toBool();
    }

    /// The bytes of a framed socket to its onData, behind those of a message that was not complete, in a buffer that every read
    /// of every such socket uses: no array is made for a read. False: the socket is closed.
    bool giveFrames(Sock& sock, std::string_view bytes)
    {
        const std::size_t before = sock.rest.size(), size = before + bytes.size();
        if (!frames.isObject() || frames.bytes().size < size)
            frames = rt.context().newUint8ArrayUncleared(std::max<std::size_t>(size + size / 4, 65536), sock.bufferProto);
        std::uint8_t* const to = frames.bytes().data;
        if (before)
            std::memcpy(to, sock.rest.data(), before);
        std::memcpy(to + before, bytes.data(), bytes.size());
        const Value buffer = frames, onData = sock.onData;
        // (The callback uses the buffer up to its end, before anything else reads: a program's code runs after it.)
        const Value args[] = {buffer, Value(double(size))};
        Value used;
        try {
            used = onData.call(args, 2);
        } catch (const script::Exception& e) {
            if (!rt.stoppedByInterrupt())
                rt.hooks.get("onUncaught").call({e.value()});
        }
        const std::size_t done = used.isNumber() ? std::min(std::size_t(used.toDouble()), size) : size;
        sock.rest.assign(reinterpret_cast<const char*>(to) + done, size - done);
        if (sock.rest.empty() && sock.rest.capacity() > 65536)
            sock.rest = std::string();
        if (size > (std::size_t(1) << 20))
            frames = Value();
        rt.afterCallback();
        return sock.onData.isFunction();
    }

    /// The context of these settings, made once. Throws std::runtime_error.
    http::internal::TlsContext contextFor(const Value& settings, bool server)
    {
        const http::TlsSettings s = tlsSettingsOf(settings);
        std::string key = server ? "s" : "c";
        for (const std::string* part : {&s.certificate, &s.privateKey, &s.passphrase, &s.ca, &s.extraCa, &s.ciphers, &s.groups})
            key += std::to_string(part->size()) + ":" + *part;
        for (const int part : {s.minVersion, s.maxVersion, int(s.verify)})
            key += std::to_string(part) + ",";
        for (const std::string& name : s.protocols)
            key += std::to_string(name.size()) + ":" + name;
        const auto it = contexts.find(key);
        if (it != contexts.end())
            return it->second;
        auto made = server ? http::internal::makeServerTlsContext(s) : http::internal::makeClientTlsContext(s);
        if (contexts.size() >= 64)  // the connections keep theirs
            contexts.clear();
        contexts.emplace(std::move(key), made);
        return made;
    }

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
        s->onHead = Value();
        s->bufferProto = Value();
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
                const std::string why = sock->tls ? tlsFailure(*sock->tls) : std::string();
                if (!why.empty()) {
                    rt.callback(sock->onData, {ctx.str(why)});
                    return;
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
                // (A stretch at a time, each with its jobs: the jobs of 50,000 replies at once are 10 MB.)
                bool more = false;
                for (std::size_t from = 0;; from = used) {
                    used = respSettle(ctx, reinterpret_cast<const std::uint8_t*>(r.data), r.bytes, from, sock->respQueue, more, 1024);
                    if (used == from || used == r.bytes || more)
                        break;
                    rt.afterCallback();
                    if (rt.exiting() || !sock->respQueue.isArray())  // (the program closed it)
                        return;
                }
                if (used == r.bytes && !more) {
                    rt.afterCallback();
                    readMore(id);
                    return;
                }
            }
            if (sock->maxHead > 0 && giveHead(*sock, std::string_view(reinterpret_cast<const char*>(r.data), r.bytes))) {
                readMore(id);
                return;
            }
            if (sock->framed) {
                if (giveFrames(*sock, std::string_view(reinterpret_cast<const char*>(r.data), r.bytes)))
                    readMore(id);
                return;
            }
            Value chunk = ctx.newUint8ArrayUncleared(r.bytes - used);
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
            int* const result = w.result;
            s.writes.pop_front();
            if (result)
                *result = err;
            else
                rt.callback(done, {Value(err)});
            // The close dropped a read that waited: nothing more comes, and the JavaScript learns it.
            const auto still = sockets.find(id);
            if (still != sockets.end() && still->second->tls && still->second->readPending) {
                still->second->reading = still->second->readPending = false;
                rt.loop().tryPost([this, id] {
                    const auto at = sockets.find(id);
                    if (at != sockets.end())
                        rt.callback(at->second->onData, {Value::null()});
                });
            }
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
            int* const result = sock->writes.front().result;
            sock->writes.pop_front();
            const int err = r.ok ? 0 : (r.errorCode ? r.errorCode : EPIPE);
            // A quiet write (a client's command) calls back only when it failed.
            if (result)
                *result = err;
            else if (!quiet || !r.ok)
                rt.callback(done, {Value(err)});
            writeNext(id);
        };
        const auto* data = reinterpret_cast<const unsigned char*>(w.bytes.data() + w.offset);
        const std::size_t remaining = w.bytes.size() - w.offset;
#if defined(_WIN32)
        // As epoll's loop and libuv's try-write: what the socket takes now completes now, not at an IOCP completion
        // after the reads that came in meanwhile. (A limit on the depth: each completion starts the next write.)
        static thread_local int depth = 0;
        if (!s.tls && depth < 16) {
            const std::size_t sent = s.conn->tryWrite(data, remaining, nullptr, 0);
            if (sent == remaining) {
                ++depth;
                onWritten(net::IoResult{sent, true, 0});
                --depth;
                return;
            }
            if (sent) {
                w.offset += sent;
                data = reinterpret_cast<const unsigned char*>(w.bytes.data() + w.offset);
            }
        }
#endif
        const std::size_t left = w.bytes.size() - w.offset;
        if (s.tls)
            s.tls->asyncWrite(data, left, std::move(onWritten));
        else
            s.conn->asyncWrite(data, left, std::move(onWritten));
    }

    /// How many of the bytes the socket takes now; 0 while others wait, and with TLS.
    std::size_t sendNow(Sock& s, std::string_view bytes, std::string_view more = {})
    {
        if (!s.conn || s.tls || s.writing || !s.writes.empty())
            return 0;
        return s.conn->tryWrite(reinterpret_cast<const unsigned char*>(bytes.data()), bytes.size(),
                                reinterpret_cast<const unsigned char*>(more.data()), more.size());
    }
    /// Writes `out`: what the socket takes now, with no copy, and the rest when it can. `done(error)` only when that failed.
    void writeOut(double id, Sock& s, const Value& done)
    {
        writeBuf(id, s, out, done);
        trimOut();
    }
    void writeBuf(double id, Sock& s, std::string& buf, const Value& done)
    {
        const std::size_t sent = sendNow(s, buf);
        if (sent < buf.size()) {
            Write w;
            if (buf.capacity() >= 65536) {
                w.bytes = std::move(buf);
                w.offset = sent;
                buf.clear();
            } else {
                w.bytes.assign(buf, sent);
            }
            w.done = rt.kept(done);
            w.quiet = true;
            s.writes.push_back(std::move(w));
        }
        writeNext(id);
    }
    /// One large write does not keep its memory in `out`.
    void trimOut()
    {
        if (out.capacity() > 262144)
            out = std::string();
    }

    /// Queues a write. What completes at once gives its error (0: none) as the result, not by 'done': a callback would
    /// run the jobs in the middle of the program's code. Otherwise true, and 'done' comes later.
    Value write(double id, Write w)
    {
        const std::shared_ptr<Sock> sock = sockets.find(id)->second;
        int result = -1;
        w.result = &result;
        sock->writes.push_back(std::move(w));
        writeNext(id);
        if (result >= 0)
            return Value(result);
        if (!sock->writes.empty())
            sock->writes.back().result = nullptr;
        return Value(true);
    }

    double adopt(int fd)
    {
        auto s = std::make_shared<Sock>();
        s->conn = std::make_shared<net::TcpConnection>(rt.loop(), fd);
        const double id = sockets.add(s);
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
        st->lastMethodValue = st->lastTargetValue = st->frames = Value();
        st->sockets.each([](std::shared_ptr<Sock>& s) {
            if (s->connecting)
                s->connecting->cancel();
            if (s->conn)
                s->conn->close();
            s->tls.reset();
            s->onData = Value();
            s->writes.clear();
        });
        st->sockets.clear();
        for (auto& [id, s] : st->servers)
            s->onConnection = Value();
        st->servers.clear();
    });

    def(ctx, n, "connect", [st](CallInfo& ci) -> Value {
        const std::string host = ci.arg(0).toString();
        const std::uint16_t port = std::uint16_t(ci.arg(1).toInt());
        const std::chrono::milliseconds timeout(ci.arg(2).isNumber() ? std::int64_t(ci.arg(2).toDouble()) : 0);
        const Value done = st->rt.kept(ci.arg(3));
        auto s = std::make_shared<Sock>();
        s->connecting = std::make_unique<net::TcpConnect>(st->rt.loop());
        const double id = st->sockets.add(s);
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
                server->tls = st->contextFor(tls, true);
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
        server->onConnection = st->rt.kept(ci.arg(2));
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
                Sock& sock = *st->sockets.find(socketId)->second;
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
        it->second->onData = st->rt.kept(ci.arg(1));
        it->second->reading = true;
        st->readMore(id);
        return Value(true);
    }, 2);
    def(ctx, n, "httpHeads", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end()) {
            it->second->onHead = st->rt.kept(ci.arg(1));
            it->second->bufferProto = ci.arg(3);
            it->second->maxHead = ci.arg(1).isFunction() ? std::size_t(ci.arg(2).toDouble()) : 0;
        }
        return Value::undefined();
    }, 4);
    // The head of a request: null when it is not all there, [status, message] for an error, or [bytes of the head, method,
    // target, flags (Head::flags), headers (NetState::readHead), Content-Length].
    def(ctx, n, "parseHead", [st](CallInfo& ci) -> Value {
        script::Context& c = st->rt.context();
        const Value::Bytes b = ci.arg(0).bytes();
        const Head head = st->readHead(std::string_view(reinterpret_cast<const char*>(b.data), b.size), std::size_t(ci.arg(1).toDouble()));
        if (head.error)
            return c.array({Value(head.error), c.str(head.why)});
        if (head.size == 0)
            return Value::null();
        return c.array({Value(double(head.size)), st->methodText(head), st->targetText(), Value(head.flags), st->linesText(), Value(head.length)});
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
        std::string_view bytes;
        if (!data.isString()) {
            const Value::Bytes b = data.bytes();
            bytes = std::string_view(reinterpret_cast<const char*>(b.data), b.size);
        } else if (bytes = data.latin1(); !bytes.data() || !isAscii(bytes)) {
            w.bytes = wellFormedUtf8(data);
            bytes = w.bytes;
        }
        // Most often nothing waits and the socket takes it all, from where it is.
        const std::size_t sent = bytes.empty() ? 0 : st->sendNow(*it->second, bytes);
        if (sent && sent == bytes.size())
            return ci.arg(3).toBool() ? Value(true) : Value(0);
        if (bytes.data() != w.bytes.data())
            w.bytes.assign(bytes.substr(sent));
        else
            w.bytes.erase(0, sent);
        w.done = st->rt.kept(ci.arg(2));
        w.quiet = ci.arg(3).toBool();
        if (!w.quiet)
            return st->write(id, std::move(w));
        it->second->writes.push_back(std::move(w));
        st->writeNext(id);
        return Value(true);
    }, 4);
    def(ctx, n, "writeParts", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(EPIPE);
        std::string& out = st->out;
        out.clear();
        appendLatin1(out, ci.arg(1));
        const Value body = ci.arg(2), tail = ci.arg(3);
        std::string_view apart;  // a large body, from where it is
        if (body.isString()) {
            appendUtf8(out, body);
        } else if (!body.isNullish()) {
            const Value::Bytes b = body.bytes();
            const std::string_view bytes(reinterpret_cast<const char*>(b.data), b.size);
            if (b.size >= 4096 && tail.stringLength() == 0)
                apart = bytes;
            else
                out.append(bytes);
        }
        appendLatin1(out, tail);
        // Most often nothing waits and the socket takes it all.
        const std::size_t size = out.size(), sent = st->sendNow(*it->second, out, apart);
        if (sent == size + apart.size()) {
            st->trimOut();
            return Value(0);
        }
        Write w;
        if (sent < size)
            w.bytes.assign(out, sent);
        w.bytes.append(apart.substr(sent > size ? sent - size : 0));
        st->trimOut();
        w.done = st->rt.kept(ci.arg(4));
        return st->write(id, std::move(w));
    }, 5);
    // Bun.redis. respRead(socketId, queue): the replies read settle the commands of 'queue'. respHold(socketId, on):
    // while on, the bytes read go to onData as they are. respWrite(socketId, list, done): a turn's commands,
    // [name, args, ...]; done(error) only when the write failed.
    def(ctx, n, "respRead", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end())
            it->second->respQueue = ci.arg(1);
        return Value::undefined();
    }, 2);
    // Bun.sql. frames(socketId, prototype): from now on onData(buffer, size) gives the number of bytes it used, and the rest
    // comes again with the next ones; the buffer is good during the call. pgWrite(socketId, list, done): a turn's queries, as
    // respWrite; it gives the number of bytes.
    def(ctx, n, "frames", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end()) {
            it->second->framed = true;
            it->second->bufferProto = ci.arg(1);
        }
        return Value::undefined();
    }, 2);
    def(ctx, n, "pgWrite", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(0);
        st->out.clear();
        pgEncodeTo(st->out, ci.arg(1));
        const std::size_t size = st->out.size();
        st->writeOut(id, *it->second, ci.arg(2));
        return Value(double(size));
    }, 3);
    def(ctx, n, "respHold", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it != st->sockets.end())
            it->second->respHeld = ci.arg(1).toBool();
        return Value::undefined();
    }, 2);
    def(ctx, n, "respStage", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        respEncodeTo(it->second->staged, ci.arg(1));
        return Value(true);
    }, 2);
    def(ctx, n, "respWrite", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        Sock& s = *it->second;
        if (!s.staged.empty()) {
            respEncodeTo(s.staged, ci.arg(1));
            st->writeBuf(id, s, s.staged, ci.arg(2));
            s.staged.clear();
            if (s.staged.capacity() > 262144)
                s.staged = std::string();
            return Value(true);
        }
        st->out.clear();
        respEncodeTo(st->out, ci.arg(1));
        st->writeOut(id, s, ci.arg(2));
        return Value(true);
    }, 3);
    def(ctx, n, "shutdown", [st](CallInfo& ci) -> Value {
        const double id = ci.arg(0).toDouble();
        const auto it = st->sockets.find(id);
        if (it == st->sockets.end())
            return Value(false);
        Write w;
        w.shutdown = true;
        w.done = st->rt.kept(ci.arg(1));
        return st->write(id, std::move(w));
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
        const bool asServer = ci.arg(3).toBool();
        try {
            std::string name = ci.arg(1).isString() ? ci.arg(1).toString() : std::string();
            if (asServer)
                name.clear();
            else if (name.empty())
                name = "localhost";
            s.tls = std::make_shared<http::internal::TlsStream>(s.conn, st->contextFor(ci.arg(2), asServer), name, false);
            if (ci.arg(4).isFunction())
                s.tls->onSession([st, hook = ci.arg(4)](const std::string& session) {
                    Value bytes = st->rt.context().newUint8ArrayUncleared(session.size());
                    std::memcpy(bytes.bytes().data, session.data(), session.size());
                    st->rt.callback(hook, {bytes});
                });
            if (ci.arg(5).isObject()) {
                const Value::Bytes b = ci.arg(5).bytes();
                s.tls->resume(std::string(reinterpret_cast<const char*>(b.data), b.size));
            }
        } catch (const std::exception& e) {
            return st->rt.context().str(e.what());
        }
        return Value(true);
    }, 6);
    def(ctx, n, "tlsCheck", [st](CallInfo& ci) -> Value {
        try {
            st->contextFor(ci.arg(0), ci.arg(1).toBool());
        } catch (const std::exception& e) {
            return st->rt.context().str(e.what());
        }
        return st->rt.context().str("");
    }, 2);
    def(ctx, n, "tlsInfo", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it == st->sockets.end() || !it->second->tls)
            return Value::null();
        script::Context& c = st->rt.context();
        const http::TlsDetails d = it->second->tls->details();
        const auto bytes = [&c](const std::string& text) {
            Value out = c.newUint8ArrayUncleared(text.size());
            if (!text.empty())
                std::memcpy(out.bytes().data, text.data(), text.size());
            return out;
        };
        std::vector<Value> peer;
        for (const std::string& der : d.peer)
            peer.push_back(bytes(der));
        Value o = c.object();
        o.set("version", c.str(d.version));
        o.set("cipher", c.str(d.cipher));
        o.set("standardName", c.str(d.cipherStandardName));
        o.set("protocol", c.str(d.protocol));
        o.set("serverName", c.str(d.serverName));
        o.set("verifyCode", c.str(d.verifyCode));
        o.set("verifyReason", c.str(d.verifyReason));
        o.set("nameChecked", Value(d.nameChecked));
        o.set("peer", c.array(peer));
        o.set("own", d.own.empty() ? Value::null() : bytes(d.own));
        o.set("keyType", c.str(d.keyType));
        o.set("keyName", c.str(d.keyName));
        o.set("keyBits", Value(d.keyBits));
        o.set("resumed", Value(d.resumed));
        return o;
    }, 1);
    def(ctx, n, "tlsNames", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it == st->sockets.end() || !it->second->tls)
            return Value(false);
        it->second->tls->onServerName([st, hook = ci.arg(1)](const std::string& name) {
            st->rt.callback(hook, {st->rt.context().str(name)});
        });
        return Value(true);
    }, 2);
    def(ctx, n, "tlsUse", [st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it == st->sockets.end() || !it->second->tls)
            return st->rt.context().str("");
        try {
            const std::shared_ptr<http::internal::TlsStream> tls = it->second->tls;
            tls->useCertificate(ci.arg(1).isObject() ? st->contextFor(ci.arg(1), true) : http::internal::TlsContext{});
        } catch (const std::exception& e) {
            return st->rt.context().str(e.what());
        }
        return st->rt.context().str("");
    }, 2);
    def(ctx, n, "readPfx", [st](CallInfo& ci) -> Value {
#if defined(HTTP_TLS_SCHANNEL)
        (void)ci;
        return Value::null();
#else
        const Value::Bytes b = ci.arg(0).bytes();
        const auto* at = reinterpret_cast<const unsigned char*>(b.data);
        std::unique_ptr<PKCS12, decltype(&PKCS12_free)> pfx(d2i_PKCS12(nullptr, &at, long(b.size)), PKCS12_free);
        EVP_PKEY* key = nullptr;
        X509* leaf = nullptr;
        STACK_OF(X509)* others = nullptr;
        const std::string pass = ci.arg(1).isString() ? ci.arg(1).toString() : std::string();
        const bool ok = pfx && PKCS12_parse(pfx.get(), pass.c_str(), &key, &leaf, &others) == 1;
        ERR_clear_error();
        const auto text = [](auto&& write) {
            std::unique_ptr<BIO, decltype(&BIO_free)> out(BIO_new(BIO_s_mem()), BIO_free);
            write(out.get());
            char* data = nullptr;
            const long size = BIO_get_mem_data(out.get(), &data);
            return std::string(data, std::size_t(size));
        };
        Value result = Value::null();
        if (ok) {
            script::Context& c = st->rt.context();
            result = c.array({c.str(text([&](BIO* out) { if (leaf) PEM_write_bio_X509(out, leaf); })),
                              c.str(text([&](BIO* out) { if (key) PEM_write_bio_PKCS8PrivateKey(out, key, nullptr, nullptr, 0, nullptr, nullptr); })),
                              c.str(text([&](BIO* out) {
                                  for (int i = 0; others && i < sk_X509_num(others); ++i)
                                      PEM_write_bio_X509(out, sk_X509_value(others, i));
                              }))});
        }
        EVP_PKEY_free(key);
        X509_free(leaf);
        sk_X509_pop_free(others, X509_free);
        return result;
#endif
    }, 2);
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
