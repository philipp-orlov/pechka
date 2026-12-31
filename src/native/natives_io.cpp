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
//   ptyOpen(cols, rows)     [master, slave] of a new pseudo-terminal or -errno; on Windows [master's read end, the
//                           console's number, master's write end] of a pseudo console. ptyResize, ptyFlags,
//                           ptySetFlag and ptyRaw work on the master (Bun.Terminal).
//   readRef(fd, hold)       whether a descriptor that reads or writes holds the loop.
//   nonblock(fd)            make a descriptor of the program's own (a pipe end) fit for readStart and write (POSIX).
//
// On Windows a descriptor has no readiness to watch: a pipe made for a child is overlapped, with a read and a write in
// flight on the loop's completion port; any other (a console, a pipe or a file the process was given) is read by a
// thread of its own, as libuv reads them, and written at once. A child's exit is a wait in the system's thread pool.
#include <fcntl.h>
#include <signal.h>
#if defined(_WIN32)
#include <io.h>
#include <windows.h>

#include <mutex>
#include <set>
#include <thread>
#else
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>
#endif

#include <cerrno>
#include <cstring>
#include <deque>
#include <map>
#include <memory>
#include <string>
#include <system_error>

#include "net/io_loop.hpp"
#include "own_bytes.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "sys/child.hpp"
#include "sys/errno.hpp"
#include "text_codec.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

#if defined(_WIN32)

struct Io;

/// What a thread that reads a descriptor without overlapped I/O has read, for the loop to take.
struct ThreadReader
{
    std::mutex lock;
    std::deque<std::string> chunks;
    bool ended = false;
    int error = 0;
    bool posted = false;  ///< a delivery is queued on the loop
};

/// A pseudo console (ConPTY) of Bun.Terminal. Its number stands for the slave of a POSIX terminal: spawn gives a child
/// the console when the child's stdin is that number, and close(number) closes the console once no child is on it. The
/// master is two descriptors: the console's output to read and its input to write. Closing the first one hangs up.
struct Pty
{
    void* console = nullptr;  ///< HPCON
    int readFd = -1, writeFd = -1;
    int children = 0;          ///< children on the console that have not exited
    bool slaveClosed = false;  ///< close(number) came: the console goes with its last child
};

struct PtyApi
{
    HRESULT(WINAPI* create)(COORD, HANDLE, HANDLE, DWORD, void**) = nullptr;
    HRESULT(WINAPI* resize)(void*, COORD) = nullptr;
    void(WINAPI* close)(void*) = nullptr;
    PtyApi()
    {
        // (Windows 10 1809 and later.)
        const HMODULE kernel = ::GetModuleHandleW(L"kernel32.dll");
        create = reinterpret_cast<decltype(create)>(::GetProcAddress(kernel, "CreatePseudoConsole"));
        resize = reinterpret_cast<decltype(resize)>(::GetProcAddress(kernel, "ResizePseudoConsole"));
        close = reinterpret_cast<decltype(close)>(::GetProcAddress(kernel, "ClosePseudoConsole"));
    }
};

const PtyApi& ptyApi()
{
    static const PtyApi api;
    return api;
}

std::map<int, Pty>& ptys()
{
    static std::map<int, Pty> all;  // (the loop's thread only)
    return all;
}

void closePty(int id)
{
    const auto it = ptys().find(id);
    if (it == ptys().end())
        return;
    // The console ends its children, writes what is left and closes its end of the output: the reader sees the end.
    ptyApi().close(it->second.console);
    ptys().erase(it);
}

/// A child on the console `id` has exited.
void ptyChildEnded(int id)
{
    const auto it = ptys().find(id);
    if (it != ptys().end() && --it->second.children == 0 && it->second.slaveClosed)
        closePty(id);
}

