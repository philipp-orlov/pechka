// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0
#include "p384.hpp"

#if PECHKA_P384

#include <openssl/crypto.h>
#include <openssl/rand.h>

#include <algorithm>
#include <bit>
#include <cstring>

namespace pechka::p384 {

namespace {

using U64 = std::uint64_t;
using U128 = unsigned __int128;
using Byte = std::uint8_t;

/// Six words, the lowest first.
struct Number
{
    U64 v[6];
};

// Chains of carries, which compilers have no good way to say. Each is six words long, and is the one step of its kind here.
#if defined(__aarch64__)
#define PECHKA_SIX(constraint, x) constraint(x[0]), constraint(x[1]), constraint(x[2]), constraint(x[3]), constraint(x[4]), constraint(x[5])
/// a += b; what is over.
inline U64 addTo(U64 (&a)[6], const U64 (&b)[6]) noexcept
{
    U64 over;
    asm("adds %0, %0, %7\n\tadcs %1, %1, %8\n\tadcs %2, %2, %9\n\tadcs %3, %3, %10\n\tadcs %4, %4, %11\n\tadcs %5, %5, %12\n\tcset %6, cs"
        : PECHKA_SIX("+&r", a), "=r"(over)
        : PECHKA_SIX("r", b)
        : "cc");
    return over;
}
/// a -= b; all ones if that was too much, or zero.
inline U64 takeFrom(U64 (&a)[6], const U64 (&b)[6]) noexcept
{
    U64 less;
    asm("subs %0, %0, %7\n\tsbcs %1, %1, %8\n\tsbcs %2, %2, %9\n\tsbcs %3, %3, %10\n\tsbcs %4, %4, %11\n\tsbcs %5, %5, %12\n\tcsetm %6, cc"
        : PECHKA_SIX("+&r", a), "=r"(less)
        : PECHKA_SIX("r", b)
        : "cc");
    return less;
}
#else
inline U64 addTo(U64 (&a)[6], const U64 (&b)[6]) noexcept
{
    U64 over = 0;
    for (unsigned i = 0; i < 6; ++i) {
        const U128 v = U128(a[i]) + b[i] + over;
        a[i] = U64(v);
        over = U64(v >> 64);
    }
    return over;
}
inline U64 takeFrom(U64 (&a)[6], const U64 (&b)[6]) noexcept
{
    U64 less = 0;
    for (unsigned i = 0; i < 6; ++i) {
        const U128 v = U128(a[i]) - b[i] - less;
        a[i] = U64(v);
        less = U64(v >> 64) & 1;
    }
    return 0 - less;
}
#endif

/// a - m if a, with `over` above it, is m or more.
inline Number below(const Number& a, U64 over, const Number& m) noexcept
{
    Number less{{a.v[0], a.v[1], a.v[2], a.v[3], a.v[4], a.v[5]}};
    const U64 keep = takeFrom(less.v, m.v) & (over - 1);
    const auto word = [&](unsigned i) { return (a.v[i] & keep) | (less.v[i] & ~keep); };
    return {{word(0), word(1), word(2), word(3), word(4), word(5)}};
}
inline Number sum(const Number& a, const Number& b, const Number& m) noexcept
{
    Number r{{a.v[0], a.v[1], a.v[2], a.v[3], a.v[4], a.v[5]}};
    const U64 over = addTo(r.v, b.v);
    return below(r, over, m);
}
inline Number difference(const Number& a, const Number& b, const Number& m) noexcept
{
    Number r{{a.v[0], a.v[1], a.v[2], a.v[3], a.v[4], a.v[5]}};
    const U64 less = takeFrom(r.v, b.v);
    const U64 more[6] = {m.v[0] & less, m.v[1] & less, m.v[2] & less, m.v[3] & less, m.v[4] & less, m.v[5] & less};
    addTo(r.v, more);
    return r;
}
/// t += a * b, where t has seven words; what does not fit in them.
inline U64 addRow(U64* t, U64 a, const Number& b) noexcept
{
    U128 v[6];
    for (unsigned k = 0; k < 6; ++k)
        v[k] = U128(a) * b.v[k];
#if defined(__aarch64__)
    // (Compilers have no way to say two chains of carries.)
    U64 over;
    asm("adds %0, %0, %8\n\tadcs %1, %1, %9\n\tadcs %2, %2, %10\n\tadcs %3, %3, %11\n\tadcs %4, %4, %12\n\tadcs %5, %5, %13\n\tadcs %6, %6, xzr\n\tcset %7, cs"
        : "+&r"(t[0]), "+&r"(t[1]), "+&r"(t[2]), "+&r"(t[3]), "+&r"(t[4]), "+&r"(t[5]), "+&r"(t[6]), "=r"(over)
        : "r"(U64(v[0])), "r"(U64(v[1])), "r"(U64(v[2])), "r"(U64(v[3])), "r"(U64(v[4])), "r"(U64(v[5]))
        : "cc");
    asm("adds %0, %0, %7\n\tadcs %1, %1, %8\n\tadcs %2, %2, %9\n\tadcs %3, %3, %10\n\tadcs %4, %4, %11\n\tadcs %5, %5, %12\n\tadc %6, %6, xzr"
        : "+&r"(t[1]), "+&r"(t[2]), "+&r"(t[3]), "+&r"(t[4]), "+&r"(t[5]), "+&r"(t[6]), "+&r"(over)
        : "r"(U64(v[0] >> 64)), "r"(U64(v[1] >> 64)), "r"(U64(v[2] >> 64)), "r"(U64(v[3] >> 64)), "r"(U64(v[4] >> 64)), "r"(U64(v[5] >> 64))
        : "cc");
    return over;
#else
    U64 more = 0;
    for (unsigned k = 0; k < 6; ++k) {
        const U128 all = v[k] + t[k] + more;
        t[k] = U64(all);
        more = U64(all >> 64);
    }
    const U128 all = U128(t[6]) + more;
    t[6] = U64(all);
    return U64(all >> 64);
#endif
}
/// All 768 bits of a product.
inline void product(U64 (&t)[12], const Number& a, const Number& b) noexcept
{
    t[0] = t[1] = t[2] = t[3] = t[4] = t[5] = t[6] = t[7] = t[8] = t[9] = t[10] = t[11] = 0;
#pragma GCC unroll 6
    for (unsigned i = 0; i < 6; ++i)
        addRow(t + i, a.v[i], b);
}

/// What a prime makes of numbers in Montgomery's form: each stands for itself divided by 2^384.
struct Prime
{
    Number m, one, square;  ///< one, and 2^384, in that form
    U64 inverse;            ///< of -m, for 64 bits

