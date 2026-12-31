// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// MessagePort and BroadcastChannel (js/web/message.js): mailboxes that every runtime of the process sees, so that a
// port moves to a worker and a broadcast reaches each thread. A mailbox is a number. Messages are bytes
// (js/internal/serialize.js, or data_message.hpp for plain data); a message of no bytes says that the other port closed.
//   listen(fn): fn(id, bytes | null, false, buffers) gets this runtime's messages; fn(id, value, true): one of plain data
//   pair() -> [a, b]: two ports, each the other's peer, at home here, not started
//   open(name) -> id: a broadcast channel, started
//   start(id): what waits and what comes goes to fn
//   post(id, bytes, length, buffers): to the peer of port id
//   broadcast(id, bytes, length, buffers): to every other channel of id's name
//   postData(id, value), broadcastData(id, value) -> false: not plain data, nothing is sent
//   take(id) -> [bytes, buffers] | [value] | undefined: the next message of a port, at once
//   (buffers: the SharedArrayBuffers that the bytes name, or undefined: wire_message.hpp)
//   detach(id), attach(id): the port leaves this runtime inside a message, and arrives in another
//   ref(id, on): whether the mailbox may hold the loop open
//   close(id)
//   hold(on): the global scope listens for 'message' events (js/web/scope.js): the loop is held open, as in Bun
// A started port holds its loop open while its peer is elsewhere (in a message, or at home in another runtime); a
// channel does until it is closed. A message on its way within one runtime holds the loop until it is given.
#include <algorithm>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include "pechka/rt/runtime.hpp"
#include "data_message.hpp"
#include "wire_message.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

/// One runtime's side. `in`, `posted`, `loop` and `rt` are under the hub's mutex; the rest is its thread's own.
struct Side
{
    Runtime* rt = nullptr;
    net::IoLoop* loop = nullptr;  ///< since the first mailbox (`home`)
    std::vector<std::pair<int, WireMessage>> in;
    bool posted = false;  ///< a task to give out `in` waits on the loop, or runs
    std::vector<std::pair<int, WireMessage>> giving;  ///< what is given out now; a detached port's rest is taken back
    std::size_t given = 0;
    bool flight = false;  ///< holds the loop for a message this runtime sent to itself
    bool scope = false;   ///< holds the loop for the global scope's 'message' listeners
    Value onMessage;
    Value inbox;
};

struct Box
{
    std::shared_ptr<Side> home;        ///< null while the port travels inside a message
    bool started = false;
    bool refd = true;
    bool held = false;                 ///< holds its home's loop open
    int peer = 0;                      ///< a port's other end; 0 when that is closed, and for a channel
    bool channel = false;
    std::string name;                  ///< a channel's
    std::vector<WireMessage> waiting;  ///< messages that came before the start
};

std::mutex g_m;
std::map<int, Box> g_boxes;
int g_next = 1;

void drain(const std::shared_ptr<Side>& s);

/// Under g_m: a task that gives out the messages of `s` goes to its loop.
void postDrain(const std::shared_ptr<Side>& s)
{
    try {
        s->loop->post([s] { drain(s); });
        s->posted = true;
    } catch (...) {
        // That loop is stopping: nobody waits for this.
    }
}

/// Gives out what is there and what comes meanwhile, up to so many messages before the loop's other work, as Bun does.
void drain(const std::shared_ptr<Side>& s)
{
    constexpr std::size_t kTurn = 1024;
    for (std::size_t told = 0;;) {
        {
            std::lock_guard<std::mutex> g(g_m);
            if (!s->rt || s->rt->exiting() || s->in.empty() || told >= kTurn) {
                s->posted = false;
                if (s->rt && !s->in.empty()) {
                    postDrain(s);
                } else if (s->flight && s->rt) {
                    s->flight = false;
                    s->rt->unref();
                }
                return;
            }
            s->giving.swap(s->in);
        }
        told += s->giving.size();
        for (s->given = 0; s->given < s->giving.size(); ++s->given) {
            if (!s->rt || s->rt->exiting())
                break;
            const int id = s->giving[s->given].first;
            if (id == 0)  // taken back by detach, or taken by take
                continue;
            WireMessage message = std::move(s->giving[s->given].second);
            script::Context& ctx = s->rt->context();
            if (isDataMessage(message.view())) {
                const Value args[3] = {Value(id), dataOfMessage(ctx, message.view()), Value(true)};
                s->rt->callback(s->onMessage, args, 3);
                continue;
            }
            // (null: the peer closed)
            const Value args[4] = {Value(id), message.view().empty() ? Value::null() : message.forCallback(ctx, s->inbox), Value(false), message.buffers(ctx)};
            s->rt->callback(s->onMessage, args, 4);
        }
        s->giving.clear();
        s->given = 0;
    }
}

