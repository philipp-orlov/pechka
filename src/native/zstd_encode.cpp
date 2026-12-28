// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "zstd_encode.hpp"

#if defined(__ARM_NEON) && defined(__aarch64__)

#include <arm_neon.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <new>
#include <utility>

namespace pechka {

namespace {

using Byte = std::uint8_t;
using U32 = std::uint32_t;
using U64 = std::uint64_t;

constexpr std::size_t kBlock = 128 * 1024;  // the most data of a block
constexpr U32 kWindow = 1u << 21;           // how far back a match can be
constexpr U32 kChunk = 16 * 1024;           // the data of one round of passes
constexpr std::size_t kPlaces = kChunk / 2 + 64;
constexpr U32 kFront = 16, kBack = 128;     // bytes before and after a place that a pass can read
constexpr std::size_t kCopied = 64 * 1024;  // data up to this size is copied to where there are such bytes around it
constexpr unsigned kTableBits = 16;         // the most of the tables' sizes
constexpr unsigned kPlaceBits = 24;         // an entry of a table: the place, and a tag above it
constexpr U32 kAhead = 48, kBehind = 16;    // what is compared at once of a candidate: the bytes from its place on, and before it

template <typename T> inline T load(const void* p) noexcept
{
    T v;
    std::memcpy(&v, p, sizeof v);
    return v;
}
inline unsigned log2Of(U32 v) noexcept { return 31 - unsigned(std::countl_zero(v)); }
/// `a <= b ? x : y`, with no branch: a compiler makes one of such an expression where it likes.
inline U32 ifNotOver(U32 a, U32 b, U32 x, U32 y) noexcept
{
    asm("cmp %w1, %w2\n\tcsel %w0, %w0, %w3, ls" : "+r"(x) : "r"(a), "r"(b), "r"(y) : "cc");
    return x;
}
/// The array of an object as a pointer of its own: else a compiler makes its address of the object's again and again.
template <typename T> inline T* own(T* p) noexcept
{
    asm("" : "+r"(p));
    return p;
}

// ------------------------------------------------------------- lanes ---

/// For each set of four lanes the order that brings them to the front, and how many there are.
constexpr auto kLanes = [] {
    std::array<std::array<Byte, 16>, 16> t{};
    for (unsigned m = 0; m < 16; ++m)
        for (unsigned lane = 0, n = 0; lane < 4; ++lane)
            if (m >> lane & 1) {
                for (unsigned b = 0; b < 4; ++b)
                    t[m][4 * n + b] = Byte(4 * lane + b);
                ++n;
            }
    return t;
}();
constexpr Byte kCount[16] = {0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4};
constexpr U32 kIota[8] = {0, 1, 2, 3, 4, 5, 6, 7}, kLaneBit[4] = {1, 2, 4, 8};

/// For each set of eight places without two neighbors, those that it has.
constexpr auto kPlacesOf = [] {
    std::array<std::array<std::uint16_t, 4>, 256> t{};
    for (unsigned m = 0; m < 256; ++m)
        for (unsigned b = 0, n = 0; b < 8 && n < 4; ++b)
            if (m >> b & 1)
                t[m][n++] = std::uint16_t(b);
    return t;
}();

/// A bit for each lane that is set.
inline unsigned laneMask(uint32x4_t m) noexcept { return vaddvq_u32(vandq_u32(m, vld1q_u32(kLaneBit))); }
inline uint8x16_t orderOf(unsigned m) noexcept { return vld1q_u8(kLanes[m].data()); }
/// Writes the lanes that the order has.
inline void keep(U32* to, uint32x4_t v, uint8x16_t order) noexcept { vst1q_u32(to, vreinterpretq_u32_u8(vqtbl1q_u8(vreinterpretq_u8_u32(v), order))); }

// ------------------------------------------------------------- codes ---

constexpr std::uint8_t kRunExtra[36] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
constexpr std::uint8_t kLengthExtra[53] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                                           0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
/// How many more bits the codes have, with room to 64.
constexpr auto kExtraBits = [] {
    std::array<std::array<Byte, 64>, 2> t{};
    for (unsigned i = 0; i < 36; ++i)
        t[0][i] = kRunExtra[i];
    for (unsigned i = 0; i < 53; ++i)
        t[1][i] = kLengthExtra[i];
    return t;
}();
/// The orders that make lanes of four of the bytes.
constexpr Byte kWiden[4][16] = {{0, 255, 255, 255, 1, 255, 255, 255, 2, 255, 255, 255, 3, 255, 255, 255},
                                {4, 255, 255, 255, 5, 255, 255, 255, 6, 255, 255, 255, 7, 255, 255, 255},
                                {8, 255, 255, 255, 9, 255, 255, 255, 10, 255, 255, 255, 11, 255, 255, 255},
                                {12, 255, 255, 255, 13, 255, 255, 255, 14, 255, 255, 255, 15, 255, 255, 255}};
/// The codes of the first values; those of the others are the place of the highest bit, and a number.
template <std::size_t Values, std::size_t N>
constexpr std::array<Byte, Values> firstCodes(const std::uint8_t (&extra)[N])
{
    std::array<Byte, Values> t{};
    for (unsigned code = 0, v = 0; v < Values; ++code)
        for (unsigned end = v + (1u << extra[code]); v < end && v < Values; ++v)
            t[v] = Byte(code);
    return t;
}
constexpr auto kRunCode = firstCodes<64>(kRunExtra);
constexpr auto kLengthCode = firstCodes<128>(kLengthExtra);

/// The distributions that a decoder knows, for the runs of literals, the distances and the lengths (-1: less than one part).
constexpr std::int16_t kRunUsual[36] = {4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1};
constexpr std::int16_t kAwayUsual[29] = {1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1};
constexpr std::int16_t kLengthUsual[53] = {1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
                                           1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1};
struct Kind
{
    unsigned symbols, mostLog, usualSymbols, usualLog;
    const std::int16_t* usual;
};
constexpr Kind kKinds[3] = {{36, 9, 36, 6, kRunUsual}, {32, 8, 29, 5, kAwayUsual}, {53, 9, 53, 6, kLengthUsual}};
constexpr unsigned kMostLog = 9, kMostSymbols = 53;

// ------------------------------------------------------------ writing ---

/// Bits from the lowest on. After `flush` there are 7 at most, and 57 more fit.
struct Bits
{
    Byte* out;
    U64 held = 0;
    unsigned count = 0;
    void add(U64 v, unsigned n) noexcept
    {
        held |= v << count;
        count += n;
    }
    /// The lowest `n` bits of `v`.
    void addLow(U64 v, unsigned n) noexcept { add(v & ~(~U64(0) << n), n); }
    void flush() noexcept
    {
        std::memcpy(out, &held, 8);
        out += count >> 3;
        held >>= count & 56;
        count &= 7;
    }
    /// The end of a stream that is read from its end on: a bit that says where it begins.
    Byte* end() noexcept
    {
        add(1, 1);
        flush();
        return out + (count != 0);
    }
};

/// A table of the encoder of finite state entropy (FSE).
struct Table
{
    unsigned log;
    std::uint16_t next[1 << kMostLog];
    struct
    {
        std::int32_t find;
        U32 bits;
    } of[kMostSymbols];

