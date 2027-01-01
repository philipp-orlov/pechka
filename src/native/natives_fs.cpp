// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The file system natives, on sys::fs. Each runs now, or on the pool when its last argument is a callback, which then
// gets (error, result). An error is a negative errno: the JavaScript side makes Node's error object of it.
#include <fcntl.h>
#if defined(_WIN32)
#include <windows.h>

#include "pechka/rt/os.hpp"
#else
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "pechka/rt/runtime.hpp"
#include "own_bytes.hpp"
#include "sys/fs.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

#if !defined(_WIN32)
/// The text of a system error as libuv has it, which is what Node and Bun print: the same on every system. Empty for
/// an error libuv does not name.
const char* uvText(int error)
{
    static const struct
    {
        int error;
        const char* text;
    } kTexts[] = {
#ifdef EPERM
        {EPERM, "operation not permitted"},
#endif
#ifdef ENOENT
        {ENOENT, "no such file or directory"},
#endif
#ifdef ESRCH
        {ESRCH, "no such process"},
#endif
#ifdef EINTR
        {EINTR, "interrupted system call"},
#endif
#ifdef EIO
        {EIO, "i/o error"},
#endif
#ifdef ENXIO
        {ENXIO, "no such device or address"},
#endif
#ifdef E2BIG
        {E2BIG, "argument list too long"},
#endif
#ifdef ENOEXEC
        {ENOEXEC, "exec format error"},
#endif
#ifdef EBADF
        {EBADF, "bad file descriptor"},
#endif
#ifdef EAGAIN
        {EAGAIN, "resource temporarily unavailable"},
#endif
#ifdef ENOMEM
        {ENOMEM, "not enough memory"},
#endif
#ifdef EACCES
        {EACCES, "permission denied"},
#endif
#ifdef EFAULT
        {EFAULT, "bad address in system call argument"},
#endif
#ifdef EBUSY
        {EBUSY, "resource busy or locked"},
#endif
#ifdef EEXIST
        {EEXIST, "file already exists"},
#endif
#ifdef EXDEV
        {EXDEV, "cross-device link not permitted"},
#endif
#ifdef ENODEV
        {ENODEV, "no such device"},
#endif
#ifdef ENOTDIR
        {ENOTDIR, "not a directory"},
#endif
#ifdef EISDIR
        {EISDIR, "illegal operation on a directory"},
#endif
#ifdef EINVAL
        {EINVAL, "invalid argument"},
#endif
#ifdef ENFILE
        {ENFILE, "file table overflow"},
#endif
#ifdef EMFILE
        {EMFILE, "too many open files"},
#endif
#ifdef ENOTTY
        {ENOTTY, "inappropriate ioctl for device"},
#endif
#ifdef ETXTBSY
        {ETXTBSY, "text file is busy"},
#endif
#ifdef EFBIG
        {EFBIG, "file too large"},
#endif
#ifdef ENOSPC
        {ENOSPC, "no space left on device"},
#endif
#ifdef ESPIPE
        {ESPIPE, "invalid seek"},
#endif
#ifdef EROFS
        {EROFS, "read-only file system"},
#endif
#ifdef EMLINK
        {EMLINK, "too many links"},
#endif
#ifdef EPIPE
        {EPIPE, "broken pipe"},
#endif
#ifdef ERANGE
        {ERANGE, "result too large"},
#endif
#ifdef ENAMETOOLONG
        {ENAMETOOLONG, "name too long"},
#endif
#ifdef ENOSYS
        {ENOSYS, "function not implemented"},
#endif
#ifdef ENOTEMPTY
        {ENOTEMPTY, "directory not empty"},
#endif
#ifdef ELOOP
        {ELOOP, "too many symbolic links encountered"},
#endif
#ifdef EUNATCH
        {EUNATCH, "protocol driver not attached"},
#endif
#ifdef ENODATA
        {ENODATA, "no data available"},
#endif
#ifdef ENONET
        {ENONET, "machine is not on the network"},
#endif
#ifdef EPROTO
        {EPROTO, "protocol error"},
#endif
#ifdef EOVERFLOW
        {EOVERFLOW, "value too large for defined data type"},
#endif
#ifdef EILSEQ
        {EILSEQ, "illegal byte sequence"},
#endif
#ifdef ENOTSOCK
        {ENOTSOCK, "socket operation on non-socket"},
#endif
#ifdef EDESTADDRREQ
        {EDESTADDRREQ, "destination address required"},
#endif
#ifdef EMSGSIZE
        {EMSGSIZE, "message too long"},
#endif
#ifdef EPROTOTYPE
        {EPROTOTYPE, "protocol wrong type for socket"},
#endif
#ifdef ENOPROTOOPT
        {ENOPROTOOPT, "protocol not available"},
#endif
#ifdef EPROTONOSUPPORT
        {EPROTONOSUPPORT, "protocol not supported"},
#endif
#ifdef ESOCKTNOSUPPORT
        {ESOCKTNOSUPPORT, "socket type not supported"},
#endif
#ifdef ENOTSUP
        {ENOTSUP, "operation not supported on socket"},
#endif
#ifdef EAFNOSUPPORT
        {EAFNOSUPPORT, "address family not supported"},
#endif
#ifdef EADDRINUSE
        {EADDRINUSE, "address already in use"},
#endif
#ifdef EADDRNOTAVAIL
        {EADDRNOTAVAIL, "address not available"},
#endif
#ifdef ENETDOWN
        {ENETDOWN, "network is down"},
#endif
#ifdef ENETUNREACH
        {ENETUNREACH, "network is unreachable"},
#endif
#ifdef ECONNABORTED
        {ECONNABORTED, "software caused connection abort"},
#endif
#ifdef ECONNRESET
        {ECONNRESET, "connection reset by peer"},
#endif
#ifdef ENOBUFS
        {ENOBUFS, "no buffer space available"},
#endif
#ifdef EISCONN
        {EISCONN, "socket is already connected"},
#endif
#ifdef ENOTCONN
        {ENOTCONN, "socket is not connected"},
#endif
#ifdef ESHUTDOWN
        {ESHUTDOWN, "cannot send after transport endpoint shutdown"},
#endif
#ifdef ETIMEDOUT
        {ETIMEDOUT, "connection timed out"},
#endif
#ifdef ECONNREFUSED
        {ECONNREFUSED, "connection refused"},
#endif
#ifdef EHOSTDOWN
        {EHOSTDOWN, "host is down"},
#endif
#ifdef EHOSTUNREACH
        {EHOSTUNREACH, "host is unreachable"},
#endif
#ifdef EALREADY
        {EALREADY, "connection already in progress"},
#endif
#ifdef EREMOTEIO
        {EREMOTEIO, "remote I/O error"},
#endif
#ifdef ECANCELED
        {ECANCELED, "operation canceled"},
#endif
#ifdef EFTYPE
        {EFTYPE, "inappropriate file type or format"},
#endif
    };
    for (const auto& t : kTexts)
        if (t.error == error)
            return t.text;
    return "";
}
#endif