struct Pipe : std::enable_shared_from_this<Pipe>
{
    int fd = -1;
    HANDLE h = INVALID_HANDLE_VALUE;
    bool overlapped = false;  ///< a pipe of a child's: on the loop's port
    Value onData;
    bool reading = false;
    bool refHeld = false;
    bool unrefd = false;  ///< the program let go of it (readRef): it does not hold the loop
    bool closed = false;
    struct Pending
    {
        std::string data;
        std::size_t offset = 0;
        Value cb;
    };
    std::deque<Pending> writes;
    // Overlapped: one read and one write in flight at most.
    net::Completion readOp, writeOp;
    bool readBusy = false, writeBusy = false;
    std::unique_ptr<unsigned char[]> readBuffer;
    // Not overlapped: the reader thread's output.
    std::shared_ptr<ThreadReader> reader;
};

struct Io : std::enable_shared_from_this<Io>
{
    Runtime& rt;
    std::map<int, std::shared_ptr<Pipe>> pipes;
    std::set<int> overlappedFds;  ///< the parent's ends of the pipes spawn made
    explicit Io(Runtime& r) : rt(r) {}

    Pipe& pipe(int fd)
    {
        auto& p = pipes[fd];
        if (!p) {
            p = std::make_shared<Pipe>();
            p->fd = fd;
            p->h = HANDLE(::_get_osfhandle(fd));
            p->overlapped = overlappedFds.count(fd) != 0;
            if (p->overlapped)
                rt.loop().associate(p->h);
        }
        return *p;
    }

    /// Hold the loop while the pipe reads or has writes waiting.
    void rearm(Pipe& p)
    {
        const bool wantRef = !p.unrefd && (p.reading || !p.writes.empty());
        if (wantRef != p.refHeld) {
            wantRef ? rt.ref() : rt.unref();
            p.refHeld = wantRef;
        }
        if (p.reading)
            startReading(p);
    }

    void startReading(Pipe& p)
    {
        if (p.overlapped) {
            if (!p.readBusy)
                submitRead(p);
            return;
        }
        if (p.reader)
            return;
        // A thread for the life of the descriptor, reading as far ahead as the system lets it; what it read waits in
        // `chunks` while the program has paused.
        auto reader = std::make_shared<ThreadReader>();
        p.reader = reader;
        std::weak_ptr<Io> weak = shared_from_this();
        net::IoLoop* loop = &rt.loop();
        const int fd = p.fd;
        const HANDLE h = p.h;
        std::thread([reader, weak, loop, fd, h] {
            std::string buffer(65536, '\0');
            for (;;) {
                DWORD n = 0;
                const BOOL ok = ::ReadFile(h, buffer.data(), DWORD(buffer.size()), &n, nullptr);
                const DWORD e = ok ? 0 : ::GetLastError();
                bool post;
                {
                    std::lock_guard<std::mutex> lock(reader->lock);
                    if (ok && n > 0)
                        reader->chunks.emplace_back(buffer.data(), n);
                    else if (ok || e == ERROR_BROKEN_PIPE || e == ERROR_HANDLE_EOF)
                        reader->ended = true;
                    else
                        reader->error = sys::errnoOfWin32(e);
                    post = !reader->posted;
                    reader->posted = true;
                }
                if (post)
                    loop->tryPost([weak, fd] {
                        if (auto io = weak.lock())
                            io->deliverThreadReads(fd);
                    });
                if (!(ok && n > 0))
                    return;
            }
        }).detach();
    }

    void deliverThreadReads(int fd)
    {
        auto it = pipes.find(fd);
        if (it == pipes.end())
            return;
        std::shared_ptr<Pipe> p = it->second;
        const std::shared_ptr<ThreadReader> reader = p->reader;
        for (;;) {
            if (!p->reading || p->closed)
                break;  // paused: the rest waits for readStart
            std::string chunk;
            bool ended = false;
            int error = 0;
            {
                std::lock_guard<std::mutex> lock(reader->lock);
                if (!reader->chunks.empty()) {
                    chunk = std::move(reader->chunks.front());
                    reader->chunks.pop_front();
                } else {
                    ended = reader->ended;
                    error = reader->error;
                    reader->posted = false;
                    if (!ended && !error)
                        return;
                    reader->ended = false;
                    reader->error = 0;
                }
            }
            if (!chunk.empty()) {
                Value view = rt.context().newUint8ArrayUncleared(chunk.size());
                std::memcpy(view.bytes().data, chunk.data(), chunk.size());
                const Value cb = p->onData;
                rt.callback(cb, {view});
                continue;
            }
            p->reading = false;
            rearm(*p);
            const Value cb = p->onData;
            rt.callback(cb, {error ? Value(-error) : Value::null()});
            return;
        }
        std::lock_guard<std::mutex> lock(reader->lock);
        reader->posted = false;
    }