    /// `parts` come to `1 << log`.
    void make(const std::int16_t* parts, unsigned symbols, unsigned wanted) noexcept;
    U32 first(unsigned symbol) const noexcept
    {
        const U32 n = (of[symbol].bits + (1u << 15)) >> 16, x = (n << 16) - of[symbol].bits;
        return next[std::int32_t(x >> n) + of[symbol].find];
    }
    void put(Bits& to, U32& state, unsigned symbol) const noexcept
    {
        const auto e = of[symbol];
        const U32 n = (state + e.bits) >> 16;
        to.addLow(state, n);
        state = next[std::ptrdiff_t(state >> n) + e.find];
    }
};

void Table::make(const std::int16_t* parts, unsigned symbols, unsigned wanted) noexcept
{
    log = wanted;
    const U32 size = 1u << log, step = (size >> 1) + (size >> 3) + 3;
    Byte symbol[1 << kMostLog];
    U32 begin[kMostSymbols], high = size - 1, sum = 0;
    for (unsigned s = 0; s < symbols; ++s) {
        begin[s] = sum;
        sum += unsigned(std::abs(int(parts[s])));
        if (parts[s] == -1)
            symbol[high--] = Byte(s);
    }
    U32 to = 0;
    for (unsigned s = 0; s < symbols; ++s)
        for (int i = 0; i < parts[s]; ++i) {
            symbol[to] = Byte(s);
            do
                to = (to + step) & (size - 1);
            while (to > high);
        }
    for (U32 i = 0; i < size; ++i)
        next[begin[symbol[i]]++] = std::uint16_t(size + i);
    std::int32_t total = 0;
    for (unsigned s = 0; s < symbols; ++s) {
        const int n = std::abs(int(parts[s]));
        if (n > 1) {
            const unsigned most = log - log2Of(U32(n - 1));
            of[s] = {total - n, (most << 16) - (U32(n) << most)};
        } else {
            of[s] = {total - 1, (log << 16) - size};
        }
        total += n;
    }
}

/// The counts' parts of `1 << log`: `total` is their sum, and there are at most as many symbols as parts.
void partsOf(const U32* counts, unsigned symbols, U32 total, unsigned log, std::int16_t* parts) noexcept
{
    int left = 1 << log;
    unsigned big = 0;
    const U32 low = total >> log;
    const U64 scale = (U64(1) << 40) / total << log;
    for (unsigned s = 0; s < symbols; ++s) {
        if (counts[s] == 0) {
            parts[s] = 0;
            continue;
        }
        if (counts[s] <= low) {
            parts[s] = -1;
            --left;
            continue;
        }
        // (A small number is rounded up from where that costs fewer bits, as the log of its parts tells.)
        const U64 x = counts[s] * scale;
        U32 n = U32(x >> 40);
        constexpr U32 kUp[8] = {0, 473195, 504333, 520860, 550000, 700000, 750000, 830000};
        if (n < 8)
            n += (x >> 20 & 0xFFFFF) > kUp[n];
        parts[s] = std::int16_t(n);
        left -= int(n);
        if (parts[s] > parts[big])
            big = s;
    }
    while (left < 0 && parts[big] + left < parts[big] / 2 + 1)
        for (unsigned s = 0; s < symbols && left < 0; ++s)
            if (parts[s] > 1) {
                --parts[s];
                ++left;
            }
    parts[big] = std::int16_t(parts[big] + left);
}

/// Writes a distribution. The size of it in bytes.
std::size_t writeParts(Byte* out, const std::int16_t* parts, unsigned log) noexcept
{
    Byte* const begin = out;
    U64 held = log - 5;
    unsigned count = 4, bits = log + 1;
    int left = (1 << log) + 1, threshold = 1 << log;
    const auto add = [&](U32 v, unsigned n) {
        held |= U64(v) << count;
        for (count += n; count >= 8; count -= 8, held >>= 8)
            *out++ = Byte(held);
    };
    for (unsigned s = 0; left > 1;) {
        const int n = parts[s++], most = 2 * threshold - 1 - left;
        left -= std::abs(n);
        const int v = n + 1 + (n + 1 >= threshold ? most : 0);
        add(U32(v), bits - (v < most));
        for (; left < threshold; threshold >>= 1)
            --bits;
        if (n == 0) {  // how many more of these follow
            const unsigned from = s;
            while (parts[s] == 0)
                ++s;
            unsigned more = s - from;
            for (; more >= 3; more -= 3)
                add(3, 2);
            add(more, 2);
        }
    }
    if (count)
        *out++ = Byte(held);
    return std::size_t(out - begin);
}

/// The lengths of the symbols' codes.
struct Lengths
{
    alignas(16) Byte of[256] = {};
    Byte symbols[264];  ///< those that are there
    unsigned used = 0;
    U32 count[33] = {};  ///< how many codes there are of each length
    unsigned longest = 0;

