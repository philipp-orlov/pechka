// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0
#include "curve25519.hpp"

#if PECHKA_CURVE25519

#define OPENSSL_SUPPRESS_DEPRECATED
#include <openssl/crypto.h>
#include <openssl/sha.h>

#include <algorithm>
#include <array>
#include <cstring>

namespace pechka::curve25519 {

namespace {

using U64 = std::uint64_t;
using U128 = unsigned __int128;
using Byte = std::uint8_t;

U64 load(const Byte* p) noexcept
{
    U64 v = 0;
    for (unsigned i = 0; i < 8; ++i)
        v |= U64(p[i]) << 8 * i;
    return v;
}
void store(Byte* p, U64 v) noexcept
{
    for (unsigned i = 0; i < 8; ++i)
        p[i] = Byte(v >> 8 * i);
}

// --- the field of 2^255 - 19 --------------------------------------------------------------------------------------------------------

/// Five parts of 51 bits, the lowest first. A product has parts below 2^51 + 2^13; what is multiplied has them below 2^54.
struct Fe
{
    U64 v[5];
};
constexpr U64 kPart = (U64(1) << 51) - 1;
constexpr Fe kZero{{0, 0, 0, 0, 0}}, kOne{{1, 0, 0, 0, 0}};

inline Fe operator+(const Fe& a, const Fe& b) noexcept
{
    Fe r;
    for (unsigned i = 0; i < 5; ++i)
        r.v[i] = a.v[i] + b.v[i];
    return r;
}
/// a - b and four times the prime, so parts of `b` below 2^53 - 76 are right.
inline Fe operator-(const Fe& a, const Fe& b) noexcept
{
    Fe r;
    r.v[0] = a.v[0] + 4 * (kPart - 18) - b.v[0];
    for (unsigned i = 1; i < 5; ++i)
        r.v[i] = a.v[i] + 4 * kPart - b.v[i];
    return r;
}
/// (All parts at once, two times: one after another they would wait for each other.)
inline Fe carried(U128 r0, U128 r1, U128 r2, U128 r3, U128 r4) noexcept
{
    const U64 c0 = U64(r0 >> 51), c1 = U64(r1 >> 51), c2 = U64(r2 >> 51), c3 = U64(r3 >> 51), c4 = U64(r4 >> 51);
    // (The highest part has no product times 19: its carry is below 2^59.)
    const U64 t0 = (U64(r0) & kPart) + 19 * c4, t1 = (U64(r1) & kPart) + c0, t2 = (U64(r2) & kPart) + c1, t3 = (U64(r3) & kPart) + c2, t4 = (U64(r4) & kPart) + c3;
    return {{(t0 & kPart) + 19 * (t4 >> 51), (t1 & kPart) + (t0 >> 51), (t2 & kPart) + (t1 >> 51), (t3 & kPart) + (t2 >> 51), (t4 & kPart) + (t3 >> 51)}};
}
inline Fe operator*(const Fe& a, const Fe& b) noexcept
{
    const auto [a0, a1, a2, a3, a4] = a.v;
    const auto [b0, b1, b2, b3, b4] = b.v;
    const U64 c1 = 19 * b1, c2 = 19 * b2, c3 = 19 * b3, c4 = 19 * b4;
    return carried(U128(a0) * b0 + U128(a1) * c4 + U128(a2) * c3 + U128(a3) * c2 + U128(a4) * c1,
                   U128(a0) * b1 + U128(a1) * b0 + U128(a2) * c4 + U128(a3) * c3 + U128(a4) * c2,
                   U128(a0) * b2 + U128(a1) * b1 + U128(a2) * b0 + U128(a3) * c4 + U128(a4) * c3,
                   U128(a0) * b3 + U128(a1) * b2 + U128(a2) * b1 + U128(a3) * b0 + U128(a4) * c4,
                   U128(a0) * b4 + U128(a1) * b3 + U128(a2) * b2 + U128(a3) * b1 + U128(a4) * b0);
}
inline Fe square(const Fe& a) noexcept
{
    const auto [a0, a1, a2, a3, a4] = a.v;
    const U64 d0 = 2 * a0, d1 = 2 * a1, c3 = 19 * a3, c4 = 19 * a4;
    return carried(U128(a0) * a0 + U128(d1) * c4 + U128(2 * a2) * c3, U128(d0) * a1 + U128(2 * a2) * c4 + U128(a3) * c3,
                   U128(d0) * a2 + U128(a1) * a1 + U128(2 * a3) * c4, U128(d0) * a3 + U128(d1) * a2 + U128(a4) * c4,
                   U128(d0) * a4 + U128(d1) * a3 + U128(a2) * a2);
}
Fe squares(Fe a, unsigned n) noexcept
{
    while (n--)
        a = square(a);
    return a;
}
/// a^(2^250 - 1), and a^11 in `eleven`.
Fe power250(const Fe& a, Fe& eleven) noexcept
{
    const Fe two = square(a), nine = squares(two, 2) * a;
    eleven = nine * two;
    const Fe p5 = square(eleven) * nine, p10 = squares(p5, 5) * p5, p20 = squares(p10, 10) * p10, p40 = squares(p20, 20) * p20, p50 = squares(p40, 10) * p10,
             p100 = squares(p50, 50) * p50, p200 = squares(p100, 100) * p100;
    return squares(p200, 50) * p50;
}
Fe inverse(const Fe& a) noexcept
{
    Fe eleven;
    const Fe p = power250(a, eleven);
    return squares(p, 5) * eleven;
}

/// (The highest bit does not count, and a number from the prime on is taken as it is.)
Fe read(const Byte* p) noexcept
{
    const U64 a = load(p), b = load(p + 8), c = load(p + 16), d = load(p + 24);
    return {{a & kPart, (a >> 51 | b << 13) & kPart, (b >> 38 | c << 26) & kPart, (c >> 25 | d << 39) & kPart, d >> 12 & kPart}};
}
void write(Byte* p, const Fe& a) noexcept
{
    U64 t[5];
    std::copy_n(a.v, 5, t);
    const auto carry = [&] {
        for (unsigned i = 0; i < 4; ++i) {
            t[i + 1] += t[i] >> 51;
            t[i] &= kPart;
        }
        const U64 over = t[4] >> 51;
        t[4] &= kPart;
        return over;
    };
    t[0] += 19 * carry();
    t[0] += 19 * carry();
    // Below 2^255 now. 19 more go over that just when it is the prime or more.
    U64 over = (t[0] + 19) >> 51;
    for (unsigned i = 1; i < 5; ++i)
        over = (t[i] + over) >> 51;
    t[0] += 19 * over;
    carry();
    store(p, t[0] | t[1] << 51);
    store(p + 8, t[1] >> 13 | t[2] << 38);
    store(p + 16, t[2] >> 26 | t[3] << 25);
    store(p + 24, t[3] >> 39 | t[4] << 12);
}
bool isZero(const Fe& a) noexcept
{
    Byte b[32];
    write(b, a);
    return std::all_of(b, b + 32, [](Byte v) { return v == 0; });
}
bool isOdd(const Fe& a) noexcept
{
    Byte b[32];
    write(b, a);
    return b[0] & 1;
}
/// `b` where `mask` is all ones, not zero.
inline void choose(Fe& a, const Fe& b, U64 mask) noexcept
{
    for (unsigned i = 0; i < 5; ++i)
        a.v[i] ^= mask & (a.v[i] ^ b.v[i]);
}

// --- the curve of Ed25519 -----------------------------------------------------------------------------------------------------------

constexpr Fe kD{{0x34dca135978a3, 0x1a8283b156ebd, 0x5e7a26001c029, 0x739c663a03cbb, 0x52036cee2b6ff}},
    kRoot{{0x61b274a0ea0b0, 0x0d5a5fc8f189d, 0x7ef5e9cbd0c60, 0x78595a6804c9e, 0x2b8324804fc1d}},  // of -1
    kBaseX{{0x62d608f25d51a, 0x412a4b4f6592a, 0x75b7171a4b31d, 0x1ff60527118fe, 0x216936d3cd6e5}},
    kBaseY{{0x6666666666658, 0x4cccccccccccc, 0x1999999999999, 0x3333333333333, 0x6666666666666}};

/// x = X / Z, y = Y / Z, x * y = T / Z.
struct Point
{
    Fe x, y, z, t;
};
/// The same as two fractions, x = X / Z and y = Y / T: what an addition comes to.
struct Sum
{
    Fe x, y, z, t;
    Point point() const noexcept { return {x * t, y * z, z * t, x * y}; }
    /// For a doubling, which does not ask for T.
    Point halfPoint() const noexcept { return {x * t, y * z, z * t, kZero}; }
};
/// A point to be added: Y + X, Y - X, 2 * d * T, and 2 * Z.
struct Term
{
    Fe sum, difference, product, z;
};
/// The same with a Z of one.
struct Flat
{
    Fe sum, difference, product;
};

inline Sum twice(const Point& p) noexcept
{
    const Fe xx = square(p.x), yy = square(p.y), zz = square(p.z), y = yy + xx, z = yy - xx;
    return {square(p.x + p.y) - y, y, z, zz + zz + xx - yy};
}
template <bool Minus>
inline Sum add(const Point& p, const Fe& sum, const Fe& difference, const Fe& product, const Fe& z) noexcept
{
    const Fe a = (p.y + p.x) * (Minus ? difference : sum), b = (p.y - p.x) * (Minus ? sum : difference), c = product * p.t;
    return {a - b, a + b, Minus ? z - c : z + c, Minus ? z + c : z - c};
}
template <bool Minus = false>
inline Sum add(const Point& p, const Term& q) noexcept { return add<Minus>(p, q.sum, q.difference, q.product, p.z * q.z); }
template <bool Minus = false>
inline Sum add(const Point& p, const Flat& q) noexcept { return add<Minus>(p, q.sum, q.difference, q.product, p.z + p.z); }
Term termOf(const Point& p) noexcept
{
    static const Fe kD2 = (kD + kD) * kOne;
    return {p.y + p.x, p.y - p.x, p.t * kD2, p.z + p.z};
}

void write(Byte* out, const Point& p) noexcept
{
    const Fe z = inverse(p.z), x = p.x * z;
    write(out, p.y * z);
    out[31] = Byte(out[31] ^ isOdd(x) << 7);
}
/// The point with the other sign that some bytes say.
bool readMinus(Point& p, const Byte* in) noexcept
{
    // x^2 = u / v; the root is u * v^3 * (u * v^7)^((p - 5) / 8), or that times the root of -1.
    p.y = read(in);
    p.z = kOne;
    const Fe yy = square(p.y), u = (yy - kOne) * kOne, v = yy * kD + kOne, v3 = square(v) * v, uv7 = square(v3) * v * u;
    Fe eleven;
    p.x = squares(power250(uv7, eleven), 2) * uv7 * v3 * u;
    const Fe vxx = square(p.x) * v;
    if (!isZero(vxx - u)) {
        if (!isZero(vxx + u))
            return false;
        p.x = p.x * kRoot;
    }
    if (isOdd(p.x) == in[31] >> 7)
        p.x = kZero - p.x;
    p.t = p.x * p.y;
    return true;
}

struct Tables
{
    Flat steps[32][8];  ///< (k + 1) * 256^i times the base
    Flat odd[64];       ///< 2 * k + 1 times the base