    void submitRead(Pipe& p)
    {
        if (!p.readBuffer)
            p.readBuffer.reset(new unsigned char[65536]);
        p.readOp.reset();
        std::shared_ptr<Pipe> self = p.shared_from_this();
        std::weak_ptr<Io> weak = shared_from_this();
        p.readOp.done = [self, weak](unsigned long bytes, unsigned long error) {
            self->readBusy = false;
            auto io = weak.lock();
            if (!io || self->closed)
                return;
            io->onRead(*self, bytes, error);
        };
        p.readBusy = true;
        // No completion comes for a call that failed: its error goes out on a later turn, as a completion would.
        if (!::ReadFile(p.h, p.readBuffer.get(), 65536, nullptr, &p.readOp) && ::GetLastError() != ERROR_IO_PENDING)
            rt.loop().postCompletion(&p.readOp, 0, ::GetLastError());
    }

    void onRead(Pipe& p, unsigned long bytes, unsigned long error)
    {
        if (!p.reading)
            return;
        if (error || bytes == 0) {
            p.reading = false;
            rearm(p);
            const Value cb = p.onData;
            const bool atEnd = !error || error == ERROR_BROKEN_PIPE || error == ERROR_HANDLE_EOF;
            rt.callback(cb, {atEnd ? Value::null() : Value(-sys::errnoOfWin32(error))});
            return;
        }
        Value view = rt.context().newUint8ArrayUncleared(std::size_t(bytes));
        std::memcpy(view.bytes().data, p.readBuffer.get(), std::size_t(bytes));
        const Value cb = p.onData;
        std::shared_ptr<Pipe> keep = p.shared_from_this();
        rt.callback(cb, {view});
        if (keep->reading && !keep->closed && !keep->readBusy)
            submitRead(*keep);
    }

    void flushWrites(int fd)
    {
        auto it = pipes.find(fd);
        if (it == pipes.end())
            return;
        std::shared_ptr<Pipe> p = it->second;
        if (p->overlapped) {
            if (!p->writeBusy)
                submitWrite(*p);
            return;
        }
        // Not overlapped: each write goes out now, all of it (a console or a pipe the process was given).
        while (!p->writes.empty() && !p->closed) {
            Pipe::Pending w = std::move(p->writes.front());
            p->writes.pop_front();
            int e = 0;
            while (w.offset < w.data.size()) {
                DWORD n = 0;
                if (!::WriteFile(p->h, w.data.data() + w.offset, DWORD(std::min<std::size_t>(w.data.size() - w.offset, 1u << 30)), &n, nullptr)) {
                    e = sys::errnoOfWin32(::GetLastError());
                    break;
                }
                w.offset += n;
            }
            if (p->writes.empty())
                rearm(*p);
            if (w.cb.isFunction())
                rt.callback(w.cb, {e ? Value(-e) : Value::null()});
        }
    }

    void submitWrite(Pipe& p)
    {
        if (p.writes.empty() || p.closed) {
            rearm(p);
            return;
        }
        Pipe::Pending& w = p.writes.front();
        p.writeOp.reset();
        std::shared_ptr<Pipe> self = p.shared_from_this();
        std::weak_ptr<Io> weak = shared_from_this();
        p.writeOp.done = [self, weak](unsigned long bytes, unsigned long error) {
            self->writeBusy = false;
            auto io = weak.lock();
            if (!io || self->closed)
                return;
            io->onWritten(*self, bytes, error);
        };
        p.writeBusy = true;
        const DWORD ask = DWORD(std::min<std::size_t>(w.data.size() - w.offset, 1u << 30));
        if (!::WriteFile(p.h, w.data.data() + w.offset, ask, nullptr, &p.writeOp) && ::GetLastError() != ERROR_IO_PENDING)
            rt.loop().postCompletion(&p.writeOp, 0, ::GetLastError());
    }

