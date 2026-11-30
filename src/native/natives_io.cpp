// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Descriptors on the loop (net::FdWatcher) and child processes (sys/child.hpp): what child_process, Bun.spawn and
// process.stdin stand on.
//
//   readStart(fd, onData)   onData(chunk) for each read, onData(null) at the end, onData(-errno) on an error.
//   readStop(fd)            stop reading (pause); readStart again resumes.
//   write(fd, data, cb)     all of data, now or when the descriptor takes it; cb(null) or cb(-errno).
//   close(fd)               stop watching and close.
//   spawn(options, onExit)  {pid, stdin, stdout, stderr} or -errno; onExit(exitCode, signal) once.
//   spawnSync(options)      {status, signal, stdout, stderr, timedOut, overflow} or -errno.
#include <fcntl.h>
#include <signal.h>
#include <unistd.h>

#include <cerrno>
#include <cstring>
#include <deque>
#include <map>
#include <memory>
#include <string>
#include <system_error>

#include "net/io_loop.hpp"
#include "pechka/rt/runtime.hpp"
#include "sys/child.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

struct Pipe
{
    int fd = -1;
    std::unique_ptr<net::FdWatcher> watcher;
    Value onData;
    bool reading = false;
    bool refHeld = false;
    bool pollable = true;    ///< epoll takes it; a regular file does not, and is read from posted tasks instead
    bool postQueued = false;
    struct Pending
    {
        std::string data;
        std::size_t offset = 0;
        Value cb;
    };
    std::deque<Pending> writes;
};

struct Io
{
    Runtime& rt;
    std::map<int, std::unique_ptr<Pipe>> pipes;
    explicit Io(Runtime& r) : rt(r) {}

    Pipe& pipe(int fd)
    {
        auto& p = pipes[fd];
        if (!p) {
            p = std::make_unique<Pipe>();
            p->fd = fd;
            p->watcher = std::make_unique<net::FdWatcher>(rt.loop(), fd);
        }
        return *p;
    }

    /// Watch what the pipe waits for now: reading, writing, both or nothing; and hold the loop while it waits.
    void rearm(Pipe& p)
    {
        const std::uint32_t events = (p.reading ? net::FdWatcher::Readable : 0u) | (p.writes.empty() ? 0u : net::FdWatcher::Writable);
        const bool wantRef = events != 0;
        if (wantRef != p.refHeld) {
            wantRef ? rt.ref() : rt.unref();
            p.refHeld = wantRef;
        }
        if (!events) {
            p.watcher->stop();
            return;
        }
        const int fd = p.fd;
        if (p.pollable) {
            try {
                p.watcher->start(events, [this, fd](std::uint32_t ev) { onEvent(fd, ev); });
                return;
            } catch (const std::system_error& e) {
                if (e.code().value() != EPERM)
                    throw;
                p.pollable = false;  // a regular file: always ready
            }
        }
        if (!p.postQueued) {
            p.postQueued = true;
            rt.loop().post([this, fd] {
                const auto it = pipes.find(fd);
                if (it == pipes.end())
                    return;
                it->second->postQueued = false;
                onEvent(fd, net::FdWatcher::Readable | net::FdWatcher::Writable);
                const auto again = pipes.find(fd);
                if (again != pipes.end())
                    rearm(*again->second);
            });
        }
    }

    void onEvent(int fd, std::uint32_t ev)
    {
        auto it = pipes.find(fd);
        if (it == pipes.end())
            return;
        Pipe& p = *it->second;
        if ((ev & (net::FdWatcher::Writable | net::FdWatcher::Error | net::FdWatcher::Hangup)) && !p.writes.empty())
            flushWrites(fd);
        it = pipes.find(fd);
        if (it == pipes.end())
            return;
        if ((ev & (net::FdWatcher::Readable | net::FdWatcher::Hangup | net::FdWatcher::Error)) && it->second->reading)
            readSome(fd);
    }