    /// `limit` at most: `n` symbols with counts of up to `most`, of which two or more are there.
    void make(const U32* counts, U32 most, unsigned n, unsigned limit) noexcept;
};

void Lengths::make(const U32* counts, U32 most, unsigned n, unsigned limit) noexcept
{
    // The symbols by their counts: small ones each for itself, others by their first four bits, then each of these groups.
    const auto group = [](U32 c) { return c < 16 ? c : 8 * (log2Of(c) - 2) + (c >> (log2Of(c) - 3) & 7); };
    U32 sorted[257];
    std::uint16_t groups[8 * 31] = {};
    for (unsigned s = 0; s < n; ++s) {
        symbols[used] = Byte(s);
        used += counts[s] != 0;
    }
    for (unsigned k = 0; k < used; ++k)
        ++groups[group(counts[symbols[k]])];
    const unsigned end = group(most) + 1;
    for (unsigned g = 1, sum = 0; g < end; ++g)
        sum += std::exchange(groups[g], std::uint16_t(sum));
    for (unsigned k = 0; k < used; ++k) {
        const U32 c = counts[symbols[k]];
        sorted[groups[group(c)]++] = c << 8 | symbols[k];
    }
    for (unsigned k = 1; k < used; ++k) {
        const U32 v = sorted[k];
        unsigned to = k;
        for (; to && sorted[to - 1] > v; --to)
            sorted[to] = sorted[to - 1];
        sorted[to] = v;
    }
    if (used < 2)
        __builtin_unreachable();
    // The tree in place: first the counts of its inner nodes, then their parents, then their depths (Moffat and Katajainen).
    U32 a[257];
    for (unsigned i = 0; i < used; ++i)
        a[i] = sorted[i] >> 8;
    a[0] += a[1];
    unsigned root = 0, leaf = 2;
    for (unsigned next = 1; next + 1 < used; ++next) {
        const auto least = [&]() -> U32 {
            if (leaf >= used || (root < next && a[root] < a[leaf])) {
                const U32 count = a[root];
                a[root++] = next;
                return count;
            }
            return a[leaf++];
        };
        const U32 one = least();
        a[next] = one + least();
    }
    a[used - 2] = 0;
    for (unsigned next = used - 2; next-- > 0;)
        a[next] = a[a[next]] + 1;
    // How many codes there are of each length.
    int at = int(used) - 2;
    for (unsigned depth = 0, available = 1; available > 0; ++depth) {
        unsigned inner = 0;
        for (; at >= 0 && a[at] == depth; --at)
            ++inner;
        count[std::min(depth, 32u)] += available - inner;
        available = 2 * inner;
    }
    for (unsigned l = limit + 1; l <= 32; ++l)
        count[limit] += count[l];
    U32 sum = 0;
    for (unsigned l = 1; l <= limit; ++l)
        sum += count[l] << (limit - l);
    while (sum > 1u << limit) {
        unsigned l = limit - 1;
        while (!count[l])
            --l;
        --count[l];
        count[l + 1] += 2;
        --count[limit];
        --sum;
    }
    unsigned k = 0;
    for (unsigned l = limit; l > 0; --l)
        for (unsigned i = count[l]; i > 0; --i)
            of[sorted[k++] & 255] = Byte(l);
    longest = of[sorted[0] & 255];
}

// ----------------------------------------------------------- literals ---

/// Writes `n` literals with the codes (the code from bit 8, its length below): the last one first.
Byte* writeCodes(Byte* out, const Byte* p, std::size_t n, const U32* code) noexcept
{
    Bits to{out};
    const Byte* q = p + n;
    for (; (q - p) & 3; to.add(code[*q] >> 8, code[*q] & 255))
        --q;
    to.flush();
    for (; q != p; q -= 4) {
        const U32 a = code[q[-1]], b = code[q[-2]], c = code[q[-3]], d = code[q[-4]];
        const unsigned na = a & 255, nb = b & 255, nc = c & 255, nd = d & 255;
        to.add((U64(a >> 8) | U64(b >> 8) << na) | (U64(c >> 8) | U64(d >> 8) << nc) << (na + nb), na + nb + nc + nd);
        to.flush();
    }
    return to.end();
}

/// Writes the weights of the symbols before `last` (the weight of that one follows from them). The size of it, or 0: it cannot be said.
std::size_t writeWeights(Byte* out, Byte* weight, unsigned last, const Lengths& length) noexcept
{
    U32 counts[16];
    const unsigned top = length.longest;
    counts[0] = last + 1 - length.used;
    for (unsigned w = 1; w <= top; ++w)
        counts[w] = length.count[top + 1 - w];
    --counts[weight[last]];
    const U32 most = *std::max_element(counts, counts + top + 1);
    std::size_t size = 0;
    if (last > 2 && most != last && most > 1) {
        const unsigned log = last > 64 ? 6 : 5;
        std::int16_t parts[16];
        Table t;
        partsOf(counts, top + 1, last, log, parts);
        t.make(parts, top + 1, log);
        Bits to{out + 1 + writeParts(out + 1, parts, log)};
        // Two states by turns, from the last weight on.
        unsigned k = last - 2;
        U32 one = t.first(weight[k + 1]), two = t.first(weight[k]);
        for (; k >= 2; k -= 2) {
            t.put(to, one, weight[k - 1]);
            t.put(to, two, weight[k - 2]);
            if (k & 2)
                to.flush();
        }
        if (k)
            t.put(to, one, weight[0]);
        to.flush();
        // (The first weight's state is the last one: it is the state of the odd ones when their number is odd.)
        to.addLow(last & 1 ? two : one, log);
        to.addLow(last & 1 ? one : two, log);
        size = std::size_t(to.end() - out);
        out[0] = Byte(size - 1);
        if (size > 128)
            size = 0;
    }
    if ((size == 0 || size > 1 + (last + 1) / 2) && last <= 128) {
        out[0] = Byte(127 + last);
        weight[last] = 0;
        for (unsigned s = 0; s < last; s += 2)
            out[1 + s / 2] = Byte(weight[s] << 4 | weight[s + 1]);
        size = 1 + (last + 1) / 2;
    }
    return size;
}

/// The literals of a block as they are, or one that all are (`type` 1).
Byte* writePlain(Byte* out, const Byte* p, std::size_t n, unsigned type) noexcept
{
    const unsigned size = n < 32 ? 1 : n < 4096 ? 2 : 3;
    const U32 head = U32(type | (size == 1 ? n << 3 : (2 * size - 3) << 2 | n << 4));
    std::memcpy(out, &head, 4);
    std::memcpy(out + size, p, type == 1 ? 1 : n);
    return out + size + (type == 1 ? 1 : n);
}

Byte* writeLiterals(Byte* out, const Byte* p, std::size_t n) noexcept
{
    if (n < 16)
        return writePlain(out, p, n, 0);
    // (A quarter of a block's literals fits 16 bits.)
    std::uint16_t h[4][256];
    std::memset(h, 0, sizeof h);
    std::size_t i = 0;
    for (; i + 8 <= n; i += 8) {
        const U64 v = load<U64>(p + i);
        for (unsigned k = 0; k < 8; ++k)
            ++h[k & 3][v >> 8 * k & 255];
    }
    for (; i < n; ++i)
        ++h[i & 3][p[i]];
    alignas(16) U32 counts[256];
    uint32x4_t top = vdupq_n_u32(0);
    unsigned last = 0;
    for (unsigned s = 0; s < 256; s += 8) {
        const uint16x8_t a = vld1q_u16(h[0] + s), b = vld1q_u16(h[1] + s), c = vld1q_u16(h[2] + s), d = vld1q_u16(h[3] + s);
        const uint32x4_t low = vaddq_u32(vaddl_u16(vget_low_u16(a), vget_low_u16(b)), vaddl_u16(vget_low_u16(c), vget_low_u16(d)));
        const uint32x4_t high = vaddq_u32(vaddl_high_u16(a, b), vaddl_high_u16(c, d));
        vst1q_u32(counts + s, low);
        vst1q_u32(counts + s + 4, high);
        top = vmaxq_u32(top, vmaxq_u32(low, high));
        last = ifNotOver(1, vmaxvq_u32(vorrq_u32(low, high)), s + 7, last);
    }
    const U32 most = vmaxvq_u32(top);
    if (most == n)
        return writePlain(out, p, n, 1);
    if (most <= (n >> 7) + 4)
        return writePlain(out, p, n, 0);
    while (!counts[last])
        --last;
    Lengths length;
    length.make(counts, most, last + 1, std::clamp(log2Of(U32(n - 1)) - 1, 8u, 11u));
    const unsigned longest = length.longest;
    alignas(16) Byte weight[272];
    U32 next[16], code[256];
    const uint8x16_t over = vdupq_n_u8(Byte(longest + 1));
    for (unsigned s = 0; s <= last; s += 16) {
        const uint8x16_t l = vld1q_u8(length.of + s);
        vst1q_u8(weight + s, vandq_u8(vsubq_u8(over, l), vtstq_u8(l, l)));
    }
    // The codes: from 0 on for the longest.
    U32 from = 0;
    for (unsigned l = longest; l > 0; --l) {
        next[l] = from;
        from = (from + length.count[l]) >> 1;
    }
    U64 bits = 0;
    for (unsigned k = 0; k < length.used; ++k) {
        const unsigned s = length.symbols[k], l = length.of[s];
        code[s] = next[l]++ << 8 | l;
        bits += U64(counts[s]) * l;
    }
    const bool one = n < 256;  // stream, not four
    const unsigned head = n < 1024 ? 3 : n < 16384 ? 4 : 5;
    const std::size_t tree = writeWeights(out + head, weight, last, length);
    if (!tree || tree + bits / 8 + (n >> 6) + 2 >= n)
        return writePlain(out, p, n, 0);
    Byte* to = out + head + tree;
    if (one) {
        to = writeCodes(to, p, n, code);
    } else {
        Byte* const sizes = to;
        to += 6;
        const std::size_t part = (n + 3) / 4;
        for (unsigned k = 0; k < 4; ++k) {
            Byte* const begin = to;
            to = writeCodes(to, p + k * part, k == 3 ? n - 3 * part : part, code);
            const std::uint16_t size = std::uint16_t(to - begin);
            if (k < 3)
                std::memcpy(sizes + 2 * k, &size, 2);
        }
    }
    const std::size_t made = std::size_t(to - out) - head;
    const U64 v = U64(2 | (one ? 0 : head - 2) << 2 | n << 4) | U64(made) << (4 + (head == 3 ? 10 : head == 4 ? 14 : 18));
    std::memcpy(out, &v, head);
    return to;
}

// ------------------------------------------------------------ encoder ---

/// What a level does.
struct Effort
{
    bool sparse;    ///< fewer anchors
    unsigned many;  ///< the bytes that the first table goes by
    unsigned few;   ///< and those of the second one; 0: there is none, but after a block that packed poorly
};
constexpr unsigned kFew = 4;
constexpr Effort effortOf(int level) noexcept { return level < 3 ? Effort{true, 6, 0} : level == 3 ? Effort{false, 6, 0} : Effort{false, 8, kFew}; }

class Encoder
{
public:
    Encoder() noexcept
    {
        for (unsigned k = 0; k < 3; ++k)
            usual_[k].make(kKinds[k].usual, kKinds[k].usualSymbols, kKinds[k].usualLog);
    }
    /// Whether there was memory for the tables.
    bool good() const noexcept { return tables_ != nullptr; }
    void part(std::string_view data, std::string_view window, bool follows, bool last, int level, std::string& out);

private:
    template <int Width> std::size_t anchors(U32 begin, U32 end) noexcept;
    template <bool Second> void look(std::size_t n) noexcept;
    template <bool Second> std::size_t candidates(std::size_t n) noexcept;
    void compare(std::size_t n, U32 end) noexcept;
    std::size_t further(std::size_t n, U32 done) noexcept;
    void choose(std::size_t n) noexcept;
    void find(U32 begin, U32 end) noexcept;
    Byte* writeSequences(Byte* out) noexcept;
    const Table* tableFor(unsigned kind, const U32* counts, unsigned& mode, Byte*& out) noexcept;
    void block(U32 begin, U32 end, bool last, std::string& out);