    void onWritten(Pipe& p, unsigned long bytes, unsigned long error)
    {
        if (error) {
            // Every write waiting fails with this error.
            std::deque<Pipe::Pending> failed;
            failed.swap(p.writes);
            rearm(p);
            const int e = sys::errnoOfWin32(error);
            for (Pipe::Pending& f : failed)
                if (f.cb.isFunction())
                    rt.callback(f.cb, {Value(-e)});
            return;
        }
        Pipe::Pending& w = p.writes.front();
        w.offset += bytes;
        if (w.offset < w.data.size()) {
            submitWrite(p);
            return;
        }
        const Value cb = w.cb;
        p.writes.pop_front();
        std::shared_ptr<Pipe> keep = p.shared_from_this();
        if (cb.isFunction())
            rt.callback(cb, {Value::null()});
        if (!keep->closed && !keep->writeBusy)
            submitWrite(*keep);
    }

    void close(int fd)
    {
        if (const auto pty = ptys().find(fd); pty != ptys().end()) {
            pty->second.slaveClosed = true;
            if (pty->second.children == 0)
                closePty(fd);
            return;
        }
        for (const auto& [id, pty] : ptys())
            if (pty.readFd == fd) {
                closePty(id);  // the master: a hangup
                break;
            }
        auto it = pipes.find(fd);
        if (it != pipes.end()) {
            std::shared_ptr<Pipe> p = it->second;
            p->closed = true;
            if (p->overlapped && (p->readBusy || p->writeBusy))
                ::CancelIoEx(p->h, nullptr);  // each completes, aborted; its closure holds the Pipe until then
            if (p->refHeld)
                rt.unref();
            p->refHeld = false;
            p->onData = Value();
            p->writes.clear();
            pipes.erase(it);
        }
        overlappedFds.erase(fd);
        // A thread blocked reading the descriptor keeps its handle; it ends with the read.
        if (fd > 2)
            ::_close(fd);
    }
};

#else

struct Pipe
{
    int fd = -1;
    std::unique_ptr<net::FdWatcher> watcher;
    Value onData;
    bool reading = false;
    bool refHeld = false;
    bool unrefd = false;     ///< the program let go of it (readRef): it does not hold the loop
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
    std::unique_ptr<unsigned char[]> scratch;  // (`readSome`)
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
        const bool wantRef = events != 0 && !p.unrefd;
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
                // (epoll refuses a regular file with EPERM, kqueue refuses /dev/null with EINVAL.)
                if (e.code().value() != EPERM && e.code().value() != EINVAL)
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
            constexpr std::size_t kScratch = 65536;
            if (!scratch)
                scratch.reset(new unsigned char[kScratch]);
            const ssize_t n = ::read(fd, scratch.get(), kScratch);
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
            Value view = rt.context().newUint8ArrayUncleared(std::size_t(n));
            std::memcpy(view.bytes().data, scratch.get(), std::size_t(n));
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

#endif

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

std::string_view viewOf(const Value& v)
{
    const Value::Bytes b = v.bytes();
    return std::string_view(reinterpret_cast<const char*>(b.data), b.size);
}
std::string bytesOrString(const Value& v)
{
    if (v.isString())
        return wellFormedUtf8(v);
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
    s.controllingTty = o.get("ctty").toBool();
    const Value extra = o.get("extra");  // descriptors for the child's 3, 4 and up (POSIX)
    if (!extra.isNullish())
        for (std::uint32_t i = 0, n = extra.length(); i < n; ++i)
            s.extraFds.push_back(extra.get(i).toInt());
    s.verbatimArguments = o.get("verbatim").toBool();
    if (o.get("uid").isNumber())
        s.uid = o.get("uid").toInt();
    if (o.get("gid").isNumber())
        s.gid = o.get("gid").toInt();
    return s;
}

#if defined(_WIN32)

/// A child's exit: a wait on its process handle in the system's thread pool, which posts to the loop.
struct ExitWatch
{
    Runtime* rt = nullptr;
    int pid = -1;
    HANDLE wait = nullptr;
    net::Completion exited;
    Value onExit;
    int pty = 0;  ///< the pseudo console the child is on, else 0
};

void finishExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all)
{
    if (w->wait)
        ::UnregisterWaitEx(w->wait, nullptr);
    w->wait = nullptr;
    if (w->pty)
        ptyChildEnded(w->pty);
    sys::ChildStatus st;
    sys::waitChild(w->pid, true, st);
    all.erase(w->pid);
    w->rt->unref();
    const Value cb = w->onExit;
    w->rt->callback(cb, {st.signal ? Value::null() : Value(st.exitCode), st.signal ? Value(st.signal) : Value::null()});
}