    void readSome(int fd)
    {
        // A few reads a round at most, so that one busy pipe does not hold the loop.
        for (int round = 0; round < 16; ++round) {
            auto it = pipes.find(fd);
            if (it == pipes.end() || !it->second->reading)
                return;
            Pipe& p = *it->second;
            // One scratch buffer for every read; a chunk gets an array of its own size.
            static thread_local unsigned char scratch[65536];
            const ssize_t n = ::read(fd, scratch, sizeof scratch);
            if (n < 0) {
                if (errno == EAGAIN || errno == EINTR)
                    return;
                const int e = errno;
                p.reading = false;
                rearm(p);
                const Value cb = p.onData;
                rt.callback(cb, {Value(-e)});
                return;
            }
            if (n == 0) {
                p.reading = false;
                rearm(p);
                const Value cb = p.onData;
                rt.callback(cb, {Value::null()});
                return;
            }
            Value view = rt.context().newUint8Array(std::size_t(n));
            std::memcpy(view.bytes().data, scratch, std::size_t(n));
            const Value cb = p.onData;
            rt.callback(cb, {view});
        }
    }

    void flushWrites(int fd)
    {
        for (;;) {
            auto it = pipes.find(fd);
            if (it == pipes.end())
                return;
            Pipe& p = *it->second;
            if (p.writes.empty()) {
                rearm(p);
                return;
            }
            Pipe::Pending& w = p.writes.front();
            while (w.offset < w.data.size()) {
                const ssize_t n = ::write(fd, w.data.data() + w.offset, w.data.size() - w.offset);
                if (n < 0) {
                    if (errno == EINTR)
                        continue;
                    if (errno == EAGAIN) {
                        rearm(p);
                        return;
                    }
                    const int e = errno;
                    // Every write waiting fails with this error.
                    std::deque<Pipe::Pending> failed;
                    failed.swap(p.writes);
                    rearm(p);
                    for (Pipe::Pending& f : failed)
                        if (f.cb.isFunction())
                            rt.callback(f.cb, {Value(-e)});
                    return;
                }
                w.offset += std::size_t(n);
            }
            const Value cb = w.cb;
            p.writes.pop_front();
            if (p.writes.empty())
                rearm(p);
            if (cb.isFunction())
                rt.callback(cb, {Value::null()});
        }
    }

    void close(int fd)
    {
        auto it = pipes.find(fd);
        if (it != pipes.end()) {
            Pipe& p = *it->second;
            p.watcher->stop();
            if (p.refHeld)
                rt.unref();
            pipes.erase(it);
        }
        if (fd > 2)
            ::close(fd);
    }
};

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

std::string bytesOrString(const Value& v)
{
    if (v.isString())
        return v.toString();
    const Value::Bytes b = v.bytes();
    return std::string(reinterpret_cast<const char*>(b.data), b.size);
}

/// SpawnOptions from { argv, file, env, inheritEnv, cwd, stdio: [kind, kind, kind], fds: [n, n, n], detached, uid, gid }.
/// A stdio kind is 0 inherit, 1 pipe, 2 ignore, 3 fd.
sys::SpawnOptions spawnOptions(const Value& o)
{
    sys::SpawnOptions s;
    const Value argv = o.get("argv");
    for (std::uint32_t i = 0, n = argv.length(); i < n; ++i)
        s.argv.push_back(argv.get(i).toString());
    if (o.get("file").isString())
        s.file = o.get("file").toString();
    const Value env = o.get("env");
    if (!env.isNullish())
        for (std::uint32_t i = 0, n = env.length(); i < n; ++i)
            s.env.push_back(env.get(i).toString());
    s.inheritEnv = o.get("inheritEnv").toBool();
    if (o.get("cwd").isString())
        s.cwd = o.get("cwd").toString();
    const Value stdio = o.get("stdio"), fds = o.get("fds");
    for (std::uint32_t i = 0; i < 3; ++i) {
        s.stdio[i] = sys::SpawnOptions::Stdio(stdio.get(i).toInt());
        if (!fds.isNullish())
            s.stdioFd[i] = fds.get(i).toInt();
    }
    s.detached = o.get("detached").toBool();
    if (o.get("uid").isNumber())
        s.uid = o.get("uid").toInt();
    if (o.get("gid").isNumber())
        s.gid = o.get("gid").toInt();
    return s;
}