    // The tables: the last place with a hash. The places go on from one part to the next, so that what is there of another one is too
    // far away; from time to time the tables are cleared.
    struct Free
    {
        void operator()(U32* p) const noexcept { std::free(p); }
    };
    std::unique_ptr<U32[], Free> tables_{static_cast<U32*>(std::calloc(std::size_t(2) << kTableBits, sizeof(U32)))};  // (its pages are made at their first use)
    U32 next_ = 0;  ///< the first place for the next part
    Table usual_[3];
    // The part.
    const Byte* data_ = nullptr;  ///< with a place added: its byte
    U32 begin_ = 0;               ///< the first place that a match can be compared from
    U32 beginSecond_ = 0;         ///< the same for the second table
    U32 stop_ = 0;                ///< the places before it can be looked at
    U32 bound_ = 0;               ///< no match goes further
    Effort effort_{};
    unsigned bits_ = 0;           ///< the tables' size
    bool poor_ = false;           ///< the last block packed poorly
    // A round.
    U32 anchor_[kPlaces], foundFirst_[kPlaces], foundSecond_[kPlaces], far_[kPlaces], limit_[kPlaces], before_[kPlaces], chosen_[kPlaces];
    /// What the tables found: places, and how far before each the same is. Then where the matches begin and end.
    struct
    {
        U32 at[kPlaces], away[kPlaces], from[kPlaces], to[kPlaces];
    } set_;
    // The block: its sequences and literals.
    U32 done_ = 0;  ///< what the sequences reach
    std::size_t count_ = 0;
    Byte* literalEnd_ = nullptr;
    U32 run_[kBlock / 4 + 64], length_[kBlock / 4 + 64], distance_[kBlock / 4 + 64];
    U32 lastDistance_ = 0;  ///< of the sequence before; 0: not known
    Byte code_[3][kBlock / 4 + 64];
    U64 extra_[kBlock / 4 + 64];       ///< the bits that follow the codes
    Byte extraBits_[kBlock / 4 + 64];  ///< how many
    Table own_[3];
    Byte literal_[kBlock + 64];
    Byte made_[4 * kBlock];
    Byte copy_[kFront + kCopied + kBack];
};

/// The anchors: the places where the difference of a byte and the next one is less than at the `Width` places before and not more
/// than at those after. The same text has the same anchors, wherever it is, and no two of them are neighbors.
template <int Width> std::size_t Encoder::anchors(U32 begin, U32 end) noexcept
{
    static constexpr Byte kBits[16] = {1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128};
    const uint8x16_t bits = vld1q_u8(kBits);
    const uint32x4_t eight = vdupq_n_u32(8);
    const auto value = [&](U32 at) {
        return vreinterpretq_s8_u8(vsubq_u8(vld1q_u8(data_ + at), vld1q_u8(data_ + at + 1)));
    };
    // The least of a value and the ones after it, `Width` in all.
    const auto least = [](int8x16_t v, int8x16_t next) { return Width == 1 ? v : vminq_s8(v, vextq_s8(v, next, 1)); };
    U32* to = anchor_;
    int8x16_t now = value(begin), before = least(value(begin - 16), now);
    for (U32 at = begin; at < end;) {
        const uint32x4_t base = vdupq_n_u32(at);
        uint8x16_t some[4];
        for (unsigned k = 0; k < 4; ++k, at += 16) {
            const int8x16_t next = value(at + 16), here = least(now, next);
            some[k] = vandq_u8(vandq_u8(vcltq_s8(now, vextq_s8(before, here, 16 - Width)), vcleq_s8(now, vextq_s8(here, least(next, next), 1))), bits);
            now = next;
            before = here;
        }
        const uint8x16_t sum = vpaddq_u8(vpaddq_u8(some[0], some[1]), vpaddq_u8(some[2], some[3]));
        const uint8x8_t masks = vget_low_u8(vpaddq_u8(sum, sum));
        const U64 mask = vget_lane_u64(vreinterpret_u64_u8(masks), 0), ends = vget_lane_u64(vreinterpret_u64_u8(vcnt_u8(masks)), 0) * 0x0101010101010101u;
        uint32x4_t from = base;
        for (unsigned k = 0; k < 8; ++k, from = vaddq_u32(from, eight)) {
            const uint16x4_t places = vld1_u16(kPlacesOf[mask >> 8 * k & 255].data());
            vst1q_u32(to + (ends << 8 >> 8 * k & 255), vaddw_u16(from, places));
        }
        to += ends >> 56;
    }
    while (to != anchor_ && to[-1] >= end)
        --to;
    return std::size_t(to - anchor_);
}

/// Puts the anchors in the tables: `foundFirst_` and `foundSecond_` say how far before each the one was that was there, if they have
/// the same tag.
template <bool Second> void Encoder::look(std::size_t n) noexcept
{
    const unsigned right = 64 - bits_ - (32 - kPlaceBits);
    const U64 many = 0x9E3779B185EBCA87u << (64 - 8 * effort_.many), few = 0xCF1BBCDCB7A56463u << (64 - 8 * kFew);
    U32 *const table = tables_.get(), *const table2 = table + (std::size_t(1) << kTableBits), *const found = own(foundFirst_), *const found2 = own(foundSecond_);
    const U32* const anchor = own(anchor_);
    const Byte* const data = data_;
    for (std::size_t i = 0; i < n; ++i) {
        const U32 at = anchor[i];
        const U64 x = load<U64>(data + at);
        const U32 h = U32(x * many >> right), entry = h << kPlaceBits | at;
        found[i] = entry - std::exchange(table[h >> (32 - kPlaceBits)], entry);
        if constexpr (Second) {
            const U32 h2 = U32(x * few >> right), entry2 = h2 << kPlaceBits | at;
            found2[i] = entry2 - std::exchange(table2[h2 >> (32 - kPlaceBits)], entry2);
        }
    }
}

/// The places where the tables found something: of those one after another with the same distance the first one, as the others are
/// in its match.
template <bool Second> std::size_t Encoder::candidates(std::size_t n) noexcept
{
    for (unsigned k = 0; k < 4; ++k)
        foundFirst_[n + k] = foundSecond_[n + k] = ~0u;
    const uint32x4_t window = vdupq_n_u32(kWindow), begin = vdupq_n_u32(begin_), beginSecond = vdupq_n_u32(beginSecond_);
    uint32x4_t before = vdupq_n_u32(~0u);
    std::size_t c = 0;
    for (std::size_t i = 0; i < n; i += 4) {
        const uint32x4_t a = vld1q_u32(anchor_ + i), most = vminq_u32(window, vsubq_u32(a, begin));
        uint32x4_t d = vld1q_u32(foundFirst_ + i);
        uint32x4_t in = vcleq_u32(d, most);
        if constexpr (Second) {
            const uint32x4_t d2 = vld1q_u32(foundSecond_ + i), in2 = vcleq_u32(d2, vminq_u32(window, vsubq_u32(a, beginSecond)));
            d = vbslq_u32(in, d, d2);
            in = vorrq_u32(in, in2);
        }
        d = vornq_u32(d, in);
        const unsigned m = laneMask(vbicq_u32(in, vceqq_u32(d, vextq_u32(before, d, 3))));
        before = d;
        const uint8x16_t order = orderOf(m);
        keep(set_.at + c, a, order);
        keep(set_.away + c, d, order);
        c += kCount[m];
    }
    return c;
}

/// Where the matches begin and end.
void Encoder::compare(std::size_t n, U32 end) noexcept
{
    static constexpr Byte kBefore[16] = {15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0}, kAfter[16] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15};
    const uint8x16_t b0 = vld1q_u8(kBefore), a0 = vld1q_u8(kAfter), a1 = vaddq_u8(a0, vdupq_n_u8(16)), a2 = vaddq_u8(a0, vdupq_n_u8(32));
    const uint32x4_t low = vdupq_n_u32(255), all = vdupq_n_u32(kAhead), behind = vdupq_n_u32(kBehind), begin = vdupq_n_u32(begin_), stop = vdupq_n_u32(end), four = vdupq_n_u32(4);
    for (unsigned k = 0; k < 3; ++k) {
        set_.at[n + k] = set_.at[n - 1];
        set_.away[n + k] = set_.away[n - 1];
    }
    // A byte of a lane has the first place that differs of 16, or 255: the lowest one of those before, the others of those after.
    const auto differs = [&](std::size_t i) {
        const Byte *const p = data_ + set_.at[i], *const q = p - set_.away[i];
        const auto at = [&](std::ptrdiff_t k, uint8x16_t places) { return vorrq_u8(vceqq_u8(vld1q_u8(p + k), vld1q_u8(q + k)), places); };
        return vpminq_u8(vpminq_u8(at(-16, b0), at(0, a0)), vpminq_u8(at(16, a1), at(32, a2)));
    };
    std::size_t f = 0;
    uint32x4_t index = vld1q_u32(kIota);
    for (std::size_t i = 0; i < n; i += 4, index = vaddq_u32(index, four)) {
        const uint8x16_t bytes = vpminq_u8(vpminq_u8(differs(i), differs(i + 1)), vpminq_u8(differs(i + 2), differs(i + 3)));
        const uint32x4_t v = vreinterpretq_u32_u8(bytes);
        const uint8x16_t after = vminq_u8(vminq_u8(vreinterpretq_u8_u32(vshrq_n_u32(v, 8)), vreinterpretq_u8_u32(vshrq_n_u32(v, 16))), vreinterpretq_u8_u32(vshrq_n_u32(v, 24)));
        const uint32x4_t length = vminq_u32(vandq_u32(vreinterpretq_u32_u8(after), low), all), at = vld1q_u32(set_.at + i);
        // (Before the first place there may be bytes that are not of the data.)
        const uint32x4_t most = vminq_u32(behind, vsubq_u32(vsubq_u32(at, vld1q_u32(set_.away + i)), begin));
        vst1q_u32(set_.from + i, vsubq_u32(at, vminq_u32(vandq_u32(v, low), most)));
        vst1q_u32(set_.to + i, vminq_u32(vaddq_u32(at, length), stop));
        const unsigned m = laneMask(vceqq_u32(length, all));
        keep(far_ + f, index, orderOf(m));
        f += kCount[m];
    }
    // The long ones.
    U32 reach = 0;
    for (std::size_t k = 0; k < f && far_[k] < n; ++k) {
        const U32 i = far_[k], d = set_.away[i];
        U32 t = set_.to[i];
        if (t < reach)
            continue;  // (in the match of another one, which has it all but for some bytes at its end)
        for (; t < end; t += 16) {
            const uint8x16_t same = vceqq_u8(vld1q_u8(data_ + t), vld1q_u8(data_ + t - d));
            if (const U64 x = ~vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(same), 4)), 0)) {
                t += unsigned(std::countr_zero(x)) / 4;
                break;
            }
        }
        set_.to[i] = reach = std::min(t, end);
    }
}