void CALLBACK processEnded(void* context, BOOLEAN)
{
    auto* w = static_cast<ExitWatch*>(context);
    w->rt->loop().postCompletion(&w->exited, 0, 0);
}

#else

/// A child's exit, watched on its pidfd (or, without one, asked every 20 ms).
struct ExitWatch
{
    Runtime* rt = nullptr;
    int pid = -1;
    int pidFd = -1;
    std::unique_ptr<net::FdWatcher> watcher;
    Value onExit;
};

void finishExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all, const sys::ChildStatus* seen = nullptr);

void pollExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all)
{
    sys::ChildStatus st;
    const int error = sys::waitChild(w->pid, false, st);
    if (error == 0 && !st.exited) {
        w->rt->loop().addTimer(std::chrono::milliseconds(20), [w, &all] { pollExit(w, all); });
        return;
    }
    // (The wait above took the status: a second wait would not find the child.)
    finishExit(w, all, error == 0 ? &st : nullptr);
}

void finishExit(std::shared_ptr<ExitWatch> w, std::map<int, std::shared_ptr<ExitWatch>>& all, const sys::ChildStatus* seen)
{
    sys::ChildStatus st;
    if (seen)
        st = *seen;
    else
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

#endif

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
#if defined(_WIN32)
            p->closed = true;
#else
            p->watcher->stop();
            p->watcher.reset();
#endif
            p->onData = Value();
            p->writes.clear();
        }
        io->pipes.clear();
        for (auto& [pid, w] : *exits) {
#if defined(_WIN32)
            if (w->wait)
                ::UnregisterWaitEx(w->wait, INVALID_HANDLE_VALUE);
            w->wait = nullptr;
            w->exited.done = nullptr;
#else
            if (w->watcher)
                w->watcher->stop();
            w->watcher.reset();
#endif
            w->onExit = Value();
        }
        exits->clear();
    });

    def(ctx, n, "readStart", [io](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        Pipe& p = io->pipe(fd);
        p.onData = io->rt.kept(ci.arg(1));
        p.reading = true;
        io->rearm(p);
#if defined(_WIN32)
        // What a reader thread read while the program had paused.
        if (p.reader)
            io->deliverThreadReads(fd);
#endif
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
        const Value data = ci.arg(1);
#if !defined(_WIN32)
        // Most writes go out now, from where the bytes are. (An error comes again below.)
        std::string_view bytes = data.isString() ? data.latin1() : viewOf(data);
        if (p.writes.empty() && !bytes.empty() && (!data.isString() || isAscii(bytes))) {
            ssize_t n;
            do
                n = ::write(fd, bytes.data(), bytes.size());
            while (n < 0 && errno == EINTR);
            if (n > 0)
                bytes.remove_prefix(std::size_t(n));
            if (bytes.empty()) {
                const Value cb = ci.arg(2);
                if (cb.isFunction())
                    io->rt.callback(cb, {Value::null()});
                return Value::undefined();
            }
            w.data = bytes;
        } else {
            w.data = bytesOrString(data);
        }
#else
        w.data = bytesOrString(data);
#endif
        w.cb = io->rt.kept(ci.arg(2));
        const bool idle = p.writes.empty();
        p.writes.push_back(std::move(w));
#if defined(_WIN32)
        io->rearm(p);
#endif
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
#if defined(_WIN32)
        // Not inherited: a child gets its end as a standard handle (sys::spawnChild duplicates it).
        HANDLE r = nullptr, w = nullptr;
        if (!::CreatePipe(&r, &w, nullptr, 65536))
            return Value(-sys::errnoOfWin32(::GetLastError()));
        fds[0] = ::_open_osfhandle(intptr_t(r), _O_RDONLY | _O_BINARY);
        fds[1] = ::_open_osfhandle(intptr_t(w), _O_WRONLY | _O_BINARY);
#elif defined(__APPLE__)
        // pipe2 is not in every macOS that the SDK builds for.
        if (::pipe(fds) != 0)
            return Value(-errno);
        ::fcntl(fds[0], F_SETFD, FD_CLOEXEC);
        ::fcntl(fds[1], F_SETFD, FD_CLOEXEC);
#else
        if (::pipe2(fds, O_CLOEXEC) != 0)
            return Value(-errno);
#endif
        Value out = ctx.array();
        out.push(Value(fds[0]));
        out.push(Value(fds[1]));
        return out;
    }, 0);

    def(ctx, n, "spawn", [&rt, &ctx, io, exits](CallInfo& ci) -> Value {
        sys::SpawnOptions o = spawnOptions(ci.arg(0));
#if defined(_WIN32)
        // A child whose stdin is a pseudo console's number (Bun.Terminal) is on that console.
        const auto pty = o.stdio[0] == sys::SpawnOptions::Stdio::Fd ? ptys().find(o.stdioFd[0]) : ptys().end();
        if (pty != ptys().end())
            o.pseudoConsole = pty->second.console;
#endif
        sys::SpawnResult r;
        if (const int e = sys::spawnChild(o, r))
            return Value(-e);
        auto w = std::make_shared<ExitWatch>();
        w->rt = &rt;
        w->pid = r.pid;
        w->onExit = io->rt.kept(ci.arg(1));
        (*exits)[r.pid] = w;
        rt.ref();
        auto& all = *exits;
#if defined(_WIN32)
        if (pty != ptys().end()) {
            w->pty = pty->first;
            ++pty->second.children;
        }
        for (int fd : {r.stdinFd, r.stdoutFd, r.stderrFd})
            if (fd >= 0)
                io->overlappedFds.insert(fd);
        w->exited.done = [w, &all](unsigned long, unsigned long) { finishExit(w, all); };
        if (!::RegisterWaitForSingleObject(&w->wait, HANDLE(sys::childHandle(r.pid)), processEnded, w.get(), INFINITE,
                                           WT_EXECUTEONLYONCE | WT_EXECUTEINWAITTHREAD)) {
            w->wait = nullptr;
            rt.loop().postCompletion(&w->exited, 0, 0);  // cannot wait: take its status now (it blocks until the end)
        }
#else
        (void)io;
        w->pidFd = r.pidFd;
        if (r.pidFd >= 0) {
            w->watcher = std::make_unique<net::FdWatcher>(rt.loop(), r.pidFd);
            w->watcher->start(net::FdWatcher::Readable, [w, &all](std::uint32_t) { finishExit(w, all); });
        } else {
            pollExit(w, all);
        }
#endif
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
#if defined(_WIN32)
        // A child of this process reports the signal it was ended with; another is only ended.
        const int pid = ci.arg(0).toInt(), signal = ci.arg(1).toInt();
        int e = sys::killChild(pid, signal);
        if (e == ESRCH && !sys::childHandle(pid))
            e = os::killProcess(pid, signal);
        return Value(e ? -e : 0);
#else
        return Value(::kill(pid_t(ci.arg(0).toInt()), ci.arg(1).toInt()) == 0 ? 0 : -errno);
#endif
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
        out.set("stdout", ownBytes(ctx, std::move(r.out)));
        out.set("stderr", ownBytes(ctx, std::move(r.err)));
        out.set("timedOut", Value(r.timedOut));
        out.set("overflow", Value(r.overflow));
        return out;
    }, 1);
    def(ctx, n, "readRef", [io](CallInfo& ci) -> Value {
        const auto it = io->pipes.find(ci.arg(0).toInt());
        if (it != io->pipes.end()) {
            it->second->unrefd = !ci.arg(1).toBool();
            io->rearm(*it->second);
        }
        return Value::undefined();
    }, 2);
