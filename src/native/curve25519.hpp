// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Ed25519 (RFC 8032) and X25519 (RFC 7748). What is made of private numbers takes one time for all of them.
#pragma once

#include <cstddef>
#include <cstdint>

// (The arithmetic asks for products of 128 bits and OpenSSL's digest; without them the system's library does all of this.)
#if defined(__SIZEOF_INT128__) && !defined(_WIN32)
#define PECHKA_CURVE25519 1
#else
#define PECHKA_CURVE25519 0
#endif

namespace pechka::curve25519 {

/// The public key, 32 bytes, of the private one, 32 bytes.
void edPublic(std::uint8_t* pub, const std::uint8_t* priv) noexcept;
void xPublic(std::uint8_t* pub, const std::uint8_t* priv) noexcept;
/// The signature, 64 bytes, of `n` bytes.
void sign(std::uint8_t* out, const std::uint8_t* data, std::size_t n, const std::uint8_t* priv, const std::uint8_t* pub) noexcept;
/// Accepts what OpenSSL does (no cofactor, and R byte for byte), but no key and no R of small order, as Bun.
bool verify(const std::uint8_t* signature, const std::uint8_t* data, std::size_t n, const std::uint8_t* pub) noexcept;
/// The shared secret, 32 bytes. False: it is zero, as for a public key of small order.
bool derive(std::uint8_t* out, const std::uint8_t* priv, const std::uint8_t* pub) noexcept;

}  // namespace pechka::curve25519
