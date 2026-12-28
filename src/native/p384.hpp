// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The curve P-384 (SEC 2, FIPS 186-5): OpenSSL has no quick way for it. What is made of private numbers takes one time for all of
// them. Numbers are 48 bytes, the highest first, points two of them, x and y.
#pragma once

#include <cstddef>
#include <cstdint>

#if defined(__SIZEOF_INT128__) && !defined(_WIN32)
#define PECHKA_P384 1
#else
#define PECHKA_P384 0
#endif

namespace pechka::p384 {

/// The public point of a private number. False: the number is zero, or the order or more.
bool publicOf(std::uint8_t* point, const std::uint8_t* number) noexcept;
/// A new private number and its point.
bool generate(std::uint8_t* number, std::uint8_t* point) noexcept;
/// The signature, r and s, of a digest of `n` bytes.
bool sign(std::uint8_t* out, const std::uint8_t* digest, std::size_t n, const std::uint8_t* number) noexcept;
/// `point`: one of the curve.
bool verify(const std::uint8_t* signature, const std::uint8_t* digest, std::size_t n, const std::uint8_t* point) noexcept;
/// The x of a point of the curve times a private number.
bool derive(std::uint8_t* out, const std::uint8_t* number, const std::uint8_t* point) noexcept;

}  // namespace pechka::p384
