// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.hash on libcore's libhash.
//   hashes(other) -> { hash(data, seed), wyhash, ... }: a number for those of 32 bits, a bigint for those of 64.
//     `other(data)`: the text or the bytes for data that is neither.
#include <algorithm>
#include <cmath>
#include <string>

#include "deflate.hpp"
#include "hash/hash.hpp"
#include "pechka/rt/runtime.hpp"
#include "quick_text.hpp"
#include "text_codec.hpp"
#include "zip/zip.hpp"

namespace pechka {

namespace {

using script::Value;

struct Kind
{
    const char* name;
    bool wide;  // it gives 64 bits
    std::uint64_t (*hash)(const char* data, std::size_t size, std::uint64_t seed);
};

std::uint64_t adler(const char* data, std::size_t size, std::uint64_t)
{
    if constexpr (kHasDeflate)
        return adler32({data, size});
    std::uint32_t a = 1, b = 0;
    for (std::size_t i = 0; i < size;) {
        // 5552: the most bytes before the sums could pass 2^32 (zlib's NMAX).
        for (const std::size_t end = std::min<std::size_t>(size, i + 5552); i < end; ++i)
            b += a += static_cast<unsigned char>(data[i]);
        a %= 65521, b %= 65521;
    }
    return b << 16 | a;
}

// As Bun: crc32 goes on from a seed (the crc of what came before); adler32 and cityHash32 take none. (A seed of 32 bits is the
// low half.)
constexpr Kind kKinds[] = {
    {"hash", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::wyhash(p, n, seed); }},
    {"wyhash", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::wyhash(p, n, seed); }},
    {"adler32", false, adler},
    {"crc32", false, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return zip::crc32({p, n}, std::uint32_t(seed)); }},
    {"cityHash32", false, [](const char* p, std::size_t n, std::uint64_t) -> std::uint64_t { return hash::cityHash32(p, n); }},
    {"cityHash64", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::cityHash64WithSeed(p, n, seed); }},
    {"xxHash32", false, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::xxhash32(p, n, std::uint32_t(seed)); }},
    {"xxHash64", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::xxhash64(p, n, seed); }},
    {"xxHash3", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::xxh3_64(p, n, std::uint32_t(seed)); }},
    {"murmur32v2", false, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::murmur2_32(p, n, std::uint32_t(seed)); }},
    {"murmur32v3", false, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::murmur3_32(p, n, std::uint32_t(seed)); }},
    {"murmur64v2", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::murmur64a(p, n, seed); }},
    {"rapidhash", true, [](const char* p, std::size_t n, std::uint64_t seed) -> std::uint64_t { return hash::rapidhash(p, n, seed); }},
};

/// A seed as Bun reads it: a BigInt's low 64 bits; a number cut toward zero, a negative one wrapped, 2^64 and above the largest,
/// NaN and below -2^63 zero; anything else 0.
std::uint64_t seedOf(const Value& v)
{
    if (v.isNumber()) {
        const double d = std::trunc(v.toDouble());
        return d >= 18446744073709551616.0 ? ~std::uint64_t(0) : d >= 0 ? std::uint64_t(d) : d >= -9223372036854775808.0 ? std::uint64_t(std::int64_t(d)) : 0;
    }
    if (!v.isBigInt())
        return 0;
    std::uint64_t low = 0;
    const std::string digits = v.toString();
    for (const char c : digits)
        if (c != '-')
            low = low * 10 + std::uint64_t(c - '0');
    return digits[0] == '-' ? 0 - low : low;
}

/// The hash of text, as UTF-8 (a lone surrogate as U+FFFD), or of bytes.
std::uint64_t hashOf(const Kind& kind, const Value& data, std::uint64_t seed)
{
    if (!data.isString()) {
        const Value::Bytes b = data.bytes();
        return kind.hash(reinterpret_cast<const char*>(b.data), b.size, seed);
    }
    if (const std::string_view text = data.latin1(); text.data() && isAscii(text))
        return kind.hash(text.data(), text.size(), seed);
    char room[768];
    if (const std::size_t length = data.stringLength(); length * 3 <= sizeof room) {
        const std::size_t size = std::size_t(data.putUtf8(room) - room);
        if (size != length)
            wellFormUtf8InPlace(room, size);
        return kind.hash(room, size, seed);
    }
    const std::string text = wellFormedUtf8(data);
    return kind.hash(text.data(), text.size(), seed);
}

/// The quick way into the hash of ASCII text or of bytes, with a small seed or none.
template <std::size_t I>
std::uint64_t quickHash(const script::Context::QuickCall& call)
{
    constexpr const Kind& kind = kKinds[I];
    double seed = 0;
    if (!call.isUndefined(1) && !(call.number(1, seed) && seed >= 0 && seed < 9007199254740992.0))
        return 0;
    std::uint64_t v;
    std::uint8_t* data;
    std::size_t size;
    if (call.bytes(0, data, size)) {
        v = kind.hash(reinterpret_cast<const char*>(data), size, std::uint64_t(seed));
    } else {
        const QuickAscii text(call, 0);
        if (!text.ok)
            return 0;
        v = kind.hash(text.view.data(), text.view.size(), std::uint64_t(seed));
    }
    return kind.wide ? call.bigUint64(v) : call.number(double(v));
}
template <std::size_t... I>
void addQuickHashes(script::Context& ctx, const Value& hashes, std::index_sequence<I...>)
{
    (ctx.quick<quickHash<I>>(hashes.get(kKinds[I].name)), ...);
}

}  // namespace

void installHashNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    native.set("hashes", ctx.function("hashes", [&ctx](script::CallInfo& outer) -> Value {
        Value made = ctx.object();
        const Value other = outer.arg(0);
        for (const Kind& kind : kKinds)
            made.set(kind.name, ctx.function(kind.name, [&ctx, &kind, other](script::CallInfo& ci) -> Value {
                const Value& data = ci.arg(0);
                const std::uint64_t seed = seedOf(ci.arg(1));
                const std::uint64_t v = hashOf(kind, data.isString() || data.isTypedArray() || data.isArrayBuffer() || data.isDataView() ? data : other.call({data}), seed);
                return kind.wide ? ctx.bigUint64(v) : Value(double(v));
            }, 1));
        addQuickHashes(ctx, made, std::make_index_sequence<std::size(kKinds)>());
        return made;
    }, 1));
}

}  // namespace pechka