/// What an operation found, on the pool: plain data, made into a Value on the loop thread.
struct Out
{
    enum Kind : std::uint8_t
    {
        None,
        Number,
        Text,        ///< `text` as a string
        Bytes,       ///< `text` as a Uint8Array
        Part,        ///< [number, `text` as a Uint8Array]
        MaybeText,   ///< `text` as a string, or undefined when empty
        Names,       ///< `names`
        TypedNames,  ///< [names, types]
        Stats,
    };
    int err = 0;
    Kind kind = None;
    double number = 0;
    std::string text;
    RawBytes raw;  ///< in place of `text`, for a large file
    std::vector<std::string> names;
    std::vector<std::uint8_t> types;
    sys::fs::Stat stat;
};

Value toValue(script::Context& ctx, Out& o)
{
    switch (o.kind) {
        case Out::None: return Value::undefined();
        case Out::Number: return Value(o.number);
        case Out::Text: return utf8String(ctx, o.raw ? std::string_view(o.raw.get(), o.raw.size) : std::string_view(o.text));
        case Out::MaybeText: return o.text.empty() ? Value::undefined() : utf8String(ctx, o.text);
        case Out::Part:
            o.kind = Out::Bytes;
            return ctx.array({Value(std::int32_t(o.number)), toValue(ctx, o)});
        case Out::Bytes: return o.raw ? ownBytes(ctx, std::move(o.raw)) : ownBytes(ctx, std::move(o.text));
        case Out::Names:
        case Out::TypedNames: {
            std::vector<Value> names;
            names.reserve(o.names.size());
            for (const std::string& n : o.names)
                names.push_back(ctx.text(n));
            Value list = ctx.array(names);
            if (o.kind == Out::Names)
                return list;
            std::vector<Value> types;
            types.reserve(o.types.size());
            for (std::uint8_t t : o.types)
                types.push_back(Value(std::int32_t(t)));
            return ctx.array({list, ctx.array(types)});
        }
        case Out::Stats: {
            const sys::fs::Stat& s = o.stat;
            return ctx.array({Value(double(s.dev)), Value(double(s.mode)), Value(double(s.nlink)), Value(double(s.uid)),
                              Value(double(s.gid)), Value(double(s.rdev)), Value(double(s.blksize)), Value(double(s.ino)),
                              Value(double(s.size)), Value(double(s.blocks)), Value(double(s.atimeNs) / 1e6),
                              Value(double(s.mtimeNs) / 1e6), Value(double(s.ctimeNs) / 1e6),
                              Value(double(s.birthtimeNs) / 1e6)});
        }
    }
    return Value::undefined();
}

/// Run `work` now, or on the pool when the argument at `cbIndex` is a function.
template <class Work>
Value run(Runtime& rt, CallInfo& ci, std::size_t cbIndex, Work work)
{
    const Value cb = ci.arg(cbIndex);
    if (!cb.isFunction()) {
        Out o;
        work(o);
        if (o.err)
            return Value(-o.err);
        return toValue(rt.context(), o);
    }
    auto out = std::make_shared<Out>();
    rt.runBlocking([out, work]() mutable { work(*out); },
                   [&rt, out, cb] {
                       script::Context& ctx = rt.context();
                       if (out->err) {
                           cb.call({Value(-out->err)});
                           return;
                       }
                       cb.call({Value::null(), toValue(ctx, *out)});
                   });
    return Value::undefined();
}

/// A search of a directory tree for the paths that one of some patterns has. The names of a pattern are plain text with `*` (any
/// characters) and `?` (one), or `**` (any directories, or none; at the end all that is below).
class TreeSearch
{
public:
    static constexpr std::size_t kMostNames = 63;
    std::vector<std::string> patterns;
    std::string root;    ///< with a slash at its end
    std::string shown;   ///< what the paths begin with
    bool dot = false, onlyFiles = true, follow = false, onlyDirectories = false;
    std::vector<std::string> found;

