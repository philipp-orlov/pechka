// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A Brotli decoder (RFC 7932) for a stream that is there at once. The dictionary, the transforms of its words and the tables of the
// contexts are those of the Brotli library that libzip links.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

#include "mem/size_class_pool.hpp"

namespace pechka {

/// Memory from mem::SizeClassPool::global(), with some room after the `size` bytes that are meant.
struct Unbrotlied
{
    mem::SizeClassPool::Block block;
    std::size_t size = 0;

    Unbrotlied() noexcept = default;
    ~Unbrotlied() noexcept { reset(); }
    Unbrotlied(const Unbrotlied&) = delete;
    Unbrotlied& operator=(const Unbrotlied&) = delete;
    Unbrotlied(Unbrotlied&& o) noexcept : block(o.block), size(o.size)
    {
        o.block = {};
        o.size = 0;
    }
    Unbrotlied& operator=(Unbrotlied&& o) noexcept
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

    std::uint8_t* get() const noexcept { return static_cast<std::uint8_t*>(block.data); }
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
    bool resize(std::size_t minBytes, std::size_t keep) noexcept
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
        if (block.data && keep)
            std::memcpy(next.data, block.data, keep);
        if (block.data)
            pool.release(block);
        block = next;
        return true;
    }
};

/// Decodes the stream that `data` is, all of it. `most`: the bytes it may make; 0: any. False: it is not one stream, has a fault,
/// makes more than that, or there is no memory; the library is to say what it is.
bool unbrotli(const std::uint8_t* data, std::size_t size, std::size_t most, Unbrotlied& out) noexcept;

}  // namespace pechka
