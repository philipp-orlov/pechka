// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Workers (match-bun.md T5-14): each runs a Runtime of its own (a context, a loop, a pool) on a thread of its own.
// Messages cross as bytes through a mailbox in each direction: those of js/internal/serialize.js, or for plain data
// those of the engine (messageOf).
//   parent:  start(options, onEvent) -> [id, threadId]; send(id, bytes); sendData(id, value) -> false: not plain data;
//            terminate(id); ref(id, on)
//            onEvent(kind, payload): 0 online, 1 message (Uint8Array), 2 error (Uint8Array), 3 exit (code),
//            4 the worker could not start (a message), 5 message (its value)
//   worker:  isWorker, threadId, data; post(bytes); postData(value) -> false: not plain data; error(bytes);
//            onMessage(fn): fn(payload, whether it is the value); keepAlive(on)
//   both:    share(SharedArrayBuffer) -> id; shared(id) -> a SharedArrayBuffer on the same memory, or undefined
#include <algorithm>
#include <atomic>
#include <cstring>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "data_message.hpp"

namespace pechka {

using script::CallInfo;
using script::Value;

namespace {

/// The memory of the SharedArrayBuffers that are inside messages, for the whole process: a message is bytes, and it
/// names a buffer's memory by an id of this table. The table holds the memory until a thread first reads the
/// message, so that a sender may drop its buffer right after the send. After that the buffers hold it, and the entry
/// stays for the other readers of the same bytes (a BroadcastChannel has many).
/// (A message that no thread ever reads keeps its memory.)
struct SharedMemories
{
    struct Entry
    {
        std::shared_ptr<void> held;
        std::weak_ptr<void> memory;
    };
    std::mutex m;
    std::map<double, Entry> entries;
    double next = 1;
    std::size_t sweepAt = 64;

