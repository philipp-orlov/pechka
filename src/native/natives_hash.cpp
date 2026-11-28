// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.hash on libcore's libhash.
//   hash(kind, data, seedLow, seedHigh) -> number (32-bit kinds) or [low, high] (64-bit kinds, made a BigInt in JS)
//   kind: 0 wyhash, 1 xxHash32, 2 xxHash64, 3 xxHash3, 4 murmur32v3, 5 murmur32v2, 6 murmur64v2, 7 cityHash32,
//         8 cityHash64, 9 rapidhash
#include <string>

#include "hash/hash.hpp"
#include "rt/runtime.hpp"

namespace pechka {

void installHashNatives(Runtime& rt, script::Value& native)
{
    using script::CallInfo;
    using script::Value;
    script::Context& ctx = rt.context();
    native.set("hash", ctx.function("hash", [&ctx](CallInfo& ci) -> Value {
        std::string scratch;
        const void* p;
        std::size_t n;
        if (ci.arg(1).isString()) {
            scratch = ci.arg(1).toString();
            p = scratch.data();
            n = scratch.size();
        } else {
            const Value::Bytes b = ci.arg(1).bytes();
            p = b.data;
            n = b.size;
        }
        const std::uint64_t seed = std::uint64_t(std::uint32_t(ci.arg(2).toDouble())) |
                                   (std::uint64_t(std::uint32_t(ci.arg(3).toDouble())) << 32);
        const std::uint32_t seed32 = std::uint32_t(seed);
        std::uint64_t v = 0;
        switch (ci.arg(0).toInt()) {
            case 0: v = hash::wyhash(p, n, seed); break;
            case 1: return Value(double(hash::xxhash32(p, n, seed32)));
            case 2: v = hash::xxhash64(p, n, seed); break;
            case 3: v = hash::xxh3_64(p, n, seed); break;
            case 4: return Value(double(hash::murmur3_32(p, n, seed32)));
            case 5: return Value(double(hash::murmur2_32(p, n, seed32)));
            case 6: v = hash::murmur64a(p, n, seed); break;
            case 7: return Value(double(hash::cityHash32(p, n)));
            case 8: v = hash::cityHash64WithSeed(p, n, seed); break;
            case 9: v = hash::rapidhash(p, n, seed); break;
            default: ci.fail(script::ErrorCode::TypeError, "unknown hash");
        }
        return ctx.array({Value(double(std::uint32_t(v))), Value(double(std::uint32_t(v >> 32)))});
    }, 4));
}

}  // namespace pechka
