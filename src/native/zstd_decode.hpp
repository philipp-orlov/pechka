// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A Zstandard decoder (RFC 8878) for a frame that is there at once and says how long its content is.
#pragma once

#include <cstddef>
#include <cstdint>

namespace pechka {

/// The content's size of the frame that `data` begins with, or 0: it says none, or it is not for `unzstdWhole`.
std::size_t unzstdSize(const std::uint8_t* data, std::size_t size) noexcept;
/// Decodes the frame to `out`, which has room for `unzstdSize` bytes. False: `data` is not one frame, or has a fault.
bool unzstdWhole(const std::uint8_t* data, std::size_t size, std::uint8_t* out, std::size_t room) noexcept;

}  // namespace pechka