    double add(std::shared_ptr<void> memory)
    {
        std::lock_guard<std::mutex> g(m);
        if (entries.size() >= sweepAt) {
            // The entries whose memory no buffer has any more.
            for (auto it = entries.begin(); it != entries.end();)
                it = !it->second.held && it->second.memory.expired() ? entries.erase(it) : std::next(it);
            sweepAt = std::max<std::size_t>(64, entries.size() * 2);
        }
        Entry e;
        e.memory = memory;
        e.held = std::move(memory);
        entries.emplace(next, std::move(e));
        return next++;
    }
    std::shared_ptr<void> take(double id)
    {
        std::lock_guard<std::mutex> g(m);
        const auto it = entries.find(id);
        if (it == entries.end())
            return nullptr;
        std::shared_ptr<void> memory = it->second.held ? std::move(it->second.held) : it->second.memory.lock();
        it->second.held.reset();
        return memory;
    }
};

SharedMemories& sharedMemories()
{
    static SharedMemories table;
    return table;
}

/// The worker's side, owned by its thread: what a message from the parent is given to.
struct ChildState
{
    Runtime* rt = nullptr;
    Value onMessage;
    Value inbox;        ///< where a message's bytes are put for `onMessage` (`messageBytes`)
    bool kept = false;  ///< holds the worker's loop open (a 'message' listener is there)
};

}  // namespace

/// What the parent and the worker share, each field under `m`. A loop gets one task to empty its mailbox however many
/// messages come (a loop's task queue is bounded), and only while that loop runs.
struct WorkerLink
{
    std::mutex m;
    net::IoLoop* parentLoop = nullptr;                ///< null once the parent's runtime is gone
    std::function<void(int, std::string)> onParent;  ///< runs on the parent's thread
    std::shared_ptr<ChildState> child;                ///< while the worker's runtime runs
    std::shared_ptr<ChildState> made;                 ///< made by the worker's natives, on its thread
    std::vector<std::string> toChild;
    bool childDrainPosted = false;
    std::vector<std::pair<int, std::string>> toParent;
    bool parentDrainPosted = false;
    /// The mailboxes as last emptied, kept for their capacity: each touched only by the thread that empties its box.
    std::vector<std::string> childBox;
    std::vector<std::pair<int, std::string>> parentBox;
    bool terminated = false;
    unsigned spinUs = 0;  ///< how long the worker's loop waits for a message after work before it sleeps (`spinWorkers`)
};

namespace {

std::atomic<int> g_nextThreadId{1};

Value bytesOf(script::Context& ctx, const std::string& s)
{
    Value u8 = ctx.newUint8ArrayUncleared(s.size());
    if (!s.empty())
        std::memcpy(u8.bytes().data, s.data(), s.size());
    return u8;
}

/// The bytes of a view; with `length` a number, the first `length` of them.
std::string stringOf(const Value& v, const Value& length = Value())
{
    const Value::Bytes b = v.bytes();
    std::size_t n = b.size;
    if (length.isNumber())
        n = std::min(n, std::size_t(length.toDouble()));
    return std::string(reinterpret_cast<const char*>(b.data), n);
}

/// A message's bytes for a callback: copied into `inbox`, one buffer for every message that fits (the callback reads
/// it before the next message comes), or into an array of its own for a large one.
Value messageBytes(script::Context& ctx, Value& inbox, const std::string& s)
{
    constexpr std::size_t kInbox = 16384;  // js/internal/serialize.js `kInboxBytes`
    if (s.size() >= kInbox)  // (an array of exactly the inbox's size would be taken for it)
        return bytesOf(ctx, s);
    if (inbox.isNullish())  // (a `Value` starts as null)
        inbox = ctx.newUint8Array(kInbox);
    if (!s.empty())
        std::memcpy(inbox.bytes().data, s.data(), s.size());
    return inbox;
}

/// On the parent's thread. The link outlives the call: the parent's entry holds it until the exit event, which is the
/// last a worker sends, and `link` is not touched after the events are taken.
void drainParent(WorkerLink& link)
{
    std::vector<std::pair<int, std::string>> box;
    std::function<void(int, std::string)> on;
    {
        std::lock_guard<std::mutex> g(link.m);
        box.swap(link.parentBox);
        box.swap(link.toParent);
        link.parentDrainPosted = false;
        on = link.onParent;
    }
    // The exit event lets go of the link (the parent's entry goes): after it, `link` is not touched.
    bool exits = false;
    for (const auto& event : box)
        exits = exits || event.first == 3;
    for (auto& [kind, payload] : box)
        if (on)
            on(kind, std::move(payload));
    if (on && !exits) {
        // Its capacity back for the next drain.
        box.clear();
        std::lock_guard<std::mutex> g(link.m);
        if (link.parentBox.capacity() < box.capacity())
            link.parentBox.swap(box);
    }
}

void sendToParent(const std::shared_ptr<WorkerLink>& link, int kind, std::string payload)
{
    std::lock_guard<std::mutex> g(link->m);
    if (!link->parentLoop)
        return;
    link->toParent.emplace_back(kind, std::move(payload));
    if (link->parentDrainPosted)
        return;
    try {
        // A raw pointer, not a count of the link: two threads would bounce the count's cache line for every message.
        link->parentLoop->post([l = link.get()] { drainParent(*l); });
        link->parentDrainPosted = true;
    } catch (...) {
        // The parent's loop is stopping: nobody waits for this.
    }
}

/// On the worker's thread, inside its runtime's run: the thread holds the link, and the link its ChildState (`made`).
void drainChild(WorkerLink& link)
{
    ChildState* cs = link.made.get();
    std::vector<std::string>& box = link.childBox;  // (only this thread touches it)
    {
        std::lock_guard<std::mutex> g(link.m);
        box.swap(link.toChild);
        link.childDrainPosted = false;
    }
    for (std::string& bytes : box) {
        if (!cs->rt || cs->rt->exiting() || cs->onMessage.isUndefined())
            break;
        script::Context& ctx = cs->rt->context();
        if (isDataMessage(bytes))
            cs->rt->callback(cs->onMessage, {dataOfMessage(ctx, bytes), Value(true)});
        else
            cs->rt->callback(cs->onMessage, {messageBytes(ctx, cs->inbox, bytes)});
    }
    box.clear();
}

/// Under `link->m`: have the worker's loop empty its mailbox, unless a task to do so waits already. Before the worker
/// runs, the mailbox waits for it.
void wakeChild(const std::shared_ptr<WorkerLink>& link)
{
    if (link->childDrainPosted || !link->child || link->toChild.empty())
        return;
    try {
        link->child->rt->loop().post([l = link.get()] { drainChild(*l); });
        link->childDrainPosted = true;
    } catch (...) {
    }
}

struct StartInfo
{
    Runtime::Options options;
    std::shared_ptr<WorkerLink> link;
};

void workerThread(void* p)
{
    std::unique_ptr<StartInfo> start(static_cast<StartInfo*>(p));
    const std::shared_ptr<WorkerLink> link = start->link;
    int code = 1;
    std::string fatal;
    try {
        Runtime rt(std::move(start->options));
        const std::shared_ptr<ChildState> cs = link->made;  // (only this thread has touched it)
        // Cleared before the runtime goes, also when run throws: declared after it, so destroyed first.
        struct Detach
        {
            std::shared_ptr<WorkerLink> link;
            ~Detach()
            {
                std::lock_guard<std::mutex> g(link->m);
                link->child.reset();
            }
        } detach{link};
        bool terminated;
        {
            std::lock_guard<std::mutex> g(link->m);
            link->child = cs;
            rt.loop().setSpin(link->spinUs);
            wakeChild(link);  // what was sent before the worker ran: after its program's first turn
            terminated = link->terminated;
        }
        if (!terminated) {
            sendToParent(link, 0, std::string());
            code = rt.run();
        }
    } catch (const std::exception& e) {
        fatal = e.what();
    }
    if (!fatal.empty())
        sendToParent(link, 4, fatal);
    sendToParent(link, 3, std::to_string(code));
}

/// How long the parent's loop waits for a message after work before it sleeps, while it has workers: with a wait on both
/// sides neither thread makes a system call to wake the other (macOS, 40,000 round trips with one worker: 561 to 184 ms).
#if defined(__APPLE__)
constexpr unsigned kParentSpinUs = 20;
#else
constexpr unsigned kParentSpinUs = 0;
#endif

/// The parent's side: its workers by id.
struct ParentState
{
    Runtime* rt = nullptr;
    struct Entry
    {
        std::shared_ptr<WorkerLink> link;
        Value onEvent;
        bool refd = true;
    };
    std::map<int, Entry> workers;
    Value inbox;  ///< where a worker's message is put for `onEvent` (`messageBytes`)
    int nextId = 1;
};

/// A worker trades messages with its parent: after work its loop waits a little for the next one before it sleeps, so that
/// neither thread makes a system call to wake the other (8 workers' round trips on 20 cores: 496 ms to 362 ms). Only while
/// each of the threads has a core: one that waits takes the core of the thread that has the message (on two cores the same
/// round trips took 1.9 s, and 0.7 without).
constexpr unsigned kWorkerSpinUs = 20;
void spinWorkers(ParentState& ps)
{
    const unsigned us = ps.workers.size() < os::usableCores() ? kWorkerSpinUs : 0;
    for (auto& [id, e] : ps.workers) {
        std::lock_guard<std::mutex> g(e.link->m);
        if (std::exchange(e.link->spinUs, us) != us && e.link->child)
            e.link->child->rt->loop().setSpin(us);
    }
}

}  // namespace

void installWorkerNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value w = ctx.object();
    native.set("worker", w);
    auto ps = std::make_shared<ParentState>();
    ps->rt = &rt;
    rt.atShutdown([ps] {
        for (auto& [id, e] : ps->workers) {
            std::lock_guard<std::mutex> g(e.link->m);
            e.link->parentLoop = nullptr;
            e.link->onParent = nullptr;
            e.onEvent = Value();
        }
        ps->workers.clear();
        ps->rt = nullptr;
        ps->inbox = Value();
    });

