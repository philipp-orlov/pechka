// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A Brotli decoder (RFC 7932) for a stream that is there at once. The dictionary, the transforms of its words and the tables of the
// contexts are those of the Brotli library that libzip links.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <memory>

namespace pechka {

/// Memory of `malloc`, with some room after the `size` bytes that are meant.
struct Unbrotlied
{
    struct Free
    {
        void operator()(std::uint8_t* p) const noexcept { std::free(p); }
    };
    std::unique_ptr<std::uint8_t, Free> bytes;
    std::size_t size = 0;
};

/// Decodes the stream that `data` is, all of it. `most`: the bytes it may make; 0: any. False: it is not one stream, has a fault,
/// makes more than that, or there is no memory; the library is to say what it is.
bool unbrotli(const std::uint8_t* data, std::size_t size, std::size_t most, Unbrotlied& out) noexcept;

}  // namespace pechka
