// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Compression natives on libcore's libzip (zlib, libdeflate, zstd, brotli): one-shot and streaming deflate and
// inflate, CRC-32.
//   deflate(format, data, level, windowBits, memLevel, strategy, params) -> Uint8Array
//   inflate(format, data, maxOutput, params, lenient) -> Uint8Array | [-1, message] on bad data | [-2, message] past the cap
//   stream(deflate, format, level, windowBits, memLevel, strategy, maxOutput, dictionary, params, lenient) -> s
//     lenient: see InflateStream
//   zstdStream(params, size) -> s: packs with zstd's own parameters, and refuses other than `size` bytes when it is a
//     number; or undefined: a parameter was refused
//   zstdError(message) -> the number of zstd's error with this text, or 0
//   streamWrite(s, data, flush) -> Uint8Array, or [code, message] on an error; flush 0 none, 2 sync, 3 full, 4 finish
//   crc32(data, initial) -> number
//   brotli -> whether this build has brotli
//   extractTarballs([[bytes, dir], ...]) -> [true, or a message]: each a .tgz (or a .tar), unpacked into its dir
//     without the first part of each path (npm's "package/"), on as many threads as there are cores
//   linkLater([[from, to, copy], ...]): each directory tree made again at `to` of hard links to the files of `from` (copies
//     when `copy`, or where a link cannot be made; node_modules and .git are left out of a copy), on other threads, as many
//     as there are cores; linkDone() -> [whether the package may have an install script, or a message], for each since the
//     last time, once all are made (this thread works too)
// format: 0 zlib, 1 gzip, 2 raw, 3 auto, 4 zstd, 5 brotli. params: brotli's, a flat array [key, value, ...].
#include <fcntl.h>
#include <sys/stat.h>
#if defined(_WIN32)
#include <io.h>
#include <windows.h>

#include "sys/fs.hpp"
#else
#include <dirent.h>
#include <sys/syscall.h>
#include <unistd.h>
#endif

#define ZSTD_STATIC_LINKING_ONLY
#define ZSTD_DISABLE_DEPRECATE_WARNINGS
#include <zstd.h>
#include <zstd_errors.h>
#if defined(PECHKA_ZSTD_PARTS)
extern "C" void ZSTD_invalidateRepCodes(ZSTD_CCtx*);  // of the static library: what its own mode with threads calls
#endif

#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "brotli_decode.hpp"
#include "brotli_encode.hpp"
#include "deflate.hpp"
#include "inflate.hpp"
#include "on_threads.hpp"
#include "own_bytes.hpp"
#include "text_codec.hpp"
#include "zip_streams.hpp"
#include "zstd_decode.hpp"
#include "zstd_encode.hpp"
#include "pechka/native/packages.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "quick_text.hpp"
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

/// The same with a quick way for compiled code (`script::Context::quick`).
template <script::Context::QuickFunction Q, class F>
void defQuick(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    const Value made = ctx.function(name, std::forward<F>(f), arity);
    ctx.quick<Q>(made);
    target.set(name, made);
}

std::string_view viewOf(const Value& v, std::string& scratch)
{
    if (v.isString()) {
        if (const std::string_view text = v.latin1(); text.data() && isAscii(text))
            return text;
        scratch = wellFormedUtf8(v);
        return scratch;
    }
    if (v.isNullish())
        return {};
    const Value::Bytes b = v.bytes();
    return std::string_view(reinterpret_cast<const char*>(b.data), b.size);
}

Value bytes(script::Context& ctx, std::string& s, const Value& prototype = Value()) { return ownBytes(ctx, std::move(s), prototype); }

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

/// From this size the checksum of a gzip file is made on a second thread: of 32 MB of one line it is a third of the work.
constexpr std::size_t kCheckApart = std::size_t(4) << 20;

/// Whether the encoder of our own is meant: a level at which it packs, and nothing else than usual.
bool isUsual(const zip::Options& o)
{
    const zip::Options usual;
    return (o.level == -1 || (o.level >= 1 && o.level <= 9)) && o.windowBits == usual.windowBits && o.memLevel == usual.memLevel && o.strategy == usual.strategy && o.params.empty();
}

/// Data at the levels from 1 to 9, by the encoder of our own; much of it in parts, on other threads too. False: `out` has nothing.
bool deflateUsual(zip::Format format, int level, std::string_view data, std::string& out, unsigned threads)
{
    // (Even parts, whose number depends on the size only: the output is the same on every machine.)
    constexpr std::size_t kLeastPart = 128 * 1024, kMostPart = 512 * 1024;
    const std::size_t size = data.size();
    if (!kHasDeflate || size < kDeflateLeast)
        return false;
    const std::size_t count = (size - 1) / std::clamp((size + 3) / 4, kLeastPart, kMostPart) + 1;
    std::vector<std::string> pieces(count);
    std::uint32_t check = 0;
    std::atomic<std::size_t> next{0};
    std::atomic<bool> good{true};
    const auto sum = [&] { check = format == zip::Format::Gzip ? zip::crc32(data) : format == zip::Format::Zlib ? adler32(data) : 0; };
    const auto work = [&]() noexcept {
        for (std::size_t i; (i = next.fetch_add(1, std::memory_order_relaxed)) <= count;) {
            if (i == count) {
                sum();
                break;
            }
            const std::size_t from = size * i / count, end = size * (i + 1) / count;
            try {
                if (!deflate(data.substr(from, end - from), data.substr(0, from), i + 1 == count, pieces[i], level))
                    good = false;
            } catch (const std::bad_alloc&) {
                good = false;
            }
        }
    };
    onThreads(std::min<std::size_t>(threads, count), work);
    if (!good)
        return false;
    std::size_t total = 18;
    for (const std::string& piece : pieces)
        total += piece.size();
    out.reserve(total);
    appendHead(format, level, '\xff', out);
    for (const std::string& piece : pieces)
        out.append(piece);
    appendTail(format, check, size, out);
    return true;
}

/// Data as one zstd frame at a level that packs fast, by the encoder of our own; much of it in parts, on other threads too, each of
/// which goes by the 2 MB before it. False: `out` has nothing.
bool zstdUsual(std::string_view data, int level, std::string& out, unsigned threads)
{
    // (Even parts, whose number depends on the size only: the output is the same on every machine.)
    constexpr std::size_t kLeastPart = 512 * 1024, kMostPart = 2048 * 1024, kBefore = 2048 * 1024;
    static_assert(2 * kMostPart <= kZstdMostPart);
    const std::size_t size = data.size();
    if (!kHasZstdEncoder || size < kZstdLeast || level < 1 || level > 5)
        return false;
    const std::size_t count = std::max<std::size_t>(size / std::clamp(size / 4, kLeastPart, kMostPart), 1);
    std::vector<std::string> pieces(count);
    std::atomic<std::size_t> next{0};
    std::atomic<bool> good{true};
    const auto work = [&]() noexcept {
        for (std::size_t i; (i = next.fetch_add(1, std::memory_order_relaxed)) < count;) {
            const std::size_t from = size * i / count, end = size * (i + 1) / count, window = std::min(from, kBefore);
            try {
                pieces[i].reserve(std::min<std::size_t>((end - from) / 2 + 64, 65536));
                if (i == 0)
                    zstdHead(size, pieces[i]);
                if (!zstdPart(data.substr(from, end - from), data.substr(from - window, window), i + 1 == count, level, pieces[i]))
                    good = false;
            } catch (const std::bad_alloc&) {
                good = false;
            }
        }
    };
    onThreads(std::min<std::size_t>(threads, count), work);
    if (!good)
        return false;
    if (count == 1) {
        out.swap(pieces[0]);
        return true;
    }
    std::size_t total = 0;
    for (const std::string& piece : pieces)
        total += piece.size();
    out.reserve(total);
    for (const std::string& piece : pieces)
        out.append(piece);
    return true;
}