/// A child's exit, watched on its pidfd (or, without one, asked every 20 ms).
struct ExitWatch
{
    Runtime* rt = nullptr;
    int pid = -1;
    int pidFd = -1;
    std::unique_ptr<net::FdWatcher> watcher;
    Value onExit;
};

void finishExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all);

void pollExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all)
{
    sys::ChildStatus st;
    if (sys::waitChild(w->pid, false, st) == 0 && !st.exited) {
        w->rt->loop().addTimer(std::chrono::milliseconds(20), [w, &all] { pollExit(w, all); });
        return;
    }
    finishExit(w, all);
}

void finishExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all)
{
    sys::ChildStatus st;
    sys::waitChild(w->pid, true, st);
    if (w->watcher)
        w->watcher->stop();
    if (w->pidFd >= 0)
        ::close(w->pidFd);
    w->pidFd = -1;
    all.erase(w->pid);
    w->rt->unref();
    const Value cb = w->onExit;
    w->rt->callback(cb, {st.signal ? Value::null() : Value(st.exitCode), st.signal ? Value(st.signal) : Value::null()});
}

}  // namespace

void installIoNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    auto io = std::make_shared<Io>(rt);
    auto exits = std::make_shared<std::map<int, std::shared_ptr<ExitWatch>>>();
    Value n = ctx.object();
    native.set("io", n);
    rt.atShutdown([io, exits] {
        for (auto& [fd, p] : io->pipes) {
            p->watcher->stop();
            p->watcher.reset();
            p->onData = Value();
            p->writes.clear();
        }
        io->pipes.clear();
        for (auto& [pid, w] : *exits) {
            if (w->watcher)
                w->watcher->stop();
            w->watcher.reset();
            w->onExit = Value();
        }
        exits->clear();
    });

    def(ctx, n, "readStart", [io](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        Pipe& p = io->pipe(fd);
        p.onData = ci.arg(1);
        p.reading = true;
        io->rearm(p);
        return Value::undefined();
    }, 2);
    def(ctx, n, "readStop", [io](CallInfo& ci) -> Value {
        const auto it = io->pipes.find(ci.arg(0).toInt());
        if (it != io->pipes.end()) {
            it->second->reading = false;
            io->rearm(*it->second);
        }
        return Value::undefined();
    }, 1);
    def(ctx, n, "write", [io](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        Pipe& p = io->pipe(fd);
        Pipe::Pending w;
        w.data = bytesOrString(ci.arg(1));
        w.cb = ci.arg(2);
        const bool idle = p.writes.empty();
        p.writes.push_back(std::move(w));
        if (idle)
            io->flushWrites(fd);  // most writes go out now
        return Value::undefined();
    }, 3);
    def(ctx, n, "pendingWrites", [io](CallInfo& ci) -> Value {
        const auto it = io->pipes.find(ci.arg(0).toInt());
        std::size_t bytes = 0;
        if (it != io->pipes.end())
            for (const Pipe::Pending& w : it->second->writes)
                bytes += w.data.size() - w.offset;
        return Value(double(bytes));
    }, 1);
    def(ctx, n, "close", [io](CallInfo& ci) -> Value {
        io->close(ci.arg(0).toInt());
        return Value::undefined();
    }, 1);
    // An OS pipe for joining two children (Bun.$ pipelines): [read end, write end], both close-on-exec (a child gets
    // its end through dup2), or a negative errno.
    def(ctx, n, "pipe", [&ctx](CallInfo&) -> Value {
        int fds[2];
        if (::pipe2(fds, O_CLOEXEC) != 0)
            return Value(-errno);
        Value out = ctx.array();
        out.push(Value(fds[0]));
        out.push(Value(fds[1]));
        return out;
    }, 0);

    def(ctx, n, "spawn", [&rt, &ctx, exits](CallInfo& ci) -> Value {
        const sys::SpawnOptions o = spawnOptions(ci.arg(0));
        sys::SpawnResult r;
        if (const int e = sys::spawnChild(o, r))
            return Value(-e);
        auto w = std::make_shared<ExitWatch>();
        w->rt = &rt;
        w->pid = r.pid;
        w->pidFd = r.pidFd;
        w->onExit = ci.arg(1);
        (*exits)[r.pid] = w;
        rt.ref();
        auto& all = *exits;
        if (r.pidFd >= 0) {
            w->watcher = std::make_unique<net::FdWatcher>(rt.loop(), r.pidFd);
            w->watcher->start(net::FdWatcher::Readable, [w, &all](std::uint32_t) { finishExit(w, all); });
        } else {
            pollExit(w, all);
        }
        Value out = ctx.object();
        out.set("pid", Value(r.pid));
        out.set("stdin", Value(r.stdinFd));
        out.set("stdout", Value(r.stdoutFd));
        out.set("stderr", Value(r.stderrFd));
        return out;
    }, 2);
    // The child keeps the loop open until it exits; unref lets the program end without waiting for it.
    def(ctx, n, "childRef", [&rt, exits](CallInfo& ci) -> Value {
        const auto it = exits->find(ci.arg(0).toInt());
        if (it != exits->end())
            ci.arg(1).toBool() ? rt.ref() : rt.unref();
        return Value::undefined();
    }, 2);
    def(ctx, n, "kill", [](CallInfo& ci) -> Value {
        return Value(::kill(pid_t(ci.arg(0).toInt()), ci.arg(1).toInt()) == 0 ? 0 : -errno);
    }, 2);
    def(ctx, n, "spawnSync", [&ctx](CallInfo& ci) -> Value {
        const Value o = ci.arg(0);
        const sys::SpawnOptions s = spawnOptions(o);
        const Value input = o.get("input");
        const std::string in = input.isNullish() ? std::string() : bytesOrString(input);
        const auto timeout = std::chrono::milliseconds(o.get("timeout").isNumber() ? std::int64_t(o.get("timeout").toDouble()) : 0);
        const auto maxBuffer = std::size_t(o.get("maxBuffer").isNumber() ? o.get("maxBuffer").toDouble() : 0);
        const int killSignal = o.get("killSignal").isNumber() ? o.get("killSignal").toInt() : SIGTERM;
        sys::RunResult r;
        if (const int e = sys::runChild(s, in, timeout, maxBuffer, killSignal, r))
            return Value(-e);
        Value out = ctx.object();
        out.set("status", r.status.signal ? Value::null() : Value(r.status.exitCode));
        out.set("signal", r.status.signal ? Value(r.status.signal) : Value::null());
        auto bytes = [&ctx](const std::string& s) {
            Value u8 = ctx.newUint8Array(s.size());
            if (!s.empty())
                std::memcpy(u8.bytes().data, s.data(), s.size());
            return u8;
        };
        out.set("stdout", bytes(r.out));
        out.set("stderr", bytes(r.err));
        out.set("timedOut", Value(r.timedOut));
        out.set("overflow", Value(r.overflow));
        return out;
    }, 1);
    def(ctx, n, "which", [&ctx](CallInfo& ci) -> Value {
        const std::string found = sys::findProgram(ci.arg(0).toString(), ci.arg(1).toString());
        return found.empty() ? Value::null() : ctx.str(found);
    }, 2);
}

}  // namespace pechka