    void run()
    {
        for (const std::string& p : patterns) {
            std::vector<std::string_view>& names = split_.emplace_back();
            for (std::string_view rest = p;;) {
                const std::size_t slash = rest.find('/');
                names.push_back(rest.substr(0, slash));
                if (slash == std::string_view::npos)
                    break;
                rest.remove_prefix(slash + 1);
            }
        }
        std::vector<std::uint64_t> at;
        for (const std::vector<std::string_view>& names : split_)
            at.push_back(from(names, 0));
        visit("", at);
    }

private:
    /// The names of a pattern that can come next, a bit for each, when the one at `k` can.
    static std::uint64_t from(const std::vector<std::string_view>& names, std::size_t k) noexcept
    {
        std::uint64_t bits = 0;
        for (; k < names.size(); ++k) {
            bits |= std::uint64_t(1) << k;
            if (names[k] != "**")
                break;
        }
        return bits;
    }
    static bool nameMatches(std::string_view p, std::string_view s) noexcept
    {
        const auto within = [&](std::size_t i) { return i < s.size() && (static_cast<unsigned char>(s[i]) & 0xC0) == 0x80; };  // (a character)
        std::size_t i = 0, k = 0, star = std::string_view::npos, last = 0;
        while (i < s.size()) {
            if (k < p.size() && p[k] == '*') {
                star = ++k;
                last = i;
            } else if (k < p.size() && p[k] == '?' && !within(i)) {
                for (++i, ++k; within(i);)
                    ++i;
            } else if (k < p.size() && p[k] == s[i]) {
                ++i, ++k;
            } else if (star != std::string_view::npos) {
                k = star;
                i = ++last;
            } else {
                return false;
            }
        }
        while (k < p.size() && p[k] == '*')
            ++k;
        return k == p.size();
    }
    /// The directory `below`, where each pattern goes on with the names `at`.
    void visit(const std::string& below, const std::vector<std::uint64_t>& at)
    {
        std::vector<sys::fs::DirEntry> entries;
        if (sys::fs::readDirectory((root + below).c_str(), entries))
            return;
        std::string path = below;
        std::vector<std::uint64_t> next(at.size());
        for (const sys::fs::DirEntry& e : entries) {
            const std::string_view name = e.name;
            const bool hidden = !dot && name[0] == '.';
            bool matches = false, goesOn = false;
            for (std::size_t p = 0; p < split_.size(); ++p) {
                next[p] = 0;
                for (std::uint64_t bits = at[p]; bits; bits &= bits - 1) {
                    const std::size_t k = std::size_t(__builtin_ctzll(bits));
                    const std::string_view wanted = split_[p][k];
                    if (wanted == "**") {
                        if (hidden)
                            continue;
                        next[p] |= from(split_[p], k);
                        matches |= k + 1 == split_[p].size();
                    } else if ((!hidden || (!wanted.empty() && wanted[0] == '.')) && nameMatches(wanted, name)) {
                        next[p] |= from(split_[p], k + 1);
                        matches |= k + 1 == split_[p].size();
                    }
                }
                goesOn |= next[p] != 0;
            }
            if (!matches && !goesOn)
                continue;
            path.resize(below.size());
            path += name;
            bool isDirectory = e.type == sys::fs::EntryType::Directory, isFile = e.type == sys::fs::EntryType::File;
            if (struct stat st; e.type == sys::fs::EntryType::Symlink && follow && ::stat((root + path).c_str(), &st) == 0) {
                isDirectory = S_ISDIR(st.st_mode);
                isFile = S_ISREG(st.st_mode);
            }
            if (matches && (isFile || !onlyFiles) && (isDirectory || !onlyDirectories))
                found.push_back(shown + path);
            if (isDirectory && goesOn)
                visit(path + '/', next);
        }
    }

    std::vector<std::vector<std::string_view>> split_;
};

