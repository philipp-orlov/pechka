// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#ifndef _WIN32
#define OPENSSL_SUPPRESS_DEPRECATED  // the digests' own functions: EVP takes a context and several calls for each block
#include "kdf.hpp"

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/md5.h>
#include <openssl/sha.h>

#include <algorithm>
#include <bit>
#include <cstdlib>
#include <cstring>
#include <memory>

#ifdef __linux__
#include <sys/mman.h>
#endif

namespace pechka::kdf {

namespace {

template<class Word>
void putWords(const Word* from, std::size_t bytes, std::endian order, unsigned char* out)
{
    for (std::size_t i = 0; i < bytes / sizeof(Word); ++i) {
        const Word w = order == std::endian::native ? from[i] : Word(sizeof(Word) == 8 ? __builtin_bswap64(from[i]) : __builtin_bswap32(std::uint32_t(from[i])));
        std::memcpy(out + i * sizeof(Word), &w, sizeof w);
    }
}

// What the templates below need of a digest: its context, block and size, and the words of its state.
struct Md5
{
    using Context = MD5_CTX;
    static constexpr std::size_t kBlock = MD5_CBLOCK, kSize = 16, kState = 16, kLength = 8;
    static constexpr std::endian kOrder = std::endian::little;
    static auto* state(Context& c) { return &c.A; }
    static constexpr auto init = MD5_Init;
    static constexpr auto update = MD5_Update;
    static constexpr auto final = MD5_Final;
    static constexpr auto transform = MD5_Transform;
};
struct Sha1
{
    using Context = SHA_CTX;
    static constexpr std::size_t kBlock = 64, kSize = 20, kState = 20, kLength = 8;
    static constexpr std::endian kOrder = std::endian::big;
    static auto* state(Context& c) { return &c.h0; }
    static constexpr auto init = SHA1_Init;
    static constexpr auto update = SHA1_Update;
    static constexpr auto final = SHA1_Final;
    static constexpr auto transform = SHA1_Transform;
};
struct Sha256
{
    using Context = SHA256_CTX;
    static constexpr std::size_t kBlock = 64, kSize = 32, kState = 32, kLength = 8;
    static constexpr std::endian kOrder = std::endian::big;
    static auto* state(Context& c) { return c.h; }
    static constexpr auto init = SHA256_Init;
    static constexpr auto update = SHA256_Update;
    static constexpr auto final = SHA256_Final;
    static constexpr auto transform = SHA256_Transform;
};
struct Sha224 : Sha256
{
    static constexpr std::size_t kSize = 28;
    static constexpr auto init = SHA224_Init;
    static constexpr auto update = SHA224_Update;
    static constexpr auto final = SHA224_Final;
};
struct Sha512
{
    using Context = SHA512_CTX;
    static constexpr std::size_t kBlock = 128, kSize = 64, kState = 64, kLength = 16;
    static constexpr std::endian kOrder = std::endian::big;
    static auto* state(Context& c) { return c.h; }
    static constexpr auto init = SHA512_Init;
    static constexpr auto update = SHA512_Update;
    static constexpr auto final = SHA512_Final;
    static constexpr auto transform = SHA512_Transform;
};
struct Sha384 : Sha512
{
    static constexpr std::size_t kSize = 48;
    static constexpr auto init = SHA384_Init;
    static constexpr auto update = SHA384_Update;
    static constexpr auto final = SHA384_Final;
};

/// HMAC under one key: the states of both hashes after the block of the key.
template<class D>
struct Hmac
{
    typename D::Context inner, outer;