    // ---- the parent's side ----
    // start({ file, argv, data, eval }, onEvent) -> [id, threadId]
    w.set("start", ctx.function("start", [&rt, &ctx, ps](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        auto start = std::make_unique<StartInfo>();
        start->options.argv.push_back(rt.options().argv.empty() ? std::string("pechka") : rt.options().argv[0]);
        const Value file = o.get("file");
        if (!file.isUndefined())
            start->options.argv.push_back(file.toString());
        const Value argv = o.get("argv");
        if (!argv.isUndefined())
            for (std::size_t i = 0, n = std::size_t(argv.get("length").toInt()); i < n; ++i)
                start->options.argv.push_back(argv.get(std::to_string(i)).toString());
        const Value eval = o.get("eval");
        if (!eval.isUndefined())
            start->options.evalSource = eval.toString();
        const Value data = o.get("data");
        if (!data.isUndefined())
            start->options.workerData = stringOf(data);
        const int threadId = g_nextThreadId.fetch_add(1);
        start->options.threadId = threadId;
        start->options.refuseStrings = rt.options().refuseStrings;
        start->options.runOptions = rt.options().runOptions;
        start->options.execArgv = rt.options().execArgv;
        auto link = std::make_shared<WorkerLink>();
        link->parentLoop = &rt.loop();
        start->options.worker = link;
        start->link = link;
        const int id = ps->nextId++;
        ps->workers[id] = ParentState::Entry{link, rt.kept(ci.arg(1)), true};
        spinWorkers(*ps);
        // Events come on this thread (the parent's loop); the entry goes with the exit event.
        std::weak_ptr<ParentState> weak = ps;
        link->onParent = [weak, id](int kind, std::string payload) {
            auto ps = weak.lock();
            if (!ps || !ps->rt)
                return;
            auto it = ps->workers.find(id);
            if (it == ps->workers.end())
                return;
            Runtime& prt = *ps->rt;
            const Value onEvent = it->second.onEvent;
            if (kind == 3) {
                if (it->second.refd)
                    prt.unref();
                {
                    std::lock_guard<std::mutex> g(it->second.link->m);
                    it->second.link->onParent = nullptr;
                    it->second.link->parentLoop = nullptr;
                }
                ps->workers.erase(it);
                spinWorkers(*ps);
                if (ps->workers.empty() && !prt.isWorker())
                    prt.loop().setSpin(0);
            }
            if (kind == 1 && isDataMessage(payload)) {
                prt.callback(onEvent, {Value(5), dataOfMessage(prt.context(), payload)});
                return;
            }
            Value arg = kind == 1 || kind == 2 ? messageBytes(prt.context(), ps->inbox, payload)
                        : kind == 3            ? Value(std::stoi(payload))
                        : kind == 4            ? prt.context().str(payload)
                                               : Value::undefined();
            prt.callback(onEvent, {Value(kind), arg});
        };
        rt.ref();
        if (!rt.isWorker())
            rt.loop().setSpin(kParentSpinUs);
        // A JavaScript program recurses deeply: the thread gets a large stack (reserved, not committed), as the main one.
        StartInfo* raw = start.release();
        if (!os::startThread(std::size_t(256) << 20, workerThread, raw, false)) {
            delete raw;
            rt.unref();
            ps->workers.erase(id);
            ci.fail(script::ErrorCode::InvalidOperation, "could not start the worker's thread");
        }
        return ctx.array({Value(id), Value(threadId)});
    }, 2));
    w.set("send", ctx.function("send", [ps](CallInfo& ci) -> Value {
        auto it = ps->workers.find(ci.arg(0).toInt());
        if (it == ps->workers.end())
            return Value(false);
        const auto& link = it->second.link;
        std::lock_guard<std::mutex> g(link->m);
        link->toChild.push_back(stringOf(ci.arg(1), ci.arg(2)));
        wakeChild(link);
        return Value(true);
    }, 3));
    w.set("sendData", ctx.function("sendData", [&ctx, ps](CallInfo& ci) -> Value {
        std::string bytes;
        if (!messageOf(ctx, ci.arg(1), bytes))
            return Value(false);
        auto it = ps->workers.find(ci.arg(0).toInt());
        if (it != ps->workers.end()) {
            const auto& link = it->second.link;
            std::lock_guard<std::mutex> g(link->m);
            link->toChild.push_back(std::move(bytes));
            wakeChild(link);
        }
        return Value(true);
    }, 2));
    w.set("terminate", ctx.function("terminate", [ps](CallInfo& ci) -> Value {
        auto it = ps->workers.find(ci.arg(0).toInt());
        if (it == ps->workers.end())
            return Value(false);
        const auto& link = it->second.link;
        std::lock_guard<std::mutex> g(link->m);
        link->terminated = true;
        if (auto cs = link->child) {
            cs->rt->interrupt();  // stops a busy program
            try {
                cs->rt->loop().post([cs] {  // and ends an idle one
                    if (cs->rt)
                        cs->rt->exit(1);
                });
            } catch (...) {
            }
        }
        return Value(true);
    }, 1));
    w.set("ref", ctx.function("ref", [ps](CallInfo& ci) -> Value {
        auto it = ps->workers.find(ci.arg(0).toInt());
        if (it == ps->workers.end())
            return Value::undefined();
        const bool on = ci.arg(1).toBool();
        if (on != it->second.refd) {
            on ? ps->rt->ref() : ps->rt->unref();
            it->second.refd = on;
        }
        return Value::undefined();
    }, 2));