/// Under g_m: have the loop of `to` give out its messages. `local`: the caller is on that loop's thread, so the loop
/// is held until they are given.
void wake(const std::shared_ptr<Side>& to, bool local)
{
    if (local && !to->flight) {
        to->flight = true;
        to->rt->ref();
    }
    if (!to->posted)
        postDrain(to);
}

/// Under g_m: a message for mailbox id. `from` is the sender's side.
void deliver(int id, WireMessage message, Side* from)
{
    const auto it = g_boxes.find(id);
    if (it == g_boxes.end())
        return;
    Box& box = it->second;
    if (!box.started || !box.home || !box.home->loop) {
        box.waiting.push_back(std::move(message));
        return;
    }
    box.home->in.emplace_back(id, std::move(message));
    wake(box.home, box.home.get() == from);
}

/// Under g_m, on the thread of `me`: mailbox id, if at home here, holds the loop or lets it go, as the rule above says.
void settle(Side& me, int id)
{
    const auto it = g_boxes.find(id);
    if (it == g_boxes.end() || it->second.home.get() != &me)
        return;
    Box& box = it->second;
    bool hold = box.started && box.refd;
    if (hold && !box.channel) {
        const auto peer = g_boxes.find(box.peer);
        hold = peer != g_boxes.end() && peer->second.home.get() != &me;
    }
    if (hold == box.held)
        return;
    box.held = hold;
    hold ? me.rt->ref() : me.rt->unref();
}

/// Under g_m, on the home's thread: mailbox id goes; its peer learns of it.
void closeBox(Side& me, int id)
{
    const auto it = g_boxes.find(id);
    if (it == g_boxes.end() || it->second.home.get() != &me)
        return;
    if (it->second.held)
        me.rt->unref();
    const int peer = it->second.peer;
    g_boxes.erase(it);
    const auto other = g_boxes.find(peer);
    if (other == g_boxes.end())
        return;
    other->second.peer = 0;
    deliver(peer, WireMessage(), &me);
    settle(me, peer);
}

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

}  // namespace

void installChannelNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("channel", n);
    auto me = std::make_shared<Side>();
    me->rt = &rt;
    // `me` as the home of a mailbox: its runtime needs its loop from now on. Under g_m.
    const auto home = [me] {
        me->loop = &me->rt->loop();
        return me;
    };
    rt.atShutdown([me] {
        std::lock_guard<std::mutex> g(g_m);
        std::vector<int> mine;
        for (const auto& [id, box] : g_boxes)
            if (box.home == me)
                mine.push_back(id);
        for (const int id : mine)
            closeBox(*me, id);
        me->in.clear();
        me->loop = nullptr;
        me->rt = nullptr;
        me->onMessage = Value();
        me->inbox = Value();
    });

    def(ctx, n, "hold", [me](CallInfo& ci) -> Value {
        const bool on = ci.arg(0).toBool();
        if (on != me->scope && me->rt) {
            me->scope = on;
            on ? me->rt->ref() : me->rt->unref();
        }
        return Value::undefined();
    }, 1);
    def(ctx, n, "listen", [me](CallInfo& ci) -> Value {
        me->onMessage = ci.arg(0);
        return Value::undefined();
    }, 1);
    def(ctx, n, "pair", [&ctx, home](CallInfo&) -> Value {
        std::lock_guard<std::mutex> g(g_m);
        const int a = g_next++, b = g_next++;
        Box& first = g_boxes[a];
        first.home = home();
        first.peer = b;
        Box& second = g_boxes[b];
        second.home = home();
        second.peer = a;
        return ctx.array({Value(a), Value(b)});
    }, 0);
    def(ctx, n, "open", [me, home](CallInfo& ci) -> Value {
        std::string name = ci.arg(0).toString();
        std::lock_guard<std::mutex> g(g_m);
        const int id = g_next++;
        Box& box = g_boxes[id];
        box.home = home();
        box.channel = true;
        box.started = true;
        box.name = std::move(name);
        settle(*me, id);
        return Value(id);
    }, 1);
    def(ctx, n, "start", [me](CallInfo& ci) -> Value {
        const int id = ci.arg(0).toInt();
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end() || it->second.home != me || it->second.started)
            return Value::undefined();
        it->second.started = true;
        std::vector<WireMessage> waiting;
        waiting.swap(it->second.waiting);
        for (WireMessage& message : waiting)
            deliver(id, std::move(message), me.get());
        settle(*me, id);
        return Value::undefined();
    }, 1);
    const auto post = [me](int id, WireMessage message) {
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end() || it->second.peer == 0)
            return false;
        deliver(it->second.peer, std::move(message), me.get());
        return true;
    };
    const auto broadcast = [me](int id, WireMessage message) {
        message.share();
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end())
            return;
        const std::string name = it->second.name;
        for (const auto& [other, box] : g_boxes)
            if (box.channel && other != id && box.name == name)
                deliver(other, message, me.get());
    };
    def(ctx, n, "post", [post](CallInfo& ci) -> Value { return Value(post(ci.arg(0).toInt(), WireMessage(ci.arg(1), ci.arg(2), ci.arg(3)))); }, 4);
    def(ctx, n, "postData", [&ctx, post](CallInfo& ci) -> Value {
        std::string bytes;
        if (!messageOf(ctx, ci.arg(1), bytes))
            return Value(false);
        post(ci.arg(0).toInt(), std::move(bytes));
        return Value(true);
    }, 2);
    def(ctx, n, "broadcast", [broadcast](CallInfo& ci) -> Value {
        broadcast(ci.arg(0).toInt(), WireMessage(ci.arg(1), ci.arg(2), ci.arg(3)));
        return Value::undefined();
    }, 4);
    def(ctx, n, "broadcastData", [&ctx, broadcast](CallInfo& ci) -> Value {
        std::string bytes;
        if (!messageOf(ctx, ci.arg(1), bytes))
            return Value(false);
        broadcast(ci.arg(0).toInt(), std::move(bytes));
        return Value(true);
    }, 2);
    def(ctx, n, "take", [&ctx, me](CallInfo& ci) -> Value {
        const int id = ci.arg(0).toInt();
        WireMessage message;
        {
            std::lock_guard<std::mutex> g(g_m);
            const auto it = g_boxes.find(id);
            if (it == g_boxes.end() || it->second.home != me)
                return Value::undefined();
            // The oldest message for the port: in what is given out now, then in what came since, or it waits for the start.
            std::pair<int, WireMessage>* found = nullptr;
            for (std::size_t i = me->given + 1; i < me->giving.size() && !found; ++i)
                if (me->giving[i].first == id)
                    found = &me->giving[i];
            for (std::size_t i = 0; i < me->in.size() && !found; ++i)
                if (me->in[i].first == id)
                    found = &me->in[i];
            std::vector<WireMessage>& waiting = it->second.waiting;
            if (found) {
                if (found->second.view().empty())
                    return Value::undefined();
                message = std::move(found->second);
                found->first = 0;
            } else {
                if (waiting.empty() || waiting.front().view().empty())
                    return Value::undefined();
                message = std::move(waiting.front());
                waiting.erase(waiting.begin());
            }
        }
        if (isDataMessage(message.view()))
            return ctx.array({dataOfMessage(ctx, message.view())});
        const Value bytes = message.array(ctx);
        return ctx.array({bytes, message.buffers(ctx)});
    }, 1);
    def(ctx, n, "detach", [me](CallInfo& ci) -> Value {
        const int id = ci.arg(0).toInt();
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end() || it->second.home != me)
            return Value::undefined();
        Box& box = it->second;
        // What it has not given to the program yet goes with it.
        for (std::size_t i = me->given + 1; i < me->giving.size(); ++i)
            if (me->giving[i].first == id) {
                box.waiting.push_back(std::move(me->giving[i].second));
                me->giving[i].first = 0;
            }
        for (auto& message : me->in)
            if (message.first == id) {
                box.waiting.push_back(std::move(message.second));
                message.first = 0;
            }
        if (box.held)
            me->rt->unref();
        box.held = false;
        box.started = false;
        box.refd = true;
        box.home = nullptr;
        settle(*me, box.peer);
        return Value::undefined();
    }, 1);
    def(ctx, n, "attach", [me, home](CallInfo& ci) -> Value {
        const int id = ci.arg(0).toInt();
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end() || it->second.home)
            return Value(false);
        it->second.home = home();
        settle(*me, it->second.peer);
        return Value(true);
    }, 1);
    def(ctx, n, "ref", [me](CallInfo& ci) -> Value {
        const int id = ci.arg(0).toInt();
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end() || it->second.home != me)
            return Value::undefined();
        it->second.refd = ci.arg(1).toBool();
        settle(*me, id);
        return Value::undefined();
    }, 2);
    def(ctx, n, "close", [me](CallInfo& ci) -> Value {
        const int id = ci.arg(0).toInt();
        std::lock_guard<std::mutex> g(g_m);
        const auto it = g_boxes.find(id);
        if (it == g_boxes.end() || it->second.home != me)
            return Value::undefined();
        const bool port = !it->second.channel;
        // A port's own 'close' event comes before its peer's.
        if (port) {
            me->in.emplace_back(id, std::string());
            wake(me, true);
        }
        closeBox(*me, id);
        return Value::undefined();
    }, 1);
}

}  // namespace pechka
