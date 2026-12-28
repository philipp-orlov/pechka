// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The rarely used parts of `process` (js/internal/process_extra.js), as native.proc:
//   setid(which, id | name) -> 0 | -errno | -1000 (no such user or group); which: 0 uid, 1 euid, 2 gid, 3 egid
//   setgroups([id, ...]), initgroups(user | uid, gid) -> 0 | -errno | -1000
//   getgroups() -> [id, ...]
//   usage() -> the fields of getrusage after the CPU times and the peak size, in Node's order
//   execve(file, [arg, ...], ["NAME=value", ...]) -> -errno (it returns only when it fails)
//   signal(number, on, onSignal(number)) -> 0 | -errno: the signal calls the function (the one given first), or does
//     again what it does by itself. A listener does not hold the loop open.
// Windows has none of these: each gives -ENOSYS, usage() and getgroups() an empty array.
#include <cerrno>
#include <csignal>
#include <memory>
#include <string>
#include <vector>

#if !defined(_WIN32)
#include <fcntl.h>
#include <grp.h>
#include <pwd.h>
#include <sys/resource.h>
#include <unistd.h>
#endif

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

#if !defined(_WIN32)
constexpr int kUnknownName = -1000;

int signalPipe[2] = {-1, -1};  ///< a handler writes the signal's number, the loop reads it

void onSignal(int number)
{
    const int saved = errno;
    const unsigned char byte = static_cast<unsigned char>(number);
    if (::write(signalPipe[1], &byte, 1) < 0) {
        // (The pipe is full of signals that nobody read yet.)
    }
    errno = saved;
}

/// A user (or group) as its number: a number as it is, a name looked up; kUnknownName when there is none.
long idOf(const Value& v, bool group)
{
    if (!v.isString())
        return long(v.toDouble());
    const std::string name = v.toString();
    if (group) {
        const struct group* g = ::getgrnam(name.c_str());
        return g ? long(g->gr_gid) : kUnknownName;
    }
    const struct passwd* p = ::getpwnam(name.c_str());
    return p ? long(p->pw_uid) : kUnknownName;
}
#endif

}  // namespace

void installProcessNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("proc", n);
#if defined(_WIN32)
    for (const char* name : {"setid", "setgroups", "initgroups", "execve", "signal"})
        def(ctx, n, name, [](CallInfo&) -> Value { return Value(-ENOSYS); }, 0);
    for (const char* name : {"getgroups", "usage"})
        def(ctx, n, name, [&ctx](CallInfo&) -> Value { return ctx.array(); }, 0);
