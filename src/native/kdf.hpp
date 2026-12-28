// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Keys derived from a password or a secret: PBKDF2, HKDF and scrypt on the compression functions of OpenSSL's digests, with
// no context made or fetched in between. (Not for Windows.)
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace pechka::kdf {

using Span = std::string_view;

/// A digest by Node's name in small letters, or null for one that has none here (OpenSSL's own functions then do it).
struct Hash;
const Hash* find(Span name);

void pbkdf2(const Hash& hash, Span password, Span salt, unsigned iterations, unsigned char* out, std::size_t size);
/// False when `size` is more than 255 digests.
bool hkdf(const Hash& hash, Span key, Span salt, Span info, unsigned char* out, std::size_t size);
/// Whether the numbers of a scrypt fit together, and the memory they need is no more than `maxmem`.
bool scryptFits(std::uint64_t N, std::uint64_t r, std::uint64_t p, std::uint64_t maxmem);
/// With numbers that fit. False when there is no memory.
bool scrypt(Span password, Span salt, std::uint64_t N, std::uint64_t r, std::uint64_t p, unsigned char* out, std::size_t size);

}  // namespace pechka::kdf