/// Those that end after all the ones before them.
std::size_t Encoder::further(std::size_t n, U32 done) noexcept
{
    const uint32x4_t zero = vdupq_n_u32(0);
    uint32x4_t most = vdupq_n_u32(done);
    for (unsigned k = 0; k < 4; ++k)
        set_.to[n + k] = 0;
    std::size_t c = 0;
    for (std::size_t i = 0; i < n; i += 4) {
        const uint32x4_t to = vld1q_u32(set_.to + i), from = vld1q_u32(set_.from + i), away = vld1q_u32(set_.away + i);
        uint32x4_t before = vextq_u32(zero, to, 3);
        before = vmaxq_u32(before, vextq_u32(zero, before, 3));
        before = vmaxq_u32(vmaxq_u32(before, vextq_u32(zero, before, 2)), most);
        most = vdupq_laneq_u32(vmaxq_u32(before, to), 3);
        const unsigned m = laneMask(vcgtq_u32(to, before));
        const uint8x16_t order = orderOf(m);
        keep(set_.to + c, to, order);
        keep(set_.from + c, from, order);
        keep(set_.away + c, away, order);
        c += kCount[m];
    }
    return c;
}

/// Makes sequences of the matches that are worth it, one after another.
void Encoder::choose(std::size_t n) noexcept
{
    // A match has to have four bytes that the next one does not have, and to cost less than its bytes would as literals: up to which
    // place it can begin.
    set_.from[n] = ~0u;
    const uint32x4_t four = vdupq_n_u32(4);
    const int32x4_t worth = vdupq_n_s32(36);
    for (std::size_t i = 0; i < n; i += 4) {
        const uint32x4_t from = vld1q_u32(set_.from + i), to = vld1q_u32(set_.to + i), next = vld1q_u32(set_.from + i + 1);
        const int32x4_t cost = vshrq_n_s32(vsubq_s32(worth, vreinterpretq_s32_u32(vclzq_u32(vld1q_u32(set_.away + i)))), 2);
        const uint32x4_t least = vmaxq_u32(four, vreinterpretq_u32_s32(vmaxq_s32(cost, vdupq_n_s32(0))));
        const uint32x4_t limit = vminq_u32(vsubq_u32(vminq_u32(to, next), four), vsubq_u32(to, least));
        vst1q_u32(limit_ + i, vandq_u32(limit, vcgeq_u32(limit, from)));
    }
    const U32 *const limits = own(limit_), *const froms = own(set_.from), *const tos = own(set_.to), *const aways = own(set_.away);
    U32 *const chosen = own(chosen_), *const befores = own(before_);
    U32 at = done_;
    std::size_t c = 0;
    for (std::size_t i = 0; i < n; ++i) {
        chosen[c] = U32(i);
        befores[c] = at;
        c += at <= limits[i];
        at = ifNotOver(at, limits[i], tos[i], at);
    }
    done_ = at;
    Byte* literal = literalEnd_;
    const Byte* const data = data_;
    U32 *const runs = own(run_ + count_), *const lengths = own(length_ + count_), *const distances = own(distance_ + count_);
    for (std::size_t k = 0; k < c; ++k) {
        const U32 i = chosen[k], before = befores[k], from = froms[i], begin = ifNotOver(from, before, before, from), run = begin - before;
        vst1q_u8(literal, vld1q_u8(data + before));
        if (run > 16) [[unlikely]]
            std::memcpy(literal + 16, data + before + 16, run - 16);
        literal += run;
        runs[k] = run;
        lengths[k] = tos[i] - begin;
        distances[k] = aways[i];
    }
    literalEnd_ = literal;
    count_ += c;
}

