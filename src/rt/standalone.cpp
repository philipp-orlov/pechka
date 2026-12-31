// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "pechka/rt/standalone.hpp"

#include <fcntl.h>
#include <sys/stat.h>
#if defined(_WIN32)
#include <io.h>
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>

#include "pechka/rt/os.hpp"

namespace pechka {
namespace standalone {

namespace {

constexpr char kMagic[8] = {'P', 'E', 'C', 'H', 'K', 'A', '0', '2'};
constexpr std::size_t kParts = 5;
constexpr std::size_t kTrailerBytes = 8 * (1 + kParts) + sizeof kMagic;

std::uint64_t load64(const unsigned char* p)
{
    std::uint64_t v = 0;
    for (int i = 7; i >= 0; --i)
        v = (v << 8) | p[i];
    return v;
}

void store64(unsigned char* p, std::uint64_t v)
{
    for (int i = 0; i < 8; ++i)
        p[i] = static_cast<unsigned char>(v >> (8 * i));
}

#if defined(_WIN32)
// The C runtime's descriptors in binary mode, and a positional read through the handle beneath one.
int openRead(const char* path) { return ::_wopen(os::widen(path).c_str(), _O_RDONLY | _O_BINARY | _O_NOINHERIT); }
int openWrite(const char* path)
{
    return ::_wopen(os::widen(path).c_str(), _O_WRONLY | _O_CREAT | _O_TRUNC | _O_BINARY | _O_NOINHERIT, _S_IREAD | _S_IWRITE);
}
void closeFd(int fd) { ::_close(fd); }
std::uint64_t sizeOf(int fd) { return std::uint64_t(::_filelengthi64(fd)); }

bool preadAll(int fd, void* to, std::size_t bytes, std::uint64_t at)
{
    auto* p = static_cast<char*>(to);
    const HANDLE h = HANDLE(::_get_osfhandle(fd));
    while (bytes > 0) {
        OVERLAPPED o{};
        o.Offset = DWORD(at);
        o.OffsetHigh = DWORD(at >> 32);
        DWORD n = 0;
        if (!::ReadFile(h, p, DWORD(std::min<std::size_t>(bytes, 1u << 30)), &n, &o) || n == 0)
            return false;
        p += n;
        at += n;
        bytes -= n;
    }
    return true;
}

bool writeAll(int fd, const void* from, std::size_t bytes)
{
    auto* p = static_cast<const char*>(from);
    while (bytes > 0) {
        const int n = ::_write(fd, p, unsigned(std::min<std::size_t>(bytes, 1u << 30)));
        if (n <= 0)
            return false;
        p += n;
        bytes -= std::size_t(n);
    }
    return true;
}

void* mapAll(int fd, std::uint64_t from, std::size_t bytes)
{
    const HANDLE mapping = ::CreateFileMappingW(HANDLE(::_get_osfhandle(fd)), nullptr, PAGE_READONLY, 0, 0, nullptr);
    if (!mapping)
        return nullptr;
    void* view = ::MapViewOfFile(mapping, FILE_MAP_READ, DWORD(from >> 32), DWORD(from), bytes);
    ::CloseHandle(mapping);  // the view keeps the mapping
    return view;
}
void unmapAll(void* map, std::size_t) { ::UnmapViewOfFile(map); }
bool finishExecutable(int fd) { return ::_close(fd) == 0; }
bool replace(const std::string& from, const std::string& to)
{
    return ::MoveFileExW(os::widen(from).c_str(), os::widen(to).c_str(), MOVEFILE_REPLACE_EXISTING) != 0;
}
void removeFile(const std::string& path) { ::_wunlink(os::widen(path).c_str()); }
#else
int openRead(const char* path) { return ::open(path, O_RDONLY | O_CLOEXEC); }
int openWrite(const char* path) { return ::open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0755); }
void closeFd(int fd) { ::close(fd); }
std::uint64_t sizeOf(int fd)
{
    struct stat st;
    return ::fstat(fd, &st) == 0 ? std::uint64_t(st.st_size) : ~std::uint64_t(0);
}

bool preadAll(int fd, void* to, std::size_t bytes, std::uint64_t at)
{
    auto* p = static_cast<char*>(to);
    while (bytes > 0) {
        const ssize_t n = ::pread(fd, p, bytes, off_t(at));
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0)
            return false;
        p += n;
        at += std::uint64_t(n);
        bytes -= std::size_t(n);
    }
    return true;
}

bool writeAll(int fd, const void* from, std::size_t bytes)
{
    auto* p = static_cast<const char*>(from);
    while (bytes > 0) {
        const ssize_t n = ::write(fd, p, bytes);
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0)
            return false;
        p += n;
        bytes -= std::size_t(n);
    }
    return true;
}