#if defined(PECHKA_ZSTD_PARTS)
/// Much data as one zstd frame, at a level that packs fast, in parts on several threads: each part goes by the 256 KB before it
/// too, as in zstd's own mode with threads, which the libraries of the systems do not have. False: `out` has nothing.
bool zstdInParts(std::string_view data, int level, std::string& out, unsigned threads)
{
    // (Even parts, whose number depends on the size only: the output is the same on every machine.)
    constexpr std::size_t kLeastPart = 512 * 1024, kMostPart = 2048 * 1024, kBefore = 256 * 1024;
    const std::size_t size = data.size();
    if (size < 2 * kLeastPart || level < 1 || level > 5)
        return false;
    const std::size_t count = size / std::clamp(size / 4, kLeastPart, kMostPart);
    struct Piece
    {
        std::unique_ptr<char[]> bytes;  // (Only the pages that the output reaches are touched.)
        std::size_t size = 0;
    };
    std::vector<Piece> pieces(count);
    std::atomic<std::size_t> next{0};
    std::atomic<bool> good{true};
    const auto work = [&]() noexcept {
        const std::unique_ptr<ZSTD_CCtx, decltype(&ZSTD_freeCCtx)> c(ZSTD_createCCtx(), ZSTD_freeCCtx);
        for (std::size_t i; (i = next.fetch_add(1, std::memory_order_relaxed)) < count;) {
            const std::size_t from = size * i / count, some = size * (i + 1) / count - from, before = std::min(from, kBefore);
            const char* const p = data.data() + from;
            const std::size_t room = ZSTD_compressBound(some) + ZSTD_FRAMEHEADERSIZE_MAX;
            Piece& piece = pieces[i];
            piece.bytes.reset(new (std::nothrow) char[room]);
            ZSTD_parameters params = ZSTD_getParams(level, size, 0);
            params.fParams = {/*contentSizeFlag=*/i == 0, /*checksumFlag=*/0, /*noDictIDFlag=*/1};
            if (!c || !piece.bytes ||
                ZSTD_isError(ZSTD_compressBegin_advanced(c.get(), p - before, before, params, i == 0 ? size : ZSTD_CONTENTSIZE_UNKNOWN))) {
                good = false;
                continue;
            }
            if (i != 0) {
                // The frame has a head already, and the decoder's last offsets are those of the part before.
                ZSTD_compressContinue(c.get(), piece.bytes.get(), room, p, 0);
                ZSTD_invalidateRepCodes(c.get());
            }
            piece.size = (i + 1 == count ? ZSTD_compressEnd : ZSTD_compressContinue)(c.get(), piece.bytes.get(), room, p, some);
            if (ZSTD_isError(piece.size))
                good = false;
        }
    };
    onThreads(std::min<std::size_t>(threads, count), work);
    if (!good)
        return false;
    std::size_t total = 0;
    for (const Piece& piece : pieces)
        total += piece.size;
    out.reserve(total);
    for (const Piece& piece : pieces)
        out.append(piece.bytes.get(), piece.size);
    return true;
}
#endif

/// `zip::deflate`: by an encoder of our own, and of much data the checksum of a gzip file made meanwhile.
zip::Status deflateAtOnce(zip::Format format, std::string_view data, std::string& out, zip::Options o)
{
    if (isUsual(o) && format <= zip::Format::Raw) {
        // (The levels above the usual one take much longer for what is special, and make it no smaller.)
        if (deflateUsual(format, o.level, data, out, o.threads))
            return zip::Status::Ok;
    }
    if (format == zip::Format::Zstd && o.params.empty() && o.dictionary.empty()) {
        const int level = o.level == -1 ? ZSTD_CLEVEL_DEFAULT : o.level;
        if (zstdUsual(data, level, out, o.threads))
            return zip::Status::Ok;
#if defined(PECHKA_ZSTD_PARTS)
        if (zstdInParts(data, level, out, o.threads))
            return zip::Status::Ok;
#endif
    }
    // (Brotli's parameter 1 is the quality.)
    if (format == zip::Format::Brotli && o.dictionary.empty() && (o.params.empty() || (o.params.size() == 1 && o.params[0].first == 1 && o.params[0].second <= 11)) &&
        brotlied(reinterpret_cast<const std::uint8_t*>(data.data()), data.size(), o.params.empty() ? 11 : int(o.params[0].second), out))
        return zip::Status::Ok;
    if (format != zip::Format::Gzip || data.size() < kCheckApart || o.threads < 2 || o.level < -1 || o.level > 9 || o.windowBits != 15 || o.memLevel != 8 || o.strategy || !o.params.empty())
        return zip::deflate(format, data, out, o);
    std::uint32_t check = 0;
    std::thread sum;
    try {
        sum = std::thread([&] { check = zip::crc32(data); });
    } catch (const std::system_error&) {
        return zip::deflate(format, data, out, o);
    }
    out.append("\x1f\x8b\x08\0\0\0\0\0", 8).append({o.level == 0 || o.level == 1 ? '\x04' : o.level < 8 ? '\0' : '\x02', '\xff'});
    zip::Status status;
    try {
        status = zip::deflate(zip::Format::Raw, data, out, o);
    } catch (...) {
        sum.join();
        throw;
    }
    sum.join();
    appendTail(format, check, data.size(), out);
    return status;
}

/// How long the head of a gzip member is; 0: it is none, or not whole.
std::size_t gzipHead(std::string_view data)
{
    const auto at = [&](std::size_t i) { return static_cast<unsigned char>(data[i]); };
    if (data.size() < 18 || at(0) != 0x1f || at(1) != 0x8b || at(2) != 8 || (at(3) & 0xE0))
        return 0;
    std::size_t n = 10;
    if (at(3) & 4)
        n += 2 + (at(n) | std::size_t(at(n + 1)) << 8);
    for (const int text : {8, 16})  // (a name, a comment)
        if (at(3) & text)
            n = n < data.size() ? data.find('\0', n) + 1 : 0;
    if (at(3) & 2)
        n += 2;
    return n >= 10 && n + 8 < data.size() ? n : 0;
}

/// Where a decoder's bytes go: a new Uint8Array (`prototype`: Buffer's, or none), or memory that no engine knows.
struct ToValue
{
    script::Context& ctx;
    const Value& prototype;
    Value made;
};
std::uint8_t* roomIn(ToValue& to, std::size_t size)
{
    to.made = to.ctx.newUint8ArrayUncleared(size, to.prototype);
    return static_cast<std::uint8_t*>(to.made.bytes().data);
}
void takeIn(ToValue& to, Unbrotlied& r)
{
    if (r.size < kOwnBytes) {
        std::uint8_t* const at = roomIn(to, r.size);
        if (r.size)
            std::memcpy(at, r.get(), r.size);
        return;
    }
    const std::size_t size = r.size;
    to.made = wrapPooledBytes(to.ctx, r.release(), size);
}
std::uint8_t* roomIn(RawBytes& to, std::size_t size)
{
    to.reset();
    if (!to.resize(size))
        throw std::bad_alloc();
    to.size = size;
    return reinterpret_cast<std::uint8_t*>(to.get());
}
void takeIn(RawBytes& to, Unbrotlied& r)
{
    to.reset();
    to.size = r.size;
    to.block = r.release();
}