/// The sequences and literals of the data from `begin` to `end`.
void Encoder::find(U32 begin, U32 end) noexcept
{
    count_ = 0;
    literalEnd_ = literal_;
    done_ = begin;
    const U32 stop = std::min(end, stop_), bound = std::min(end, bound_);
    for (U32 at = std::max(begin, begin_); at < stop; at += kChunk) {
        const U32 to = std::min(at + kChunk, stop);
        const std::size_t places = effort_.sparse ? anchors<2>(at, to) : anchors<1>(at, to);
        const bool second = effort_.few || (poor_ && !effort_.sparse);
        second ? look<true>(places) : look<false>(places);
        if (const std::size_t n = second ? candidates<true>(places) : candidates<false>(places)) {
            compare(n, bound);
            choose(further(n, done_));
        }
    }
    std::memcpy(literalEnd_, data_ + done_, end - done_);
    literalEnd_ += end - done_;
}

/// The table for the codes of a kind, and what the block says of it: that it is the usual one (0), of one symbol (1) or its own (2).
const Table* Encoder::tableFor(unsigned kind, const U32* counts, unsigned& mode, Byte*& out) noexcept
{
    const Kind& k = kKinds[kind];
    const U32 total = U32(count_);
    unsigned last = k.symbols - 1;
    while (!counts[last])
        --last;
    if (counts[last] == total && total > 2) {
        mode = 1;
        *out++ = Byte(last);
        own_[kind].log = 0;
        own_[kind].next[0] = 0;
        own_[kind].of[last] = {0, 0};
        return &own_[kind];
    }
    // In 256ths of a bit. (The logarithm between two powers of two as a line.)
    const auto cost = [&](const std::int16_t* parts, unsigned symbols, unsigned log) {
        U64 bits = 0;
        for (unsigned s = 0; s <= last; ++s) {
            if (!counts[s])
                continue;
            if (s >= symbols)
                return ~U64(0);
            const U32 n = U32(std::abs(int(parts[s]))), top = log2Of(n);
            bits += U64(counts[s]) * (((log - top + 1) << 8) - (n << 8 >> top));
        }
        return bits;
    };
    const U64 usual = cost(k.usual, k.usualSymbols, k.usualLog);
    mode = 0;
    if (total < 16 && usual != ~U64(0))
        return &usual_[kind];
    const unsigned log = std::clamp(std::max(log2Of(total) - 2, std::min(log2Of(total) + 1, log2Of(last | 1) + 2)), 5u, k.mostLog);
    std::int16_t parts[kMostSymbols];
    partsOf(counts, last + 1, total, log, parts);
    const std::size_t size = writeParts(out, parts, log);
    if (usual <= cost(parts, last + 1, log) + 256 * 8 * size)
        return &usual_[kind];
    mode = 2;
    out += size;
    own_[kind].make(parts, last + 1, log);
    return &own_[kind];
}

