// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bytes that native code made, as a Uint8Array: a large one takes over their memory from core::mem::SizeClassPool
// (direct OS mappings above smallLimit, returned cleanly to the OS instead of staying on system malloc), a small one
// is a copy in the engine's own heap.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>
#include <utility>

#include "mem/size_class_pool.hpp"
#include "script/context.hpp"

namespace pechka {

/// From this size the memory is taken over; below it a copy is cheaper than a second allocation.
constexpr std::size_t kOwnBytes = 64 * 1024;

/// Memory from mem::SizeClassPool::global(), uninitialized.
struct RawBytes
{
    mem::SizeClassPool::Block block;
    std::size_t size = 0;

    RawBytes() noexcept = default;
    ~RawBytes() noexcept { reset(); }
    RawBytes(const RawBytes&) = delete;
    RawBytes& operator=(const RawBytes&) = delete;
    RawBytes(RawBytes&& o) noexcept : block(o.block), size(o.size)
    {
        o.block = {};
        o.size = 0;
    }
    RawBytes& operator=(RawBytes&& o) noexcept
    {
        if (this != &o) {
            reset();
            block = o.block;
            size = o.size;
            o.block = {};
            o.size = 0;
        }
        return *this;
    }

    char* get() const noexcept { return static_cast<char*>(block.data); }
    explicit operator bool() const noexcept { return block.data != nullptr; }

    void reset() noexcept
    {
        if (block.data) {
            mem::SizeClassPool::global().release(block);
            block = {};
        }
        size = 0;
    }

    mem::SizeClassPool::Block release() noexcept
    {
        const mem::SizeClassPool::Block out = block;
        block = {};
        size = 0;
        return out;
    }

    /// Ensures at least `minBytes` of capacity, preserving up to `keep` existing bytes.
    bool resize(std::size_t minBytes, std::size_t keep = ~std::size_t(0)) noexcept
    {
        if (!minBytes)
            minBytes = 1;
        if (block.data && block.capacity >= minBytes)
            return true;
        auto& pool = mem::SizeClassPool::global();
        if (block.data) {
            if (const auto grown = pool.tryResize(block, minBytes)) {
                block = grown;
                return true;
            }
        }
        const auto next = pool.tryAcquire(minBytes);
        if (!next)
            return false;
        if (block.data) {
            const std::size_t copyBytes = keep < block.capacity ? keep : block.capacity;
            if (copyBytes && copyBytes <= next.capacity)
                std::memcpy(next.data, block.data, copyBytes);
            pool.release(block);
        }
        block = next;
        return true;
    }
};

inline script::Value wrapPooledBytes(script::Context& ctx, mem::SizeClassPool::Block blk, std::size_t size,
                                     const script::Value& prototype = script::Value())
{
    const script::Value buffer = ctx.newArrayBuffer(
        blk.data, size,
        [](void* p, void* cap) { mem::SizeClassPool::global().release({p, reinterpret_cast<std::uintptr_t>(cap)}); },
        reinterpret_cast<void*>(std::uintptr_t(blk.capacity)));
    script::Value u8 = ctx.newUint8Array(buffer, 0, size);
    if (prototype.isObject())
        u8.setPrototype(prototype);
    return u8;
}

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
    const std::size_t size = s.size();
    const auto blk = mem::SizeClassPool::global().tryAcquire(size);
    if (blk) {
        std::memcpy(blk.data, s.data(), size);
        std::string().swap(s);
        return wrapPooledBytes(ctx, blk, size, prototype);
    }
    if (s.capacity() - s.size() > s.size() / 4)
        s.shrink_to_fit();  // (an encoder grows its output by doubling it)
    auto owned = std::make_unique<std::string>(std::move(s));
    s.clear();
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
    const std::size_t size = b.size;
    return wrapPooledBytes(ctx, b.release(), size);
}

}  // namespace pechka
