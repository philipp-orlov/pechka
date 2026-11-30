// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "pechka/rt/standalone.hpp"

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>

namespace pechka {
namespace standalone {

namespace {

constexpr char kMagic[8] = {'P', 'E', 'C', 'H', 'K', 'A', '0', '1'};
constexpr std::size_t kParts = 4;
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

struct Fd
{
    int fd;
    ~Fd()
    {
        if (fd >= 0)
            ::close(fd);
    }
};

}  // namespace

Program::~Program()
{
    if (map)
        ::munmap(map, mapBytes);
}

bool read(const char* path, Program& out, std::uint64_t* runnerBytes)
{
    Fd f{::open(path, O_RDONLY | O_CLOEXEC)};
    struct stat st;
    if (f.fd < 0 || ::fstat(f.fd, &st) != 0)
        return false;
    const std::uint64_t size = std::uint64_t(st.st_size);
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
    void* map = ::mmap(nullptr, std::size_t(size), PROT_READ, MAP_PRIVATE, f.fd, 0);
    if (map == MAP_FAILED)
        return false;
    out.map = map;
    out.mapBytes = std::size_t(size);
    std::string_view* parts[kParts] = {&out.name, &out.source, &out.image, &out.info};
    std::uint64_t at = runner;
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
    read("/proc/self/exe", own, &runner);
    Fd in{::open("/proc/self/exe", O_RDONLY | O_CLOEXEC)};
    if (in.fd < 0)
        return std::string("cannot read the pechka executable: ") + std::strerror(errno);
    // Into a temporary file next to the output, then renamed: a running copy of the output is not changed under it.
    const std::string temp = outfile + ".pechka-tmp";
    Fd out{::open(temp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0755)};
    if (out.fd < 0)
        return "cannot write " + outfile + ": " + std::strerror(errno);
    auto fail = [&](const char* what) {
        const std::string text = std::string(what) + " " + outfile + ": " + std::strerror(errno);
        ::unlink(temp.c_str());
        return text;
    };
    std::string buffer(std::size_t(1) << 20, '\0');
    for (std::uint64_t at = 0; at < runner;) {
        const std::size_t n = std::size_t(std::min<std::uint64_t>(buffer.size(), runner - at));
        if (!preadAll(in.fd, &buffer[0], n, at) || !writeAll(out.fd, buffer.data(), n))
            return fail("cannot write");
        at += n;
    }
    const std::string* parts[kParts] = {&payload.name, &payload.source, &payload.image, &payload.info};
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
    // The umask may have taken bits away from 0755.
    if (::fchmod(out.fd, 0755) != 0 || ::close(out.fd) != 0) {
        out.fd = -1;
        return fail("cannot write");
    }
    out.fd = -1;
    if (::rename(temp.c_str(), outfile.c_str()) != 0)
        return fail("cannot write");
    return std::string();
}

}  // namespace standalone
}  // namespace pechka