/// The real path of a deep path as the kernel has it for an open file: three calls, not one for each directory. False: ask
/// another way, also for the error.
bool kernelRealPath([[maybe_unused]] const std::string& path, [[maybe_unused]] std::string& out)
{
#if defined(__linux__)
    if (std::count(path.begin(), path.end(), '/') < 5 || path.size() != std::strlen(path.c_str()))
        return false;
    const int fd = ::open(path.c_str(), O_PATH | O_CLOEXEC);
    if (fd < 0)
        return false;
    char link[32], room[4096];
    std::snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
    const ssize_t n = ::readlink(link, room, sizeof room);
    ::close(fd);
    constexpr std::string_view kGone = " (deleted)";
    const std::string_view real(room, n > 0 ? std::size_t(n) : 0);
    if (n <= 0 || real.size() == sizeof room || real[0] != '/' ||
        (real.size() > kGone.size() && real.substr(real.size() - kGone.size()) == kGone))
        return false;
    out = real;
    return true;
#else
    return false;
#endif
}

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// The whole of a file into `out`, which is empty, or from kOwnBytes on into `raw`, memory that is not cleared before. A small
/// one is read with no look at its size.
int readFile(const std::string& path, std::string& out, RawBytes& raw)
{
#if !defined(_WIN32)
    int fd;
    do
        fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
    while (fd < 0 && errno == EINTR);
    if (fd < 0)
        return errno;
    char few[16384];
    std::size_t have = 0;
    int err = 0;
    // Reads into `room` until it is full (true), or the end or a fault (false).
    const auto fill = [&](char* to, std::size_t room) {
        while (have < room) {
            const ssize_t n = ::read(fd, to + have, room - have);
            if (n > 0) {
                have += std::size_t(n);
            } else if (n == 0 || errno != EINTR) {
                err = n < 0 ? errno : 0;
                return false;
            }
        }
        return true;
    };
    bool more = fill(few, sizeof few);
    struct stat now;
    const std::size_t size = more && ::fstat(fd, &now) == 0 && S_ISREG(now.st_mode) ? std::size_t(now.st_size) : 0;
    if (size < kOwnBytes) {
        out.assign(few, have);
        // (One byte more than the size, to see the end.)
        for (std::size_t room = std::max(size + 1, 2 * sizeof few); more; room *= 2) {
            out.resize(room);
            more = fill(out.data(), room);
        }
        ::close(fd);
        out.resize(have);
        return err;
    }
    for (std::size_t room = size; more; room += room / 2) {
        if (!raw.resize(room, have)) {
            err = ENOMEM;
            break;
        }
        char* const p = raw.get();
        if (have == sizeof few)
            std::memcpy(p, few, have);
#if defined(__linux__)
        // In huge pages: the first touch of each costs a fault.
        constexpr std::uintptr_t kHuge = std::uintptr_t(2) << 20;
        const std::uintptr_t from = (reinterpret_cast<std::uintptr_t>(p) + kHuge - 1) & ~(kHuge - 1);
        const std::uintptr_t to = (reinterpret_cast<std::uintptr_t>(p) + room) & ~(kHuge - 1);
        if (to > from)
            ::madvise(reinterpret_cast<void*>(from), to - from, MADV_HUGEPAGE);
#endif
#if defined(__APPLE__)
        // (Measured: the kernel's copy into memory that is in the cache, and there already, saves more than clearing it costs.)
        if (room < (std::size_t(8) << 20))
            std::memset(p + have, 0, room - have);
        else
            for (std::size_t i = have; i < room; i += 16384)
                p[i] = 0;
#endif
        more = fill(p, room);
        if (more) {
            // Exact-size probe on the stack so a 20 MiB file doesn't request 20 MiB + 1 bytes.
            char extra;
            ssize_t n;
            do
                n = ::read(fd, &extra, 1);
            while (n < 0 && errno == EINTR);
            if (n == 0) {
                more = false;
            } else if (n < 0) {
                err = errno;
                more = false;
            } else if (raw.resize(room + room / 2, have)) {
                raw.get()[have++] = extra;
            } else {
                err = ENOMEM;
                more = false;
            }
        }
    }
    ::close(fd);
    raw.size = have;
    return err;
#else
    (void)raw;
    return sys::fs::readFile(path.c_str(), out);
#endif
}

/// The whole of a file. One that is there already is written over and then cut to the new size, as Bun does: emptied
/// first, it would be a new file to some file systems (ext4), which then wait for the disk at its close. `quick`: a pipe or a
/// device, which may make its writer wait, is not opened: EAGAIN.
int writeFile(const std::string& path, const void* data, std::size_t size, unsigned mode, bool append, bool exclusive, bool quick = false)
{
#if !defined(_WIN32)
    if (!append && !exclusive) {
        struct stat was;
        if (quick && ::stat(path.c_str(), &was) == 0 && !S_ISREG(was.st_mode))
            return EAGAIN;
        int fd;
        do
            fd = ::open(path.c_str(), O_WRONLY | O_CREAT | O_CLOEXEC, mode_t(mode));
        while (fd < 0 && errno == EINTR);
        if (fd < 0)
            return errno;
        const bool regular = ::fstat(fd, &was) == 0 && S_ISREG(was.st_mode);
        std::size_t at = 0;
        int err = 0;
        while (at < size) {
            const ssize_t n = ::write(fd, static_cast<const char*>(data) + at, size - at);
            if (n >= 0) {
                at += std::size_t(n);
            } else if (errno != EINTR) {
                err = errno;
                break;
            }
        }
        if (regular && was.st_size > off_t(at) && ::ftruncate(fd, off_t(at)) != 0 && !err)
            err = errno;
        if (::close(fd) != 0 && !err && errno != EINTR)
            err = errno;
        return err;
    }
#else
    (void)quick;
#endif
    return sys::fs::writeFile(path.c_str(), data, size, mode, append, exclusive);
}

std::int64_t nanosOfMs(double ms) { return std::int64_t(ms * 1e6); }

}  // namespace

void installFsNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value fs = ctx.object();
    native.set("fs", fs);

    def(ctx, fs, "errname", [&ctx](CallInfo& ci) -> Value {
        const int e = -ci.arg(0).toInt();
#if !defined(_WIN32)
        const char* const text = uvText(e);
        return ctx.array({ctx.str(sys::fs::errorName(e)), ctx.str(*text ? std::string(text) : "Unknown system error " + std::to_string(-e))});
#else
        return ctx.array({ctx.str(sys::fs::errorName(e)), ctx.str(sys::fs::errorText(e))});
#endif
    }, 1);
    // kind(path): 0 missing, 1 file, 2 directory, 3 other. For the module resolver: no object is made.
    def(ctx, fs, "kind", [](CallInfo& ci) -> Value {
#if defined(_WIN32)
        // One call, no handle: the attributes say it all but for a link, which is asked where it leads.
        const DWORD a = ::GetFileAttributesW(os::widen(ci.arg(0).toString()).c_str());
        if (a == INVALID_FILE_ATTRIBUTES)
            return Value(0);
        if (!(a & FILE_ATTRIBUTE_REPARSE_POINT))
            return Value((a & FILE_ATTRIBUTE_DIRECTORY) ? 2 : 1);
#endif
        sys::fs::Stat st;
        if (sys::fs::stat(ci.arg(0).toString().c_str(), st) != 0)
            return Value(0);
        return Value(st.isFile() ? 1 : st.isDirectory() ? 2 : 3);
    }, 1);
    def(ctx, fs, "stat", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const bool follow = ci.arg(1).toBool();
        return run(rt, ci, 2, [path, follow](Out& o) {
            o.err = sys::fs::stat(path.c_str(), o.stat, follow);
            o.kind = Out::Stats;
        });
    }, 3);
    def(ctx, fs, "fstat", [&rt](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        return run(rt, ci, 1, [fd](Out& o) {
            o.err = sys::fs::fstat(fd, o.stat);
            o.kind = Out::Stats;
        });
    }, 2);
    // readFile(path, asText, cb?)
    def(ctx, fs, "readFile", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const bool asText = ci.arg(1).toBool();
        return run(rt, ci, 2, [path, asText](Out& o) {
            o.err = readFile(path, o.text, o.raw);
            o.kind = asText ? Out::Text : Out::Bytes;
        });
    }, 3);
    // mmap(path, shared, sync, offset, size) -> a Uint8Array on the file, or -errno (of `open`), or [-errno] of the mapping
    def(ctx, fs, "mmap", [&ctx](CallInfo& ci) -> Value {
        const std::string path = ci.arg(0).toString();
        const bool shared = ci.arg(1).toBool();
        const auto offset = std::uint64_t(ci.arg(3).toDouble());
        const double most = ci.arg(4).isNumber() ? ci.arg(4).toDouble() : -1;
        struct Mapped
        {
            void* base;
            std::size_t size;
        };
        const auto view = [&](std::uint64_t whole) { return offset >= whole ? 0 : std::size_t(most >= 0 && most < double(whole - offset) ? std::uint64_t(most) : whole - offset); };
        std::uint64_t start;
        std::size_t size;
        void* base;
#if defined(_WIN32)
        const HANDLE file = ::CreateFileW(os::widen(path).c_str(), GENERIC_READ | (shared ? GENERIC_WRITE : 0), FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                          nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file == INVALID_HANDLE_VALUE)
            return Value(::GetLastError() == ERROR_FILE_NOT_FOUND || ::GetLastError() == ERROR_PATH_NOT_FOUND ? -ENOENT : -EACCES);
        LARGE_INTEGER whole{};
        ::GetFileSizeEx(file, &whole);
        size = view(std::uint64_t(whole.QuadPart));
        start = offset & ~std::uint64_t(65535);
        const HANDLE mapping = size ? ::CreateFileMappingW(file, nullptr, shared ? PAGE_READWRITE : PAGE_WRITECOPY, 0, 0, nullptr) : nullptr;
        ::CloseHandle(file);
        base = mapping ? ::MapViewOfFile(mapping, shared ? FILE_MAP_WRITE : FILE_MAP_COPY, DWORD(start >> 32), DWORD(start), std::size_t(offset - start) + size) : nullptr;
        if (mapping)
            ::CloseHandle(mapping);  // the view keeps it
        if (!base)
            return ctx.array({Value(-EINVAL)});
        const auto release = [](void*, void* m) {
            ::UnmapViewOfFile(static_cast<Mapped*>(m)->base);
            delete static_cast<Mapped*>(m);
        };
#else
        const int fd = ::open(path.c_str(), (shared ? O_RDWR : O_RDONLY) | O_CLOEXEC);
        if (fd < 0)
            return Value(-errno);
        struct stat now;
        size = ::fstat(fd, &now) == 0 && S_ISREG(now.st_mode) ? view(std::uint64_t(now.st_size)) : 0;
        start = offset & ~std::uint64_t(::sysconf(_SC_PAGESIZE) - 1);
        int flags = shared ? MAP_SHARED : MAP_PRIVATE;
#if defined(MAP_SYNC) && defined(MAP_SHARED_VALIDATE)
        if (ci.arg(2).toBool())
            flags = MAP_SHARED_VALIDATE | MAP_SYNC;
#endif
        base = ::mmap(nullptr, size ? std::size_t(offset - start) + size : 0, PROT_READ | PROT_WRITE, flags, fd, off_t(start));  // (EINVAL for none)
        const int err = errno;
        ::close(fd);
        if (base == MAP_FAILED)
            return ctx.array({Value(-err)});
        const auto release = [](void*, void* m) {
            ::munmap(static_cast<Mapped*>(m)->base, static_cast<Mapped*>(m)->size);
            delete static_cast<Mapped*>(m);
        };
#endif
        const std::size_t before = std::size_t(offset - start);
        const Value buffer = ctx.newArrayBuffer(static_cast<char*>(base) + before, size, release, new Mapped{base, before + size});
        return ctx.newUint8Array(buffer, 0, size);
    }, 5);
    // writeFile(path, data, append, exclusive, mode, cb?)
    def(ctx, fs, "writeFile", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const Value d = ci.arg(1);
        const bool append = ci.arg(2).toBool(), exclusive = ci.arg(3).toBool();
        const unsigned mode = ci.arg(4).isUndefined() ? 0666u : unsigned(ci.arg(4).toInt());
        if (d.isString()) {
            std::string data = wellFormedUtf8(d);
            return run(rt, ci, 5, [path, data = std::move(data), append, exclusive, mode](Out& o) {
                o.err = writeFile(path, data.data(), data.size(), mode, append, exclusive);
            });
        }
        // Bytes are written from the view itself, as node does: the work's closure holds the view while it runs.
        const Value::Bytes b = d.bytes();
        const std::uint8_t* at = b.data;
        const std::size_t size = b.size;
        return run(rt, ci, 5, [path, at, size, keep = d, append, exclusive, mode, quick = ci.arg(6).toBool()](Out& o) {
            o.err = writeFile(path, at, size, mode, append, exclusive, quick);
        });
    }, 7);
    // readdir(path, withTypes, cb?)
    def(ctx, fs, "readdir", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const bool withTypes = ci.arg(1).toBool();
        return run(rt, ci, 2, [path, withTypes](Out& o) {
            std::vector<sys::fs::DirEntry> entries;
            o.err = sys::fs::readDirectory(path.c_str(), entries);
            o.kind = withTypes ? Out::TypedNames : Out::Names;
            for (sys::fs::DirEntry& e : entries) {
                o.names.push_back(std::move(e.name));
                o.types.push_back(std::uint8_t(e.type));
            }
        });
    }, 3);
