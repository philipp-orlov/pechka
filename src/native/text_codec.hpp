// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bytes as text, with the vector instructions of the processor.
#pragma once

#include <cstdint>
#include <string_view>

namespace pechka {

/// `in` as lower case hex digits into `out`, two characters (a byte each) for each byte.
void encodeHexBytes(std::string_view in, std::uint8_t* out);
/// `in` as base64 into `out`, which has room for it (base64url: no padding).
void encodeBase64Into(std::string_view in, bool url, std::uint8_t* out);

}  // namespace pechka
