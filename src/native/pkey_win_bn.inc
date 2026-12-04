// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Unsigned big numbers for what CNG does not do (natives_pkey.cpp on Windows): primes, modular powers and inverses,
// the arithmetic of the curves. 32-bit limbs, the lowest first, with no zero limb at the top. The operations are not
// constant time. Included by natives_pkey.cpp inside its unnamed namespace.

struct Bn
{
    std::vector<std::uint32_t> w;

    Bn() = default;
    explicit Bn(std::uint64_t v)
    {
        if (v)
            w.push_back(std::uint32_t(v));
        if (v >> 32)
            w.push_back(std::uint32_t(v >> 32));
    }
    /// From big-endian bytes.
    static Bn fromBytes(const unsigned char* p, std::size_t n)
    {
        Bn b;
        b.w.assign((n + 3) / 4, 0);
        for (std::size_t i = 0; i < n; ++i)
            b.w[i / 4] |= std::uint32_t(p[n - 1 - i]) << (8 * (i % 4));
        b.trim();
        return b;
    }
    static Bn fromBytes(const std::vector<unsigned char>& v) { return fromBytes(v.data(), v.size()); }
    /// As big-endian bytes, at least `pad` of them.
    std::vector<unsigned char> toBytes(std::size_t pad = 0) const
    {
        const std::size_t n = std::max(pad, (bits() + 7) / 8);
        std::vector<unsigned char> out(n, 0);
        for (std::size_t i = 0; i < n && i / 4 < w.size(); ++i)
            out[n - 1 - i] = static_cast<unsigned char>(w[i / 4] >> (8 * (i % 4)));
        return out;
    }
    void trim()
    {
        while (!w.empty() && w.back() == 0)
            w.pop_back();
    }
    bool isZero() const { return w.empty(); }
    bool isOdd() const { return !w.empty() && (w[0] & 1); }
    bool isOne() const { return w.size() == 1 && w[0] == 1; }
    std::size_t bits() const
    {
        if (w.empty())
            return 0;
        std::size_t n = (w.size() - 1) * 32;
        for (std::uint32_t top = w.back(); top; top >>= 1)
            ++n;
        return n;
    }
    bool bit(std::size_t i) const { return i / 32 < w.size() && ((w[i / 32] >> (i % 32)) & 1); }
    void setBit(std::size_t i)
    {
        if (w.size() <= i / 32)
            w.resize(i / 32 + 1, 0);
        w[i / 32] |= 1u << (i % 32);
    }
    std::uint32_t low() const { return w.empty() ? 0 : w[0]; }
};

int cmp(const Bn& a, const Bn& b)
{
    if (a.w.size() != b.w.size())
        return a.w.size() < b.w.size() ? -1 : 1;
    for (std::size_t i = a.w.size(); i-- > 0;)
        if (a.w[i] != b.w[i])
            return a.w[i] < b.w[i] ? -1 : 1;
    return 0;
}

Bn add(const Bn& a, const Bn& b)
{
    Bn r;
    const std::size_t n = std::max(a.w.size(), b.w.size());
    r.w.resize(n + 1);
    std::uint64_t carry = 0;
    for (std::size_t i = 0; i < n; ++i) {
        carry += std::uint64_t(i < a.w.size() ? a.w[i] : 0) + (i < b.w.size() ? b.w[i] : 0);
        r.w[i] = std::uint32_t(carry);
        carry >>= 32;
    }
    r.w[n] = std::uint32_t(carry);
    r.trim();
    return r;
}

/// a - b, for a >= b.
Bn sub(const Bn& a, const Bn& b)
{
    Bn r;
    r.w.resize(a.w.size());
    std::int64_t borrow = 0;
    for (std::size_t i = 0; i < a.w.size(); ++i) {
        std::int64_t d = std::int64_t(a.w[i]) - (i < b.w.size() ? b.w[i] : 0) - borrow;
        borrow = d < 0;
        r.w[i] = std::uint32_t(d + (borrow << 32));
    }
    r.trim();
    return r;
}