#ifndef _WIN32
    // search(root, shown, patterns, dot, onlyFiles, follow, onlyDirectories) -> the paths (`TreeSearch`)
    def(ctx, fs, "search", [&rt](CallInfo& ci) -> Value {
        TreeSearch t;
        t.root = ci.arg(0).toString();
        t.shown = ci.arg(1).toString();
        for (std::int32_t i = 0; i < ci.arg(2).length(); ++i)
            t.patterns.push_back(ci.arg(2).get(i).toString());
        t.dot = ci.arg(3).toBool(), t.onlyFiles = ci.arg(4).toBool(), t.follow = ci.arg(5).toBool(), t.onlyDirectories = ci.arg(6).toBool();
        return run(rt, ci, 7, [&](Out& o) {
            t.run();
            o.names = std::move(t.found);
            o.kind = Out::Names;
        });
    }, 7);
#endif
    // mkdir(path, mode, recursive, cb?) -> the first directory made (recursive), or undefined
    def(ctx, fs, "mkdir", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const unsigned mode = ci.arg(1).isUndefined() ? 0777u : unsigned(ci.arg(1).toInt());
        const bool recursive = ci.arg(2).toBool();
        return run(rt, ci, 3, [path, mode, recursive](Out& o) {
            o.err = sys::fs::makeDirectory(path.c_str(), mode, recursive, &o.text);
            o.kind = recursive ? Out::MaybeText : Out::None;
        });
    }, 4);
    def(ctx, fs, "rm", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const bool recursive = ci.arg(1).toBool(), force = ci.arg(2).toBool();
        return run(rt, ci, 3, [path, recursive, force](Out& o) { o.err = sys::fs::remove(path.c_str(), recursive, force); });
    }, 4);
    def(ctx, fs, "rmdir", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        return run(rt, ci, 1, [path](Out& o) { o.err = sys::fs::removeDirectory(path.c_str()); });
    }, 2);
    def(ctx, fs, "unlink", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        return run(rt, ci, 1, [path](Out& o) { o.err = sys::fs::unlink(path.c_str()); });
    }, 2);
    def(ctx, fs, "rename", [&rt](CallInfo& ci) -> Value {
        std::string from = ci.arg(0).toString(), to = ci.arg(1).toString();
        return run(rt, ci, 2, [from, to](Out& o) { o.err = sys::fs::rename(from.c_str(), to.c_str()); });
    }, 3);
    def(ctx, fs, "link", [&rt](CallInfo& ci) -> Value {
        std::string from = ci.arg(0).toString(), to = ci.arg(1).toString();
        return run(rt, ci, 2, [from, to](Out& o) { o.err = sys::fs::link(from.c_str(), to.c_str()); });
    }, 3);
    def(ctx, fs, "symlink", [&rt](CallInfo& ci) -> Value {
        std::string target = ci.arg(0).toString(), path = ci.arg(1).toString();
        return run(rt, ci, 2, [target, path](Out& o) { o.err = sys::fs::symlink(target.c_str(), path.c_str()); });
    }, 3);
#if defined(_WIN32)
    def(ctx, fs, "junction", [&rt](CallInfo& ci) -> Value {
        std::string target = ci.arg(0).toString(), path = ci.arg(1).toString();
        return run(rt, ci, 2, [target, path](Out& o) { o.err = sys::fs::junction(target.c_str(), path.c_str()); });
    }, 3);