#if defined(_WIN32)
    // A pseudo console: [the master's read end, the console's number, the master's write end] or -errno. The console
    // has no termios: its flags read as -ENOSYS, and a flag or raw mode set does nothing (the child sets its console's
    // modes itself).
    def(ctx, n, "ptyOpen", [&ctx](CallInfo& ci) -> Value {
        const PtyApi& api = ptyApi();
        if (!api.create)
            return Value(-ENOSYS);
        HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
        if (!::CreatePipe(&inRead, &inWrite, nullptr, 0))
            return Value(-sys::errnoOfWin32(::GetLastError()));
        if (!::CreatePipe(&outRead, &outWrite, nullptr, 0)) {
            const DWORD e = ::GetLastError();
            ::CloseHandle(inRead);
            ::CloseHandle(inWrite);
            return Value(-sys::errnoOfWin32(e));
        }
        void* console = nullptr;
        const HRESULT hr = api.create(COORD{SHORT(ci.arg(0).toInt()), SHORT(ci.arg(1).toInt())}, inRead, outWrite, 0, &console);
        // (The console has its own copies of its ends.)
        ::CloseHandle(inRead);
        ::CloseHandle(outWrite);
        if (FAILED(hr)) {
            ::CloseHandle(inWrite);
            ::CloseHandle(outRead);
            return Value(-sys::errnoOfWin32(DWORD(HRESULT_CODE(hr))));
        }
        static int nextId = 1 << 20;  // (above every descriptor)
        const int id = nextId++;
        Pty& pty = ptys()[id];
        pty.console = console;
        pty.readFd = ::_open_osfhandle(intptr_t(outRead), _O_RDONLY | _O_BINARY);
        pty.writeFd = ::_open_osfhandle(intptr_t(inWrite), _O_WRONLY | _O_BINARY);
        Value out = ctx.array();
        out.push(Value(pty.readFd));
        out.push(Value(id));
        out.push(Value(pty.writeFd));
        return out;
    }, 2);
    def(ctx, n, "ptyResize", [](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        for (const auto& [id, pty] : ptys())
            if (pty.readFd == fd) {
                const HRESULT hr = ptyApi().resize(pty.console, COORD{SHORT(ci.arg(1).toInt()), SHORT(ci.arg(2).toInt())});
                return Value(FAILED(hr) ? -EINVAL : 0);
            }
        return Value(-EBADF);
    }, 3);
    def(ctx, n, "ptyFlags", [](CallInfo&) -> Value { return Value(-ENOSYS); }, 1);
    def(ctx, n, "ptySetFlag", [](CallInfo&) -> Value { return Value(0); }, 3);
    def(ctx, n, "ptyRaw", [](CallInfo&) -> Value { return Value(0); }, 2);