Bn mul(const Bn& a, const Bn& b)
{
    Bn r;
    if (a.isZero() || b.isZero())
        return r;
    r.w.assign(a.w.size() + b.w.size(), 0);
    for (std::size_t i = 0; i < a.w.size(); ++i) {
        std::uint64_t carry = 0;
        const std::uint64_t ai = a.w[i];
        for (std::size_t j = 0; j < b.w.size(); ++j) {
            carry += ai * b.w[j] + r.w[i + j];
            r.w[i + j] = std::uint32_t(carry);
            carry >>= 32;
        }
        r.w[i + b.w.size()] = std::uint32_t(carry);
    }
    r.trim();
    return r;
}

Bn shiftLeft(const Bn& a, std::size_t n)
{
    if (a.isZero())
        return a;
    Bn r;
    const std::size_t limbs = n / 32, bitsIn = n % 32;
    r.w.assign(a.w.size() + limbs + 1, 0);
    for (std::size_t i = 0; i < a.w.size(); ++i) {
        r.w[i + limbs] |= a.w[i] << bitsIn;
        if (bitsIn)
            r.w[i + limbs + 1] |= a.w[i] >> (32 - bitsIn);
    }
    r.trim();
    return r;
}

Bn shiftRight(const Bn& a, std::size_t n)
{
    const std::size_t limbs = n / 32, bitsIn = n % 32;
    Bn r;
    if (limbs >= a.w.size())
        return r;
    r.w.assign(a.w.size() - limbs, 0);
    for (std::size_t i = 0; i < r.w.size(); ++i) {
        r.w[i] = a.w[i + limbs] >> bitsIn;
        if (bitsIn && i + limbs + 1 < a.w.size())
            r.w[i] |= a.w[i + limbs + 1] << (32 - bitsIn);
    }
    r.trim();
    return r;
}

/// q and r of a / b (Knuth's algorithm D), for b != 0. Either may be null.
void divmod(const Bn& a, const Bn& b, Bn* q, Bn* r)
{
    if (cmp(a, b) < 0) {
        if (q)
            *q = Bn();
        if (r)
            *r = a;
        return;
    }
    if (b.w.size() == 1) {
        const std::uint64_t d = b.w[0];
        Bn quot;
        quot.w.assign(a.w.size(), 0);
        std::uint64_t rem = 0;
        for (std::size_t i = a.w.size(); i-- > 0;) {
            const std::uint64_t cur = (rem << 32) | a.w[i];
            quot.w[i] = std::uint32_t(cur / d);
            rem = cur % d;
        }
        quot.trim();
        if (q)
            *q = std::move(quot);
        if (r)
            *r = Bn(rem);
        return;
    }
    // Normalize so that the divisor's top bit is set.
    int shift = 0;
    for (std::uint32_t top = b.w.back(); !(top & 0x80000000u); top <<= 1)
        ++shift;
    const Bn v = shiftLeft(b, std::size_t(shift));
    Bn u = shiftLeft(a, std::size_t(shift));
    u.w.push_back(0);
    if (u.w.size() < a.w.size() + 1)
        u.w.resize(a.w.size() + 1, 0);
    const std::size_t n = v.w.size(), m = u.w.size() - n;
    Bn quot;
    quot.w.assign(m, 0);
    const std::uint64_t vTop = v.w[n - 1], vNext = v.w[n - 2];
    for (std::size_t j = m; j-- > 0;) {
        const std::uint64_t num = (std::uint64_t(u.w[j + n]) << 32) | u.w[j + n - 1];
        std::uint64_t qhat = num / vTop, rhat = num % vTop;
        while (qhat > 0xffffffffull || qhat * vNext > ((rhat << 32) | u.w[j + n - 2])) {
            --qhat;
            rhat += vTop;
            if (rhat > 0xffffffffull)
                break;
        }
        // u[j..j+n] -= qhat * v
        std::int64_t borrow = 0;
        std::uint64_t carry = 0;
        for (std::size_t i = 0; i < n; ++i) {
            carry += qhat * v.w[i];
            const std::int64_t t = std::int64_t(u.w[i + j]) - std::int64_t(std::uint32_t(carry)) - borrow;
            carry >>= 32;
            u.w[i + j] = std::uint32_t(t);
            borrow = t < 0 ? 1 : 0;
        }
        const std::int64_t t = std::int64_t(u.w[j + n]) - std::int64_t(carry) - borrow;
        u.w[j + n] = std::uint32_t(t);
        if (t < 0) {
            // Added back: qhat was one too large.
            --qhat;
            std::uint64_t c = 0;
            for (std::size_t i = 0; i < n; ++i) {
                c += std::uint64_t(u.w[i + j]) + v.w[i];
                u.w[i + j] = std::uint32_t(c);
                c >>= 32;
            }
            u.w[j + n] = std::uint32_t(std::uint64_t(u.w[j + n]) + c);
        }
        quot.w[j] = std::uint32_t(qhat);
    }
    quot.trim();
    if (q)
        *q = std::move(quot);
    if (r) {
        u.trim();
        *r = shiftRight(u, std::size_t(shift));
    }
}