    explicit Hmac(Span key)
    {
        unsigned char k[D::kBlock] = {};
        if (key.size() > D::kBlock) {
            D::init(&inner);
            D::update(&inner, key.data(), key.size());
            D::final(k, &inner);
        } else {
            std::copy(key.begin(), key.end(), k);
        }
        for (unsigned char& c : k)
            c ^= 0x36;
        D::init(&inner);
        D::update(&inner, k, sizeof k);
        for (unsigned char& c : k)
            c ^= 0x36 ^ 0x5c;
        D::init(&outer);
        D::update(&outer, k, sizeof k);
        OPENSSL_cleanse(k, sizeof k);
    }
    ~Hmac()
    {
        OPENSSL_cleanse(&inner, sizeof inner);
        OPENSSL_cleanse(&outer, sizeof outer);
    }
    void of(std::initializer_list<Span> parts, unsigned char* out) const
    {
        typename D::Context c = inner;
        for (Span p : parts)
            D::update(&c, p.data(), p.size());
        D::final(out, &c);
        c = outer;
        D::update(&c, out, D::kSize);
        D::final(out, &c);
    }
};

template<class D>
void pbkdf2Of(Span password, Span salt, unsigned iterations, unsigned char* out, std::size_t size)
{
    const Hmac<D> mac(password);
    // A digest as the last block of a hash that had one block before: the bytes, the mark and the length in bits.
    unsigned char block[D::kBlock] = {};
    block[D::kSize] = 0x80;
    constexpr unsigned bits = (D::kBlock + D::kSize) * 8;
    unsigned char* const length = block + D::kBlock - D::kLength;
    for (int i = 0; i < 2; ++i)
        (D::kOrder == std::endian::big ? block[D::kBlock - 1 - i] : length[i]) = static_cast<unsigned char>(bits >> (8 * i));
    typename D::Context c = mac.inner;
    for (std::uint32_t number = 1; size; ++number) {
        const unsigned char count[4] = {static_cast<unsigned char>(number >> 24), static_cast<unsigned char>(number >> 16),
                                        static_cast<unsigned char>(number >> 8), static_cast<unsigned char>(number)};
        mac.of({salt, Span(reinterpret_cast<const char*>(count), sizeof count)}, block);
        std::uint64_t sum[8] = {}, next[8] = {};
        std::memcpy(sum, block, D::kSize);
        for (unsigned i = 1; i < iterations; ++i) {
            for (const typename D::Context* from : {&mac.inner, &mac.outer}) {
                std::memcpy(D::state(c), D::state(const_cast<typename D::Context&>(*from)), D::kState);
                D::transform(&c, block);
                putWords(D::state(c), D::kSize, D::kOrder, block);
            }
            std::memcpy(next, block, D::kSize);
            for (std::size_t k = 0; k < (D::kSize + 7) / 8; ++k)
                sum[k] ^= next[k];
        }
        const std::size_t n = std::min(size, D::kSize);
        std::memcpy(out, sum, n);
        OPENSSL_cleanse(sum, sizeof sum);
        out += n;
        size -= n;
    }
    OPENSSL_cleanse(block, sizeof block);
    OPENSSL_cleanse(&c, sizeof c);
}

template<class D>
bool hkdfOf(Span key, Span salt, Span info, unsigned char* out, std::size_t size)
{
    if (size > 255 * D::kSize)
        return false;
    unsigned char block[D::kSize];
    Hmac<D>(salt).of({key}, block);
    const Hmac<D> mac(Span(reinterpret_cast<const char*>(block), sizeof block));
    std::size_t had = 0;
    for (char number = 1; size; ++number) {
        mac.of({Span(reinterpret_cast<const char*>(block), had), info, Span(&number, 1)}, block);
        const std::size_t n = std::min(size, sizeof block);
        std::memcpy(out, block, n);
        out += n;
        size -= n;
        had = sizeof block;
    }
    OPENSSL_cleanse(block, sizeof block);
    return true;
}

// ---- scrypt (RFC 7914) ----

// (The sixteen words stay in registers from block to block: a vector of words that were just written one by one waits for all of them.)
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC push_options
#pragma GCC optimize("no-tree-vectorize", "no-tree-slp-vectorize")
#define PECHKA_EACH_WORD _Pragma("GCC unroll 16") for (int i = 0; i < 16; ++i)
#else
#define PECHKA_EACH_WORD for (int i = 0; i < 16; ++i)
#endif

/// Salsa20/8 of `x` ^ `in`, which stays in `x`.
inline void salsa(std::uint32_t* x, const std::uint32_t* in)
{
    std::uint32_t s[16];
    PECHKA_EACH_WORD
        s[i] = x[i] ^= in[i];
    const auto quarter = [&s](int a, int b, int c, int d) {
        s[b] ^= std::rotl(s[a] + s[d], 7);
        s[c] ^= std::rotl(s[b] + s[a], 9);
        s[d] ^= std::rotl(s[c] + s[b], 13);
        s[a] ^= std::rotl(s[d] + s[c], 18);
    };
    for (int round = 0; round < 4; ++round) {
        quarter(0, 4, 8, 12);
        quarter(5, 9, 13, 1);
        quarter(10, 14, 2, 6);
        quarter(15, 3, 7, 11);
        quarter(0, 1, 2, 3);
        quarter(5, 6, 7, 4);
        quarter(10, 11, 8, 9);
        quarter(15, 12, 13, 14);
    }
    PECHKA_EACH_WORD
        x[i] += s[i];
}

/// The block mix of `in` (2 * r blocks of 16 words), each word first joined with the one of `other` when that is given.
void mixBlocks(const std::uint32_t* in, const std::uint32_t* other, std::uint32_t* out, std::size_t r)
{
    std::uint32_t x[16];
    const std::uint32_t* const last = in + 32 * r - 16;
    PECHKA_EACH_WORD
        x[i] = other ? last[i] ^ other[32 * r - 16 + i] : last[i];
    for (std::size_t b = 0; b < 2 * r; ++b) {
        if (other) {
            PECHKA_EACH_WORD
                x[i] ^= other[16 * b + i];
        }
        salsa(x, in + 16 * b);
        std::uint32_t* const to = out + 16 * (b / 2 + (b & 1) * r);
        PECHKA_EACH_WORD
            to[i] = x[i];
    }
}

#undef PECHKA_EACH_WORD
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC pop_options
#endif

/// Memory for `bytes`, in large pages where the system has them: the second half of the work reads all over it.
struct Pages
{
    std::uint32_t* data = nullptr;
    std::size_t bytes;
    explicit Pages(std::size_t n) : bytes(n)
    {
        constexpr std::size_t large = std::size_t(2) << 20;
        const std::size_t align = n >= large ? large : 64;
        data = static_cast<std::uint32_t*>(std::aligned_alloc(align, (n + align - 1) / align * align));
#ifdef __linux__
        if (data && align == large)
            ::madvise(data, (n + align - 1) / align * align, MADV_HUGEPAGE);
#ifdef MADV_POPULATE_WRITE
        // (All the small pages at once, which takes a third of what one after another does.)
        else if (const auto at = (reinterpret_cast<std::uintptr_t>(data) + 4095) & ~std::uintptr_t(4095); data && n >= 65536)
            ::madvise(reinterpret_cast<void*>(at), (reinterpret_cast<std::uintptr_t>(data) + n - at) & ~std::size_t(4095), MADV_POPULATE_WRITE);
#endif
#endif
    }
    ~Pages()
    {
        if (data)
            OPENSSL_cleanse(data, bytes);
        std::free(data);
    }
};

void mixMemory(std::uint32_t* x, std::uint32_t* y, std::uint32_t* memory, std::uint64_t N, std::size_t r)
{
    const std::size_t words = 32 * r;
    // Each block of the memory is made out of the one before, where it stays.
    std::memcpy(memory, x, words * 4);
    for (std::uint64_t i = 1; i < N; ++i)
        mixBlocks(memory + (i - 1) * words, nullptr, memory + i * words, r);
    mixBlocks(memory + (N - 1) * words, nullptr, x, r);
    for (std::uint64_t i = 0; i < N; i += 2) {
        mixBlocks(x, memory + (x[words - 16] & (N - 1)) * words, y, r);
        mixBlocks(y, memory + (y[words - 16] & (N - 1)) * words, x, r);
    }
}

}  // namespace

struct Hash
{
    Span name;
    void (*pbkdf2)(Span, Span, unsigned, unsigned char*, std::size_t);
    bool (*hkdf)(Span, Span, Span, unsigned char*, std::size_t);
};

const Hash* find(Span name)
{
    static constexpr Hash kHashes[] = {
        {"sha256", pbkdf2Of<Sha256>, hkdfOf<Sha256>}, {"sha512", pbkdf2Of<Sha512>, hkdfOf<Sha512>}, {"sha1", pbkdf2Of<Sha1>, hkdfOf<Sha1>},
        {"sha384", pbkdf2Of<Sha384>, hkdfOf<Sha384>}, {"sha224", pbkdf2Of<Sha224>, hkdfOf<Sha224>}, {"md5", pbkdf2Of<Md5>, hkdfOf<Md5>},
    };
    const Hash* const h = std::ranges::find(kHashes, name, &Hash::name);
    return h == std::end(kHashes) ? nullptr : h;
}

void pbkdf2(const Hash& hash, Span password, Span salt, unsigned iterations, unsigned char* out, std::size_t size)
{
    hash.pbkdf2(password, salt, iterations, out, size);
}

bool hkdf(const Hash& hash, Span key, Span salt, Span info, unsigned char* out, std::size_t size)
{
    return hash.hkdf(key, salt, info, out, size);
}

bool scryptFits(std::uint64_t N, std::uint64_t r, std::uint64_t p, std::uint64_t maxmem)
{
    // With no place for the key, OpenSSL only looks at the numbers.
    return EVP_PBE_scrypt("", 0, reinterpret_cast<const unsigned char*>(""), 0, N, r, p, maxmem, nullptr, 0) == 1;
}

bool scrypt(Span password, Span salt, std::uint64_t N, std::uint64_t r, std::uint64_t p, unsigned char* out, std::size_t size)
{
    static_assert(std::endian::native == std::endian::little);
    const std::size_t words = 32 * r;
    Pages blocks(words * 4 * (p + 1)), memory(words * 4 * N);
    if (!blocks.data || !memory.data)
        return false;
    pbkdf2Of<Sha256>(password, salt, 1, reinterpret_cast<unsigned char*>(blocks.data), words * 4 * p);
    for (std::uint64_t i = 0; i < p; ++i)
        mixMemory(blocks.data + i * words, blocks.data + p * words, memory.data, N, r);
    pbkdf2Of<Sha256>(password, Span(reinterpret_cast<const char*>(blocks.data), words * 4 * p), 1, out, size);
    return true;
}

}  // namespace pechka::kdf
#endif
