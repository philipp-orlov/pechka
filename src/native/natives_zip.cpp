// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Compression natives on libcore's libzip (zlib, libdeflate, zstd, brotli): one-shot and streaming deflate and
// inflate, CRC-32.
//   deflate(format, data, level, windowBits, memLevel, strategy, params) -> Uint8Array
//   inflate(format, data, maxOutput, params) -> Uint8Array | [-1, message] on bad data | [-2, message] past the cap
//   stream(deflate, format, level, windowBits, memLevel, strategy, maxOutput, dictionary, params) -> s
//   streamWrite(s, data, flush) -> Uint8Array, or [code, message] on an error; flush 0 none, 2 sync, 3 full, 4 finish
//   crc32(data, initial) -> number
//   brotli -> whether this build has brotli
//   extractTarballs([[bytes, dir], ...]) -> [files written, or a message]: each a .tgz (or a .tar), unpacked into its dir
//     without the first part of each path (npm's "package/"), on as many threads as there are cores
//   linkTrees([[from, to, copy], ...]) -> [files, or a message]: each directory tree made again at `to` of hard links to
//     the files of `from` (copies when `copy`, or where a link cannot be made; node_modules and .git are left out of a
//     copy), on as many threads as there are cores
// format: 0 zlib, 1 gzip, 2 raw, 3 auto, 4 zstd, 5 brotli. params: brotli's, a flat array [key, value, ...].
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <memory>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "rt/runtime.hpp"
#include "tar/tar.hpp"
#include "zip/zip.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

std::string_view viewOf(const Value& v, std::string& scratch)
{
    if (v.isString()) {
        scratch = v.toString();
        return scratch;
    }
    if (v.isNullish())
        return {};
    const Value::Bytes b = v.bytes();
    return std::string_view(reinterpret_cast<const char*>(b.data), b.size);
}

/// From this size the Uint8Array takes over the string's memory: no copy. The string must not hold much spare room.
constexpr std::size_t kAdoptBytes = 64 * 1024;

Value bytes(script::Context& ctx, std::string& s)
{
    if (s.size() >= kAdoptBytes && s.capacity() - s.size() <= s.size() / 8) {
        auto* owned = new std::string(std::move(s));
        const std::size_t size = owned->size();
        Value buffer = ctx.newArrayBuffer(owned->data(), size, [](void*, void* p) { delete static_cast<std::string*>(p); }, owned);
        return ctx.newUint8Array(buffer, 0, size);
    }
    Value u8 = ctx.newUint8Array(s.size());
    if (!s.empty())
        std::memcpy(u8.bytes().data, s.data(), s.size());
    return u8;
}

zip::Options optionsOf(const CallInfo& ci, std::size_t first)
{
    zip::Options o;
    if (ci.arg(first).isNumber())
        o.level = ci.arg(first).toInt();
    if (ci.arg(first + 1).isNumber())
        o.windowBits = ci.arg(first + 1).toInt();
    if (ci.arg(first + 2).isNumber())
        o.memLevel = ci.arg(first + 2).toInt();
    if (ci.arg(first + 3).isNumber())
        o.strategy = ci.arg(first + 3).toInt();
    return o;
}

void paramsOf(const Value& v, zip::Options& o)
{
    if (!v.isObject())
        return;
    const std::size_t n = std::size_t(v.get("length").toDouble());
    for (std::size_t i = 0; i + 1 < n; i += 2)
        o.params.emplace_back(v.get(std::uint32_t(i)).toInt(), std::uint32_t(v.get(std::uint32_t(i + 1)).toDouble()));
}

const int kStreamKey = 0;
void freeStream(void* p) { delete static_cast<zip::Stream*>(p); }