#else
    def(ctx, n, "setid", [](CallInfo& ci) -> Value {
        const int which = ci.arg(0).toInt();
        const long id = idOf(ci.arg(1), which >= 2);
        if (id == kUnknownName)
            return Value(kUnknownName);
        int r = 0;
        switch (which) {
        case 0: r = ::setuid(uid_t(id)); break;
        case 1: r = ::seteuid(uid_t(id)); break;
        case 2: r = ::setgid(gid_t(id)); break;
        default: r = ::setegid(gid_t(id)); break;
        }
        return Value(r == 0 ? 0 : -errno);
    }, 2);
    auto watcher = std::make_shared<std::unique_ptr<net::FdWatcher>>();
    rt.atShutdown([watcher] { watcher->reset(); });
    def(ctx, n, "signal", [&rt, watcher](CallInfo& ci) -> Value {
        if (rt.isWorker())
            return Value(0);  // (signals go to the main thread)
        if (!*watcher) {
            if (signalPipe[0] < 0) {
                if (::pipe(signalPipe) != 0)
                    return Value(-errno);
                for (const int fd : signalPipe) {
                    ::fcntl(fd, F_SETFD, FD_CLOEXEC);
                    ::fcntl(fd, F_SETFL, O_NONBLOCK);
                }
            }
            *watcher = std::make_unique<net::FdWatcher>(rt.loop(), signalPipe[0]);
            (*watcher)->start(net::FdWatcher::Readable, [&rt, callback = rt.kept(ci.arg(2))](std::uint32_t) {
                unsigned char number;
                while (::read(signalPipe[0], &number, 1) == 1)
                    rt.callback(callback, {Value(int(number))});
            });
        }
        struct sigaction action = {};
        action.sa_handler = ci.arg(1).toBool() ? onSignal : SIG_DFL;
        action.sa_flags = SA_RESTART;
        sigemptyset(&action.sa_mask);
        return Value(::sigaction(ci.arg(0).toInt(), &action, nullptr) == 0 ? 0 : -errno);
    }, 3);
    def(ctx, n, "setgroups", [](CallInfo& ci) -> Value {
        std::vector<gid_t> groups;
        const Value list = ci.arg(0);
        for (std::uint32_t i = 0, count = list.length(); i < count; ++i) {
            const long id = idOf(list.get(i), true);
            if (id == kUnknownName)
                return Value(kUnknownName);
            groups.push_back(gid_t(id));
        }
        return Value(::setgroups(groups.size(), groups.data()) == 0 ? 0 : -errno);
    }, 1);
    def(ctx, n, "initgroups", [](CallInfo& ci) -> Value {
        std::string user;
        if (ci.arg(0).isString()) {
            user = ci.arg(0).toString();
        } else if (const struct passwd* p = ::getpwuid(uid_t(ci.arg(0).toDouble()))) {
            user = p->pw_name;
        } else {
            return Value(kUnknownName);
        }
        const long gid = idOf(ci.arg(1), true);
        if (gid == kUnknownName)
            return Value(kUnknownName);
        return Value(::initgroups(user.c_str(), gid_t(gid)) == 0 ? 0 : -errno);
    }, 2);
    // user() -> [name, home directory, shell] of this process in the user database, or null
    def(ctx, n, "user", [&ctx](CallInfo&) -> Value {
        const struct passwd* p = ::getpwuid(::geteuid());
        return p ? ctx.array({ctx.str(p->pw_name), ctx.str(p->pw_dir), ctx.str(p->pw_shell)}) : Value::null();
    }, 0);
    def(ctx, n, "getgroups", [&ctx](CallInfo&) -> Value {
        Value out = ctx.array();
        const int count = ::getgroups(0, nullptr);
        std::vector<gid_t> groups(count > 0 ? std::size_t(count) : 0);
        const int got = count > 0 ? ::getgroups(count, groups.data()) : 0;
        for (int i = 0; i < got; ++i)
            out.push(Value(double(groups[std::size_t(i)])));
        return out;
    }, 0);
    def(ctx, n, "usage", [&ctx](CallInfo&) -> Value {
        struct rusage ru;
        ::getrusage(RUSAGE_SELF, &ru);
        Value out = ctx.array();
        for (const long v : {ru.ru_ixrss, ru.ru_idrss, ru.ru_isrss, ru.ru_minflt, ru.ru_majflt, ru.ru_nswap, ru.ru_inblock,
                             ru.ru_oublock, ru.ru_msgsnd, ru.ru_msgrcv, ru.ru_nsignals, ru.ru_nvcsw, ru.ru_nivcsw})
            out.push(Value(double(v)));
        return out;
    }, 0);
    def(ctx, n, "execve", [](CallInfo& ci) -> Value {
        const std::string file = ci.arg(0).toString();
        std::vector<std::string> args, env;
        for (std::uint32_t i = 0, count = ci.arg(1).length(); i < count; ++i)
            args.push_back(ci.arg(1).get(i).toString());
        for (std::uint32_t i = 0, count = ci.arg(2).length(); i < count; ++i)
            env.push_back(ci.arg(2).get(i).toString());
        std::vector<char*> argv, envp;
        for (std::string& a : args)
            argv.push_back(a.data());
        argv.push_back(nullptr);
        for (std::string& e : env)
            envp.push_back(e.data());
        envp.push_back(nullptr);
        ::execve(file.c_str(), argv.data(), envp.data());
        return Value(-errno);
    }, 3);
#endif
}

}  // namespace pechka
