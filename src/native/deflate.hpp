// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A deflate encoder: half the time of libdeflate's level 6 and less, for 2 to 5% more bytes about. It looks at four places at
// once with no branch on what it finds, and works on four parts of the data in turn, so that the processor has the next part's
// search to do while it waits for one's.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace pechka {

/// The least size it is for, and whether this build has it (it is written for NEON).
inline constexpr std::size_t kDeflateLeast = 64;
#if defined(__ARM_NEON) && defined(__aarch64__)
inline constexpr bool kHasDeflate = true;
#else
inline constexpr bool kHasDeflate = false;
#endif

/// Appends `data`, a byte or more, to `out` as a raw deflate stream. A match can reach into the `window`, what was before it. When
/// it is not the `last` part of a stream, it ends with a whole byte and the next part can follow. False: there is no memory.
bool deflate(std::string_view data, std::string_view window, bool last, std::string& out);
/// The checksum at the end of a zlib stream; `initial`: that of what was before.
std::uint32_t adler32(std::string_view data, std::uint32_t initial = 1) noexcept;

}  // namespace pechka