/// `name` without its first `strip` parts; empty when nothing is left or when it would leave the directory.
std::string safeRelative(std::string_view name, int strip)
{
    std::string out;
    int part = 0;
    std::size_t at = 0;
    while (at <= name.size()) {
        std::size_t slash = name.find('/', at);
        if (slash == std::string_view::npos)
            slash = name.size();
        const std::string_view piece = name.substr(at, slash - at);
        at = slash + 1;
        if (piece.empty() || piece == ".")
            continue;
        if (part++ < strip)
            continue;
        if (piece == ".." || piece.find('\\') != std::string_view::npos)
            return {};
        if (!out.empty())
            out += '/';
        out.append(piece);
    }
    return out;
}

void makeDirs(const std::string& dir, std::set<std::string>& made)
{
    if (dir.empty() || made.count(dir))
        return;
    const std::size_t slash = dir.rfind('/');
    if (slash != std::string::npos && slash > 0)
        makeDirs(dir.substr(0, slash), made);
    ::mkdir(dir.c_str(), 0755);
    made.insert(dir);
}

/// Unpacks `bytes` (gzip or plain tar) into `dir`. Files get the archive's mode, readable by all, as npm does.
std::string extractTarball(std::string_view bytes, const std::string& dir, std::size_t& files)
{
    std::string inflated;
    std::string_view tarBytes = bytes;
    if (bytes.size() >= 2 && static_cast<unsigned char>(bytes[0]) == 0x1f && static_cast<unsigned char>(bytes[1]) == 0x8b) {
        const char* message = "";
        if (zip::inflate(zip::Format::Gzip, bytes, inflated, {}, &message) != zip::Status::Ok)
            return std::string("bad gzip data: ") + message;
        tarBytes = inflated;
    }
    std::set<std::string> made;
    makeDirs(dir, made);
    try {
        tar::MemoryReader reader(base::Slice(tarBytes.data(), tarBytes.size()));
        tar::Entry e;
        while (reader.next(e)) {
            const std::string rel = safeRelative(e.name, 1);
            if (rel.empty())
                continue;
            const std::string path = dir + "/" + rel;
            if (e.type == '5') {
                makeDirs(path, made);
                continue;
            }
            if (!e.regular())
                continue;  // links and devices: npm does not install them either
            const std::size_t slash = path.rfind('/');
            makeDirs(path.substr(0, slash), made);
            const base::Slice data = reader.payload(e);
            const mode_t mode = (e.mode | 0644) & 0777;
            const int fd = ::open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
            if (fd < 0)
                return "cannot write " + path + ": " + std::strerror(errno);
            const char* p = reinterpret_cast<const char*>(data.data());
            std::size_t left = data.size();
            while (left > 0) {
                const ssize_t n = ::write(fd, p, left);
                if (n < 0) {
                    if (errno == EINTR)
                        continue;
                    ::close(fd);
                    return "cannot write " + path + ": " + std::strerror(errno);
                }
                p += n;
                left -= std::size_t(n);
            }
            ::fchmod(fd, mode);
            ::close(fd);
            ++files;
        }
    } catch (const std::exception& ex) {
        return ex.what();
    }
    return {};
}


