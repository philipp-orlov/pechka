// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The columns that a text takes in a terminal (`Bun.stringWidth`).
#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace pechka {

/// Code points: the first and the last of each range.
using CodeRanges = std::vector<std::uint32_t>;

/// Whether `setTextWidths` ran.
bool textWidthReady();
/// The tables: no column, two columns, ambiguous, base of a skin tone, emoji that U+FE0F makes wide; then the classes of clusters
/// Consonant, Pict, Spacing, Extend, Linker and Prepend, of which a later one counts. The first call sets them for the process.
void setTextWidths(const std::vector<CodeRanges>& ranges);

/// The columns of `s`, UTF-16 or Latin-1. `wide`: an ambiguous character takes two. Escape sequences take none, unless counted.
/// -1: `setTextWidths` has to run first. (For printable ASCII it has not.)
int textWidth(std::u16string_view s, bool wide, bool countEscapes);
int textWidth(std::string_view s, bool wide, bool countEscapes);

/// `s` without its escape sequences in `out`; false when it has none (`Bun.stripANSI`).
bool stripEscapes(std::u16string_view s, std::u16string& out);
bool stripEscapes(std::string_view s, std::string& out);

}  // namespace pechka
