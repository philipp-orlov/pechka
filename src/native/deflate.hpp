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
/// it is not the `last` part of a stream, it ends with a whole byte and the next part can follow. `looks`: how long it looks for a
/// match, up to 8, each one more about 0.4 ns a byte, for 3% fewer bytes with the second and 1% with the next ones; `kAsPacked`:
/// twice, but once after data that packed poorly. False: there is no memory.
inline constexpr unsigned kAsPacked = 0;
bool deflate(std::string_view data, std::string_view window, bool last, std::string& out, unsigned looks = 1);
/// The `looks` for a level from 1 to 9, or -1.
constexpr unsigned looksOf(int level) noexcept { return level < 7 ? 1 : level == 7 ? 3 : level == 8 ? 4 : 8; }
/// The checksum at the end of a zlib stream; `initial`: that of what was before.
std::uint32_t adler32(std::string_view data, std::uint32_t initial = 1) noexcept;

}  // namespace pechka