    Tables() noexcept
    {
        const Point base{kBaseX, kBaseY, kOne, kBaseX * kBaseY};
        const auto flat = [](const Point& p) {
            const Fe z = inverse(p.z), x = p.x * z, y = p.y * z;
            return Flat{(y + x) * kOne, (y - x) * kOne, x * y * (kD + kD)};
        };
        Point at = base;
        for (auto& step : steps) {
            const Term one = termOf(at);
            for (Flat& to : step) {
                to = flat(at);
                at = add(at, one).point();
            }
            // (Nine times what it was; of the eighth one comes the next.)
            at = add<true>(at, one).point();
            for (unsigned i = 0; i < 5; ++i)
                at = twice(at).point();
        }
        at = base;
        const Term two = termOf(twice(base).point());
        for (Flat& to : odd) {
            to = flat(at);
            at = add(at, two).point();
        }
    }
};
const Tables& tables() noexcept
{
    static const Tables made;
    return made;
}

/// `digit` times the first one of a step, a number from -8 to 8. (Reads all of them.)
inline Flat pick(const Flat (&step)[8], int digit) noexcept
{
    const U64 minus = U64(std::int64_t(digit) >> 63), size = (U64(std::int64_t(digit)) ^ minus) - minus;
    Flat r{kOne, kOne, kZero};
    for (unsigned k = 0; k < 8; ++k) {
        const U64 mask = ((size ^ (k + 1)) - 1) >> 63 ? ~U64(0) : 0;
        choose(r.sum, step[k].sum, mask);
        choose(r.difference, step[k].difference, mask);
        choose(r.product, step[k].product, mask);
    }
    const Flat other{r.difference, r.sum, kZero - r.product};
    choose(r.sum, other.sum, minus);
    choose(r.difference, other.difference, minus);
    choose(r.product, other.product, minus);
    return r;
}
/// A number below 2^255 times the base.
Point times(const Byte* number) noexcept
{
    const Tables& all = tables();
    // As 64 digits from -8 to 8.
    signed char digits[64];
    int over = 0;
    for (unsigned i = 0; i < 64; ++i) {
        const int v = (i & 1 ? number[i / 2] >> 4 : number[i / 2] & 15) + over;
        over = i < 63 ? (v + 8) >> 4 : 0;
        digits[i] = static_cast<signed char>(v - (over << 4));
    }
    Point p{kZero, kOne, kOne, kZero};
    for (unsigned i = 1; i < 64; i += 2)
        p = add(p, pick(all.steps[i / 2], digits[i])).point();
    for (unsigned i = 0; i < 3; ++i)
        p = twice(p).halfPoint();
    p = twice(p).point();
    for (unsigned i = 0; i < 64; i += 2)
        p = add(p, pick(all.steps[i / 2], digits[i])).point();
    OPENSSL_cleanse(digits, sizeof digits);
    return p;
}

/// A number below 2^253 as odd digits below 2^(width - 1), zeros between them. (For what is no secret.)
void digitsOf(signed char (&to)[256], const Byte* number, unsigned width) noexcept
{
    U64 left[5] = {load(number), load(number + 8), load(number + 16), load(number + 24), 0};
    std::memset(to, 0, sizeof to);
    U64 over = 0;
    for (unsigned at = 0; at < 256;) {
        const unsigned word = at / 64, bit = at % 64;
        const U64 bits = left[word] >> bit | (bit ? left[word + 1] << (64 - bit) : 0), v = over + (bits & ((U64(1) << width) - 1));
        if (!(v & 1)) {
            ++at;
            continue;
        }
        over = v >> (width - 1) & 1;
        to[at] = static_cast<signed char>(int(v) - int(over << width));
        at += width;
    }
}
/// Whether eight times the point is nothing: then four times it has an x of zero.
bool isSmall(const Point& p) noexcept { return isZero(twice(twice(p).halfPoint()).halfPoint().x); }
/// a * A + b * the base.
Point twoTimes(const Byte* a, const Point& A, const Byte* b) noexcept
{
    signed char da[256], db[256];
    digitsOf(da, a, 5);
    digitsOf(db, b, 8);
    Term odd[8];
    odd[0] = termOf(A);
    const Point two = twice(A).point();
    for (unsigned k = 1; k < 8; ++k)
        odd[k] = termOf(add(two, odd[k - 1]).point());
    const Flat* const base = tables().odd;
    int i = 255;
    while (i >= 0 && !da[i] && !db[i])
        --i;
    Point p{kZero, kOne, kOne, kZero};
    for (; i >= 0; --i) {
        Sum s = twice(p);
        if (const int d = da[i])
            s = d > 0 ? add(s.point(), odd[d / 2]) : add<true>(s.point(), odd[-d / 2]);
        if (const int d = db[i])
            s = d > 0 ? add(s.point(), base[d / 2]) : add<true>(s.point(), base[-d / 2]);
        p = s.halfPoint();
    }
    return p;
}

// --- numbers below the order of the base, L = 2^252 + kMore -------------------------------------------------------------------------

constexpr U64 kMore[2] = {0x5812631a5cf5d3ed, 0x14def9dea2f79cd6}, kOrder[4] = {kMore[0], kMore[1], 0, U64(1) << 60};

/// a += b * c, all with the lowest word first.
void addProduct(U64* a, std::size_t size, const U64* b, std::size_t nb, const U64* c, std::size_t nc) noexcept
{
    for (std::size_t i = 0; i < nb; ++i) {
        U64 over = 0;
        for (std::size_t k = 0; i + k < size; ++k) {
            const U128 v = U128(b[i]) * (k < nc ? c[k] : 0) + a[i + k] + over;
            a[i + k] = U64(v);
            over = U64(v >> 64);
        }
    }
}
/// a -= b; one if that was too much.
U64 subtract(U64 (&a)[5], const U64* b, std::size_t nb) noexcept
{
    U64 less = 0;
    for (std::size_t i = 0; i < 5; ++i) {
        const U128 v = U128(a[i]) - (i < nb ? b[i] : 0) - less;
        a[i] = U64(v);
        less = U64(v >> 64) & 1;
    }
    return less;
}
/// The rest of 512 bits by L.
void reduce(Byte* out, const U64 (&wide)[8]) noexcept
{
    // 2^252 is -kMore: x = low0 - (low1 - (low2 - high3 * kMore)), where each high part times kMore gives the next low and high.
    const auto split = [](const U64* x, std::size_t n, U64 (&low)[5], U64* high, std::size_t highs) {
        for (unsigned i = 0; i < 4; ++i)
            low[i] = i < n ? x[i] : 0;
        low[3] &= (U64(1) << 60) - 1;
        low[4] = 0;
        for (std::size_t i = 0; i < highs; ++i)
            high[i] = (i + 3 < n ? x[i + 3] >> 60 : 0) | (i + 4 < n ? x[i + 4] << 4 : 0);
    };
    U64 low0[5], low1[5], low2[5], high1[5], high2[3], high3[1], next1[7] = {}, next2[5] = {}, last[3] = {};
    split(wide, 8, low0, high1, 5);
    addProduct(next1, 7, high1, 5, kMore, 2);
    split(next1, 7, low1, high2, 3);
    addProduct(next2, 5, high2, 3, kMore, 2);
    split(next2, 5, low2, high3, 1);
    addProduct(last, 3, high3, 1, kMore, 2);
    // Two times L more than that is above zero, and below four times L.
    U64 sum[5] = {}, over = 0;
    for (unsigned i = 0; i < 5; ++i) {
        const U128 v = U128(low0[i]) + low2[i] + (i < 4 ? U128(kOrder[i]) * 2 : 0) + over;
        sum[i] = U64(v);
        over = U64(v >> 64);
    }
    subtract(sum, low1, 5);
    subtract(sum, last, 3);
    for (unsigned k = 0; k < 3; ++k) {
        U64 less[5];
        std::copy_n(sum, 5, less);
        const U64 keep = 0 - subtract(less, kOrder, 4);
        for (unsigned i = 0; i < 5; ++i)
            sum[i] = (sum[i] & keep) | (less[i] & ~keep);
    }
    for (unsigned i = 0; i < 4; ++i)
        store(out + 8 * i, sum[i]);
}

/// The digest of up to three texts, as a number below L.
void digest(Byte* out, const Byte* a, const Byte* b, const Byte* data, std::size_t n) noexcept
{
    SHA512_CTX sha;
    SHA512_Init(&sha);
    SHA512_Update(&sha, a, 32);
    if (b)
        SHA512_Update(&sha, b, 32);
    SHA512_Update(&sha, data, n);
    Byte bytes[64];
    SHA512_Final(bytes, &sha);
    U64 wide[8];
    for (unsigned i = 0; i < 8; ++i)
        wide[i] = load(bytes + 8 * i);
    reduce(out, wide);
}
/// The number of a private key, and what its nonces are made with behind it.
void expand(Byte (&out)[64], const Byte* priv) noexcept
{
    SHA512(priv, 32, out);
    out[0] &= 248;
    out[31] = Byte((out[31] & 63) | 64);
}

}  // namespace

void edPublic(Byte* pub, const Byte* priv) noexcept
{
    Byte own[64];
    expand(own, priv);
    write(pub, times(own));
    OPENSSL_cleanse(own, sizeof own);
}

void xPublic(Byte* pub, const Byte* priv) noexcept
{
    Byte own[32];
    std::memcpy(own, priv, 32);
    own[0] &= 248;
    own[31] = Byte((own[31] & 63) | 64);
    const Point p = times(own);
    write(pub, (p.z + p.y) * inverse(p.z - p.y));
    OPENSSL_cleanse(own, sizeof own);
}

void sign(Byte* out, const Byte* data, std::size_t n, const Byte* priv, const Byte* pub) noexcept
{
    Byte own[64], nonce[32], hash[32], r[32];
    expand(own, priv);
    digest(nonce, own + 32, nullptr, data, n);
    write(r, times(nonce));
    digest(hash, r, pub, data, n);
    // The nonce + the hash * the number.
    U64 wide[8] = {}, h[4], a[4];
    for (unsigned i = 0; i < 4; ++i) {
        wide[i] = load(nonce + 8 * i);
        h[i] = load(hash + 8 * i);
        a[i] = load(own + 8 * i);
    }
    addProduct(wide, 8, h, 4, a, 4);
    std::memcpy(out, r, 32);
    reduce(out + 32, wide);
    OPENSSL_cleanse(own, sizeof own);
    OPENSSL_cleanse(nonce, sizeof nonce);
    OPENSSL_cleanse(wide, sizeof wide);
    OPENSSL_cleanse(a, sizeof a);
}

bool verify(const Byte* signature, const Byte* data, std::size_t n, const Byte* pub) noexcept
{
    U64 s[5] = {load(signature + 32), load(signature + 40), load(signature + 48), load(signature + 56), 0};
    Point minus;
    if (!subtract(s, kOrder, 4) || !readMinus(minus, pub))
        return false;
    Byte hash[32], r[32];
    digest(hash, signature, pub, data, n);
    const Point point = twoTimes(hash, minus, signature + 32);
    write(r, point);
    return std::memcmp(r, signature, 32) == 0 && !isSmall(minus) && !isSmall(point);
}

bool derive(Byte* out, const Byte* priv, const Byte* pub) noexcept
{
    Byte own[32];
    std::memcpy(own, priv, 32);
    own[0] &= 248;
    own[31] = Byte((own[31] & 63) | 64);
    const Fe x1 = read(pub);
    Fe x2 = kOne, z2 = kZero, x3 = x1, z3 = kOne;
    U64 before = 0;
    for (int i = 254; i >= 0; --i) {
        const U64 bit = own[i / 8] >> (i & 7) & 1, mask = 0 - (bit ^ before);
        before = bit;
        const Fe x = x2, z = z2;
        choose(x2, x3, mask);
        choose(x3, x, mask);
        choose(z2, z3, mask);
        choose(z3, z, mask);
        const Fe a = x2 + z2, b = x2 - z2, aa = square(a), bb = square(b), e = aa - bb, da = (x3 - z3) * a, cb = (x3 + z3) * b;
        x3 = square(da + cb);
        z3 = square(da - cb) * x1;
        x2 = aa * bb;
        Fe more;  // (121665 times e, and aa)
        U128 r[5];
        for (unsigned k = 0; k < 5; ++k)
            r[k] = U128(e.v[k]) * 121665 + aa.v[k];
        more = carried(r[0], r[1], r[2], r[3], r[4]);
        z2 = e * more;
    }
    const U64 mask = 0 - before;
    choose(x2, x3, mask);
    choose(z2, z3, mask);
    write(out, x2 * inverse(z2));
    OPENSSL_cleanse(own, sizeof own);
    Byte any = 0;
    for (unsigned i = 0; i < 32; ++i)
        any |= out[i];
    return any != 0;
}

}  // namespace pechka::curve25519

#endif
