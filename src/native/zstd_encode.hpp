// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A Zstandard encoder (RFC 8878) for the levels that pack fast. It works in passes over some KB of the data: each pass does one
// step for many places, with next to no branch on what the data is.
#pragma once

#include <cstddef>
#include <string>
#include <string_view>

namespace pechka {

/// The least size it is for, the most of one part and what is before it together, and whether this build has it (it is written for
/// NEON).
inline constexpr std::size_t kZstdLeast = 32, kZstdMostPart = std::size_t(4) << 20;
#if defined(__ARM_NEON) && defined(__aarch64__)
inline constexpr bool kHasZstdEncoder = true;
#else
inline constexpr bool kHasZstdEncoder = false;
#endif

/// Appends the head of a frame whose content has `size` bytes.
void zstdHead(std::size_t size, std::string& out);
/// Appends the blocks of `data`, a byte or more: a part of the frame's content, of which `window` is what was before it. What it makes
/// goes by the data only, so that several threads can make the parts; when there are several, each has 128 bytes or more. `follows`:
/// the last thing that this thread made was the part before, with the same level. `last`: it is the end of the frame. `level`: 1 to 5.
/// False: there is no memory.
bool zstdPart(std::string_view data, std::string_view window, bool follows, bool last, int level, std::string& out);

}  // namespace pechka