    explicit Prime(const Number& prime) noexcept : m(prime), one{}, inverse(1)
    {
        for (unsigned i = 0; i < 6; ++i)
            inverse *= 2 + m.v[0] * inverse;
        Number at{{1}};
        for (unsigned i = 0; i < 384; ++i)
            at = sum(at, at, m);
        one = at;
        for (unsigned i = 0; i < 384; ++i)
            at = sum(at, at, m);
        square = at;
    }
};

constexpr Number kField{{0xffffffff, 0xffffffff00000000, 0xfffffffffffffffe, ~U64(0), ~U64(0), ~U64(0)}};
const Prime& field() noexcept
{
    static const Prime made(kField);
    return made;
}
const Prime& order() noexcept
{
    static const Prime made({{0xecec196accc52973, 0x581a0db248b0a77a, 0xc7634d81f4372ddf, ~U64(0), ~U64(0), ~U64(0)}});
    return made;
}

Number times(const Number& a, const Number& b, const Prime& p) noexcept
{
    U64 t[12], over = 0;
    product(t, a, b);
#pragma GCC unroll 6
    for (unsigned i = 0; i < 6; ++i) {
        // (`over` is one more for the word above.)
        const U64 more = addRow(t + i, t[i] * p.inverse, p.m);
        if (i < 5) {
            const U128 v = U128(t[i + 7]) + more + over;
            t[i + 7] = U64(v);
            over = U64(v >> 64);
        } else {
            over += more;
        }
    }
    return below({{t[6], t[7], t[8], t[9], t[10], t[11]}}, over, p.m);
}
/// a^-1, by the exponent p - 2.
Number inverted(const Number& a, const Prime& p) noexcept
{
    Number powers[16];
    powers[0] = p.one;
    for (unsigned i = 1; i < 16; ++i)
        powers[i] = times(powers[i - 1], a, p);
    Number e = p.m, r = p.one;
    e.v[0] -= 2;
    for (int i = 95; i >= 0; --i) {
        for (unsigned k = 0; k < 4; ++k)
            r = times(r, r, p);
        r = times(r, powers[e.v[i / 16] >> 4 * (i % 16) & 15], p);  // (the exponent is no secret)
    }
    return r;
}

Number read(const Byte* p) noexcept
{
    Number r;
    for (unsigned i = 0; i < 6; ++i) {
        std::memcpy(&r.v[5 - i], p + 8 * i, 8);
        if constexpr (std::endian::native == std::endian::little)
            r.v[5 - i] = __builtin_bswap64(r.v[5 - i]);
    }
    return r;
}
void write(Byte* p, const Number& a) noexcept
{
    for (unsigned i = 0; i < 48; ++i)
        p[i] = Byte(a.v[5 - i / 8] >> (56 - i % 8 * 8));
}
bool isZero(const Number& a) noexcept { return (a.v[0] | a.v[1] | a.v[2] | a.v[3] | a.v[4] | a.v[5]) == 0; }
/// Whether it is one from 1 to the order less 1.
bool isBelowOrder(const Number& a) noexcept
{
    Number r = below(a, 0, order().m);
    for (unsigned i = 0; i < 6; ++i)
        r.v[i] ^= a.v[i];
    return isZero(r) && !isZero(a);
}
inline void choose(Number& a, const Number& b, U64 mask) noexcept
{
    for (unsigned i = 0; i < 6; ++i)
        a.v[i] ^= mask & (a.v[i] ^ b.v[i]);
}

/// A number of the field, in Montgomery's form.
struct Fe : Number
{
};
inline Fe operator+(const Fe& a, const Fe& b) noexcept { return {sum(a, b, kField)}; }
inline Fe operator-(const Fe& a, const Fe& b) noexcept { return {difference(a, b, kField)}; }
#if defined(__aarch64__)
/// Six words (w0 to w5) and q times the prime, by 2^64, in w1 to w5 and w0: q * p is q * 2^384 less q * (2^128 + 2^96 - 2^32 + 1), and
/// that begins with w0.
inline void lowerWord(U64& w0, U64& w1, U64& w2, U64& w3, U64& w4, U64& w5) noexcept
{
    const U64 q = w0 + (w0 << 32);
    U64 a, b, c;
    asm("adds %[a], %[q], %[q], lsr #32\n\tcset %[b], cs\n\tlsl %[c], %[q], #32\n\tcmp %[q], %[c]\n\tsbcs %[c], %[c], %[high]\n\tsbcs %[a], %[a], xzr\n\tsbc %[b], %[b], xzr\n\t"
        "subs %[w1], %[w1], %[c]\n\tsbcs %[w2], %[w2], %[a]\n\tsbcs %[w3], %[w3], %[b]\n\tsbcs %[w4], %[w4], xzr\n\tsbcs %[w5], %[w5], xzr\n\tsbc %[w0], %[q], xzr"
        : [a] "=&r"(a), [b] "=&r"(b), [c] "=&r"(c), [w0] "=r"(w0), [w1] "+&r"(w1), [w2] "+&r"(w2), [w3] "+&r"(w3), [w4] "+&r"(w4), [w5] "+&r"(w5)
        : [q] "r"(q), [high] "r"(q >> 32)
        : "cc");
}
Fe operator*(const Fe& a, const Fe& b) noexcept
{
    U64 t[12];
    product(t, a, b);
    lowerWord(t[0], t[1], t[2], t[3], t[4], t[5]);
    lowerWord(t[1], t[2], t[3], t[4], t[5], t[0]);
    lowerWord(t[2], t[3], t[4], t[5], t[0], t[1]);
    lowerWord(t[3], t[4], t[5], t[0], t[1], t[2]);
    lowerWord(t[4], t[5], t[0], t[1], t[2], t[3]);
    lowerWord(t[5], t[0], t[1], t[2], t[3], t[4]);
    return {sum({{t[0], t[1], t[2], t[3], t[4], t[5]}}, {{t[6], t[7], t[8], t[9], t[10], t[11]}}, kField)};
}
#else
inline Fe operator*(const Fe& a, const Fe& b) noexcept { return {times(a, b, field())}; }
#endif

/// x = X / Z, y = Y / Z; none: 0, 1, 0.
struct Point
{
    Fe x, y, z;
};
struct Curve
{
    Fe one, b;
    Point base;
    Point steps[48][8];  ///< (k + 1) * 256^i times the base, their Z one
    Point top;           ///< 256^48 times the base
    Curve() noexcept;
};

/// Right for any two points (Renes, Costello, Batina: "Complete addition formulas for prime order elliptic curves", algorithm 4).
Point add(const Point& p, const Point& q, const Fe& b) noexcept
{
    Fe t0 = p.x * q.x, t1 = p.y * q.y, t2 = p.z * q.z;
    const Fe t3 = (p.x + p.y) * (q.x + q.y) - (t0 + t1), t4 = (p.y + p.z) * (q.y + q.z) - (t1 + t2);
    Fe y = (p.x + p.z) * (q.x + q.z) - (t0 + t2), x = y - b * t2;
    x = x + x + x;
    const Fe z = t1 - x;
    x = t1 + x;
    t2 = t2 + t2 + t2;
    y = b * y - t2 - t0;
    y = y + y + y;
    t0 = t0 + t0 + t0 - t2;
    return {t3 * x - t4 * y, x * z + t0 * y, t4 * z + t3 * t0};
}
/// (Algorithm 6.)
Point twice(const Point& p, const Fe& b) noexcept
{
    const Fe t1 = p.y * p.y;
    Fe t0 = p.x * p.x, t2 = p.z * p.z, t3 = p.x * p.y, z = p.x * p.z;
    t3 = t3 + t3;
    z = z + z;
    Fe y = b * t2 - z;
    y = y + y + y;
    Fe x = t1 - y;
    y = (t1 + y) * x;
    x = x * t3;
    t2 = t2 + t2 + t2;
    z = b * z - t2 - t0;
    z = z + z + z;
    t0 = t0 + t0 + t0 - t2;
    y = y + t0 * z;
    t0 = p.y * p.z;
    t0 = t0 + t0;
    x = x - t0 * z;
    z = t0 * t1;
    z = z + z;
    return {x, y, z + z};
}

Fe fieldOf(const Number& a) noexcept { return {times(a, field().square, field())}; }
Number numberOf(const Fe& a) noexcept { return times(a, Number{{1}}, field()); }

Curve::Curve() noexcept
    : one{field().one}, b(fieldOf({{0x2a85c8edd3ec2aef, 0xc656398d8a2ed19d, 0x0314088f5013875a, 0x181d9c6efe814112, 0x988e056be3f82d19, 0xb3312fa7e23ee7e4}})),
      base{fieldOf({{0x3a545e3872760ab7, 0x5502f25dbf55296c, 0x59f741e082542a38, 0x6e1d3b628ba79b98, 0x8eb1c71ef320ad74, 0xaa87ca22be8b0537}}),
           fieldOf({{0x7a431d7c90ea0e5f, 0x0a60b1ce1d7e819d, 0xe9da3113b5f0b8c0, 0xf8f41dbd289a147c, 0x5d9e98bf9292dc29, 0x3617de4a96262c6f}}), one}
{
    Point at = base;
    for (auto& step : steps) {
        const Point first = at;
        for (Point& to : step) {
            to = at;
            at = add(at, first, b);
        }
        at = step[7];
        for (unsigned i = 0; i < 5; ++i)
            at = twice(at, b);
    }
    top = at;
    // Each Z is one after this: one inverse is that of the product of all.
    Point* const all = steps[0];
    constexpr unsigned kAll = 48 * 8;
    Fe before[kAll], so = one;
    for (unsigned i = 0; i < kAll; ++i) {
        before[i] = so;
        so = so * all[i].z;
    }
    so = {inverted(so, field())};
    for (unsigned i = kAll; i-- > 0;) {
        const Fe z = so * before[i];
        so = so * all[i].z;
        all[i] = {all[i].x * z, all[i].y * z, one};
    }
}
const Curve& curve() noexcept
{
    static const Curve made;
    return made;
}

/// `digit` times the first of eight points, a number from -8 to 8. (Reads all of them.)
inline Point pick(const Point (&of)[8], int digit, const Fe& one) noexcept
{
    const U64 minus = U64(std::int64_t(digit) >> 63), size = (U64(std::int64_t(digit)) ^ minus) - minus;
    Point r{{}, one, {}};
    for (unsigned k = 0; k < 8; ++k) {
        const U64 mask = 0 - (((size ^ (k + 1)) - 1) >> 63);
        choose(r.x, of[k].x, mask);
        choose(r.y, of[k].y, mask);
        choose(r.z, of[k].z, mask);
    }
    choose(r.y, Fe{} - r.y, minus);
    return r;
}
/// A number as 97 digits from -8 to 8.
void digitsOf(signed char (&to)[97], const Number& a) noexcept
{
    int over = 0;
    for (unsigned i = 0; i < 96; ++i) {
        const int v = int(a.v[i / 16] >> 4 * (i % 16) & 15) + over;
        over = (v + 8) >> 4;
        to[i] = static_cast<signed char>(v - (over << 4));
    }
    to[96] = static_cast<signed char>(over);
}
/// A number times the base.
Point times(const Number& a) noexcept
{
    const Curve& c = curve();
    signed char digits[97];
    digitsOf(digits, a);
    Point p{{}, c.one, {}};
    for (unsigned i = 1; i < 96; i += 2)
        p = add(p, pick(c.steps[i / 2], digits[i], c.one), c.b);
    for (unsigned i = 0; i < 4; ++i)
        p = twice(p, c.b);
    for (unsigned i = 0; i < 96; i += 2)
        p = add(p, pick(c.steps[i / 2], digits[i], c.one), c.b);
    Point more{{}, c.one, {}};
    const U64 any = 0 - U64(digits[96]);
    choose(more.x, c.top.x, any);
    choose(more.y, c.top.y, any);
    choose(more.z, c.top.z, any);
    p = add(p, more, c.b);
    OPENSSL_cleanse(digits, sizeof digits);
    return p;
}
/// A number times a point.
Point times(const Number& a, const Point& q) noexcept
{
    const Curve& c = curve();
    Point of[8];
    of[0] = q;
    for (unsigned k = 1; k < 8; ++k)
        of[k] = add(of[k - 1], q, c.b);
    signed char digits[97];
    digitsOf(digits, a);
    Point p = pick(of, digits[96], c.one);
    for (int i = 95; i >= 0; --i) {
        for (unsigned k = 0; k < 4; ++k)
            p = twice(p, c.b);
        p = add(p, pick(of, digits[i], c.one), c.b);
    }
    OPENSSL_cleanse(digits, sizeof digits);
    return p;
}

Point pointOf(const Byte* p) noexcept { return {fieldOf(read(p)), fieldOf(read(p + 48)), curve().one}; }
/// False: it is none.
bool write(Byte* x, Byte* y, const Point& p) noexcept
{
    const Fe z{inverted(p.z, field())};
    write(x, numberOf(p.x * z));
    if (y)
        write(y, numberOf(p.y * z));
    return !isZero(p.z);
}
/// The first 384 bits of a digest, below the order.
Number numberOfDigest(const Byte* digest, std::size_t n) noexcept
{
    Byte b[48] = {};
    if (n >= 48)
        std::memcpy(b, digest, 48);
    else
        std::memcpy(b + 48 - n, digest, n);
    return below(read(b), 0, order().m);
}
/// Any number from 1 to the order less 1.
bool anyNumber(Number& to) noexcept
{
    do {
        if (RAND_priv_bytes(reinterpret_cast<unsigned char*>(to.v), sizeof to.v) != 1)
            return false;
    } while (!isBelowOrder(to));
    return true;
}

}  // namespace

bool publicOf(Byte* point, const Byte* number) noexcept
{
    Number a = read(number);
    const bool ok = isBelowOrder(a) && write(point, point + 48, times(a));
    OPENSSL_cleanse(&a, sizeof a);
    return ok;
}

bool generate(Byte* number, Byte* point) noexcept
{
    Number a;
    const bool ok = anyNumber(a) && write(point, point + 48, times(a));
    write(number, a);
    OPENSSL_cleanse(&a, sizeof a);
    return ok;
}

bool sign(Byte* out, const Byte* digest, std::size_t n, const Byte* number) noexcept
{
    const Prime& l = order();
    const Number e = numberOfDigest(digest, n);
    Number d = read(number), k, s{};
    bool ok = isBelowOrder(d);
    while (ok && isZero(s)) {
        ok = anyNumber(k);
        if (!ok)
            break;
        Byte x[48];
        write(x, nullptr, times(k));
        const Number r = below(read(x), 0, l.m);
        if (isZero(r))
            continue;
        // s = (e + r * d) / k.
        s = times(sum(e, times(times(r, l.square, l), d, l), l.m), inverted(times(k, l.square, l), l), l);
        write(out, r);
        write(out + 48, s);
    }
    OPENSSL_cleanse(&d, sizeof d);
    OPENSSL_cleanse(&k, sizeof k);
    return ok;
}

bool verify(const Byte* signature, const Byte* digest, std::size_t n, const Byte* point) noexcept
{
    const Prime& l = order();
    const Number r = read(signature), s = read(signature + 48);
    if (!isBelowOrder(r) || !isBelowOrder(s))
        return false;
    const Number w = inverted(times(s, l.square, l), l), u = times(numberOfDigest(digest, n), w, l), v = times(r, w, l);
    const Curve& c = curve();
    const Point p = add(times(u), times(v, pointOf(point)), c.b);
    Byte x[48];
    if (!write(x, nullptr, p))
        return false;
    Number got = below(read(x), 0, l.m);
    for (unsigned i = 0; i < 6; ++i)
        got.v[i] ^= r.v[i];
    return isZero(got);
}

bool derive(Byte* out, const Byte* number, const Byte* point) noexcept
{
    Number a = read(number);
    const bool ok = isBelowOrder(a) && write(out, nullptr, times(a, pointOf(point)));
    OPENSSL_cleanse(&a, sizeof a);
    return ok;
}

}  // namespace pechka::p384

#endif
