// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The decoders of the WHATWG encodings (https://encoding.spec.whatwg.org/) but UTF-8, for TextDecoder.
#pragma once

#include <cstdint>
#include <string>
#include <string_view>

namespace pechka {

/// What a stream keeps from one piece to the next: bytes of a character that is not whole, and the state of ISO-2022-JP.
struct LegacyState
{
    std::uint8_t kept = 0;
    std::uint8_t bytes[3] = {};
    std::uint8_t mode = 0;  ///< of ISO-2022-JP: the characters that its last escape chose
    bool switched = false;  ///< of ISO-2022-JP: an escape, and no text since
};

/// The number of an encoding by its name in lower case, or -1.
int legacyEncoding(std::string_view name);

/// Of an encoding with one byte for each character: the text of `in` into `to`, which has room for as many units. False when
/// a byte has no character (`to` then has U+FFFD for it).
bool isSingleByte(int encoding);
bool decodeSingleByte(int encoding, std::string_view in, char16_t* to);

/// Adds the text of `in` to `out`. `last`: nothing follows. With `fatal` it stops at the first error, and gives false.
bool decodeLegacy(int encoding, std::string_view in, bool fatal, bool last, LegacyState& state, std::u16string& out);

}  // namespace pechka