/// The data of a gzip file that has one member, of a zstd frame that says its size, of a brotli stream, or of a small zlib or raw
/// stream, by the decoders of our own, into `out`: a `ToValue`, or `RawBytes` on any thread. False: `zip::inflate` is to do it,
/// and has the messages.
template <class Out>
bool inflateAtOnce(zip::Format format, std::string_view data, const zip::Options& o, Out& to)
{
    const std::size_t maxOutput = o.maxOutput;
    constexpr std::size_t kRoom = 65536;
    thread_local const std::unique_ptr<std::uint8_t[]> room(new std::uint8_t[kRoom]);
    const auto* const p = reinterpret_cast<const std::uint8_t*>(data.data());
    const auto made = [&](std::size_t size) {
        std::uint8_t* const at = roomIn(to, size);
        if (size)
            std::memcpy(at, room.get(), size);
        return true;
    };
    if (format == zip::Format::Gzip) {
        const std::size_t head = gzipHead(data);
        if (!head)
            return false;
        std::uint32_t tail[2];
        std::memcpy(tail, p + data.size() - 8, 8);
        const std::size_t size = tail[1], packed = data.size() - head - 8;
        // (Deflate packs at most 1032 bytes into one.)
        if (!size || size > data.size() * 1032 || (maxOutput && size > maxOutput))
            return false;
        // (A few are copied: with room after them the decoder has no end to look for.)
        const bool few = size <= kRoom / 8;
        std::uint8_t* const at = few ? room.get() : roomIn(to, size);
        const Inflated r = inflateWhole(p + head, packed, at, few ? kRoom : size);
        if (!r.good || r.used != packed || r.made != size)
            return false;
        std::uint32_t crc = 0;
        if (size >= (std::size_t(2) << 20)) {
            const auto gf2Mul = [](const std::uint32_t mat[32], std::uint32_t vec) noexcept {
                std::uint32_t sum = 0;
                for (int i = 0; vec; ++i, vec >>= 1)
                    if (vec & 1)
                        sum ^= mat[i];
                return sum;
            };
            const auto gf2Square = [&](std::uint32_t out[32], const std::uint32_t mat[32]) noexcept {
                for (int n = 0; n < 32; ++n)
                    out[n] = gf2Mul(mat, mat[n]);
            };
            const auto crcCombine = [&](std::uint32_t crc1, std::uint32_t crc2, std::size_t len2) noexcept {
                if (!len2)
                    return crc1;
                std::uint32_t odd[32], even[32];
                odd[0] = 0xEDB88320u;
                for (int n = 1; n < 32; ++n)
                    odd[n] = 1u << (n - 1);
                gf2Square(even, odd);
                gf2Square(odd, even);
                do {
                    gf2Square(even, odd);
                    if (len2 & 1)
                        crc1 = gf2Mul(even, crc1);
                    if ((len2 >>= 1) == 0)
                        break;
                    gf2Square(odd, even);
                    if (len2 & 1)
                        crc1 = gf2Mul(odd, crc1);
                    len2 >>= 1;
                } while (len2);
                return crc1 ^ crc2;
            };
            const std::size_t parts = std::min<std::size_t>(std::max<std::size_t>(1, os::usableCores()), std::min<std::size_t>(8, size >> 20));
            std::uint32_t partCrc[8] = {};
            std::size_t partLen[8] = {};
            std::atomic<std::size_t> next{0};
            const auto work = [&]() noexcept {
                for (std::size_t i; (i = next.fetch_add(1, std::memory_order_relaxed)) < parts;) {
                    const std::size_t from = size * i / parts, end = size * (i + 1) / parts;
                    partLen[i] = end - from;
                    partCrc[i] = zip::crc32({reinterpret_cast<const char*>(at + from), partLen[i]});
                }
            };
            onThreads(parts, work);
            crc = partCrc[0];
            for (std::size_t i = 1; i < parts; ++i)
                crc = crcCombine(crc, partCrc[i], partLen[i]);
        } else {
            crc = zip::crc32({reinterpret_cast<const char*>(at), size});
        }
        if (crc != tail[0])
            return false;
        return !few || made(size);
    }
    if (format == zip::Format::Zstd) {
        const std::size_t size = unzstdSize(p, data.size());
        if (!size || (maxOutput && size > maxOutput) || !o.params.empty())
            return false;
        const bool few = size <= kRoom / 8;
        if (!unzstdWhole(p, data.size(), few ? room.get() : roomIn(to, size), size))
            return false;
        return !few || made(size);
    }
    if (format == zip::Format::Brotli) {
        Unbrotlied r;
        if (!o.params.empty() || !unbrotli(p, data.size(), maxOutput, r))
            return false;
        takeIn(to, r);
        return true;
    }
    const bool zlib = format == zip::Format::Zlib;
    if ((!zlib && format != zip::Format::Raw) || data.size() > kRoom / 4 || data.size() < (zlib ? 7u : 1u))
        return false;
    // (A window of up to 32 KB, and no dictionary.)
    if (zlib && (!kHasDeflate || (p[0] & 15) != 8 || p[0] >> 4 > 7 || (p[0] << 8 | p[1]) % 31 || (p[1] & 32)))
        return false;
    const std::size_t head = zlib ? 2 : 0, tail = zlib ? 4 : 0;
    const Inflated r = inflateWhole(p + head, data.size() - head - tail, room.get(), kRoom);
    if (!r.good || (maxOutput && r.made > maxOutput))
        return false;
    if (zlib) {
        const std::uint8_t* const sum = p + head + r.used;
        if (adler32({reinterpret_cast<const char*>(room.get()), r.made}) != (std::uint32_t(sum[0]) << 24 | sum[1] << 16 | sum[2] << 8 | sum[3]))
            return false;
    }
    return made(r.made);
}

/// The same by a stream, with the text of what is wrong. Ok: `out` has all.
zip::Status inflateSlowly(zip::Format format, std::string_view data, const zip::Options& o, bool lenient, std::string& out, std::string& message)
{
    if (kHasDeflate && format <= zip::Format::Auto) {
        InflateStream s(format, o.maxOutput, lenient);
        const zip::Status st = s.write(data, true, out);
        if (st == zip::Status::End)
            return zip::Status::Ok;
        message = s.message();
        return st == zip::Status::TooLarge ? st : zip::Status::Error;
    }
    const char* text = "";
    const zip::Status st = zip::inflate(format, data, out, o, &text);
    message = text ? text : "";
    return st;
}

const int kDeflateKey = 0;
void freeDeflate(void* p) { delete static_cast<DeflateStream*>(p); }
const int kInflateKey = 0;
void freeInflate(void* p) { delete static_cast<InflateStream*>(p); }

const int kStreamKey = 0;
void freeStream(void* p) { delete static_cast<zip::Stream*>(p); }

const int kZstdKey = 0;
void freeZstd(void* p) { ZSTD_freeCCtx(static_cast<ZSTD_CCtx*>(p)); }

/// What the stream makes of `data`. False: `out` has the text of the error.
bool zstdWrite(ZSTD_CCtx* c, std::string_view data, ZSTD_EndDirective mode, std::string& out)
{
    ZSTD_inBuffer in{data.data(), data.size(), 0};
    std::size_t made = 0, left;
    do {
        out.resize(made + (made ? made : ZSTD_CStreamOutSize()));
        ZSTD_outBuffer o{out.data(), out.size(), made};
        left = ZSTD_compressStream2(c, &o, &in, mode);
        if (ZSTD_isError(left)) {
            out = ZSTD_getErrorName(left);
            return false;
        }
        made = o.pos;
    } while (mode == ZSTD_e_continue ? in.pos < in.size : left != 0);
    out.resize(made);
    return true;
}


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

