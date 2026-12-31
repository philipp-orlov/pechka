// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bytes that native code made, as a Uint8Array: a large one takes over their memory, a small one is a copy in the engine's own.
#pragma once

#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <utility>

#include "script/context.hpp"

namespace pechka {

/// From this size the memory is taken over; below it a copy is cheaper than a second allocation.
constexpr std::size_t kOwnBytes = 64 * 1024;

/// Memory of malloc, which nobody clears.
struct RawBytes
{
    struct Free
    {
        void operator()(char* p) const noexcept { std::free(p); }
    };
    std::unique_ptr<char, Free> data;
    std::size_t size = 0;
};

/// The bytes of `s`, which is empty after. `prototype`: Buffer's, or none.
inline script::Value ownBytes(script::Context& ctx, std::string&& s, const script::Value& prototype = script::Value())
{
    if (s.size() < kOwnBytes) {
        script::Value u8 = ctx.newUint8ArrayUncleared(s.size(), prototype);
        if (!s.empty())
            std::memcpy(u8.bytes().data, s.data(), s.size());
        s.clear();
        return u8;
    }
    if (s.capacity() - s.size() > s.size() / 4)
        s.shrink_to_fit();  // (an encoder grows its output by doubling it)
    auto owned = std::make_unique<std::string>(std::move(s));
    s.clear();
    const std::size_t size = owned->size();
    const script::Value buffer =
        ctx.newArrayBuffer(owned->data(), size, [](void*, void* p) { delete static_cast<std::string*>(p); }, owned.get());
    owned.release();
    script::Value u8 = ctx.newUint8Array(buffer, 0, size);
    if (prototype.isObject())
        u8.setPrototype(prototype);
    return u8;
}

inline script::Value ownBytes(script::Context& ctx, RawBytes&& b)
{
    const script::Value buffer = ctx.newArrayBuffer(b.data.get(), b.size, [](void* p, void*) { std::free(p); });
    b.data.release();
    return ctx.newUint8Array(buffer, 0, b.size);
}

}  // namespace pechka
