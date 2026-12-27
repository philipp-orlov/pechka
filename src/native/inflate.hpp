// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A deflate decoder for data that is there at once.
#pragma once

#include <cstddef>
#include <cstdint>

namespace pechka {

struct Inflated
{
    bool good = false;                ///< false: a stream with a fault, that ends too soon, or that makes more than there is room for
    std::size_t used = 0, made = 0;
};
/// The raw deflate stream at the begin of `data`, decoded to `out`.
Inflated inflateWhole(const std::uint8_t* data, std::size_t size, std::uint8_t* out, std::size_t room) noexcept;

}  // namespace pechka
