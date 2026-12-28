// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// What node:fs needs besides natives_fs.cpp (js/internal/fs_extra.js), as native.fsx:
//   fchmod(fd, mode), fchown(fd, uid, gid), futimes(fd, atimeSeconds, mtimeSeconds) -> 0 | -errno
//   statfs(path) -> [type, bsize, frsize, blocks, bfree, bavail, files, ffree] | -errno
//   watchOpen(onEvent(wd, mask, name)) -> id | -errno     a watcher (inotify); it holds the loop open
//   watchAdd(id, path, recursive) -> wd | -errno           one more file or directory in it
//   watchRef(id, on), watchClose(id)
// What is missing gives -ENOSYS.
// On macOS a watcher is one FSEvents stream. It gives inotify's mask bits, and the name is the path under the watched
// directory. The stream sees the directories below by itself: a second watchAdd gives -EEXIST.
// On Windows a watcher is a thread that waits on ReadDirectoryChangesW, as macOS's stream does: the same mask bits, the
// name with '\' as Node gives it there, and -EEXIST for a second watchAdd. A file is watched through its directory.
#include <cerrno>
#include <cstring>
#include <map>
#include <memory>
#include <string>

#if defined(_WIN32)
#include <windows.h>
#include <io.h>
#include <cstdint>
#include <thread>
#include <utility>
#include <vector>

#include "sys/errno.hpp"
#else
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/time.h>
#include <unistd.h>
#endif
#if defined(__linux__)
#include <fcntl.h>
#include <sys/inotify.h>
#include <sys/vfs.h>
#endif
#if defined(__APPLE__)
#include <climits>
#include <cstdlib>
#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <utility>
#include <vector>
#endif

#include "net/io_loop.hpp"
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

#if defined(_WIN32)
std::wstring wide(const std::string& s)
{
    std::wstring w(s.size(), L'\0');
    w.resize(std::size_t(::MultiByteToWideChar(CP_UTF8, 0, s.data(), int(s.size()), w.data(), int(w.size()))));
    return w;
}

std::string utf8(const wchar_t* s, std::size_t n)
{
    std::string out(n * 3, '\0');
    out.resize(std::size_t(::WideCharToMultiByte(CP_UTF8, 0, s, int(n), out.data(), int(out.size()), nullptr, nullptr)));
    return out;
}

struct Watch : std::enable_shared_from_this<Watch>
{
    Runtime* rt = nullptr;
    HANDLE dir = INVALID_HANDLE_VALUE;
    HANDLE stop = nullptr;  ///< set: the thread ends
    std::thread thread;
    std::wstring file;  ///< the name of the watched file in `dir`; empty for a directory
    bool recursive = false;
    Value onEvent;
    bool reffed = true;

    /// On the thread: each change goes to the loop with inotify's bits, until `stop` or an error (the end of `dir`).
    void run()
    {
        alignas(DWORD) static thread_local unsigned char buffer[65536];
        OVERLAPPED ov{};
        ov.hEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
        const DWORD filter = FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_ATTRIBUTES |
                             FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_CREATION | FILE_NOTIFY_CHANGE_SECURITY;
        for (;;) {
            std::vector<std::pair<double, std::string>> events;
            DWORD got = 0;
            bool end = !::ReadDirectoryChangesW(dir, buffer, sizeof buffer, recursive, filter, nullptr, &ov, nullptr);
            if (!end) {
                const HANDLE both[2] = {stop, ov.hEvent};
                if (::WaitForMultipleObjects(2, both, FALSE, INFINITE) == WAIT_OBJECT_0) {
                    ::CancelIoEx(dir, &ov);
                    ::GetOverlappedResult(dir, &ov, &got, TRUE);
                    break;
                }
                end = !::GetOverlappedResult(dir, &ov, &got, FALSE) && ::GetLastError() != ERROR_NOTIFY_ENUM_DIR;
            }
            if (end) {
                events.emplace_back(double(0x400), std::string());  // the directory is gone: delete self
            } else if (got == 0) {
                if (file.empty())
                    events.emplace_back(double(0x2), std::string());  // too many changes to tell
            } else {
                for (DWORD at = 0;;) {
                    const auto* e = reinterpret_cast<const FILE_NOTIFY_INFORMATION*>(buffer + at);
                    const std::size_t length = e->FileNameLength / sizeof(wchar_t);
                    static constexpr unsigned bits[] = {0, 0x100, 0x200, 0x2, 0x40, 0x80};  // added, removed, modified, renamed from, to
                    const unsigned mask = e->Action < 6 ? bits[e->Action] : 0x2u;
                    if (file.empty())
                        events.emplace_back(double(mask), utf8(e->FileName, length));
                    else if (length == file.size() &&
                             ::CompareStringOrdinal(e->FileName, int(length), file.data(), int(length), TRUE) == CSTR_EQUAL)
                        events.emplace_back(double(mask), std::string());
                    if (!e->NextEntryOffset)
                        break;
                    at += e->NextEntryOffset;
                }
            }
            if (!events.empty())
                rt->loop().tryPost([rt = rt, weak = weak_from_this(), events = std::move(events)] {
                    for (const auto& e : events) {
                        const auto watch = weak.lock();
                        if (!watch || !watch->stop)
                            return;
                        rt->callback(watch->onEvent, {Value(1), Value(e.first), rt->context().str(e.second)});
                    }
                });
            if (end)
                break;
        }
        ::CloseHandle(ov.hEvent);
    }