Byte* Encoder::writeSequences(Byte* out) noexcept
{
    const std::size_t n = count_;
    if (n < 128) {
        *out++ = Byte(n);
    } else if (n < 0x7F00) {
        *out++ = Byte((n >> 8) + 128);
        *out++ = Byte(n);
    } else {
        *out++ = 255;
        const std::uint16_t more = std::uint16_t(n - 0x7F00);
        std::memcpy(out, &more, 2);
        out += 2;
    }
    if (!n)
        return out;
    // The codes, 16 at a time. A distance that is the one before again has the number 1 (after a literal), all others are written.
    const U32 last = distance_[n - 1];
    for (unsigned k = 0; k < 16; ++k) {
        run_[n + k] = 0;
        length_[n + k] = 3;
        distance_[n + k] = 1;
    }
    const uint8x16x4_t runCodes = vld1q_u8_x4(kRunCode.data()), lengthCodes = vld1q_u8_x4(kLengthCode.data()), moreCodes = vld1q_u8_x4(kLengthCode.data() + 64);
    const uint8x16x4_t runExtra = vld1q_u8_x4(kExtraBits[0].data()), lengthExtra = vld1q_u8_x4(kExtraBits[1].data());
    const uint32x4_t one = vdupq_n_u32(1), ones = vdupq_n_u32(~0u), three = vdupq_n_u32(3);
    const uint8x16_t k64 = vdupq_n_u8(64), k128 = vdupq_n_u8(128);
    const auto bytes = [](const uint32x4_t* v) {
        return vcombine_u8(vqmovn_u16(vcombine_u16(vqmovn_u32(v[0]), vqmovn_u32(v[1]))), vqmovn_u16(vcombine_u16(vqmovn_u32(v[2]), vqmovn_u32(v[3]))));
    };
    uint32x4_t before = vdupq_n_u32(lastDistance_);
    for (std::size_t i = 0; i < n; i += 16) {
        uint32x4_t run[4], length[4], runTop[4], lengthTop[4], top[4], number[4];
        for (unsigned k = 0; k < 4; ++k) {
            run[k] = vld1q_u32(run_ + i + 4 * k);
            length[k] = vsubq_u32(vld1q_u32(length_ + i + 4 * k), three);
            const uint32x4_t d = vld1q_u32(distance_ + i + 4 * k);
            const uint32x4_t again = vandq_u32(vceqq_u32(d, vextq_u32(before, d, 3)), vtstq_u32(run[k], run[k])), number1 = vbslq_u32(again, one, vaddq_u32(d, three));
            number[k] = number1;
            before = d;
            runTop[k] = vsubq_u32(vdupq_n_u32(31 + 19), vclzq_u32(run[k]));
            lengthTop[k] = vsubq_u32(vdupq_n_u32(31 + 36), vclzq_u32(length[k]));
            top[k] = vsubq_u32(vdupq_n_u32(31), vclzq_u32(number1));
        }
        const uint8x16_t r = bytes(run), l = bytes(length);
        const uint8x16_t runCode = vbslq_u8(vcgeq_u8(r, k64), bytes(runTop), vqtbl4q_u8(runCodes, r));
        const uint8x16_t lengthCode = vbslq_u8(vcgeq_u8(l, k128), bytes(lengthTop), vqtbx4q_u8(vqtbl4q_u8(lengthCodes, l), moreCodes, vsubq_u8(l, k64)));
        const uint8x16_t distanceCode = bytes(top), runBits = vqtbl4q_u8(runExtra, runCode), lengthBits = vqtbl4q_u8(lengthExtra, lengthCode), firstBits = vaddq_u8(runBits, lengthBits);
        vst1q_u8(code_[0] + i, runCode);
        vst1q_u8(code_[1] + i, distanceCode);
        vst1q_u8(code_[2] + i, lengthCode);
        vst1q_u8(extraBits_ + i, vaddq_u8(firstBits, distanceCode));
        // What the codes leave of each value, one after another.
        for (unsigned k = 0; k < 4; ++k) {
            const uint8x16_t widen = vld1q_u8(kWiden[k]);
            const int32x4_t a = vreinterpretq_s32_u8(vqtbl1q_u8(runBits, widen)), b = vreinterpretq_s32_u8(vqtbl1q_u8(lengthBits, widen)), c = vaddq_s32(a, b);
            const uint32x4_t two = vorrq_u32(vbicq_u32(run[k], vshlq_u32(ones, a)), vshlq_u32(vbicq_u32(length[k], vshlq_u32(ones, b)), a));
            const uint32x4_t third = veorq_u32(number[k], vshlq_u32(one, vreinterpretq_s32_u32(top[k])));
            vst1q_u64(extra_ + i + 4 * k, vorrq_u64(vmovl_u32(vget_low_u32(two)), vshlq_u64(vmovl_u32(vget_low_u32(third)), vmovl_s32(vget_low_s32(c)))));
            vst1q_u64(extra_ + i + 4 * k + 2, vorrq_u64(vmovl_high_u32(two), vshlq_u64(vmovl_high_u32(third), vmovl_high_s32(c))));
        }
    }
    lastDistance_ = last;
    U32 counts[2][3][64];
    std::memset(counts, 0, sizeof counts);
    for (std::size_t i = 0; i < n; ++i)
        for (unsigned k = 0; k < 3; ++k)
            ++counts[i & 1][k][code_[k][i]];
    Byte* const modes = out++;
    const Table* t[3];
    unsigned mode[3];
    for (unsigned k = 0; k < 3; ++k) {
        for (unsigned s = 0; s < 64; ++s)
            counts[0][k][s] += counts[1][k][s];
        t[k] = tableFor(k, counts[0][k], mode[k], out);
    }
    *modes = Byte(mode[0] << 6 | mode[1] << 4 | mode[2] << 2);
    // From the last sequence to the first.
    Bits to{out};
    const Byte *const runCode = own(code_[0]), *const distanceCode = own(code_[1]), *const lengthCode = own(code_[2]), *const extraBits = own(extraBits_);
    const U64* const extra = own(extra_);
    const Table &runs = *own(t[0]), &distances = *own(t[1]), &lengths = *own(t[2]);
    std::size_t i = n - 1;
    U32 run = runs.first(runCode[i]), distance = distances.first(distanceCode[i]), length = lengths.first(lengthCode[i]);
    for (;;) {
        to.add(extra[i], extraBits[i]);
        to.flush();
        if (i-- == 0)
            break;
        distances.put(to, distance, distanceCode[i]);
        lengths.put(to, length, lengthCode[i]);
        runs.put(to, run, runCode[i]);
        to.flush();
    }
    to.addLow(length, lengths.log);
    to.addLow(distance, distances.log);
    to.addLow(run, runs.log);
    to.flush();
    return to.end();
}