/// Threads that share their work: one with a long piece gives parts of it to those that have nothing left.
class WorkShare
{
public:
    /// Starts `threads` threads that do what is given, until `close`.
    explicit WorkShare(std::size_t threads)
    {
        for (std::size_t t = 0; t < threads; ++t)
            pool_.emplace_back([this] {
                std::unique_lock<std::mutex> lock(m_);
                serve(lock);
            });
    }
    ~WorkShare() { close(); }
    /// Nothing more is given but by parts that run: this thread does what is left with the others, and all is done after it.
    void close()
    {
        if (closed_)
            return;
        closed_ = true;
        {
            std::unique_lock<std::mutex> lock(m_);
            leave();
            serve(lock);
        }
        for (std::thread& t : pool_)
            t.join();
    }
    /// Whether a thread waits for something to do.
    bool wanted() const noexcept { return idle_.load(std::memory_order_relaxed) != 0; }
    void give(std::function<void()> part)
    {
        const std::lock_guard<std::mutex> lock(m_);
        parts_.push_back(std::move(part));
        changed_.notify_one();
    }

private:
    void leave()
    {
        if (--busy_ == 0 && parts_.empty())
            changed_.notify_all();
    }
    void serve(std::unique_lock<std::mutex>& lock)
    {
        for (;;) {
            ++idle_;
            changed_.wait(lock, [&] { return !parts_.empty() || busy_ == 0; });
            if (parts_.empty())
                return;
            --idle_;
            ++busy_;
            const std::function<void()> part = std::move(parts_.back());
            parts_.pop_back();
            lock.unlock();
            part();
            lock.lock();
            leave();
        }
    }

    std::mutex m_;
    std::condition_variable changed_;
    std::vector<std::function<void()>> parts_;
    std::size_t busy_ = 1;  ///< threads that may still give a part: the one that made this is one until `close`
    std::atomic<std::size_t> idle_{0};
    bool closed_ = false;
    std::vector<std::thread> pool_;
};

/// The packages of an install on their way from the cache to node_modules, and what came of each.
struct LinkWork
{
    struct Job
    {
        std::string from, to, error;
        bool copy = false, scripts = false;
        bool look = true;  ///< for scripts, in its package.json
    };
    std::deque<Job> jobs;  ///< (each stays in its place)
    WorkShare share;       ///< (its threads end before the jobs do)
    explicit LinkWork(std::size_t threads) : share(threads) {}
};

void makeDirs(const std::string& dir, std::set<std::string>& made)
{
    if (dir.empty() || !made.insert(dir).second)
        return;
#if defined(_WIN32)
    const auto make = [&] { return sys::fs::makeDirectory(dir.c_str(), 0755, false); };
#else
    const auto make = [&] { return ::mkdir(dir.c_str(), 0755) == 0 ? 0 : errno; };
#endif
    if (make() != ENOENT)
        return;
    const std::size_t slash = dir.rfind('/');
    if (slash != std::string::npos && slash > 0)
        makeDirs(dir.substr(0, slash), made);
    make();
}

#if !defined(_WIN32)
/// The bits of a new file's mode that the process leaves out (its umask), or all of them where that cannot be read.
mode_t maskOfNewFiles()
{
    static const mode_t mask = [] {
        char line[256];
        mode_t found = 0777;
        if (FILE* f = std::fopen("/proc/self/status", "rb")) {
            while (std::fgets(line, sizeof line, f))
                if (std::strncmp(line, "Umask:", 6) == 0) {
                    found = mode_t(std::strtoul(line + 6, nullptr, 8));
                    break;
                }
            std::fclose(f);
        }
        return found;
    }();
    return mask;
}
#endif

/// A .tgz as it is unpacked, some of it at a time, or the bytes of a .tar.
class TarballSource final : public tar::ByteSource
{
public:
    explicit TarballSource(std::string_view bytes) : packed_(bytes), gzip_(bytes.starts_with("\x1f\x8b"))
    {
        if (!gzip_)
            made_ = bytes;
    }
    std::size_t read(void* to, std::size_t size) override
    {
        while (made_.empty() && gzip_) {
            const std::string_view some = packed_.substr(0, 16 * 1024);
            packed_.remove_prefix(some.size());
            room_.clear();
            const zip::Status s = stream_.write(some, packed_.empty(), room_);
            if (s == zip::Status::Error)
                throw std::runtime_error(std::string("bad gzip data: ") + stream_.message());
            made_ = room_;
            if (packed_.empty())
                gzip_ = false;
        }
        const std::size_t n = std::min(size, made_.size());
        std::memcpy(to, made_.data(), n);
        made_.remove_prefix(n);
        return n;
    }

private:
    std::string_view packed_, made_;  ///< what is not read yet, before and after
    bool gzip_;
    std::string room_;
    InflateStream stream_{zip::Format::Gzip, 0, true};
};

}  // namespace

std::string extractTarball(std::string_view bytes, const std::string& dir)
{
    std::set<std::string> made;
    makeDirs(dir, made);
    std::vector<char> room(64 * 1024);
    try {
        auto from = std::make_unique<TarballSource>(bytes);
        TarballSource& source = *from;
        tar::Reader reader(std::move(from));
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
#if defined(_WIN32)
            const int fd = ::_wopen(os::widen(path).c_str(), _O_WRONLY | _O_CREAT | _O_TRUNC | _O_BINARY | _O_NOINHERIT, _S_IREAD | _S_IWRITE);
            if (fd < 0)
                return "cannot write " + path + ": " + std::strerror(errno);
            const struct Close
            {
                int fd;
                ~Close() { ::_close(fd); }
            } close{fd};
            while (const std::size_t left = reader.read(room.data(), room.size()))
                if (::_write(fd, room.data(), unsigned(left)) != int(left))
                    return "cannot write " + path + ": " + std::strerror(errno);
            continue;
#else
            const mode_t mode = (e.mode | 0644) & 0777;
            const int fd = ::open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, mode);
            if (fd < 0)
                return "cannot write " + path + ": " + std::strerror(errno);
            const struct Close
            {
                int fd;
                ~Close() { ::close(fd); }
            } close{fd};
            while (std::size_t left = reader.read(room.data(), room.size())) {
                for (const char* p = room.data(); left > 0;) {
                    const ssize_t n = ::write(fd, p, left);
                    if (n < 0) {
                        if (errno == EINTR)
                            continue;
                        return "cannot write " + path + ": " + std::strerror(errno);
                    }
                    p += n;
                    left -= std::size_t(n);
                }
            }
            if (mode & maskOfNewFiles())
                ::fchmod(fd, mode);
#endif
        }
        // (What follows the archive is read too: a file that is cut or damaged there is not whole.)
        while (source.read(room.data(), room.size())) {
        }
    } catch (const std::exception& ex) {
        return ex.what();
    }
    return {};
}