#else
    // A descriptor that readStart and write may use: its reads and writes do not wait.
    def(ctx, n, "nonblock", [](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        return Value(::fcntl(fd, F_SETFL, ::fcntl(fd, F_GETFL) | O_NONBLOCK) == 0 ? 0 : -errno);
    }, 1);
    // A pseudo-terminal with Bun's line settings: the system's defaults and BRKINT, IXANY, IMAXBEL and UTF-8 input.
    // The master does not block and neither end passes to a child by itself (spawn gives the slave as 0, 1 and 2).
    def(ctx, n, "ptyOpen", [&ctx](CallInfo& ci) -> Value {
        const int master = ::posix_openpt(O_RDWR | O_NOCTTY);
        if (master < 0)
            return Value(-errno);
        char name[128];
        int slave = -1;
#if defined(__APPLE__)
        const bool named = ::grantpt(master) == 0 && ::unlockpt(master) == 0 && ::ioctl(master, TIOCPTYGNAME, name) == 0;
#else
        const bool named = ::grantpt(master) == 0 && ::unlockpt(master) == 0 && ::ptsname_r(master, name, sizeof name) == 0;
#endif
        if (named)
            slave = ::open(name, O_RDWR | O_NOCTTY | O_CLOEXEC);
        if (slave < 0) {
            const int e = errno;
            ::close(master);
            return Value(-e);
        }
        ::fcntl(master, F_SETFD, FD_CLOEXEC);
        ::fcntl(master, F_SETFL, ::fcntl(master, F_GETFL) | O_NONBLOCK);
        struct termios t;
        if (::tcgetattr(slave, &t) == 0) {
            t.c_iflag |= BRKINT | IXANY | IMAXBEL;
            t.c_cflag |= HUPCL;
#if defined(IUTF8)
            t.c_iflag |= IUTF8;
#endif
#if defined(__APPLE__)
            t.c_lflag |= ECHOK;  // (not in the defaults of a macOS pseudo-terminal; Bun has it)
#endif
            ::tcsetattr(slave, TCSANOW, &t);
        }
        struct winsize size = {};
        size.ws_col = static_cast<unsigned short>(ci.arg(0).toInt());
        size.ws_row = static_cast<unsigned short>(ci.arg(1).toInt());
        ::ioctl(master, TIOCSWINSZ, &size);
        Value out = ctx.array();
        out.push(Value(master));
        out.push(Value(slave));
        return out;
    }, 2);
    def(ctx, n, "ptyResize", [](CallInfo& ci) -> Value {
        struct winsize size = {};
        size.ws_col = static_cast<unsigned short>(ci.arg(1).toInt());
        size.ws_row = static_cast<unsigned short>(ci.arg(2).toInt());
        return Value(::ioctl(ci.arg(0).toInt(), TIOCSWINSZ, &size) == 0 ? 0 : -errno);
    }, 3);
    // The termios flag words: [input, output, local, control].
    def(ctx, n, "ptyFlags", [&ctx](CallInfo& ci) -> Value {
        struct termios t;
        if (::tcgetattr(ci.arg(0).toInt(), &t) != 0)
            return Value(-errno);
        Value out = ctx.array();
        for (const tcflag_t f : {t.c_iflag, t.c_oflag, t.c_lflag, t.c_cflag})
            out.push(Value(double(f)));
        return out;
    }, 1);
    def(ctx, n, "ptySetFlag", [](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        struct termios t;
        if (::tcgetattr(fd, &t) != 0)
            return Value(-errno);
        tcflag_t* const words[4] = {&t.c_iflag, &t.c_oflag, &t.c_lflag, &t.c_cflag};
        *words[ci.arg(1).toInt() & 3] = tcflag_t(ci.arg(2).toDouble());
        return Value(::tcsetattr(fd, TCSANOW, &t) == 0 ? 0 : -errno);
    }, 3);
    // Raw mode as Bun sets it: no line editing, echo, signals or input translation; output processing stays.
    def(ctx, n, "ptyRaw", [](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        struct termios t;
        if (::tcgetattr(fd, &t) != 0)
            return Value(-errno);
        const tcflag_t input = BRKINT | ICRNL | IXON, local = ISIG | ICANON | ECHO | IEXTEN;
        if (ci.arg(1).toBool()) {
            t.c_iflag &= ~input;
            t.c_lflag &= ~local;
            t.c_cc[VMIN] = 1;
            t.c_cc[VTIME] = 0;
        } else {
            t.c_iflag |= input;
            t.c_lflag |= local;
        }
        return Value(::tcsetattr(fd, TCSANOW, &t) == 0 ? 0 : -errno);
    }, 2);
#endif
    def(ctx, n, "which", [&ctx](CallInfo& ci) -> Value {
        const std::string found = sys::findProgram(ci.arg(0).toString(), ci.arg(1).toString());
        return found.empty() ? Value::null() : ctx.str(found);
    }, 2);
}

}  // namespace pechka