void Encoder::block(U32 begin, U32 end, bool last, std::string& out)
{
    const U32 size = end - begin, before = lastDistance_;
    find(begin, end);
    const std::size_t made = std::size_t(writeSequences(writeLiterals(made_, literal_, std::size_t(literalEnd_ - literal_))) - made_);
    const bool plain = made >= size;
    poor_ = made > size / 8 * 3;
    const U32 head = U32(last) | (plain ? 0u : 2u) << 1 | (plain ? size : U32(made)) << 3;
    out.append(reinterpret_cast<const char*>(&head), 3);
    if (plain) {
        lastDistance_ = before;
        out.append(reinterpret_cast<const char*>(data_ + begin), size);
    } else {
        out.append(reinterpret_cast<const char*>(made_), made);
    }
}

void Encoder::part(std::string_view data, std::string_view window, bool follows, bool last, int level, std::string& out)
{
    effort_ = effortOf(level);
    // (Small data has few places: the less of a table it uses, the less of it has to come to the processor.)
    bits_ = std::min(kTableBits, log2Of(U32(data.size())) + 1);
    poor_ = false;
    if (next_ + kFront + window.size() + data.size() > std::size_t(1) << kPlaceBits) {
        std::memset(tables_.get(), 0, (std::size_t(2) << kTableBits) * sizeof(U32));
        next_ = 0;
        follows = false;
    }
    if (follows)
        next_ -= kFront + U32(window.size());
    const U32 before = U32(window.size()), size = U32(data.size()), begin = next_ + kFront + before, end = begin + size;
    const Byte* bytes = reinterpret_cast<const Byte*>(data.data());
    const bool copied = last && window.empty() && size <= kCopied;
    if (copied) {
        std::memset(copy_, 0, kFront);
        std::memcpy(copy_ + kFront, bytes, size);
        std::memset(copy_ + kFront + size, 0, kBack);
        bytes = copy_ + kFront;
    }
    data_ = reinterpret_cast<const Byte*>(reinterpret_cast<std::uintptr_t>(bytes) - begin);
    next_ = end;
    lastDistance_ = 0;
    begin_ = begin - before + (copied ? 0 : kFront);
    stop_ = copied ? end - std::min(size, 7u) : last ? end - kBack : end;
    bound_ = copied || !last ? end : end - 16;
    beginSecond_ = effort_.few ? begin_ : begin;
    for (U32 at = follows ? begin : begin_; at < begin; at += kChunk) {
        const std::size_t places = effort_.sparse ? anchors<2>(at, std::min(at + kChunk, begin)) : anchors<1>(at, std::min(at + kChunk, begin));
        effort_.few ? look<true>(places) : look<false>(places);
    }
    for (U32 at = begin; at < end; at += kBlock)
        block(at, std::min<U32>(end, at + kBlock), last && end - at <= kBlock, out);
}

}  // namespace

void zstdHead(std::size_t size, std::string& out)
{
    // The size, in as few bytes as can be; the window is the content, or 2 MB.
    const unsigned bytes = size < 256 ? 1 : size < 65536 + 256 ? 2 : size >> 32 ? 8 : 4;
    const bool whole = size <= kWindow;
    const U64 v = bytes == 2 ? size - 256 : size;
    Byte head[14] = {0x28, 0xB5, 0x2F, 0xFD, Byte(log2Of(bytes) << 6 | unsigned(whole) << 5), Byte((log2Of(kWindow) - 10) << 3)};
    std::memcpy(head + (whole ? 5 : 6), &v, 8);
    out.append(reinterpret_cast<const char*>(head), (whole ? 5 : 6) + bytes);
}

bool zstdPart(std::string_view data, std::string_view window, bool follows, bool last, int level, std::string& out)
{
    thread_local std::unique_ptr<Encoder> kept;
    if (!kept)
        kept.reset(new (std::nothrow) Encoder);
    if (!kept || !kept->good())
        return false;
    kept->part(data, window, follows, last, level, out);
    return true;
}

}  // namespace pechka

#else

namespace pechka {

void zstdHead(std::size_t, std::string&) {}
bool zstdPart(std::string_view, std::string_view, bool, bool, int, std::string&) { return false; }

}  // namespace pechka

#endif