/// A copy of the file `from` at `to`, with its mode: when no hard link can be made (another file system).
std::string copyFile(const std::string& from, const std::string& to, mode_t mode)
{
    const int in = ::open(from.c_str(), O_RDONLY | O_CLOEXEC);
    if (in < 0)
        return "cannot read " + from + ": " + std::strerror(errno);
    const int out = ::open(to.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
    if (out < 0) {
        ::close(in);
        return "cannot write " + to + ": " + std::strerror(errno);
    }
    char buf[1 << 16];
    for (ssize_t n; (n = ::read(in, buf, sizeof buf)) > 0;) {
        for (ssize_t done = 0; done < n;) {
            const ssize_t w = ::write(out, buf + done, std::size_t(n - done));
            if (w < 0) {
                ::close(in);
                ::close(out);
                return "cannot write " + to + ": " + std::strerror(errno);
            }
            done += w;
        }
    }
    ::close(in);
    ::close(out);
    return {};
}

/// `to` made again as `from`: directories made, files hard-linked (or copied), symbolic links made again.
std::string linkTree(const std::string& from, const std::string& to, std::size_t& files, bool copy = false)
{
    ::mkdir(to.c_str(), 0755);
    DIR* dir = ::opendir(from.c_str());
    if (!dir)
        return "cannot read " + from + ": " + std::strerror(errno);
    std::string error;
    while (dirent* e = ::readdir(dir)) {
        const std::string name = e->d_name;
        if (name == "." || name == "..")
            continue;
        if (copy && (name == "node_modules" || name == ".git"))
            continue;
        const std::string src = from + "/" + name, dst = to + "/" + name;
        struct stat st;
        if (::lstat(src.c_str(), &st) != 0)
            continue;
        if (S_ISDIR(st.st_mode)) {
            error = linkTree(src, dst, files, copy);
        } else if (S_ISLNK(st.st_mode)) {
            char target[4096];
            const ssize_t n = ::readlink(src.c_str(), target, sizeof target - 1);
            if (n > 0 && ::symlink(std::string(target, std::size_t(n)).c_str(), dst.c_str()) != 0 && errno != EEXIST)
                error = "cannot link " + dst + ": " + std::strerror(errno);
        } else if (S_ISREG(st.st_mode)) {
            if (copy) {
                error = copyFile(src, dst, st.st_mode & 0777);
            } else if (::link(src.c_str(), dst.c_str()) != 0) {
                if (errno == EEXIST) {
                    ::unlink(dst.c_str());
                    if (::link(src.c_str(), dst.c_str()) == 0) {
                        ++files;
                        continue;
                    }
                }
                error = copyFile(src, dst, st.st_mode & 0777);
            }
            ++files;
        }
        if (!error.empty())
            break;
    }
    ::closedir(dir);
    return error;
}

}  // namespace

void installZipNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("zip", n);

    def(ctx, n, "deflate", [&ctx](CallInfo& ci) -> Value {
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        zip::Options o = optionsOf(ci, 2);
        paramsOf(ci.arg(6), o);
        if (zip::deflate(zip::Format(ci.arg(0).toInt()), data, out, o) != zip::Status::Ok)
            ci.fail(script::ErrorCode::Exception, "deflate failed");
        return bytes(ctx, out);
    }, 7);
    def(ctx, n, "inflate", [&ctx](CallInfo& ci) -> Value {
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        zip::Options o;
        if (ci.arg(2).isNumber())
            o.maxOutput = std::size_t(ci.arg(2).toDouble());
        paramsOf(ci.arg(3), o);
        const char* message = "";
        const zip::Status st = zip::inflate(zip::Format(ci.arg(0).toInt()), data, out, o, &message);
        if (st == zip::Status::Ok)
            return bytes(ctx, out);
        return ctx.array({Value(st == zip::Status::TooLarge ? -2 : -1), ctx.str(message ? message : "")});
    }, 4);
    def(ctx, n, "stream", [&ctx](CallInfo& ci) -> Value {
        zip::Options o = optionsOf(ci, 2);
        if (ci.arg(6).isNumber())
            o.maxOutput = std::size_t(ci.arg(6).toDouble());
        std::string scratch;
        o.dictionary = viewOf(ci.arg(7), scratch);  // the stream keeps its own copy
        paramsOf(ci.arg(8), o);
        const zip::Format f = zip::Format(ci.arg(1).toInt());
        std::unique_ptr<zip::Stream> made = ci.arg(0).toBool() ? zip::Stream::deflater(f, o) : zip::Stream::inflater(f, o);
        if (!made)
            ci.fail(script::ErrorCode::Exception, "could not make the stream");
        zip::Stream* s = made.release();
        return ctx.native(&kStreamKey, s, freeStream);
    }, 9);
    def(ctx, n, "streamWrite", [&ctx](CallInfo& ci) -> Value {
        auto* s = static_cast<zip::Stream*>(ci.arg(0).nativeHandle(&kStreamKey));
        if (!s)
            ci.fail(script::ErrorCode::TypeError, "not a zlib stream");
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        const int f = ci.arg(2).toInt();
        const zip::Flush flush = f == 4 ? zip::Flush::Finish : f == 3 ? zip::Flush::Full : f == 2 ? zip::Flush::Sync : zip::Flush::None;
        const zip::Status st = s->write(data.data(), data.size(), flush, out);
        if (st == zip::Status::Error || st == zip::Status::TooLarge)
            return ctx.array({Value(st == zip::Status::TooLarge ? -2 : -1), ctx.str(s->message())});
        return bytes(ctx, out);
    }, 3);
    n.set("brotli", Value(zip::brotliAvailable()));
    def(ctx, n, "extractTarballs", [&ctx](CallInfo& ci) -> Value {
        struct Job
        {
            std::string_view bytes;
            std::string dir, error;
            std::size_t files = 0;
        };
        const Value list = ci.arg(0);
        std::vector<Job> jobs(list.length());
        std::vector<Value> keep;  // the byte arrays stay alive while the threads read them
        for (std::uint32_t i = 0; i < jobs.size(); ++i) {
            const Value item = list.get(i);
            keep.push_back(item.get(std::uint32_t(0)));
            const Value::Bytes b = keep.back().bytes();
            jobs[i].bytes = std::string_view(reinterpret_cast<const char*>(b.data), b.size);
            jobs[i].dir = item.get(std::uint32_t(1)).toString();
        }
        std::atomic<std::size_t> next{0};
        auto work = [&] {
            for (std::size_t i = next++; i < jobs.size(); i = next++)
                jobs[i].error = extractTarball(jobs[i].bytes, jobs[i].dir, jobs[i].files);
        };
        const std::size_t threads = std::min<std::size_t>(jobs.size(), std::max(1u, std::thread::hardware_concurrency()));
        std::vector<std::thread> pool;
        for (std::size_t t = 1; t < threads; ++t)
            pool.emplace_back(work);
        work();
        for (std::thread& t : pool)
            t.join();
        Value out = ctx.array();
        for (const Job& j : jobs)
            out.push(j.error.empty() ? Value(double(j.files)) : ctx.str(j.error));
        return out;
    }, 1);
    def(ctx, n, "linkTrees", [&ctx](CallInfo& ci) -> Value {
        struct Job
        {
            std::string from, to, error;
            std::size_t files = 0;
            bool copy = false;
        };
        const Value list = ci.arg(0);
        std::vector<Job> jobs(list.length());
        for (std::uint32_t i = 0; i < jobs.size(); ++i) {
            const Value item = list.get(i);
            jobs[i].from = item.get(std::uint32_t(0)).toString();
            jobs[i].to = item.get(std::uint32_t(1)).toString();
            jobs[i].copy = item.get(std::uint32_t(2)).toBool();
        }
        std::atomic<std::size_t> next{0};
        auto work = [&] {
            for (std::size_t i = next++; i < jobs.size(); i = next++) {
                // The parent directories first: a package nested under another is made after it, in another job.
                std::set<std::string> made;
                const std::size_t slash = jobs[i].to.rfind('/');
                if (slash != std::string::npos && slash > 0)
                    makeDirs(jobs[i].to.substr(0, slash), made);
                jobs[i].error = linkTree(jobs[i].from, jobs[i].to, jobs[i].files, jobs[i].copy);
            }
        };
        const std::size_t threads = std::min<std::size_t>(jobs.size(), std::max(1u, std::thread::hardware_concurrency()));
        std::vector<std::thread> pool;
        for (std::size_t t = 1; t < threads; ++t)
            pool.emplace_back(work);
        work();
        for (std::thread& t : pool)
            t.join();
        Value out = ctx.array();
        for (const Job& j : jobs)
            out.push(j.error.empty() ? Value(double(j.files)) : ctx.str(j.error));
        return out;
    }, 1);
    def(ctx, n, "crc32", [](CallInfo& ci) -> Value {
        std::string scratch;
        const std::string_view data = viewOf(ci.arg(0), scratch);
        const std::uint32_t initial = ci.arg(1).isNumber() ? std::uint32_t(ci.arg(1).toDouble()) : 0;
        return Value(double(zip::crc32(data, initial)));
    }, 2);
}

}  // namespace pechka
