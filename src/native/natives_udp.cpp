// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// UDP for node:dgram and Bun.udpSocket, on libnet's UdpSocket. A socket is a number:
//   open(family, reuseAddr, ipv6Only, onMessage(bytes, address, port, family)) -> id | -errno
//   bind(id, address, port), connect(id, address, port), disconnect(id) -> 0 | -errno
//   send(id, bytes, address | null, port) -> 0 | -errno
//   option(id, name, value) -> 0 | -errno: broadcast, ttl, multicastTtl, multicastLoopback, multicastInterface,
//     addMembership / dropMembership ("group|interface"), recvBufferSize, sendBufferSize
//   size(id, "recv" | "send") -> bytes
//   address(id), remote(id) -> [address, port, family] | null
//   ref(id, on), close(id)
// A socket that receives holds the loop open until it is closed or unref'd.
#include <cerrno>
#include <cstring>
#include <map>
#include <memory>
#include <string>

#include "net/udp.hpp"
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

struct Socket
{
    std::unique_ptr<net::UdpSocket> udp;
    Value onMessage;
    bool reffed = false;
};

struct State
{
    std::map<double, std::shared_ptr<Socket>> sockets;
    double nextId = 1;
};

}  // namespace

void installUdpNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("udp", n);
    auto st = std::make_shared<State>();
    auto find = [st](const Value& id) -> std::shared_ptr<Socket> {
        const auto it = st->sockets.find(id.toDouble());
        return it == st->sockets.end() ? nullptr : it->second;
    };

    def(ctx, n, "open", [&rt, st](CallInfo& ci) -> Value {
        auto s = std::make_shared<Socket>();
        s->udp = std::make_unique<net::UdpSocket>(rt.loop(), ci.arg(0).toInt() == 6 ? 6 : 4, ci.arg(1).toBool(), ci.arg(2).toBool());
        if (s->udp->fd() < 0)
            return Value(-double(errno ? errno : EMFILE));
        s->onMessage = rt.kept(ci.arg(3));
        const double id = st->nextId++;
        st->sockets[id] = s;
        std::weak_ptr<Socket> weak = s;
        s->udp->start([&rt, weak](const unsigned char* data, std::size_t size, const std::string& address, std::uint16_t port, int family) {
            auto sock = weak.lock();
            if (!sock)
                return;
            script::Context& c = rt.context();
            Value bytes = c.newUint8ArrayUncleared(size);
            if (size)
                std::memcpy(bytes.bytes().data, data, size);
            rt.callback(sock->onMessage, {bytes, c.str(address), Value(double(port)), Value(family)});
        });
        s->reffed = true;
        rt.ref();
        return Value(id);
    }, 4);
    def(ctx, n, "bind", [find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        return s ? Value(-double(s->udp->bind(ci.arg(1).toString(), std::uint16_t(ci.arg(2).toInt())))) : Value(-double(EBADF));
    }, 3);
    def(ctx, n, "connect", [find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        return s ? Value(-double(s->udp->connect(ci.arg(1).toString(), std::uint16_t(ci.arg(2).toInt())))) : Value(-double(EBADF));
    }, 3);
    def(ctx, n, "disconnect", [find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        return s ? Value(-double(s->udp->disconnect())) : Value(-double(EBADF));
    }, 1);
    def(ctx, n, "send", [find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        if (!s)
            return Value(-double(EBADF));
        std::string text;
        const void* data;
        std::size_t size;
        if (ci.arg(1).isString()) {
            text = wellFormedUtf8(ci.arg(1));
            data = text.data();
            size = text.size();
        } else {
            const Value::Bytes b = ci.arg(1).bytes();
            data = b.data;
            size = b.size;
        }
        const int rc = ci.arg(2).isNullish() ? s->udp->send(data, size)
                                             : s->udp->sendTo(data, size, ci.arg(2).toString(), std::uint16_t(ci.arg(3).toInt()));
        return Value(-double(rc));
    }, 4);
    def(ctx, n, "option", [find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        if (!s)
            return Value(-double(EBADF));
        const std::string name = ci.arg(1).toString();
        const Value v = ci.arg(2);
        net::UdpSocket& u = *s->udp;
        int rc = EINVAL;
        if (name == "broadcast")
            rc = u.setBroadcast(v.toBool());
        else if (name == "ttl")
            rc = u.setTtl(v.toInt());
        else if (name == "multicastTtl")
            rc = u.setMulticastTtl(v.toInt());
        else if (name == "multicastLoopback")
            rc = u.setMulticastLoopback(v.toBool());
        else if (name == "multicastInterface")
            rc = u.setMulticastInterface(v.toString());
        else if (name == "addMembership" || name == "dropMembership") {
            const std::string text = v.toString();
            const std::size_t bar = text.find('|');
            const std::string group = text.substr(0, bar), iface = bar == std::string::npos ? std::string() : text.substr(bar + 1);
            rc = name == "addMembership" ? u.addMembership(group, iface) : u.dropMembership(group, iface);
        } else if (name == "recvBufferSize")
            rc = u.setReceiveBufferSize(v.toInt());
        else if (name == "sendBufferSize")
            rc = u.setSendBufferSize(v.toInt());
        return Value(-double(rc));
    }, 3);
    def(ctx, n, "size", [find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        if (!s)
            return Value(0);
        return Value(double(ci.arg(1).toString() == "send" ? s->udp->sendBufferSize() : s->udp->receiveBufferSize()));
    }, 2);
    auto addressOf = [&ctx, find](const Value& id, bool remote) -> Value {
        auto s = find(id);
        std::string address;
        std::uint16_t port = 0;
        if (!s || !(remote ? s->udp->remoteAddress(address, port) : s->udp->localAddress(address, port)))
            return Value::null();
        return ctx.array({ctx.str(address), Value(double(port)), Value(address.find(':') != std::string::npos ? 6 : 4)});
    };
    def(ctx, n, "address", [addressOf](CallInfo& ci) -> Value { return addressOf(ci.arg(0), false); }, 1);
    def(ctx, n, "remote", [addressOf](CallInfo& ci) -> Value { return addressOf(ci.arg(0), true); }, 1);
    def(ctx, n, "ref", [&rt, find](CallInfo& ci) -> Value {
        auto s = find(ci.arg(0));
        const bool on = ci.arg(1).toBool();
        if (s && s->reffed != on) {
            s->reffed = on;
            if (on)
                rt.ref();
            else
                rt.unref();
        }
        return Value::undefined();
    }, 2);
    def(ctx, n, "close", [&rt, st](CallInfo& ci) -> Value {
        const auto it = st->sockets.find(ci.arg(0).toDouble());
        if (it == st->sockets.end())
            return Value::undefined();
        std::shared_ptr<Socket> s = it->second;
        st->sockets.erase(it);
        s->udp->close();
        if (s->reffed)
            rt.unref();
        return Value::undefined();
    }, 1);
}

}  // namespace pechka