#endif
    def(ctx, fs, "readlink", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        return run(rt, ci, 1, [path](Out& o) {
            o.err = sys::fs::readLink(path.c_str(), o.text);
            o.kind = Out::Text;
        });
    }, 2);
    def(ctx, fs, "realpath", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        return run(rt, ci, 1, [path](Out& o) {
            o.err = kernelRealPath(path, o.text) ? 0 : sys::fs::realPath(path.c_str(), o.text);
            o.kind = Out::Text;
        });
    }, 2);
    def(ctx, fs, "chmod", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const unsigned mode = unsigned(ci.arg(1).toInt());
        const bool follow = ci.arg(2).isUndefined() || ci.arg(2).toBool();
        return run(rt, ci, 3, [path, mode, follow](Out& o) { o.err = sys::fs::chmod(path.c_str(), mode, follow); });
    }, 4);
    def(ctx, fs, "chown", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const auto uid = std::uint32_t(ci.arg(1).toDouble()), gid = std::uint32_t(ci.arg(2).toDouble());
        const bool follow = ci.arg(3).isUndefined() || ci.arg(3).toBool();
        return run(rt, ci, 4, [path, uid, gid, follow](Out& o) { o.err = sys::fs::chown(path.c_str(), uid, gid, follow); });
    }, 5);
    def(ctx, fs, "utimes", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const std::int64_t at = nanosOfMs(ci.arg(1).toDouble()), mt = nanosOfMs(ci.arg(2).toDouble());
        const bool follow = ci.arg(3).isUndefined() || ci.arg(3).toBool();
        return run(rt, ci, 4, [path, at, mt, follow](Out& o) { o.err = sys::fs::setTimes(path.c_str(), at, mt, follow); });
    }, 5);
    def(ctx, fs, "truncate", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const auto len = std::uint64_t(ci.arg(1).toDouble());
        return run(rt, ci, 2, [path, len](Out& o) { o.err = sys::fs::truncate(path.c_str(), len); });
    }, 3);
    def(ctx, fs, "access", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const int mode = ci.arg(1).toInt();
        return run(rt, ci, 2, [path, mode](Out& o) { o.err = sys::fs::access(path.c_str(), mode); });
    }, 3);
    def(ctx, fs, "copyFile", [&rt](CallInfo& ci) -> Value {
        std::string from = ci.arg(0).toString(), to = ci.arg(1).toString();
        const bool exclusive = ci.arg(2).toBool();
        return run(rt, ci, 3, [from, to, exclusive](Out& o) { o.err = sys::fs::copyFile(from.c_str(), to.c_str(), exclusive); });
    }, 4);
    def(ctx, fs, "mkdtemp", [&rt](CallInfo& ci) -> Value {
        std::string prefix = ci.arg(0).toString();
        return run(rt, ci, 1, [prefix](Out& o) {
            o.err = sys::fs::makeTempDirectory(prefix, o.text);
            o.kind = Out::Text;
        });
    }, 2);

    // ---- descriptors ----
    def(ctx, fs, "open", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const int flags = ci.arg(1).toInt();
        const unsigned mode = ci.arg(2).isUndefined() ? 0666u : unsigned(ci.arg(2).toInt());
        return run(rt, ci, 3, [path, flags, mode](Out& o) {
            int fd = -1;
            o.err = sys::fs::open(path.c_str(), flags, mode, fd);
            o.kind = Out::Number;
            o.number = fd;
        });
    }, 4);
    // openRead(path, length, position, cb?) -> [the open file, or -1 when it ended and is closed again, its first bytes]
    def(ctx, fs, "openRead", [&rt](CallInfo& ci) -> Value {
        std::string path = ci.arg(0).toString();
        const std::size_t length = std::min(std::size_t(ci.arg(1).toDouble()), std::size_t(64) << 10);
        const auto position = std::int64_t(ci.arg(2).toDouble());
        return run(rt, ci, 3, [path, length, position](Out& o) {
            int fd = -1;
            o.kind = Out::Part;
            sys::fs::Stat st;
            if ((o.err = sys::fs::open(path.c_str(), 0, 0666, fd)) != 0)
                return;
            // (What is no regular file gives what it has when it has it; a fault shows again at the read that follows.)
            if (sys::fs::fstat(fd, st) == 0 && (st.mode & 0170000) == 0100000) {
                char few[64 << 10];
                std::size_t have = 0, done = 0;
                int err = 0;
                do {
                    err = sys::fs::read(fd, few + have, length - have, position + std::int64_t(have), done);
                    have += done;
                } while (err == 0 && done != 0 && have < length);
                o.text.assign(few, have);
                if (err == 0 && have < length) {
                    sys::fs::close(fd);
                    fd = -1;
                }
            }
            o.number = fd;
        });
    }, 4);
    def(ctx, fs, "close", [&rt](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        return run(rt, ci, 1, [fd](Out& o) { o.err = sys::fs::close(fd); });
    }, 2);
    // read(fd, view, offset, length, position, cb?) -> bytes read
    def(ctx, fs, "read", [&rt](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        const Value::Bytes b = ci.arg(1).bytes();
        const auto offset = std::size_t(ci.arg(2).toDouble());
        std::size_t length = std::size_t(ci.arg(3).toDouble());
        const std::int64_t position = ci.arg(4).isNullish() ? -1 : std::int64_t(ci.arg(4).toDouble());
        if (offset > b.size)
            return Value(-EINVAL);
        if (length > b.size - offset)
            length = b.size - offset;
        std::uint8_t* at = b.data + offset;
        // The view stays alive while the work runs: the work's closure holds it, and is let go on the loop thread.
        const Value keep = ci.arg(1);
        return run(rt, ci, 5, [fd, at, length, position, keep](Out& o) {
            std::size_t done = 0;
            o.err = sys::fs::read(fd, at, length, position, done);
            o.kind = Out::Number;
            o.number = double(done);
        });
    }, 6);
    // write(fd, stringOrView, offset, length, position, cb?) -> bytes written
    def(ctx, fs, "write", [&rt](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        const Value d = ci.arg(1);
        const std::int64_t position = ci.arg(4).isNullish() ? -1 : std::int64_t(ci.arg(4).toDouble());
        if (d.isString()) {
            std::string data = wellFormedUtf8(d);
            return run(rt, ci, 5, [fd, data = std::move(data), position](Out& o) {
                std::size_t done = 0;
                o.err = sys::fs::write(fd, data.data(), data.size(), position, done);
                o.kind = Out::Number;
                o.number = double(done);
            });
        }
        const Value::Bytes b = d.bytes();
        const auto offset = std::size_t(ci.arg(2).toDouble());
        std::size_t length = ci.arg(3).isUndefined() ? b.size : std::size_t(ci.arg(3).toDouble());
        if (offset > b.size)
            return Value(-EINVAL);
        if (length > b.size - offset)
            length = b.size - offset;
        // From the view itself, as `read` does: the closure holds it while the work runs.
        const std::uint8_t* at = b.data + offset;
        return run(rt, ci, 5, [fd, at, length, position, keep = d](Out& o) {
            std::size_t done = 0;
            o.err = sys::fs::write(fd, at, length, position, done);
            o.kind = Out::Number;
            o.number = double(done);
        });
    }, 6);
    def(ctx, fs, "fsync", [&rt](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        const bool dataOnly = ci.arg(1).toBool();
        return run(rt, ci, 2, [fd, dataOnly](Out& o) { o.err = sys::fs::fsync(fd, dataOnly); });
    }, 3);
    def(ctx, fs, "ftruncate", [&rt](CallInfo& ci) -> Value {
        const int fd = ci.arg(0).toInt();
        const auto len = std::uint64_t(ci.arg(1).toDouble());
        return run(rt, ci, 2, [fd, len](Out& o) { o.err = sys::fs::ftruncate(fd, len); });
    }, 3);

    Value constants = ctx.object();
