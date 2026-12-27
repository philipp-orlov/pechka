// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A deflate encoder for data of up to 64 KB: half the time of zlib's level 6 and less, for 2% more bytes about. It works on
// four parts of the data in turn, so that the processor has the next part's search to do while it waits for one's.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace pechka {

/// The sizes it is for, and whether this build has it (it is written for NEON).
inline constexpr std::size_t kDeflateLeast = 64, kDeflateMost = 65536;
#if defined(__ARM_NEON) && defined(__aarch64__)
inline constexpr bool kHasDeflate = true;
#else
inline constexpr bool kHasDeflate = false;
#endif

/// `data` as a raw deflate stream, until the next call on this thread; empty when there is no memory.
std::string_view deflateSmall(const std::uint8_t* data, std::size_t size) noexcept;
/// The checksum at the end of a zlib stream.
std::uint32_t adler32(const std::uint8_t* data, std::size_t size) noexcept;

}  // namespace pechka