    void close()
    {
        if (!stop)
            return;
        ::SetEvent(stop);
        if (thread.joinable())
            thread.join();
        ::CloseHandle(stop);
        stop = nullptr;
        if (dir != INVALID_HANDLE_VALUE)
            ::CloseHandle(dir);
        dir = INVALID_HANDLE_VALUE;
    }
    ~Watch() { close(); }
};
#elif defined(__linux__)
struct Watch
{
    int fd = -1;
    std::unique_ptr<net::FdWatcher> watcher;
    Value onEvent;
    bool reffed = true;
};
#elif defined(__APPLE__)
/// The functions of FSEvents. CoreServices is loaded at the first watch, not at every start.
struct FsEvents
{
    using Callback = void (*)(const void*, void* info, std::size_t count, void* paths, const std::uint32_t* flags, const std::uint64_t* ids);
    struct Context
    {
        long version;
        void* info;
        void* retain;
        void* release;
        void* describe;
    };
    void* (*create)(const void*, Callback, Context*, const void* paths, std::uint64_t since, double latency, std::uint32_t flags) = nullptr;
    void (*setQueue)(void*, dispatch_queue_t) = nullptr;
    unsigned char (*start)(void*) = nullptr;
    void (*stop)(void*) = nullptr;
    void (*invalidate)(void*) = nullptr;
    void (*release)(void*) = nullptr;
    std::uint64_t (*currentId)() = nullptr;
    const void* (*string)(const void*, const char*, std::uint32_t) = nullptr;
    const void* (*array)(const void*, const void**, long, const void*) = nullptr;
    void (*cfRelease)(const void*) = nullptr;
    const void* arrayCallbacks = nullptr;
    bool ok = false;

    FsEvents()
    {
        void* lib = ::dlopen("/System/Library/Frameworks/CoreServices.framework/CoreServices", RTLD_LAZY);
        if (!lib)
            return;
        auto get = [lib](auto& fn, const char* symbol) { fn = reinterpret_cast<std::decay_t<decltype(fn)>>(::dlsym(lib, symbol)); };
        get(create, "FSEventStreamCreate");
        get(setQueue, "FSEventStreamSetDispatchQueue");
        get(start, "FSEventStreamStart");
        get(stop, "FSEventStreamStop");
        get(invalidate, "FSEventStreamInvalidate");
        get(release, "FSEventStreamRelease");
        get(currentId, "FSEventsGetCurrentEventId");
        get(string, "CFStringCreateWithCString");
        get(array, "CFArrayCreate");
        get(cfRelease, "CFRelease");
        get(arrayCallbacks, "kCFTypeArrayCallBacks");
        ok = create && setQueue && start && stop && invalidate && release && currentId && string && array && cfRelease && arrayCallbacks;
    }
};

struct Watch;