Bn mod(const Bn& a, const Bn& m)
{
    Bn r;
    divmod(a, m, nullptr, &r);
    return r;
}
Bn modAdd(const Bn& a, const Bn& b, const Bn& m)
{
    Bn r = add(a, b);
    return cmp(r, m) >= 0 ? sub(r, m) : r;
}
/// a - b mod m, for a, b < m.
Bn modSub(const Bn& a, const Bn& b, const Bn& m) { return cmp(a, b) >= 0 ? sub(a, b) : sub(add(a, m), b); }
Bn modMul(const Bn& a, const Bn& b, const Bn& m) { return mod(mul(a, b), m); }

/// Montgomery multiplication for an odd modulus.
struct Montgomery
{
    Bn m;
    std::size_t n = 0;
    std::uint32_t inv = 0;  // -m^-1 mod 2^32
    Bn r2;                  // R^2 mod m

    explicit Montgomery(const Bn& modulus) : m(modulus), n(modulus.w.size())
    {
        std::uint32_t x = 1;
        for (int i = 0; i < 5; ++i)
            x *= 2 - m.w[0] * x;
        inv = std::uint32_t(0u - x);
        Bn r;
        r.setBit(64 * n);
        r2 = mod(r, m);
    }
    Bn reduce(std::vector<std::uint32_t> t) const
    {
        t.resize(2 * n + 1, 0);
        for (std::size_t i = 0; i < n; ++i) {
            const std::uint64_t u = std::uint32_t(t[i] * inv);
            std::uint64_t carry = 0;
            for (std::size_t j = 0; j < n; ++j) {
                carry += u * m.w[j] + t[i + j];
                t[i + j] = std::uint32_t(carry);
                carry >>= 32;
            }
            for (std::size_t k = i + n; carry && k < t.size(); ++k) {
                carry += t[k];
                t[k] = std::uint32_t(carry);
                carry >>= 32;
            }
        }
        Bn r;
        r.w.assign(t.begin() + std::ptrdiff_t(n), t.end());
        r.trim();
        return cmp(r, m) >= 0 ? sub(r, m) : r;
    }
    Bn mulm(const Bn& a, const Bn& b) const { return reduce(mul(a, b).w); }
    Bn to(const Bn& a) const { return mulm(mod(a, m), r2); }
    Bn from(const Bn& a) const { return reduce(a.w); }
};