void* mapAll(int fd, std::uint64_t from, std::size_t bytes)
{
    void* map = ::mmap(nullptr, bytes, PROT_READ, MAP_PRIVATE, fd, off_t(from));
    return map == MAP_FAILED ? nullptr : map;
}
void unmapAll(void* map, std::size_t bytes) { ::munmap(map, bytes); }
/// The umask may have taken bits away from 0755.
bool finishExecutable(int fd) { return ::fchmod(fd, 0755) == 0 && ::close(fd) == 0; }
bool replace(const std::string& from, const std::string& to) { return ::rename(from.c_str(), to.c_str()) == 0; }
void removeFile(const std::string& path) { ::unlink(path.c_str()); }
#endif

struct Fd
{
    int fd;
    ~Fd()
    {
        if (fd >= 0)
            closeFd(fd);
    }
};

}  // namespace

Program::~Program()
{
    if (map)
        unmapAll(map, mapBytes);
}

bool read(const char* path, Program& out, std::uint64_t* runnerBytes)
{
    Fd f{openRead(path)};
    if (f.fd < 0)
        return false;
    const std::uint64_t size = sizeOf(f.fd);
    if (size == ~std::uint64_t(0))
        return false;
    if (runnerBytes)
        *runnerBytes = size;
    unsigned char trailer[kTrailerBytes];
    if (size < kTrailerBytes || !preadAll(f.fd, trailer, kTrailerBytes, size - kTrailerBytes) ||
        std::memcmp(trailer + kTrailerBytes - sizeof kMagic, kMagic, sizeof kMagic) != 0)
        return false;
    const std::uint64_t runner = load64(trailer);
    std::uint64_t sizes[kParts], total = 0;
    for (std::size_t i = 0; i < kParts; ++i) {
        sizes[i] = load64(trailer + 8 * (1 + i));
        if (sizes[i] > size)
            return false;
        total += sizes[i];
    }
    if (runner > size || total != size - kTrailerBytes - runner)
        return false;
    // The program's bytes, from a place that a mapping may begin at (64 KiB on Windows, whole pages elsewhere): the runner
    // before them is mapped already, by the system.
    const std::uint64_t from = runner & ~std::uint64_t(0xFFFF);
    void* map = mapAll(f.fd, from, std::size_t(size - from));
    if (!map)
        return false;
    out.map = map;
    out.mapBytes = std::size_t(size - from);
    std::string_view* parts[kParts] = {&out.name, &out.source, &out.image, &out.info, &out.files};
    std::uint64_t at = runner - from;
    for (std::size_t i = 0; i < kParts; ++i) {
        *parts[i] = std::string_view(static_cast<const char*>(map) + at, std::size_t(sizes[i]));
        at += sizes[i];
    }
    if (runnerBytes)
        *runnerBytes = runner;
    return true;
}

std::string write(const std::string& outfile, const Payload& payload, std::uint64_t& bytes)
{
    // The runner is the running executable without a payload of its own.
    Program own;
    std::uint64_t runner = 0;
    const std::string self = os::exePath();
    read(self.c_str(), own, &runner);
    Fd in{openRead(self.c_str())};
    if (in.fd < 0)
        return std::string("cannot read the pechka executable: ") + std::strerror(errno);
    // Into a temporary file next to the output, then renamed: a running copy of the output is not changed under it.
    const std::string temp = outfile + ".pechka-tmp";
    Fd out{openWrite(temp.c_str())};
    if (out.fd < 0)
        return "cannot write " + outfile + ": " + std::strerror(errno);
    auto fail = [&](const char* what) {
        const std::string text = std::string(what) + " " + outfile + ": " + std::strerror(errno);
        removeFile(temp);
        return text;
    };
    std::string buffer(std::size_t(1) << 20, '\0');
    for (std::uint64_t at = 0; at < runner;) {
        const std::size_t n = std::size_t(std::min<std::uint64_t>(buffer.size(), runner - at));
        if (!preadAll(in.fd, &buffer[0], n, at) || !writeAll(out.fd, buffer.data(), n))
            return fail("cannot write");
        at += n;
    }
    const std::string* parts[kParts] = {&payload.name, &payload.source, &payload.image, &payload.info, &payload.files};
    unsigned char trailer[kTrailerBytes];
    store64(trailer, runner);
    bytes = runner + kTrailerBytes;
    for (std::size_t i = 0; i < kParts; ++i) {
        if (!writeAll(out.fd, parts[i]->data(), parts[i]->size()))
            return fail("cannot write");
        store64(trailer + 8 * (1 + i), parts[i]->size());
        bytes += parts[i]->size();
    }
    std::memcpy(trailer + kTrailerBytes - sizeof kMagic, kMagic, sizeof kMagic);
    if (!writeAll(out.fd, trailer, kTrailerBytes))
        return fail("cannot write");
    if (!finishExecutable(out.fd)) {
        out.fd = -1;
        return fail("cannot write");
    }
    out.fd = -1;
    if (!replace(temp, outfile))
        return fail("cannot write");
    return std::string();
}

}  // namespace standalone
}  // namespace pechka