/// What the stream's thread reads. Nothing here changes while the stream runs.
struct Feed
{
    Runtime* rt = nullptr;
    std::weak_ptr<Watch> watch;
    std::string root;  ///< the real path: of a directory with '/' at its end, or of a file
    bool file = false;
    bool recursive = false;
    struct timespec since = {};  ///< when the watch began
};

struct Watch
{
    const FsEvents* api = nullptr;
    void* stream = nullptr;
    dispatch_queue_t queue = nullptr;
    Feed feed;
    Value onEvent;
    bool reffed = true;

    void close()
    {
        if (!stream)
            return;
        api->stop(stream);
        api->invalidate(stream);
        // (A callback that runs now ends before the stream and the feed go.)
        dispatch_sync_f(queue, nullptr, [](void*) {});
        api->release(stream);
        dispatch_release(queue);
        stream = nullptr;
    }
    ~Watch() { close(); }
};

/// On the stream's thread: FSEvents' flags become inotify's bits, and the events go to the loop.
void feedEvents(const void*, void* info, std::size_t count, void* paths, const std::uint32_t* flags, const std::uint64_t*)
{
    constexpr std::uint32_t kCreated = 0x100, kRemoved = 0x200, kRenamed = 0x800, kIsDir = 0x20000;
    constexpr std::uint32_t kChanged = 0x400 | 0x1000 | 0x2000 | 0x4000 | 0x8000;  // metadata, data, Finder data, owner, attributes
    const Feed& feed = *static_cast<const Feed*>(info);
    std::vector<std::pair<double, std::string>> events;
    for (std::size_t i = 0; i < count; ++i) {
        const std::string path = static_cast<char**>(paths)[i];
        const std::uint32_t f = flags[i];
        std::uint32_t mask = (f & kCreated ? 0x100u : 0) | (f & kRemoved ? 0x200u : 0) | (f & kRenamed ? 0x40u : 0) | (f & kChanged ? 0x2u : 0);
        // (A stream also gives what happened shortly before it began. Each change of a file sets its change time.)
        struct stat st;
        if (::lstat(path.c_str(), &st) == 0 && (st.st_ctimespec.tv_sec < feed.since.tv_sec ||
                                                (st.st_ctimespec.tv_sec == feed.since.tv_sec && st.st_ctimespec.tv_nsec < feed.since.tv_nsec)))
            continue;
        std::string name;
        if (feed.file) {
            if (path != feed.root)
                continue;
        } else if (path.size() + 1 == feed.root.size() && feed.root.compare(0, path.size(), path) == 0) {
            // The watched directory itself: only its end is an event (delete self, move self).
            mask = (f & kRemoved ? 0x400u : 0) | (f & kRenamed ? 0x800u : 0);
        } else if (path.compare(0, feed.root.size(), feed.root) == 0) {
            name = path.substr(feed.root.size());
            if (!feed.recursive && name.find('/') != std::string::npos)
                continue;
        } else {
            continue;
        }
        if (mask)
            events.emplace_back(double(mask | (f & kIsDir ? 0x40000000u : 0)), std::move(name));
    }
    if (events.empty())
        return;
    Runtime* const rt = feed.rt;
    rt->loop().tryPost([rt, weak = feed.watch, events = std::move(events)] {
        const auto watch = weak.lock();
        for (const auto& e : events) {
            if (!watch || !watch->stream)
                return;
            rt->callback(watch->onEvent, {Value(1), Value(e.first), rt->context().str(e.second)});
        }
    });
}
#endif

}  // namespace

void installFsMoreNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("fsx", n);
#if defined(_WIN32)
    // As Node on Windows: only the owner's write bit counts (without it the file is read-only), and fchown does nothing.
    def(ctx, n, "fchmod", [](CallInfo& ci) -> Value {
        const HANDLE h = HANDLE(::_get_osfhandle(ci.arg(0).toInt()));
        if (h == INVALID_HANDLE_VALUE)
            return Value(-EBADF);
        FILE_BASIC_INFO info{};
        if (!::GetFileInformationByHandleEx(h, FileBasicInfo, &info, sizeof info))
            return Value(-EPERM);
        const DWORD a = info.FileAttributes;
        info.FileAttributes = (ci.arg(1).toInt() & 0200) ? (a & ~DWORD(FILE_ATTRIBUTE_READONLY)) : (a | FILE_ATTRIBUTE_READONLY);
        if (info.FileAttributes == 0)
            info.FileAttributes = FILE_ATTRIBUTE_NORMAL;
        if (info.FileAttributes == a)
            return Value(0);
        return Value(::SetFileInformationByHandle(h, FileBasicInfo, &info, sizeof info) ? 0 : -EPERM);
    }, 2);
    def(ctx, n, "fchown", [](CallInfo& ci) -> Value {
        return Value(HANDLE(::_get_osfhandle(ci.arg(0).toInt())) == INVALID_HANDLE_VALUE ? -EBADF : 0);
    }, 3);
    def(ctx, n, "futimes", [](CallInfo& ci) -> Value {
        const HANDLE h = HANDLE(::_get_osfhandle(ci.arg(0).toInt()));
        if (h == INVALID_HANDLE_VALUE)
            return Value(-EBADF);
        FILETIME times[2];
        for (int k = 0; k < 2; ++k) {
            // 100 ns units since 1601.
            const auto ticks = std::uint64_t(std::int64_t(ci.arg(k + 1).toDouble() * 1e7) + 116444736000000000LL);
            times[k].dwLowDateTime = DWORD(ticks);
            times[k].dwHighDateTime = DWORD(ticks >> 32);
        }
        return Value(::SetFileTime(h, nullptr, &times[0], &times[1]) ? 0 : -EPERM);
    }, 3);
    // As libuv on Windows: the disk's clusters (a file gives its directory's disk); no type, no file counts.
    def(ctx, n, "statfs", [&ctx](CallInfo& ci) -> Value {
        const std::string path = ci.arg(0).toString();
        std::wstring w(std::size_t(::MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, nullptr, 0)), L'\0');
        ::MultiByteToWideChar(CP_UTF8, 0, path.c_str(), -1, w.data(), int(w.size()));
        w.resize(w.size() ? w.size() - 1 : 0);
        const DWORD attributes = ::GetFileAttributesW(w.c_str());
        if (attributes == INVALID_FILE_ATTRIBUTES)
            return Value(::GetLastError() == ERROR_ACCESS_DENIED ? -EACCES : -ENOENT);
        if (!(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
            const std::size_t slash = w.find_last_of(L"\\/");
            w = slash == std::wstring::npos ? std::wstring(L".") : w.substr(0, slash + 1);
        }
        if (!w.empty() && w.back() != L'\\' && w.back() != L'/')
            w += L'\\';
        DWORD sectorsPerCluster = 0, bytesPerSector = 0, freeClusters = 0, clusters = 0;
        if (!::GetDiskFreeSpaceW(w.c_str(), &sectorsPerCluster, &bytesPerSector, &freeClusters, &clusters))
            return Value(-EIO);
        const double bsize = double(sectorsPerCluster) * double(bytesPerSector);
        Value out = ctx.array();
        for (const double v : {0.0, bsize, bsize, double(clusters), double(freeClusters), double(freeClusters), 0.0, 0.0})
            out.push(Value(v));
        return out;
    }, 1);
#else
    def(ctx, n, "fchmod", [](CallInfo& ci) -> Value {
        return Value(::fchmod(ci.arg(0).toInt(), mode_t(ci.arg(1).toInt())) == 0 ? 0 : -errno);
    }, 2);
    def(ctx, n, "fchown", [](CallInfo& ci) -> Value {
        return Value(::fchown(ci.arg(0).toInt(), uid_t(ci.arg(1).toDouble()), gid_t(ci.arg(2).toDouble())) == 0 ? 0 : -errno);
    }, 3);
    def(ctx, n, "futimes", [](CallInfo& ci) -> Value {
        struct timespec times[2];
        for (int k = 0; k < 2; ++k) {
            const double seconds = ci.arg(k + 1).toDouble();
            times[k].tv_sec = time_t(seconds);
            times[k].tv_nsec = long((seconds - double(times[k].tv_sec)) * 1e9);
        }
        return Value(::futimens(ci.arg(0).toInt(), times) == 0 ? 0 : -errno);
    }, 3);
    def(ctx, n, "statfs", [&ctx](CallInfo& ci) -> Value {
        Value out = ctx.array();
#if defined(__linux__)
        struct statfs s;
        if (::statfs(ci.arg(0).toString().c_str(), &s) != 0)
            return Value(-errno);
        const double type = double(s.f_type);
#else
        struct statvfs s;
        if (::statvfs(ci.arg(0).toString().c_str(), &s) != 0)
            return Value(-errno);
        const double type = 0;
#endif
        for (const double v : {type, double(s.f_bsize), double(s.f_frsize), double(s.f_blocks), double(s.f_bfree), double(s.f_bavail),
                               double(s.f_files), double(s.f_ffree)})
            out.push(Value(v));
        return out;
    }, 1);
