// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A Brotli encoder (RFC 7932) for data that is there at once.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace pechka {

/// Appends the stream of `data`, at most `kBrotliMost` bytes, for a window of 4 MB. `quality`: 0 to 11. False: there is no memory.
inline constexpr std::size_t kBrotliMost = std::size_t(1) << 26;
bool brotlied(const std::uint8_t* data, std::size_t size, int quality, std::string& out) noexcept;

}  // namespace pechka