    // ---- both sides: a SharedArrayBuffer inside a message ----
    w.set("share", ctx.function("share", [](CallInfo& ci) -> Value {
        return Value(sharedMemories().add(ci.arg(0).shareBytes()));
    }, 1));
    w.set("shared", ctx.function("shared", [&ctx](CallInfo& ci) -> Value {
        const std::shared_ptr<void> memory = sharedMemories().take(ci.arg(0).toDouble());
        return memory ? ctx.newSharedArrayBuffer(memory) : Value::undefined();
    }, 1));

    // ---- the worker's side ----
    w.set("isWorker", Value(rt.isWorker()));
    w.set("threadId", Value(rt.options().threadId));
    if (!rt.isWorker())
        return;
    if (!rt.options().workerData.empty())
        w.set("data", bytesOf(ctx, rt.options().workerData));
    const std::shared_ptr<WorkerLink> link = rt.options().worker;
    auto cs = std::make_shared<ChildState>();
    cs->rt = &rt;
    link->made = cs;
    rt.atShutdown([cs] {
        cs->onMessage = Value();
        cs->inbox = Value();
        cs->rt = nullptr;
    });
    w.set("post", ctx.function("post", [link](CallInfo& ci) -> Value {
        sendToParent(link, 1, stringOf(ci.arg(0), ci.arg(1)));
        return Value::undefined();
    }, 2));
    w.set("postData", ctx.function("postData", [&ctx, link](CallInfo& ci) -> Value {
        std::string bytes;
        if (!messageOf(ctx, ci.arg(0), bytes))
            return Value(false);
        sendToParent(link, 1, std::move(bytes));
        return Value(true);
    }, 1));
    w.set("error", ctx.function("error", [link](CallInfo& ci) -> Value {
        sendToParent(link, 2, stringOf(ci.arg(0)));
        return Value::undefined();
    }, 1));
    w.set("onMessage", ctx.function("onMessage", [cs](CallInfo& ci) -> Value {
        cs->onMessage = ci.arg(0);
        return Value::undefined();
    }, 1));
    w.set("keepAlive", ctx.function("keepAlive", [&rt, cs](CallInfo& ci) -> Value {
        const bool on = ci.arg(0).toBool();
        if (on != cs->kept) {
            on ? rt.ref() : rt.unref();
            cs->kept = on;
        }
        return Value::undefined();
    }, 1));
}

}  // namespace pechka
