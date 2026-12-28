// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A deflate encoder. It goes over some KB of the data in passes, each of which does one step of the search for many places with no
// branch on what it finds (see matches.hpp), and chooses among all matches at once.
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

inline constexpr int kLevelOfPixels = 10;
/// Appends `data`, a byte or more, to `out` as a raw deflate stream. A match can reach into the `window`, what was before it. When
/// it is not the `last` part of a stream, it ends with a whole byte and the next part can follow. `level`: from 1 to 9, or -1 for the
/// usual one, or `kLevelOfPixels` for the filtered rows of a picture. False: there is no memory.
bool deflate(std::string_view data, std::string_view window, bool last, std::string& out, int level);
/// The checksum at the end of a zlib stream; `initial`: that of what was before.
std::uint32_t adler32(std::string_view data, std::uint32_t initial = 1) noexcept;

}  // namespace pechka