/// b^e mod m.
Bn modPow(const Bn& b, const Bn& e, const Bn& m)
{
    if (m.isOne())
        return Bn();
    if (m.isOdd()) {
        const Montgomery mont(m);
        // A window of 4 bits.
        Bn table[16];
        table[0] = mont.to(Bn(1));
        table[1] = mont.to(b);
        for (int i = 2; i < 16; ++i)
            table[i] = mont.mulm(table[i - 1], table[1]);
        Bn r = table[0];
        const std::size_t nbits = e.bits();
        for (std::size_t i = (nbits + 3) / 4; i-- > 0;) {
            for (int k = 0; k < 4; ++k)
                r = mont.mulm(r, r);
            const unsigned digit = (e.bit(4 * i) ? 1u : 0u) | (e.bit(4 * i + 1) ? 2u : 0u) | (e.bit(4 * i + 2) ? 4u : 0u) |
                                   (e.bit(4 * i + 3) ? 8u : 0u);
            if (digit)
                r = mont.mulm(r, table[digit]);
        }
        return mont.from(r);
    }
    Bn r(1), base = mod(b, m);
    for (std::size_t i = e.bits(); i-- > 0;) {
        r = modMul(r, r, m);
        if (e.bit(i))
            r = modMul(r, base, m);
    }
    return mod(r, m);
}

Bn gcd(Bn a, Bn b)
{
    while (!b.isZero()) {
        Bn r = mod(a, b);
        a = std::move(b);
        b = std::move(r);
    }
    return a;
}

/// a^-1 mod m; false when there is none.
bool modInverse(const Bn& a, const Bn& m, Bn& out)
{
    // The extended algorithm of Euclid, with the coefficient of a kept as a sign and a magnitude.
    Bn r0 = m, r1 = mod(a, m);
    Bn t0, t1(1);
    bool n0 = false, n1 = false;
    while (!r1.isZero()) {
        Bn q, r;
        divmod(r0, r1, &q, &r);
        // t2 = t0 - q * t1
        const Bn qt = mul(q, t1);
        Bn t2;
        bool n2;
        if (n0 != n1) {
            t2 = add(t0, qt);
            n2 = n0;
        } else if (cmp(t0, qt) >= 0) {
            t2 = sub(t0, qt);
            n2 = n0;
        } else {
            t2 = sub(qt, t0);
            n2 = !n0;
        }
        r0 = std::move(r1);
        r1 = std::move(r);
        t0 = std::move(t1);
        n0 = n1;
        t1 = std::move(t2);
        n1 = n2;
    }
    if (!r0.isOne())
        return false;
    out = n0 ? sub(m, mod(t0, m)) : mod(t0, m);
    if (cmp(out, m) == 0)
        out = Bn();
    return true;
}

// ---- random numbers and primes ----

bool randomBytes(unsigned char* out, std::size_t size)
{
    return BCRYPT_SUCCESS(BCryptGenRandom(nullptr, out, ULONG(size), BCRYPT_USE_SYSTEM_PREFERRED_RNG));
}

/// A random number of `bits` bits or fewer.
Bn randomBits(std::size_t bits)
{
    std::vector<unsigned char> raw((bits + 7) / 8);
    randomBytes(raw.data(), raw.size());
    if (bits % 8)
        raw[0] &= static_cast<unsigned char>((1u << (bits % 8)) - 1);
    return Bn::fromBytes(raw);
}

/// A random number in [low, high).
Bn randomBelow(const Bn& low, const Bn& high)
{
    const Bn span = sub(high, low);
    for (;;) {
        Bn r = randomBits(span.bits());
        if (cmp(r, span) < 0)
            return add(r, low);
    }
}

const std::uint16_t kSmallPrimes[] = {
    3,   5,   7,   11,  13,  17,  19,  23,  29,  31,  37,  41,  43,  47,  53,  59,  61,  67,  71,  73,  79,  83,  89,  97,
    101, 103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157, 163, 167, 173, 179, 181, 191, 193, 197, 199, 211, 223, 227,
    229, 233, 239, 241, 251, 257, 263, 269, 271, 277, 281, 283, 293, 307, 311, 313, 317, 331, 337, 347, 349, 353, 359, 367,
    373, 379, 383, 389, 397, 401, 409, 419, 421, 431, 433, 439, 443, 449, 457, 461, 463, 467, 479, 487, 491, 499, 503, 509,
    521, 523, 541, 547, 557, 563, 569, 571, 577, 587, 593, 599, 601, 607, 613, 617, 619, 631, 641, 643, 647, 653, 659, 661,
    673, 677, 683, 691, 701, 709, 719, 727, 733, 739, 743, 751, 757, 761, 769, 773, 787, 797, 809, 811, 821, 823, 827, 829,
    839, 853, 857, 859, 863, 877, 881, 883, 887, 907, 911, 919, 929, 937, 941, 947, 953, 967, 971, 977, 983, 991, 997};