namespace {

#if defined(_WIN32)

/// `to` made again as `from`, by path (Windows has no calls relative to a directory's descriptor): directories made,
/// files hard-linked (or copied: `copy`, or another volume), links made again.
std::string linkDir(const std::string& from, const std::string& to, bool copy)
{
    std::vector<sys::fs::DirEntry> entries;
    if (const int e = sys::fs::readDirectory(from.c_str(), entries))
        return "cannot read " + from + ": " + sys::fs::errorText(e);
    for (const sys::fs::DirEntry& entry : entries) {
        if (copy && (entry.name == "node_modules" || entry.name == ".git"))
            continue;
        const std::string f = from + "/" + entry.name, t = to + "/" + entry.name;
        if (entry.type == sys::fs::EntryType::Directory) {
            if (const int e = sys::fs::makeDirectory(t.c_str(), 0755, false); e && e != EEXIST)
                return "cannot make " + t + ": " + sys::fs::errorText(e);
            const std::string error = linkDir(f, t, copy);
            if (!error.empty())
                return error;
        } else if (entry.type == sys::fs::EntryType::Symlink) {
            std::string target;
            if (sys::fs::readLink(f.c_str(), target) == 0)
                if (const int e = sys::fs::symlink(target.c_str(), t.c_str()); e && e != EEXIST)
                    return "cannot link " + t + ": " + sys::fs::errorText(e);
        } else if (entry.type == sys::fs::EntryType::File) {
            int e = copy ? EXDEV : sys::fs::link(f.c_str(), t.c_str());
            if (e == EEXIST) {
                sys::fs::unlink(t.c_str());
                e = sys::fs::link(f.c_str(), t.c_str());
            }
            if (e && (e = sys::fs::copyFile(f.c_str(), t.c_str(), false)) != 0)
                return "cannot write " + t + ": " + sys::fs::errorText(e);
        }
    }
    return {};
}

/// `to` made again as `from` (see linkDir). The directories above `to` are made when they are not there.
void linkTree(const std::string& from, const std::string& to, std::string& error, bool copy, WorkShare&)
{
    if (const int e = sys::fs::makeDirectory(to.c_str(), 0755, true); e)
        error = "cannot make " + to + ": " + sys::fs::errorText(e);
    else
        error = linkDir(from, to, copy);
}

#else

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

/// The open root of a directory tree that linkDir makes, for all that have a part of it.
struct LinkedTree
{
    int root = -1;
    std::string& error;  ///< the first fault, or empty
    std::mutex m;
    explicit LinkedTree(std::string& e) : error(e) {}
    ~LinkedTree()
    {
        if (root >= 0)
            ::close(root);
    }
    void fail(const std::string& message)
    {
        const std::lock_guard<std::mutex> lock(m);
        if (error.empty())
            error = message;
    }
};

/// The open source directory `in` made again at `rel` under the open destination root `toRoot` (`rel` empty: the root
/// itself, already made): directories made, files hard-linked (or copied), symbolic links made again. A directory in it
/// is given away when another thread has nothing to do. The source is read with getdents64 (no fdopendir: no fcntl,
/// fstat or allocation); the destination is never opened, each call names its place relative to the root. The kind of an
/// entry comes from the directory itself, so a file costs one `linkat`. The paths `from` and `to` are kept only for the
/// copy and for messages.
std::string linkDir(int in, const std::shared_ptr<LinkedTree>& tree, std::string& rel, std::string& from, std::string& to, bool copy, WorkShare& share)
{
    const int toRoot = tree->root;
    struct Dirent64
    {
        std::uint64_t ino;
        std::int64_t off;
        unsigned short reclen;
        unsigned char type;
        char name[1];
    };
    alignas(8) char buf[8192];
    std::string error;
    const std::size_t fromSize = from.size(), toSize = to.size(), relSize = rel.size();
#if defined(__APPLE__)
    // macOS has no getdents64: the entries come from readdir, put in the same records. The stream owns a copy of the
    // descriptor.
    DIR* dir = ::fdopendir(::dup(in));
    const auto readEntries = [&]() -> long {
        if (!dir)
            return -1;
        std::size_t at = 0;
        for (;;) {
            const long before = ::telldir(dir);
            errno = 0;
            const dirent* e = ::readdir(dir);
            if (!e)
                return errno && at == 0 ? -1 : long(at);
            const std::size_t length = std::strlen(e->d_name);
            const std::size_t size = (offsetof(Dirent64, name) + length + 1 + 7) & ~std::size_t(7);
            if (at + size > sizeof buf) {
                ::seekdir(dir, before);
                return long(at);
            }
            auto* out = reinterpret_cast<Dirent64*>(buf + at);
            out->ino = e->d_ino;
            out->off = 0;
            out->reclen = static_cast<unsigned short>(size);
            out->type = e->d_type;
            std::memcpy(out->name, e->d_name, length + 1);
            at += size;
        }
    };
#endif
    for (;;) {
#if defined(__APPLE__)
        const long got = readEntries();
#else
        const long got = ::syscall(SYS_getdents64, in, buf, sizeof buf);
#endif
        if (got <= 0) {
            if (got < 0)
                error = "cannot read " + from + ": " + std::strerror(errno);
            break;
        }
        for (long at = 0; at < got && error.empty();) {
            const auto* e = reinterpret_cast<const Dirent64*>(buf + at);
            at += e->reclen;
            const char* name = e->name;
            if (name[0] == '.' && (name[1] == 0 || (name[1] == '.' && name[2] == 0)))
                continue;
            if (copy && (std::strcmp(name, "node_modules") == 0 || std::strcmp(name, ".git") == 0))
                continue;
            unsigned char type = e->type;
            struct stat st;
            st.st_mode = 0644;
            if (type == DT_UNKNOWN || (copy && type == DT_REG)) {  // a file system that does not say; or the mode, for a copy
                if (::fstatat(in, name, &st, AT_SYMLINK_NOFOLLOW) != 0)
                    continue;
                type = S_ISDIR(st.st_mode) ? DT_DIR : S_ISLNK(st.st_mode) ? DT_LNK : S_ISREG(st.st_mode) ? DT_REG : DT_UNKNOWN;
            }
            from.resize(fromSize);
            to.resize(toSize);
            rel.resize(relSize);
            ((from += '/') += name);
            ((to += '/') += name);
            if (relSize)
                rel += '/';
            rel += name;
            if (type == DT_DIR) {
                const int sub = ::openat(in, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
                if (sub < 0) {
                    error = "cannot read " + from + ": " + std::strerror(errno);
                } else {
                    if (::mkdirat(toRoot, rel.c_str(), 0755) != 0 && errno != EEXIST)
                        error = "cannot make " + to + ": " + std::strerror(errno);
                    else if (share.wanted()) {
                        share.give([sub, tree, rel, from, to, copy, &share]() mutable {
                            tree->fail(linkDir(sub, tree, rel, from, to, copy, share));
                            ::close(sub);
                        });
                        continue;
                    } else
                        error = linkDir(sub, tree, rel, from, to, copy, share);
                    ::close(sub);
                }
            } else if (type == DT_LNK) {
                char target[4096];
                const ssize_t n = ::readlinkat(in, name, target, sizeof target - 1);
                if (n > 0) {
                    target[n] = 0;
                    if (::symlinkat(target, toRoot, rel.c_str()) != 0 && errno != EEXIST)
                        error = "cannot link " + to + ": " + std::strerror(errno);
                }
            } else if (type == DT_REG) {
                if (copy) {
                    error = copyFile(from, to, st.st_mode & 0777);
                } else if (::linkat(in, name, toRoot, rel.c_str(), 0) != 0) {
                    if (errno == EEXIST) {
                        ::unlinkat(toRoot, rel.c_str(), 0);
                        if (::linkat(in, name, toRoot, rel.c_str(), 0) == 0)
                            continue;
                    }
                    // Another file system, or too many links: a copy, with the file's mode.
                    if (::fstatat(in, name, &st, 0) != 0)
                        st.st_mode = 0644;
                    error = copyFile(from, to, st.st_mode & 0777);
                }
            }
        }
        if (!error.empty())
            break;
    }
#if defined(__APPLE__)
    if (dir)
        ::closedir(dir);
#endif
    from.resize(fromSize);
    to.resize(toSize);
    rel.resize(relSize);
    return error;
}

/// `to` made again as `from` (see linkDir). The directories above `to` are made when they are not there. `error` gets the
/// first fault, also of the parts given to `share`.
void linkTree(const std::string& from, const std::string& to, std::string& error, bool copy, WorkShare& share)
{
    const auto tree = std::make_shared<LinkedTree>(error);
    const int in = ::open(from.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (in < 0)
        return tree->fail("cannot read " + from + ": " + std::strerror(errno));
    std::set<std::string> made;
    makeDirs(to, made);
#if defined(__APPLE__)  // (macOS has no O_PATH)
    tree->root = ::open(to.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
#else
    tree->root = ::open(to.c_str(), O_PATH | O_DIRECTORY | O_CLOEXEC);
#endif
    if (tree->root < 0) {
        tree->fail("cannot make " + to + ": " + std::strerror(errno));
    } else {
        std::string fromPath = from, toPath = to, rel;
        tree->fail(linkDir(in, tree, rel, fromPath, toPath, copy, share));
    }
    ::close(in);
}

#endif

/// The string that the top-level key "version" of the JSON object `t` holds, or empty: when there is none, when it
/// has an escape in it, or when the brackets and strings of `t` do not close (not JSON). The whole text is walked, a
/// package.json being a few KB; `JSON.parse` of each cost `install` most of the time of a run with nothing to do.
std::string topLevelVersion(std::string_view t)
{
    std::string found;
    int depth = 0;
    bool keyNext = false, closed = false;
    for (std::size_t i = 0; i < t.size(); ++i) {
        const char c = t[i];
        if (c == '"') {
            const std::size_t start = ++i;
            bool escaped = false;
            for (; i < t.size() && t[i] != '"'; ++i)
                if (t[i] == '\\') {
                    escaped = true;
                    ++i;
                }
            if (i >= t.size())
                return std::string();
            const std::string_view text = t.substr(start, i - start);
            if (depth == 1 && keyNext) {
                keyNext = false;
                if (text == "version") {
                    // Its value, when that is a string.
                    std::size_t v = i + 1;
                    while (v < t.size() && (t[v] == ' ' || t[v] == '\t' || t[v] == '\n' || t[v] == '\r' || t[v] == ':'))
                        ++v;
                    if (v < t.size() && t[v] == '"') {
                        const std::size_t end = t.find_first_of("\"\\", v + 1);
                        if (end != std::string_view::npos && t[end] == '"')
                            found.assign(t.substr(v + 1, end - v - 1));
                        else
                            found.clear();
                    }
                }
            }
            (void)escaped;
        } else if (c == '{' || c == '[') {
            if (closed)
                return std::string();
            ++depth;
            keyNext = depth == 1 && c == '{';
        } else if (c == '}' || c == ']') {
            if (--depth < 0)
                return std::string();
            closed = depth == 0;
        } else if (c == ',' && depth == 1) {
            keyNext = true;
        }
    }
    return depth == 0 && closed ? found : std::string();
}

/// One line for each package under a node_modules directory, in name order, into `out`: its path from the first
/// node_modules, a tab, and the size and the time of change of its package.json (empty when it has none), or `->` and
/// the target for a link. A package's own node_modules follows it. Entries that start with a dot (`.bin`, `.cache`)
/// are left out. The directory is `name` under the open directory `parent`: every call is relative to a descriptor,
/// so the kernel does not walk the long path of the project again for each of some hundreds of packages.
#if defined(_WIN32)
void listPackages(const std::string& dir, const std::string& prefix, std::string& out)
{
    std::vector<sys::fs::DirEntry> entries;
    if (sys::fs::readDirectory(dir.c_str(), entries) != 0)
        return;
    std::sort(entries.begin(), entries.end(), [](const sys::fs::DirEntry& a, const sys::fs::DirEntry& b) { return a.name < b.name; });
    for (const sys::fs::DirEntry& e : entries) {
        if (e.name[0] == '.')
            continue;
        const bool link = e.type == sys::fs::EntryType::Symlink, directory = e.type == sys::fs::EntryType::Directory;
        if (e.name[0] == '@' && directory) {
            listPackages(dir + "/" + e.name, prefix + e.name + "/", out);  // a scope: its packages
            continue;
        }
        out += prefix;
        out += e.name;
        if (link) {
            std::string target;
            sys::fs::readLink((dir + "/" + e.name).c_str(), target);
            out += "\t->";
            out += target;
            out += '\n';
            continue;
        }
        out += '\t';
        sys::fs::Stat st;
        if (sys::fs::stat((dir + "/" + e.name + "/package.json").c_str(), st) == 0) {
            out += std::to_string(st.size);
            out += ':';
            out += std::to_string(st.mtimeNs);
        }
        out += '\n';
        listPackages(dir + "/" + e.name + "/node_modules", prefix + e.name + "/node_modules/", out);
    }
}
#else
void listPackages(int parent, const char* name, const std::string& prefix, std::string& out)
{
    const int fd = ::openat(parent, name, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0)
        return;
    DIR* d = ::fdopendir(fd);
    if (!d) {
        ::close(fd);
        return;
    }
    std::vector<std::pair<std::string, unsigned char>> names;
    while (const dirent* e = ::readdir(d))
        if (e->d_name[0] != '.')
            names.emplace_back(e->d_name, e->d_type);
    std::sort(names.begin(), names.end());
    std::string path;
    for (const auto& [entry, type] : names) {
        bool link = type == DT_LNK, directory = type == DT_DIR;
        if (type == DT_UNKNOWN) {  // a file system that does not say
            struct stat st;
            if (::fstatat(fd, entry.c_str(), &st, AT_SYMLINK_NOFOLLOW) == 0) {
                link = S_ISLNK(st.st_mode);
                directory = S_ISDIR(st.st_mode);
            }
        }
        if (entry[0] == '@' && directory) {
            listPackages(fd, entry.c_str(), prefix + entry + "/", out);  // a scope: its packages
            continue;
        }
        out += prefix;
        out += entry;
        if (link) {
            char target[4096];
            const ssize_t n = ::readlinkat(fd, entry.c_str(), target, sizeof target);
            out += "\t->";
            out.append(target, n > 0 ? std::size_t(n) : 0);
            out += '\n';
            continue;
        }
        // Its package.json by size and time of change, which costs one call and no read: a file somebody changed
        // differs, and then `install` reads the versions.
        out += '\t';
        struct stat st;
        path.assign(entry).append("/package.json");
        if (::fstatat(fd, path.c_str(), &st, 0) == 0) {
            out += std::to_string(st.st_size);
            out += ':';
#if defined(__APPLE__)
            out += std::to_string(std::int64_t(st.st_mtimespec.tv_sec) * 1000000000 + st.st_mtimespec.tv_nsec);
#else
            out += std::to_string(std::int64_t(st.st_mtim.tv_sec) * 1000000000 + st.st_mtim.tv_nsec);
#endif
        }
        out += '\n';
        path.assign(entry).append("/node_modules");
        listPackages(fd, path.c_str(), prefix + entry + "/node_modules/", out);
    }
    ::closedir(d);  // closes fd
}
#endif

/// The text of `file` in `text`; false when it cannot be opened.
bool readText(const std::string& file, std::string& text)
{
    text.clear();
    FILE* f = std::fopen(file.c_str(), "rb");
    if (!f)
        return false;
    char chunk[8192];
    for (std::size_t got; (got = std::fread(chunk, 1, sizeof chunk, f)) > 0;)
        text.append(chunk, got);
    std::fclose(f);
    return true;
}

/// The work of deflateLater and inflateLater, on a thread of the pool.
struct Later
{
    zip::Format format;
    zip::Options o;
    std::string data, out, message;
    RawBytes whole;
    zip::Status status = zip::Status::Ok;

    template <class F>
    void attempt(F&& work)
    {
        try {
            work();
        } catch (const std::bad_alloc&) {
            status = zip::Status::Error;
            message = "out of memory";
        }
    }
};

}  // namespace

void installZipNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("zip", n);

    def(ctx, n, "deflate", [&ctx, &rt](CallInfo& ci) -> Value {
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        zip::Options o = optionsOf(ci, 2);
        o.threads = (rt.isWorker() || data.size() < 65536) ? 1u : unsigned(os::usableCores());  // (the system is asked for the cores: 0.1 us)
        paramsOf(ci.arg(6), o);
        if (deflateAtOnce(zip::Format(ci.arg(0).toInt()), data, out, o) != zip::Status::Ok)
            ci.fail(script::ErrorCode::Exception, "deflate failed");
        return bytes(ctx, out, ci.arg(7));
    }, 7);
    def(ctx, n, "inflate", [&ctx](CallInfo& ci) -> Value {
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        zip::Options o;
        if (ci.arg(2).isNumber())
            o.maxOutput = std::size_t(ci.arg(2).toDouble());
        paramsOf(ci.arg(3), o);
        ToValue whole{ctx, ci.arg(5), Value()};
        if (inflateAtOnce(zip::Format(ci.arg(0).toInt()), data, o, whole))
            return whole.made;
        std::string message;
        const zip::Status st = inflateSlowly(zip::Format(ci.arg(0).toInt()), data, o, ci.arg(4).toBool(), out, message);
        return st == zip::Status::Ok ? bytes(ctx, out, ci.arg(5)) : ctx.array({Value(st == zip::Status::TooLarge ? -2 : -1), ctx.str(message)});
    }, 4);
    // deflateLater(format, data, level, windowBits, memLevel, strategy, params, prototype, done) and inflateLater(format, data,
    // maxOutput, params, prototype, done): what `deflate` and `inflate` give goes to `done`; the work is on the blocking pool,
    // from a copy of the bytes (the program may write to them, or transfer them, meanwhile).
    def(ctx, n, "deflateLater", [&ctx, &rt](CallInfo& ci) -> Value {
        std::string scratch;
        const auto job = std::make_shared<Later>();
        job->format = zip::Format(ci.arg(0).toInt());
        job->data = viewOf(ci.arg(1), scratch);
        job->o = optionsOf(ci, 2);
        job->o.threads = (rt.isWorker() || job->data.size() < 65536) ? 1u : unsigned(os::usableCores());
        paramsOf(ci.arg(6), job->o);
        rt.runBlocking([job] { job->attempt([&] { job->status = deflateAtOnce(job->format, job->data, job->out, job->o); }); },
                       [&ctx, job, prototype = ci.arg(7), done = ci.arg(8)] {
                           done.call({job->status == zip::Status::Ok ? bytes(ctx, job->out, prototype) : ctx.array({Value(-1), ctx.str("deflate failed")})});
                       });
        return Value::undefined();
    }, 9);
    def(ctx, n, "inflateLater", [&ctx, &rt](CallInfo& ci) -> Value {
        std::string scratch;
        const auto job = std::make_shared<Later>();
        job->format = zip::Format(ci.arg(0).toInt());
        job->data = viewOf(ci.arg(1), scratch);
        if (ci.arg(2).isNumber())
            job->o.maxOutput = std::size_t(ci.arg(2).toDouble());
        paramsOf(ci.arg(3), job->o);
        rt.runBlocking([job] {
            job->attempt([&] {
                if (inflateAtOnce(job->format, job->data, job->o, job->whole))
                    return;
                job->whole = RawBytes();
                job->status = inflateSlowly(job->format, job->data, job->o, false, job->out, job->message);
            });
        }, [&ctx, job, prototype = ci.arg(4), done = ci.arg(5)] {
            if (job->status != zip::Status::Ok) {
                done.call({ctx.array({Value(job->status == zip::Status::TooLarge ? -2 : -1), ctx.str(job->message)})});
            } else if (job->whole) {
                Value made = ownBytes(ctx, std::move(job->whole));
                made.setPrototype(prototype);
                done.call({made});
            } else {
                done.call({bytes(ctx, job->out, prototype)});
            }
        });
        return Value::undefined();
    }, 6);
    def(ctx, n, "stream", [&ctx](CallInfo& ci) -> Value {
        zip::Options o = optionsOf(ci, 2);
        if (ci.arg(6).isNumber())
            o.maxOutput = std::size_t(ci.arg(6).toDouble());
        std::string scratch;
        o.dictionary = viewOf(ci.arg(7), scratch);  // the stream keeps its own copy
        paramsOf(ci.arg(8), o);
        const zip::Format f = zip::Format(ci.arg(1).toInt());
        if (kHasDeflate && ci.arg(0).toBool() && f <= zip::Format::Raw && o.dictionary.empty() && isUsual(o))
            return ctx.native(&kDeflateKey, new DeflateStream(f, o.level), freeDeflate);
        if (kHasDeflate && !ci.arg(0).toBool() && f <= zip::Format::Auto && o.dictionary.empty() && o.windowBits == zip::Options{}.windowBits)
            return ctx.native(&kInflateKey, new InflateStream(f, o.maxOutput, ci.arg(9).toBool()), freeInflate);
        std::unique_ptr<zip::Stream> made = ci.arg(0).toBool() ? zip::Stream::deflater(f, o) : zip::Stream::inflater(f, o);
        if (!made)
            ci.fail(script::ErrorCode::Exception, "could not make the stream");
        zip::Stream* s = made.release();
        return ctx.native(&kStreamKey, s, freeStream);
    }, 10);
    def(ctx, n, "zstdStream", [&ctx](CallInfo& ci) -> Value {
        std::unique_ptr<ZSTD_CCtx, decltype(&ZSTD_freeCCtx)> c(ZSTD_createCCtx(), ZSTD_freeCCtx);
        zip::Options o;
        paramsOf(ci.arg(0), o);
        for (const auto& [key, value] : o.params)
            if (ZSTD_isError(ZSTD_CCtx_setParameter(c.get(), ZSTD_cParameter(key), int(value))))
                return Value::undefined();
        if (ci.arg(1).isNumber())
            ZSTD_CCtx_setPledgedSrcSize(c.get(), static_cast<unsigned long long>(ci.arg(1).toDouble()));
        return ctx.native(&kZstdKey, c.release(), freeZstd);
    }, 2);
    def(ctx, n, "zstdError", [](CallInfo& ci) -> Value {
        const std::string text = ci.arg(0).toString();
        for (int code = 1; code < ZSTD_error_maxCode; ++code)
            if (text == ZSTD_getErrorString(ZSTD_ErrorCode(code)))
                return Value(code);
        return Value(0);
    }, 1);
    def(ctx, n, "streamWrite", [&ctx](CallInfo& ci) -> Value {
        if (auto* c = static_cast<ZSTD_CCtx*>(ci.arg(0).nativeHandle(&kZstdKey))) {
            std::string scratch, out;
            const int f = ci.arg(2).toInt();
            if (!zstdWrite(c, viewOf(ci.arg(1), scratch), f == 4 ? ZSTD_e_end : f == 0 ? ZSTD_e_continue : ZSTD_e_flush, out))
                return ctx.array({Value(-1), ctx.str(out)});
            return bytes(ctx, out);
        }
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        const int f = ci.arg(2).toInt();
        const zip::Flush flush = f == 4 ? zip::Flush::Finish : f == 3 ? zip::Flush::Full : f ? zip::Flush::Sync : zip::Flush::None;
        if (auto* d = static_cast<DeflateStream*>(ci.arg(0).nativeHandle(&kDeflateKey))) {
            if (!d->write(data, flush, out))
                throw std::bad_alloc();
            return bytes(ctx, out);
        }
        const auto fault = [&](zip::Status st, const char* message) { return ctx.array({Value(st == zip::Status::TooLarge ? -2 : -1), ctx.str(message)}); };
        if (auto* i = static_cast<InflateStream*>(ci.arg(0).nativeHandle(&kInflateKey))) {
            const zip::Status st = i->write(data, flush == zip::Flush::Finish, out);
            return st == zip::Status::Error || st == zip::Status::TooLarge ? fault(st, i->message()) : bytes(ctx, out);
        }
        auto* s = static_cast<zip::Stream*>(ci.arg(0).nativeHandle(&kStreamKey));
        if (!s)
            ci.fail(script::ErrorCode::TypeError, "not a zlib stream");
        const zip::Status st = s->write(data.data(), data.size(), flush, out);
        if (st == zip::Status::Error || st == zip::Status::TooLarge)
            return fault(st, s->message());
        return bytes(ctx, out);
    }, 3);
    // streamTrailing(handle) -> the bytes of input after the end of an inflated stream
    def(ctx, n, "streamTrailing", [](CallInfo& ci) -> Value {
        if (auto* i = static_cast<InflateStream*>(ci.arg(0).nativeHandle(&kInflateKey)))
            return Value(double(i->trailing()));
        auto* s = static_cast<zip::Stream*>(ci.arg(0).nativeHandle(&kStreamKey));
        return Value(s ? double(s->trailing()) : 0.0);
    }, 1);
    n.set("brotli", Value(zip::brotliAvailable()));
    // extractTarballs(items, done?) -> results, or with `done` undefined at once and done(results) later: the batch is
    // then unpacked off the loop's thread, so that the downloads that are still under way go on meanwhile.
    def(ctx, n, "extractTarballs", [&ctx, &rt](CallInfo& ci) -> Value {
        struct Job
        {
            std::string_view bytes;
            std::string dir, error;
        };
        struct Batch
        {
            std::vector<Job> jobs;
            std::vector<Value> keep;  // the byte arrays stay alive while the threads read them
        };
        auto batch = std::make_shared<Batch>();
        const Value list = ci.arg(0);
        batch->jobs.resize(list.length());
        for (std::uint32_t i = 0; i < batch->jobs.size(); ++i) {
            const Value item = list.get(i);
            batch->keep.push_back(item.get(std::uint32_t(0)));
            const Value::Bytes b = batch->keep.back().bytes();
            batch->jobs[i].bytes = std::string_view(reinterpret_cast<const char*>(b.data), b.size);
            batch->jobs[i].dir = item.get(std::uint32_t(1)).toString();
        }
        const auto unpack = [batch] {
            std::vector<Job>& jobs = batch->jobs;
            std::atomic<std::size_t> next{0};
            auto work = [&] {
                for (std::size_t i = next++; i < jobs.size(); i = next++)
                    jobs[i].error = extractTarball(jobs[i].bytes, jobs[i].dir);
            };
            // As many threads as the cores this process may use (not the machine's: pinned to five of twenty, twenty threads
        // only take turns on the directory locks of the kernel).
        const std::size_t cores = os::usableCores();
        const std::size_t threads = std::min<std::size_t>(jobs.size(), std::max<std::size_t>(1, cores));
            std::vector<std::thread> pool;
            for (std::size_t t = 1; t < threads; ++t)
                pool.emplace_back(work);
            work();
            for (std::thread& t : pool)
                t.join();
        };
        const auto results = [&ctx, batch] {
            Value out = ctx.array();
            for (const Job& j : batch->jobs)
                out.push(j.error.empty() ? Value(true) : ctx.str(j.error));
            batch->keep.clear();
            return out;
        };
        const Value done = ci.arg(1);
        if (!done.isFunction()) {
            unpack();
            return results();
        }
        rt.runBlocking(unpack, [results, done] { done.call({results()}); });
        return Value::undefined();
    }, 2);
    // (The threads meet at the locks of a few directories: with more than eight the whole takes longer.)
    const auto work = std::make_shared<std::unique_ptr<LinkWork>>();
    def(ctx, n, "linkLater", [work](CallInfo& ci) -> Value {
        const Value list = ci.arg(0);
        if (!*work)
            *work = std::make_unique<LinkWork>(std::min(os::usableCores(), std::size_t(8)) - 1);
        for (std::uint32_t i = 0; i < list.length(); ++i) {
            const Value item = list.get(i);
            LinkWork::Job& j = (*work)->jobs.emplace_back();
            j.from = item.get(std::uint32_t(0)).toString();
            j.to = item.get(std::uint32_t(1)).toString();
            j.copy = item.get(std::uint32_t(2)).toBool();
            j.look = item.get(std::uint32_t(3)).toBool();
            (*work)->share.give([&j, &share = (*work)->share] {
                std::string text;
                if (j.look)
                    readText(j.from + "/package.json", text);
                // "preinstall" and "postinstall" end in install": one search finds all three.
                j.scripts = text.find("install\"") != std::string::npos;
                // (linkTree makes the directories above it when they are missing: a package nested under another may
                // be made before it, in another job.)
                linkTree(j.from, j.to, j.error, j.copy, share);
            });
        }
        return Value();
    }, 1);
    def(ctx, n, "linkDone", [&ctx, work](CallInfo&) -> Value {
        Value out = ctx.array();
        if (const std::unique_ptr<LinkWork> done = std::move(*work)) {
            done->share.close();
            for (const LinkWork::Job& j : done->jobs)
                out.push(j.error.empty() ? Value(j.scripts) : ctx.str(j.error));
        }
        return out;
    }, 0);
    // packageList(nodeModulesDir) -> what is installed, as text: see listPackages. `install` keeps the text of its
    // last run and compares: the same text, package.json and lockfile mean that nothing is to do.
    def(ctx, n, "packageList", [&ctx](CallInfo& ci) -> Value {
        std::string out;
#if defined(_WIN32)
        listPackages(ci.arg(0).toString(), std::string(), out);
#else
        listPackages(AT_FDCWD, ci.arg(0).toString().c_str(), std::string(), out);
#endif
        return ctx.str(out);
    }, 1);
    // packageVersions(files) -> for each package.json path its top-level "version" string, or null (no file, not
    // JSON, no such string): `install` asks this of every package to see that nothing is to do.
    def(ctx, n, "packageVersions", [&ctx](CallInfo& ci) -> Value {
        const Value list = ci.arg(0);
        const std::uint32_t count = list.length();
        Value out = ctx.array(count);
        std::string text;
        for (std::uint32_t i = 0; i < count; ++i) {
            const std::string file = list.get(i).toString();
            std::string version;
            if (readText(file, text))
                version = topLevelVersion(text);
            out.push(version.empty() ? Value::null() : ctx.str(version));
        }
        return out;
    }, 1);
    // filesExist(paths) -> for each path whether it is there: `install` asks it of every package of the cache at once.
    def(ctx, n, "filesExist", [&ctx](CallInfo& ci) -> Value {
        const Value list = ci.arg(0);
        const std::uint32_t count = list.length();
        Value out = ctx.array(count);
        for (std::uint32_t i = 0; i < count; ++i)
#if defined(_WIN32)
            out.push(Value(sys::fs::access(list.get(i).toString().c_str(), 0) == 0));
#else
            out.push(Value(::access(list.get(i).toString().c_str(), F_OK) == 0));
#endif
        return out;
    }, 1);
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        std::uint8_t* data;
        std::size_t size;
        double initial;
        if (!call.number(1, initial))
            return 0;
        if (call.bytes(0, data, size))
            return call.number(zip::crc32({reinterpret_cast<const char*>(data), size}, std::uint32_t(initial)));
        const QuickAscii text(call, 0);
        return text.ok ? call.number(zip::crc32(text.view, std::uint32_t(initial))) : 0;
    }>(ctx, n, "crc32", [](CallInfo& ci) -> Value {
        std::string scratch;
        const std::string_view data = viewOf(ci.arg(0), scratch);
        const std::uint32_t initial = ci.arg(1).isNumber() ? std::uint32_t(ci.arg(1).toDouble()) : 0;
        return Value(double(zip::crc32(data, initial)));
    }, 2);
}

}  // namespace pechka