#endif
#if defined(__linux__) || defined(__APPLE__) || defined(_WIN32)
    auto watches = std::make_shared<std::map<double, std::shared_ptr<Watch>>>();
    auto nextId = std::make_shared<double>(1);
    const auto find = [watches](const Value& id) -> std::shared_ptr<Watch> {
        const auto it = watches->find(id.toDouble());
        return it == watches->end() ? nullptr : it->second;
    };
    def(ctx, n, "watchRef", [&rt, find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        const bool on = ci.arg(1).toBool();
        if (w && w->reffed != on) {
            w->reffed = on;
            if (on)
                rt.ref();
            else
                rt.unref();
        }
        return Value::undefined();
    }, 2);
#endif
#if defined(_WIN32)
    def(ctx, n, "watchOpen", [&rt, watches, nextId](CallInfo& ci) -> Value {
        auto w = std::make_shared<Watch>();
        w->rt = &rt;
        w->onEvent = rt.kept(ci.arg(0));
        rt.ref();
        const double id = (*nextId)++;
        (*watches)[id] = w;
        return Value(id);
    }, 1);
    def(ctx, n, "watchAdd", [find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        if (!w)
            return Value(-EBADF);
        if (w->stop)
            return Value(-EEXIST);
        std::wstring path = wide(ci.arg(1).toString());
        const DWORD attributes = ::GetFileAttributesW(path.c_str());
        if (attributes == INVALID_FILE_ATTRIBUTES)
            return Value(-sys::errnoOfWin32(::GetLastError()));
        if (!(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
            const std::size_t slash = path.find_last_of(L"/\\");
            w->file = slash == std::wstring::npos ? path : path.substr(slash + 1);
            path = slash == std::wstring::npos ? L"." : slash == 0 || path[slash - 1] == L':' ? path.substr(0, slash + 1) : path.substr(0, slash);
        }
        w->recursive = w->file.empty() && ci.arg(2).toBool();
        w->dir = ::CreateFileW(path.c_str(), FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                               OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, nullptr);
        if (w->dir == INVALID_HANDLE_VALUE)
            return Value(-sys::errnoOfWin32(::GetLastError()));
        w->stop = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
        w->thread = std::thread([raw = w.get()] { raw->run(); });
        return Value(1);
    }, 3);
    def(ctx, n, "watchClose", [&rt, watches, find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        if (!w)
            return Value::undefined();
        w->close();
        if (w->reffed)
            rt.unref();
        watches->erase(ci.arg(0).toDouble());
        return Value::undefined();
    }, 1);
#elif defined(__linux__)
    def(ctx, n, "watchOpen", [&rt, watches, nextId](CallInfo& ci) -> Value {
        auto w = std::make_shared<Watch>();
        w->fd = ::inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
        if (w->fd < 0)
            return Value(-errno);
        w->onEvent = rt.kept(ci.arg(0));
        w->watcher = std::make_unique<net::FdWatcher>(rt.loop(), w->fd);
        std::weak_ptr<Watch> weak = w;
        w->watcher->start(net::FdWatcher::Readable, [&rt, weak](std::uint32_t) {
            alignas(struct inotify_event) char buf[4096];
            for (;;) {
                auto watch = weak.lock();
                if (!watch || watch->fd < 0)
                    return;
                const ssize_t got = ::read(watch->fd, buf, sizeof buf);
                if (got <= 0)
                    return;
                for (ssize_t at = 0; at < got;) {
                    const auto* ev = reinterpret_cast<const struct inotify_event*>(buf + at);
                    at += ssize_t(sizeof(struct inotify_event)) + ssize_t(ev->len);
                    rt.callback(watch->onEvent, {Value(ev->wd), Value(double(ev->mask)), rt.context().str(ev->len ? ev->name : "")});
                }
            }
        });
        rt.ref();
        const double id = (*nextId)++;
        (*watches)[id] = w;
        return Value(id);
    }, 1);
    def(ctx, n, "watchAdd", [find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        if (!w)
            return Value(-EBADF);
        const int wd = ::inotify_add_watch(w->fd, ci.arg(1).toString().c_str(),
                                           IN_MODIFY | IN_ATTRIB | IN_CREATE | IN_DELETE | IN_MOVED_FROM | IN_MOVED_TO | IN_DELETE_SELF | IN_MOVE_SELF);
        return Value(wd >= 0 ? wd : -errno);
    }, 2);
    def(ctx, n, "watchClose", [&rt, watches, find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        if (!w)
            return Value::undefined();
        w->watcher->stop();
        w->watcher.reset();
        ::close(w->fd);
        w->fd = -1;
        if (w->reffed)
            rt.unref();
        watches->erase(ci.arg(0).toDouble());
        return Value::undefined();
    }, 1);
#elif defined(__APPLE__)
    def(ctx, n, "watchOpen", [&rt, watches, nextId](CallInfo& ci) -> Value {
        static const FsEvents api;
        if (!api.ok)
            return Value(-ENOSYS);
        auto w = std::make_shared<Watch>();
        w->api = &api;
        w->onEvent = rt.kept(ci.arg(0));
        w->feed.rt = &rt;
        w->feed.watch = w;
        rt.ref();
        const double id = (*nextId)++;
        (*watches)[id] = w;
        return Value(id);
    }, 1);
    def(ctx, n, "watchAdd", [find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        if (!w)
            return Value(-EBADF);
        if (w->stream)
            return Value(-EEXIST);
        // (FSEvents gives real paths. A file is watched through its directory.)
        char real[PATH_MAX];
        struct stat st;
        if (!::realpath(ci.arg(1).toString().c_str(), real) || ::stat(real, &st) != 0)
            return Value(-errno);
        Feed& feed = w->feed;
        feed.root = real;
        feed.file = !S_ISDIR(st.st_mode);
        feed.recursive = ci.arg(2).toBool();
        ::clock_gettime(CLOCK_REALTIME, &feed.since);
        std::string watched = feed.root;
        if (feed.file)
            watched.resize(watched.rfind('/') ? watched.rfind('/') : 1);
        else if (feed.root.back() != '/')
            feed.root += '/';
        const FsEvents& api = *w->api;
        const void* path = api.string(nullptr, watched.c_str(), 0x08000100);  // UTF-8
        if (!path)
            return Value(-EINVAL);
        const void* paths = api.array(nullptr, &path, 1, api.arrayCallbacks);
        FsEvents::Context context = {0, &feed, nullptr, nullptr, nullptr};
        // Events from now on, each file's own (0x10), with no wait for the first one (0x2).
        w->stream = api.create(nullptr, feedEvents, &context, paths, api.currentId(), 0.05, 0x2 | 0x10);
        api.cfRelease(paths);
        api.cfRelease(path);
        if (!w->stream)
            return Value(-EINVAL);
        w->queue = dispatch_queue_create("pechka.fs.watch", nullptr);
        api.setQueue(w->stream, w->queue);
        if (!api.start(w->stream)) {
            api.invalidate(w->stream);
            api.release(w->stream);
            dispatch_release(w->queue);
            w->stream = nullptr;
            return Value(-EINVAL);
        }
        return Value(1);
    }, 3);
    def(ctx, n, "watchClose", [&rt, watches, find](CallInfo& ci) -> Value {
        auto w = find(ci.arg(0));
        if (!w)
            return Value::undefined();
        w->close();
        if (w->reffed)
            rt.unref();
        watches->erase(ci.arg(0).toDouble());
        return Value::undefined();
    }, 1);
#else
    const auto missing = [](CallInfo&) -> Value { return Value(-ENOSYS); };
    for (const char* name : {"watchOpen", "watchAdd", "watchRef", "watchClose"})
        def(ctx, n, name, missing, 0);
#endif
}

}  // namespace pechka