#if defined(_WIN32)
    // Node's values on Windows (libuv's UV_FS_O_*): the C runtime's, and O_SYNC of its own; the rest are not there.
    constants.set("O_RDONLY", Value(_O_RDONLY));
    constants.set("O_WRONLY", Value(_O_WRONLY));
    constants.set("O_RDWR", Value(_O_RDWR));
    constants.set("O_CREAT", Value(_O_CREAT));
    constants.set("O_EXCL", Value(_O_EXCL));
    constants.set("O_TRUNC", Value(_O_TRUNC));
    constants.set("O_APPEND", Value(_O_APPEND));
    constants.set("O_SYNC", Value(0x08000000));
    constants.set("O_NOFOLLOW", Value(0));
    constants.set("O_DIRECTORY", Value(0));
    constants.set("O_NONBLOCK", Value(0));
    constants.set("O_NOCTTY", Value(0));
    constants.set("F_OK", Value(0));
    constants.set("R_OK", Value(4));
    constants.set("W_OK", Value(2));
    constants.set("X_OK", Value(1));
#else
    constants.set("O_RDONLY", Value(O_RDONLY));
    constants.set("O_WRONLY", Value(O_WRONLY));
    constants.set("O_RDWR", Value(O_RDWR));
    constants.set("O_CREAT", Value(O_CREAT));
    constants.set("O_EXCL", Value(O_EXCL));
    constants.set("O_TRUNC", Value(O_TRUNC));
    constants.set("O_APPEND", Value(O_APPEND));
    constants.set("O_SYNC", Value(O_SYNC));
    constants.set("O_NOFOLLOW", Value(O_NOFOLLOW));
    constants.set("O_DIRECTORY", Value(O_DIRECTORY));
    constants.set("O_NONBLOCK", Value(O_NONBLOCK));
    constants.set("O_NOCTTY", Value(O_NOCTTY));
    constants.set("F_OK", Value(F_OK));
    constants.set("R_OK", Value(R_OK));
    constants.set("W_OK", Value(W_OK));
    constants.set("X_OK", Value(X_OK));
#endif
#if defined(__linux__)
    constants.set("O_NOATIME", Value(O_NOATIME));
    constants.set("O_DSYNC", Value(O_DSYNC));
    constants.set("O_DIRECT", Value(O_DIRECT));
#elif defined(__APPLE__)
    constants.set("O_DSYNC", Value(O_DSYNC));
    constants.set("O_SYMLINK", Value(O_SYMLINK));
#endif
    fs.set("constants", constants);
    // The system's numbers of the errors the JavaScript side tells apart by name (Windows numbers the network's own).
    Value errnos = ctx.object();
    for (const auto& [name, value] : {std::pair<const char*, int>{"ENOENT", ENOENT}, {"EISDIR", EISDIR}, {"EPERM", EPERM},
                                      {"EADDRINUSE", EADDRINUSE}, {"ECONNREFUSED", ECONNREFUSED}, {"ECONNRESET", ECONNRESET},
                                      {"ETIMEDOUT", ETIMEDOUT}, {"EHOSTUNREACH", EHOSTUNREACH}, {"ENOTCONN", ENOTCONN}, {"EPROTO", EPROTO}})
        errnos.set(name, Value(value));
    fs.set("errno", errnos);
}

}  // namespace pechka