std::uint32_t modSmall(const Bn& a, std::uint32_t d)
{
    std::uint64_t r = 0;
    for (std::size_t i = a.w.size(); i-- > 0;)
        r = ((r << 32) | a.w[i]) % d;
    return std::uint32_t(r);
}

/// Whether n is a probable prime: trial division, then `rounds` of Miller and Rabin with random bases.
bool isProbablePrime(const Bn& n, int rounds)
{
    if (n.bits() <= 10) {
        const std::uint32_t v = n.low();
        if (v < 2)
            return false;
        for (std::uint32_t d = 2; d * d <= v; ++d)
            if (v % d == 0)
                return false;
        return true;
    }
    if (!n.isOdd())
        return false;
    for (const std::uint16_t p : kSmallPrimes)
        if (modSmall(n, p) == 0)
            return false;
    const Bn one(1), nm1 = sub(n, one);
    std::size_t s = 0;
    while (!nm1.bit(s))
        ++s;
    const Bn d = shiftRight(nm1, s);
    const Montgomery mont(n);
    const Bn monOne = mont.to(one), monNm1 = mont.to(nm1);
    for (int i = 0; i < rounds; ++i) {
        const Bn a = randomBelow(Bn(2), nm1);
        Bn x = modPow(a, d, n);
        if (x.isOne() || cmp(x, nm1) == 0)
            continue;
        x = mont.to(x);
        bool composite = true;
        for (std::size_t r = 1; r < s && composite; ++r) {
            x = mont.mulm(x, x);
            if (cmp(x, monNm1) == 0)
                composite = false;
            else if (cmp(x, monOne) == 0)
                break;
        }
        if (composite)
            return false;
    }
    return true;
}

/// The rounds of Miller and Rabin for an error below 2^-128, as OpenSSL takes them.
int primeRounds(std::size_t bits) { return bits >= 3747 ? 3 : bits >= 1345 ? 4 : bits >= 476 ? 5 : bits >= 400 ? 6 : bits >= 347 ? 7 : bits >= 308 ? 8 : bits >= 55 ? 27 : 34; }

/// A prime of exactly `bits` bits, as BN_generate_prime_ex makes one: with `add`, p mod add is `rem` (1 by default, 3
/// for a safe prime); `safe`: (p - 1) / 2 is a prime too; the top two bits set when there is no `add`. False when no
/// such prime can be made.
bool generatePrime(std::size_t bits, bool safe, const Bn* addend, const Bn* remainder, Bn& out)
{
    if (bits < 2 || (safe && bits < 3))
        return false;
    if (bits == 2 && !safe) {
        out = Bn(randomBits(1).isZero() ? 2 : 3);
        return !addend || cmp(mod(out, *addend), remainder ? *remainder : Bn(1)) == 0;
    }
    const Bn rem = remainder ? *remainder : Bn(safe ? 3 : 1);
    if (addend && (addend->isZero() || cmp(rem, *addend) >= 0 || addend->bits() > bits))
        return false;
    for (int attempt = 0; attempt < 1000000; ++attempt) {
        Bn p = randomBits(bits);
        p.setBit(bits - 1);
        if (!addend && bits >= 2)
            p.setBit(bits - 2);
        if (addend) {
            p = add(sub(p, mod(p, *addend)), rem);
            if (p.bits() != bits)
                continue;
        } else {
            p.setBit(0);
            if (safe && (p.low() & 3) != 3)
                p = add(p, Bn(2));
            if (p.bits() != bits)
                continue;
        }
        if (!isProbablePrime(p, primeRounds(bits)))
            continue;
        if (safe && !isProbablePrime(shiftRight(p, 1), primeRounds(bits - 1)))
            continue;
        out = std::move(p);
        return true;
    }
    return false;
}
