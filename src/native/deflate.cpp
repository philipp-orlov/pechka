// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "deflate.hpp"

#if defined(__ARM_NEON) && defined(__aarch64__)

#include <arm_neon.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cstring>
#include <memory>
#include <new>
#include <utility>

namespace pechka {

namespace {

constexpr unsigned kWindow = 32768, kLeastMatch = 4, kMaxMatch = 258;
constexpr unsigned kRowBits = 13, kLongRowBits = 15;  // the tables' sizes, and those for the levels that look longest
constexpr std::size_t kAtOnce = 512;       // the places that are hashed at once
constexpr std::size_t kRound = 65536;       // the places of a search: the data, and what a match can reach before it
constexpr std::size_t kGroup = 16384;       // the most data of one group, whose sequences are in the same block
constexpr std::size_t kParts = 4;           // the parts of a group, which are searched in turn
constexpr std::size_t kMostParts = kRound / kGroup * kParts;
constexpr std::size_t kMostGroups = 8;      // whose sequences are kept to make blocks of them
constexpr std::size_t kBatch = kMostGroups * kGroup;
constexpr std::size_t kLooks = 4;         // a search looks at as many places
constexpr std::size_t kTail = 7;          // no search begins in the last bytes of a part
constexpr std::size_t kBefore = 16;       // bytes before the data that can be read
constexpr std::uint32_t kLong = 32;       // a match that is compared by its length alone
constexpr unsigned kLitLenSymbols = 286, kDistSymbols = 30, kEnd = 256;

inline std::uint64_t load64(const std::uint8_t* p) noexcept
{
    std::uint64_t v;
    std::memcpy(&v, p, 8);
    return v;
}

/// How many bytes at `a` and `b` are the same, up to `most`.
inline std::size_t matchLength(const std::uint8_t* a, const std::uint8_t* b, std::size_t most) noexcept
{
    std::size_t n = 0;
    for (; n < most; n += 16)
        if (const std::uint64_t d = ~vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(vceqq_u8(vld1q_u8(a + n), vld1q_u8(b + n))), 4)), 0))
            return std::min(most, n + unsigned(std::countr_zero(d)) / 4);
    return most;
}

// ------------------------------------------------------------------ codes ---

constexpr std::array<std::uint16_t, 29> kLengthBase = {3,  4,  5,  6,  7,  8,  9,  10, 11,  13,  15,  17,  19,  23, 27,
                                                       31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258};
constexpr std::array<std::uint8_t, 29> kLengthExtra = {0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0};
constexpr auto kLengthSlot = [] {
    std::array<std::uint8_t, kMaxMatch + 1> t{};
    for (unsigned s = 0; s < 29; ++s)
        for (unsigned l = kLengthBase[s]; l <= kMaxMatch && (s == 28 || l < kLengthBase[s + 1]); ++l)
            t[l] = std::uint8_t(s);
    return t;
}();

/// The slot of a distance less one: two for each power of two.
inline unsigned distSlot(unsigned away) noexcept
{
    if (away < 4)
        return away;
    const unsigned top = 31 - unsigned(std::countl_zero(away));
    return 2 * top + ((away >> (top - 1)) & 1);
}
constexpr unsigned distExtra(unsigned slot) noexcept { return std::max(slot / 2, 1u) - 1; }

/// The symbols that come at all, in order.
struct Symbols
{
    std::uint16_t names[kLitLenSymbols];
    unsigned count = 0;

    const std::uint16_t* begin() const noexcept { return names; }
    const std::uint16_t* end() const noexcept { return names + count; }
    /// Of the first `n`, a multiple of 16.
    Symbols(const std::uint32_t* freq, unsigned n) noexcept
    {
        for (unsigned i = 0; i < n; i += 16) {
            // Four bits of a mask for each of sixteen.
            const auto some = [&](unsigned k) { return vmovn_u32(vtstq_u32(vld1q_u32(freq + i + k), vld1q_u32(freq + i + k))); };
            const uint8x16_t m = vcombine_u8(vmovn_u16(vcombine_u16(some(0), some(4))), vmovn_u16(vcombine_u16(some(8), some(12))));
            std::uint64_t bits = vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(m), 4)), 0) & 0x1111111111111111ull;
            for (; bits; bits &= bits - 1)
                names[count++] = std::uint16_t(i + (unsigned(std::countr_zero(bits)) >> 2));
        }
    }
};

/// The lengths of a Huffman code for the `symbols` of `freq`, none above `limit`: as Moffat and Katajainen make them in place,
/// then the ones too long shortened and others lengthened until the code is complete.
void codeLengths(const std::uint32_t* freq, Symbols& symbols, unsigned limit, std::uint8_t* length) noexcept
{
    const unsigned used = symbols.count;
    if (used <= 2) {
        // (One symbol takes a code of one bit, as zlib writes it, and a second one makes the code complete.)
        if (used == 1) {
            const unsigned one = symbols.names[0];
            symbols.names[0] = 0;
            symbols.names[1] = std::uint16_t(one ? one : 1);
            symbols.count = 2;
        }
        for (const unsigned k : symbols)
            length[k] = 1;
        return;
    }
    // By how often they come: counted up to 63, the few that come more often sorted.
    constexpr unsigned kOften = 64;
    std::uint64_t sorted[kLitLenSymbols];
    std::uint16_t place[kOften + 1] = {};
    for (const unsigned k : symbols)
        ++place[std::min(freq[k], kOften)];
    const unsigned often = place[kOften];
    for (unsigned k = 0, from = 0; k <= kOften; ++k)
        from += std::exchange(place[k], std::uint16_t(from));
    for (const unsigned k : symbols)
        sorted[place[std::min(freq[k], kOften)]++] = std::uint64_t(freq[k]) << 16 | k;
    std::sort(sorted + (used - often), sorted + used);
    std::uint32_t a[kLitLenSymbols];
    for (unsigned i = 0; i < used; ++i)
        a[i] = std::uint32_t(sorted[i] >> 16);
    // The parents, then the depths of the inner nodes, all in `a`.
    a[0] += a[1];
    unsigned root = 0, leaf = 2;
    for (unsigned next = 1; next + 1 < used; ++next) {
        const auto least = [&]() -> std::uint32_t {
            if (leaf >= used || (root < next && a[root] < a[leaf])) {
                const std::uint32_t f = a[root];
                a[root++] = next;
                return f;
            }
            return a[leaf++];
        };
        const std::uint32_t one = least();
        a[next] = one + least();
    }
    a[used - 2] = 0;
    for (unsigned next = used - 2; next-- > 0;)
        a[next] = a[a[next]] + 1;
    unsigned count[33] = {};
    int at = int(used) - 2;
    for (unsigned depth = 0, available = 1; available > 0; ++depth) {
        unsigned inner = 0;
        for (; at >= 0 && a[at] == depth; --at)
            ++inner;
        count[std::min(depth, 32u)] += available - inner;
        available = 2 * inner;
    }
    // Kraft's sum in units of 2^-limit.
    for (unsigned l = limit + 1; l <= 32; ++l)
        count[limit] += count[l];
    std::uint32_t sum = 0;
    for (unsigned l = 1; l <= limit; ++l)
        sum += count[l] << (limit - l);
    while (sum > 1u << limit) {
        // A leaf of the longest length goes beside one that is lengthened by a bit.
        unsigned l = limit - 1;
        while (!count[l])
            --l;
        --count[l];
        count[l + 1] += 2;
        --count[limit];
        --sum;
    }
    // The rarest symbols take the longest codes.
    unsigned k = 0;
    for (unsigned l = limit; l > 0; --l)
        for (unsigned i = count[l]; i > 0; --i)
            length[sorted[k++] & 0xFFFF] = std::uint8_t(l);
}

/// What writes each of the `symbols`: its code, the bits in the order they go out, above its length in the low eight bits.
void codesOf(const std::uint8_t* length, const Symbols& symbols, std::uint32_t* code) noexcept
{
    unsigned count[16] = {}, next[16] = {};
    for (const unsigned k : symbols)
        ++count[length[k]];
    for (unsigned l = 1; l < 16; ++l)
        next[l] = (next[l - 1] + count[l - 1]) << 1;
    for (const unsigned k : symbols) {
        const unsigned l = length[k];
        std::uint32_t c = next[l]++;
        __asm__("rbit %w0, %w0" : "+r"(c));
        code[k] = (c >> (32 - l)) << 8 | l;
    }
}

/// The fixed codes, as `codesOf` has them.
constexpr unsigned fixedLength(unsigned k) noexcept { return k < 144 ? 8 : k < 256 ? 9 : k < 280 ? 7 : 8; }
constexpr auto kFixed = [] {
    struct
    {
        std::uint32_t lit[288], dist[kDistSymbols];
    } t{};
    const auto code = [](unsigned c, unsigned l) {
        unsigned r = 0;
        for (unsigned b = 0; b < l; ++b)
            r |= (c >> b & 1) << (l - 1 - b);
        return r << 8 | l;
    };
    for (unsigned k = 0; k < 288; ++k)
        t.lit[k] = code(k < 144 ? 48 + k : k < 256 ? 400 + k - 144 : k < 280 ? k - 256 : 192 + k - 280, fixedLength(k));
    for (unsigned k = 0; k < kDistSymbols; ++k)
        t.dist[k] = code(k, 5);
    return t;
}();

/// Bits that are put together before their place is known.
struct Joined
{
    std::uint64_t bits = 0;
    unsigned count = 0;

    void add(std::uint64_t more, unsigned n) noexcept
    {
        bits |= more << count;
        count += n;
    }
    /// One of `codesOf`.
    void code(std::uint32_t c) noexcept { add(c >> 8, c & 0xFF); }
};

struct Bits
{
    std::uint8_t* out;
    std::uint64_t held = 0;
    unsigned count = 0;

    void add(std::uint64_t bits, unsigned n) noexcept
    {
        held |= bits << count;
        count += n;
    }
    /// One of `codesOf`.
    void code(std::uint32_t c) noexcept { add(c >> 8, c & 0xFF); }
    /// The whole bytes held go out (eight bytes are written whatever they are): below eight bits are held after.
    void flush() noexcept
    {
        std::memcpy(out, &held, 8);
        out += count >> 3;
        held = (count >> 3) == 8 ? 0 : held >> (count & ~7u);
        count &= 7;
    }
    void align() noexcept
    {
        flush();
        if (count) {
            *out++ = std::uint8_t(held);
            held = 0;
            count = 0;
        }
    }
};

/// A match as a search finds it: its place, its length, and its distance less one.
struct Match
{
    std::uint32_t at;
    std::uint16_t length, away;
};

/// Literals, then a match.
struct Sequence
{
    std::uint16_t run;           ///< the literals before the match
    std::uint16_t length, away;  ///< length 0: only literals (the end of a group)
    std::uint8_t lengthSlot, distSlot;
};

/// How often each symbol comes.
struct Counts
{
    std::uint32_t lit[288] = {}, dist[32] = {};

    /// How many bits the symbols take, each as many as `bits` says.
    std::uint32_t of(const std::uint8_t* bits) const noexcept
    {
        uint32x4_t sum = vdupq_n_u32(0);
        const auto add = [&](const std::uint32_t* n, uint8x16_t b) __attribute__((always_inline)) {
            const uint16x8_t low = vmovl_u8(vget_low_u8(b)), high = vmovl_high_u8(b);
            sum = vmlaq_u32(sum, vld1q_u32(n), vmovl_u16(vget_low_u16(low)));
            sum = vmlaq_u32(sum, vld1q_u32(n + 4), vmovl_high_u16(low));
            sum = vmlaq_u32(sum, vld1q_u32(n + 8), vmovl_u16(vget_low_u16(high)));
            sum = vmlaq_u32(sum, vld1q_u32(n + 12), vmovl_high_u16(high));
        };
        for (unsigned i = 0; i < 288; i += 16)
            add(lit + i, vld1q_u8(bits + i));
        for (unsigned i = 0; i < 32; i += 16)
            add(dist + i, vld1q_u8(bits + 288 + i));
        return vaddvq_u32(sum);
    }
    /// About how many bits the symbols take with a code of their own.
    float bits() const noexcept { return of(lit, 288) + of(dist, 32); }
    /// About how many bits the literals take, and how many there are.
    std::pair<float, float> literals() const noexcept
    {
        uint32x4_t n = vdupq_n_u32(0);
        for (unsigned i = 0; i < 256; i += 4)
            n = vaddq_u32(n, vld1q_u32(lit + i));
        return {of(lit, 256), float(vaddvq_u32(n))};
    }
    void add(const Counts& c) noexcept
    {
        for (unsigned i = 0; i < 288; ++i)
            lit[i] += c.lit[i];
        for (unsigned i = 0; i < 32; ++i)
            dist[i] += c.dist[i];
    }

private:
    /// n log2 n, to a hundredth.
    static float32x4_t weight(uint32x4_t n) noexcept
    {
        const float32x4_t f = vcvtq_f32_u32(n);
        const int32x4_t i = vreinterpretq_s32_f32(f);
        const float32x4_t exponent = vcvtq_f32_s32(vsubq_s32(vshrq_n_s32(i, 23), vdupq_n_s32(127)));
        const float32x4_t m = vreinterpretq_f32_s32(vorrq_s32(vandq_s32(i, vdupq_n_s32(0x7FFFFF)), vdupq_n_s32(0x3F800000)));
        const float32x4_t log = vfmaq_f32(vdupq_n_f32(-1.6749f), m, vfmaq_f32(vdupq_n_f32(2.0246f), m, vdupq_n_f32(-0.3448f)));
        return vbslq_f32(vceqq_u32(n, vdupq_n_u32(0)), vdupq_n_f32(0), vmulq_f32(f, vaddq_f32(exponent, log)));
    }
    static float of(const std::uint32_t* n, unsigned count) noexcept
    {
        float32x4_t sum = vdupq_n_f32(0);
        uint32x4_t all = vdupq_n_u32(0);
        for (unsigned i = 0; i < count; i += 4) {
            const uint32x4_t v = vld1q_u32(n + i);
            sum = vaddq_f32(sum, weight(v));
            all = vaddq_u32(all, v);
        }
        return vgetq_lane_f32(weight(vdupq_n_u32(vaddvq_u32(all))), 0) - vaddvq_f32(sum);
    }
};
/// About the bits of the codes of another block, and what the estimate may be wrong by.
constexpr float kBlockBits = 600;
/// The fewest bits that a block's own codes take before the first symbol.
constexpr std::uint64_t kLeastCodes = 160;

/// One of the parts that are searched.
struct Part
{
    std::uint32_t at, stop, end;  ///< no search from `stop` on
    std::uint32_t done;           ///< what the matches cover
    Match* next;
    Match* first;
};

/// Data whose sequences are in the same block.
struct Group
{
    Counts counts;
    std::size_t size;
    const Sequence* sequences;
    const std::uint8_t* literals;
};

/// What one call works with.
struct Deflater
{
    alignas(64) std::uint32_t rows[2][std::size_t(1) << kLongRowBits];  ///< the last place of each hash: of four bytes, and of fourteen
    alignas(64) std::uint32_t before[kRound + 16];                      ///< for each place, what its two rows had
    Match found[kRound / kLeastMatch + kMostParts];
    Sequence sequences[kBatch / kLeastMatch + kMostGroups];
    std::uint8_t literals[kBatch + 64];
    Group groups[kMostGroups];
    std::uint8_t copy[kBefore + kRound + kMaxMatch + 64];  ///< the data of a round, for what reads past its ends
    std::uint8_t out[kBatch + 256];                        ///< (a block is a few bytes longer than its data at most)
    unsigned rowBits;
    Sequence* to;
    std::uint8_t* lits;
    unsigned groupCount;
    std::uint32_t worth;  ///< what a match of the next round must save

    void enter(std::size_t from, std::size_t size) noexcept;
    void slide(std::size_t by, bool chains) noexcept;
    template <class Finder>
    void round(std::size_t from, std::size_t size, bool last, Finder finder) noexcept;
    void blocks(Bits& bits, const std::uint8_t* data, bool last) noexcept;
    void run(std::string_view given, std::string_view window, bool last, std::string& made, unsigned looks);
};

/// The hashes of the four bytes (`out`) and of the fourteen (`longs`) at each of the first `n` places, `n` rounded up to 16.
void hashAll(const std::uint8_t* p, std::uint16_t* out, std::uint16_t* longs, std::size_t n, unsigned bits) noexcept
{
    static constexpr std::uint8_t kLow[16] = {0, 1, 2, 3, 1, 2, 3, 4, 2, 3, 4, 5, 3, 4, 5, 6};
    const uint8x16_t low = vld1q_u8(kLow), high = vaddq_u8(low, vdupq_n_u8(4));
    const uint32x4_t factor = vdupq_n_u32(0x9E3779B1u);
    const int16x8_t down = vdupq_n_s16(std::int16_t(int(bits) - 16));
    for (std::size_t i = 0; i < n + 24; i += 8) {
        const uint8x16_t v = vld1q_u8(p + i);
        const uint32x4_t x = vmulq_u32(vreinterpretq_u32_u8(vqtbl1q_u8(v, low)), factor);
        const uint32x4_t y = vmulq_u32(vreinterpretq_u32_u8(vqtbl1q_u8(v, high)), factor);
        vst1q_u16(out + i, vuzp2q_u16(vreinterpretq_u16_u32(x), vreinterpretq_u16_u32(y)));
    }
    const auto longer = [&](std::size_t i) {
        const uint16x8_t h = vmlaq_n_u16(vld1q_u16(out + i), vld1q_u16(out + i + 4), 0x9E37);
        const uint16x8_t l = vmlaq_n_u16(vld1q_u16(out + i + 7), vld1q_u16(out + i + 10), 0x9E37);
        return vshlq_u16(vmlaq_n_u16(h, l, 0xC2B3), down);
    };
    for (std::size_t i = 0; i < n; i += 16) {
        const uint16x8_t x = longer(i), y = longer(i + 8);
        const uint16x8_t a = vshlq_u16(vld1q_u16(out + i), down), b = vshlq_u16(vld1q_u16(out + i + 8), down);
        vst1q_u16(longs + i, x);
        vst1q_u16(longs + i + 8, y);
        vst1q_u16(out + i, a);
        vst1q_u16(out + i + 8, b);
    }
}

/// What a match saves, in bits about: four for each byte, less those that its distance less one takes above its highest one.
/// One that saves less is none, and one must save more where the literals take fewer bits than text's (the rows of a picture):
/// `kWorthLess` for each bit below `kLiteral`.
constexpr std::uint32_t kWorth = 17, kMostWorth = 24;
constexpr float kLiteral = 4.5f, kWorthLess = 8;

/// The best match that begins at one of `kLooks` places from `at` on, of the two candidates that each of them has in `places`:
/// what it is worth, how many places follow the one where it begins and its length (32: that or more), and the complement of its
/// distance less one, in 8, 2, 6 and 16 bits. Of two as good the earlier and then the nearer one is the greater number. 0: none is
/// worth `least`. `LastWaits`: one at the last of the places is taken when there is no other only.
template <bool LastWaits>
[[gnu::always_inline]] inline std::uint32_t search(const std::uint8_t* data, std::size_t at, const std::uint16_t* places, std::uint32_t least) noexcept
{
    static constexpr std::uint8_t kIndex[16] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15};
    static constexpr std::uint16_t kPlace[8] = {0, 0, 1, 1, 2, 2, 3, 3}, kFollow[8] = {3 << 6, 3 << 6, 2 << 6, 2 << 6, 1 << 6, 1 << 6, 0, 0};
    const uint8x16_t index = vld1q_u8(kIndex);
    // How many of the sixteen bytes from `far` on are the same, for each candidate: where one differs its index, else 255.
    const auto lengths = [&](unsigned far) __attribute__((always_inline)) {
        const auto differs = [&](unsigned k) __attribute__((always_inline)) {
            return vorrq_u8(vceqq_u8(vld1q_u8(data + places[k] + far), vld1q_u8(data + at + k / 2 + far)), index);
        };
        const uint8x16_t a = vpminq_u8(vpminq_u8(differs(0), differs(1)), vpminq_u8(differs(2), differs(3)));
        const uint8x16_t b = vpminq_u8(vpminq_u8(differs(4), differs(5)), vpminq_u8(differs(6), differs(7)));
        const uint8x16_t both = vminq_u8(vpminq_u8(a, b), vdupq_n_u8(16));
        return vget_low_u8(vpminq_u8(both, both));
    };
    const uint8x8_t first = lengths(0), more = lengths(16);
    const uint16x8_t length = vaddl_u8(first, vand_u8(more, vceq_u8(first, vdup_n_u8(16))));
    // (A place that is none is 0: too far, or as good as any other.)
    const uint16x8_t away = vsubq_u16(vaddq_u16(vdupq_n_u16(std::uint16_t(at - 1)), vld1q_u16(kPlace)), vld1q_u16(places));
    // (16 and 4 times 32 at most: there is room for what the places before the last one have more.)
    static constexpr std::uint16_t kSure[8] = {100, 100, 100, 100, 100, 100, 0, 0};
    const uint16x8_t worth = vaddq_u16(vclzq_u16(away), vshlq_n_u16(length, 2));
    const uint16x8_t rank = vsliq_n_u16(vorrq_u16(length, vld1q_u16(kFollow)), LastWaits ? vaddq_u16(worth, vld1q_u16(kSure)) : worth, 8);
    const uint16x8_t near = vcltq_u16(away, vdupq_n_u16(std::uint16_t(std::min<std::size_t>(at, kWindow))));
    const uint16x8_t enough = vandq_u16(vcgeq_u16(length, vdupq_n_u16(kLeastMatch)), vcgeq_u16(worth, vdupq_n_u16(std::uint16_t(least))));
    const uint16x8_t good = vandq_u16(rank, vandq_u16(near, enough));
    const uint16x8_t below = vmvnq_u16(away);
    return vmaxvq_u32(vmaxq_u32(vreinterpretq_u32_u16(vzip1q_u16(below, good)), vreinterpretq_u32_u16(vzip2q_u16(below, good))));
}

/// `a` or `b`, with no branch: which one it is nobody can foresee.
[[gnu::always_inline]] inline std::uint32_t pick(bool which, std::uint32_t a, std::uint32_t b) noexcept
{
    __asm__("tst %w[which], #1\n\tcsel %w[a], %w[a], %w[b], ne" : [a] "+r"(a) : [which] "r"(which), [b] "r"(b) : "cc");
    return a;
}

/// Of the candidates of the places from `at` on, eight in each of the `rows`, the longest match above `m.length`, 32 or more.
[[gnu::noinline]] Match longest(const std::uint8_t* data, std::uint32_t at, const std::uint16_t* places, unsigned rows, Match m) noexcept
{
    m.length = std::uint16_t(matchLength(data + m.at, data + m.at - m.away - 1, kMaxMatch));
    for (unsigned k = 0; k < 2 * kLooks * rows && m.length < kMaxMatch; ++k) {
        const std::uint32_t here = at + k / 2 % kLooks, away = here - places[k] - 1;
        // (What does not go on where the longest one so far ends is shorter.)
        if (away >= kWindow || load64(data + places[k] + m.length - 7) != load64(data + here + m.length - 7))
            continue;
        if (const std::size_t n = matchLength(data + here, data + places[k], kMaxMatch); n > m.length)
            m = {here, std::uint16_t(n), std::uint16_t(away)};
    }
    return m;
}

/// The candidates of a place are the last ones of its two rows.
struct Nearest
{
    static constexpr std::size_t kParts = pechka::kParts;
    static constexpr std::uint32_t kLastSure = kLooks - 2;  ///< a short match after that place waits for a look at the places after it
    const std::uint32_t* before;

    const std::uint16_t* places(std::uint32_t at) const noexcept { return reinterpret_cast<const std::uint16_t*>(before + at); }
    [[gnu::always_inline]] std::uint32_t best(const std::uint8_t* data, std::uint32_t at, std::uint32_t least) noexcept { return search<false>(data, at, places(at), least); }
    [[gnu::always_inline]] Match longest(const std::uint8_t* data, std::uint32_t at, Match m) noexcept { return pechka::longest(data, at, places(at), 1, m); }
};

/// The candidates of a place are the last ones of its two rows, those that were the last ones there, and so on, `looks` times two.
struct Chained
{
    static constexpr std::size_t kParts = 1;  ///< (enough to do in one)
    static constexpr std::uint32_t kLastSure = 0;
    static constexpr unsigned kMostLooks = 8;
    const std::uint32_t* before;
    unsigned looks;
    std::uint16_t places[2 * kLooks * kMostLooks] = {};

    [[gnu::always_inline]] std::uint32_t best(const std::uint8_t* data, std::uint32_t at, std::uint32_t least) noexcept
    {
        std::memcpy(places, before + at, 16);
        std::uint32_t most = search<true>(data, at, places, least);
        for (std::uint16_t *row = places, *const end = places + 2 * kLooks * (looks - 1); row != end; row += 2 * kLooks) {
            std::uint16_t* const next = row + 2 * kLooks;
            for (unsigned k = 0; k < 2 * kLooks; k += 2) {
                next[k] = std::uint16_t(before[row[k]]);
                next[k + 1] = std::uint16_t(before[row[k + 1]] >> 16);
            }
            most = std::max(most, search<true>(data, at, next, least));
        }
        return most;
    }
    [[gnu::always_inline]] Match longest(const std::uint8_t* data, std::uint32_t at, Match m) noexcept { return pechka::longest(data, at, places, looks, m); }
};

/// Looks for a match at the next places of a part. It goes on after the match, or without one after the places.
template <class Finder>
[[gnu::always_inline]] inline void step(const std::uint8_t* data, Finder& finder, std::uint32_t worth, Part& part) noexcept
{
    const std::uint32_t best = finder.best(data, part.at, worth);
    const bool some = best != 0;
    // (Where nothing is found for long, it looks at fewer places.)
    const std::uint32_t on = part.at + std::uint32_t(kLooks) + (part.at - part.done >> 5);
    Match m = {part.at + 3 - (best >> 22 & 3), std::uint16_t(best >> 16 & 63), std::uint16_t(~best)};
    if (m.length == kLong) [[unlikely]]
        m = finder.longest(data, part.at, m);
    m.length = std::uint16_t(std::min<std::uint32_t>(m.length, part.end - m.at));
    std::memcpy(part.next, &m, sizeof m);
    // (A short one that begins late waits for a look at the places after it.)
    const bool wait = some & (m.at - part.at > Finder::kLastSure) & (m.length < kLong);
    part.next += some & !wait;
    part.done = pick(some & !wait, m.at + m.length, part.done);
    part.at = pick(some, pick(wait, m.at, m.at + m.length), on);
}

/// Makes the sequences of a group from what was found in its parts, and puts its literals after each other.
void gather(const std::uint8_t* data, std::uint32_t done, std::uint32_t end, const Part* part, const Part* partEnd, Group& g, Sequence*& toRef, std::uint8_t*& litsRef) noexcept
{
    Counts& counts = g.counts;
    std::memset(&counts, 0, sizeof counts);
    g.sequences = toRef;
    g.literals = litsRef;
    Sequence* to = toRef;
    std::uint8_t* lits = litsRef;
    g.size = end - done;
    const auto literals = [&](std::uint32_t run) __attribute__((always_inline)) {
        std::memcpy(lits, data + done, 16);
        if (run > 16) [[unlikely]]
            std::memcpy(lits + 16, data + done + 16, run - 16);
        lits += run;
    };
    for (; part != partEnd; ++part) {
        for (const Match* m = part->first; m != part->next; ++m) {
            std::uint32_t at = m->at, length = m->length;
            const std::uint32_t away = m->away;
            // A match that goes on in the next part.
            if (m == part->first && at == done && to != g.sequences && to[-1].away == away && to[-1].length + length <= kMaxMatch) {
                --to;
                --counts.lit[257 + to->lengthSlot];
                --counts.dist[to->distSlot];
                at -= to->length;
                length += to->length;
                done = at - to->run;
                lits -= to->run;
            }
            // (It may begin earlier than it was found: its first bytes had other places in the table.)
            const std::uint64_t differ = load64(data + at - 8) ^ load64(data + at - 9 - away);
            const std::uint32_t earlier = std::min({std::uint32_t(differ ? std::countl_zero(differ) / 8 : 8), at - done, kMaxMatch - length, at - away - 1});
            at -= earlier;
            length += earlier;
            const std::uint32_t run = at - done;
            literals(run);
            const std::uint8_t lengthSlot = kLengthSlot[length], far = std::uint8_t(distSlot(away));
            ++counts.lit[257 + lengthSlot];
            ++counts.dist[far];
            *to++ = {std::uint16_t(run), std::uint16_t(length), std::uint16_t(away), lengthSlot, far};
            done = at + length;
        }
    }
    literals(end - done);
    *to++ = {std::uint16_t(end - done), 0, 0, 0, 0};
    for (const std::uint8_t* p = g.literals; p != lits; ++p)
        ++counts.lit[*p];
    toRef = to;
    litsRef = lits;
}

/// For each symbol, those of the distances after the others: the bits of its fixed code, and its extra bits.
constexpr auto kSizes = [] {
    struct
    {
        std::uint8_t fixed[320], extra[320];
    } t{};
    for (unsigned k = 0; k < 288; ++k) {
        t.fixed[k] = std::uint8_t(fixedLength(k));
        t.extra[k] = k > kEnd && k < kLitLenSymbols ? kLengthExtra[k - kEnd - 1] : 0;
    }
    for (unsigned k = 0; k < 32; ++k) {
        t.fixed[288 + k] = 5;
        t.extra[288 + k] = std::uint8_t(distExtra(k));
    }
    return t;
}();

/// Of 64 bytes, a bit for each that is not the same as the next one.
std::uint64_t differ(const std::uint8_t* p) noexcept
{
    static constexpr std::uint8_t kBits[16] = {1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128};
    const uint8x16_t bit = vld1q_u8(kBits);
    const auto of = [&](unsigned k) { return vbicq_u8(bit, vceqq_u8(vld1q_u8(p + k), vld1q_u8(p + k + 1))); };
    const uint8x16_t some = vpaddq_u8(vpaddq_u8(of(0), of(16)), vpaddq_u8(of(32), of(48)));
    return vgetq_lane_u64(vreinterpretq_u64_u8(vpaddq_u8(some, some)), 0);
}

/// Writes a block: `size` bytes from `data` on, as the sequences from `s` to `sEnd` and the literals `p` make them.
void block(Bits& bits, const std::uint8_t* data, std::size_t size, const Sequence* s, const Sequence* sEnd, const std::uint8_t* p, Counts& counts, bool last) noexcept
{
    static constexpr std::uint8_t kOrder[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
    std::uint8_t length[320] = {}, *const distLength = length + 288;
    counts.lit[kEnd] = 1;
    Symbols litUsed(counts.lit, 288), distUsed(counts.dist, 32);
    const std::uint64_t fixed = 3 + counts.of(kSizes.fixed), extra = counts.of(kSizes.extra);
    std::uint64_t dynamic = ~std::uint64_t(0);
    std::uint8_t runs[320], runMore[320];
    std::uint8_t runLength[32] = {};
    std::uint32_t run[19];
    unsigned lits = 257, dists = 1, runCount = 0, orders = 19;
    // (Less than the codes alone take: not tried.)
    if (fixed > kLeastCodes) {
        codeLengths(counts.lit, litUsed, 15, length);
        codeLengths(counts.dist, distUsed, 15, distLength);
        lits = litUsed.names[litUsed.count - 1] + 1u;
        dists = distUsed.count ? distUsed.names[distUsed.count - 1] + 1u : 1;
        // The lengths of both codes as runs: symbol, and its extra bits.
        std::uint8_t both[320 + 16];
        std::memcpy(both, length, 288);
        std::memcpy(both + lits, distLength, 32);
        std::uint32_t runFreq[32] = {};
        const auto put = [&](unsigned symbol, unsigned more) {
            runs[runCount] = std::uint8_t(symbol);
            runMore[runCount++] = std::uint8_t(more);
            ++runFreq[symbol];
        };
        const unsigned all = lits + dists;
        unsigned begin = 0;
        for (unsigned at = 0; at < all; at += 64) {
            // A bit for each length that is not the same as the next one.
            std::uint64_t ends = differ(both + at);
            if (all - at <= 64)
                ends = (ends & ((std::uint64_t(2) << (all - at - 1)) - 1)) | std::uint64_t(1) << (all - at - 1);
            for (; ends; ends &= ends - 1) {
                const unsigned end = at + unsigned(std::countr_zero(ends)) + 1, v = both[begin];
                unsigned r = end - begin;
                begin = end;
                if (r >= 3) {
                    while (v == 0 && r >= 11) {
                        const unsigned k = std::min(r, 138u);
                        put(18, k - 11);
                        r -= k;
                    }
                    if (v == 0 && r >= 3) {
                        put(17, r - 3);
                        r = 0;
                    } else if (v && r >= 4) {
                        put(v, 0);
                        for (--r; r >= 3;) {
                            const unsigned k = std::min(r, 6u);
                            put(16, k - 3);
                            r -= k;
                        }
                    }
                }
                for (; r; --r)
                    put(v, 0);
            }
        }
        Symbols runUsed(runFreq, 32);
        codeLengths(runFreq, runUsed, 7, runLength);
        codesOf(runLength, runUsed, run);
        while (orders > 4 && !runLength[kOrder[orders - 1]])
            --orders;
        dynamic = 3 + 14 + 3 * orders + counts.of(length) + runFreq[16] * 2 + runFreq[17] * 3 + runFreq[18] * 7;
        for (const unsigned k : runUsed)
            dynamic += std::uint64_t(runFreq[k]) * runLength[k];
    }
    // (In blocks of less than 64 KB: the data may be as many bytes, one more than a block has room for.)
    if (size * 8 + 80 <= std::min(dynamic, fixed) + extra) {
        for (std::size_t at = 0; at < size;) {
            const std::size_t n = std::min<std::size_t>(size - at, 65535);
            bits.add(last && at + n == size, 3);
            bits.align();
            const std::uint8_t head[4] = {std::uint8_t(n), std::uint8_t(n >> 8), std::uint8_t(~n), std::uint8_t(~n >> 8)};
            std::memcpy(bits.out, head, 4);
            std::memcpy(bits.out + 4, data + at, n);
            bits.out += 4 + n;
            at += n;
        }
        return;
    }
    std::uint32_t litCode[288], distCode[kDistSymbols];
    const std::uint32_t *lit = kFixed.lit, *dist = kFixed.dist;
    if (fixed <= dynamic) {
        bits.add(unsigned(last) | 1 << 1, 3);
    } else {
        bits.add(unsigned(last) | 2 << 1, 3);
        bits.add(lits - 257, 5);
        bits.add(dists - 1, 5);
        bits.add(orders - 4, 4);
        bits.flush();
        for (unsigned i = 0; i < orders; ++i) {
            bits.add(runLength[kOrder[i]], 3);
            if (i % 16 == 15)
                bits.flush();
        }
        bits.flush();
        for (unsigned i = 0; i < runCount; ++i) {
            static constexpr std::uint8_t kMore[19] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 7};
            bits.code(run[runs[i]]);
            bits.add(runMore[i], kMore[runs[i]]);
            if (i % 4 == 3)
                bits.flush();
        }
        codesOf(length, litUsed, litCode);
        codesOf(distLength, distUsed, distCode);
        lit = litCode;
        dist = distCode;
    }

    Bits b = bits;
    for (; s != sEnd; ++s) {
        const Sequence q = *s;
        const std::uint8_t* const stop = p + q.run;
        b.flush();
        // (Below eight bits are held after a flush: three codes of 15 bits, or a length and a distance, fit always.)
        for (; stop - p > 3; p += 3) {
            b.code(lit[p[0]]);
            b.code(lit[p[1]]);
            b.code(lit[p[2]]);
            b.flush();
        }
        // (The last ones, up to three, with no branch on how many: one that is not there has no bits.)
        const auto left = unsigned(stop - p);
        Joined run;
        run.code(pick(left > 0, lit[p[0]], 0));
        run.code(pick(left > 1, lit[p[1]], 0));
        run.code(pick(left > 2, lit[p[2]], 0));
        b.add(run.bits, run.count);
        b.flush();
        p = stop;
        if (!q.length) [[unlikely]]
            continue;
        Joined match;
        match.code(lit[257 + q.lengthSlot]);
        match.add(q.length - kLengthBase[q.lengthSlot], kLengthExtra[q.lengthSlot]);
        match.code(dist[q.distSlot]);
        match.add(q.away & ~(~0u << distExtra(q.distSlot)), distExtra(q.distSlot));
        b.add(match.bits, match.count);
    }
    b.flush();
    b.code(lit[kEnd]);
    b.flush();
    bits = b;
}

/// Puts the places of `size` bytes from `from` on into the rows.
void Deflater::enter(std::size_t from, std::size_t size) noexcept
{
    alignas(64) std::uint16_t hashes[kAtOnce + 64], longs[kAtOnce + 16];
    const std::uint8_t* const data = copy + kBefore;
    constexpr std::size_t kFlat = 64, kRest = 16;
    for (const std::size_t end = from + size; from < end;) {
        std::size_t n = std::min(end - from, kAtOnce);
        // Where a byte repeats for long, as in the rows of icons, the last place with the same bytes is the one before.
        for (std::size_t i = from == 0 ? kFlat / 2 : 0; i + kFlat <= n; i += kFlat / 2) {
            if (load64(data + from + i) != load64(data + from + i - 1) || std::memcmp(data + from + i, data + from + i - 1, kFlat) != 0)
                continue;
            if (i != 0) {
                n = i;
                break;
            }
            const std::size_t to = from + matchLength(data + from, data + from - 1, end - from) - kRest;
            for (; from < to; ++from)
                before[from] = std::uint32_t(from - 1) * 0x10001;
            n = std::min(end - from, kAtOnce);
        }
        hashAll(data + from, hashes, longs, n, rowBits);
        std::memset(hashes + n, 0, 6);
        std::memset(longs + n, 0, 6);  // (the places are taken by fours)
        // Few stores, and none of two bytes, which takes longer. That is also why only every other place goes into the table of fourteen.
        for (std::size_t i = 0; i < n; i += 4) {
            const std::uint64_t h = load64(reinterpret_cast<const std::uint8_t*>(hashes + i)), l = load64(reinterpret_cast<const std::uint8_t*>(longs + i));
            const auto last = [&](unsigned k) { return std::uint64_t(std::exchange(rows[0][h >> 16 * k & 0xFFFF], std::uint32_t(from + i + k))); };
            const auto lastLong = [&](unsigned k) { return std::uint64_t(std::exchange(rows[1][l >> 16 * k & 0xFFFF], std::uint32_t(from + i + k))); };
            const std::uint64_t a = last(0), b = last(1), c = last(2), d = last(3), e = lastLong(0), g = lastLong(2);
            const std::uint64_t two[2] = {a | e << 16 | b << 32 | std::uint64_t(rows[1][l >> 16 & 0xFFFF]) << 48,
                                          c | g << 16 | d << 32 | std::uint64_t(rows[1][l >> 48]) << 48};
            std::memcpy(before + from + i, two, 16);
        }
        from += n;
    }
}

/// The last places of a round, as many as a match can reach, become the first ones of the next round: they move down by so many.
/// `chains`: also what came before them is wanted again.
void Deflater::slide(std::size_t by, bool chains) noexcept
{
    std::memmove(copy + kBefore, copy + kBefore + by, kWindow);
    if (chains) {
        const uint16x8_t less = vdupq_n_u16(std::uint16_t(by));
        auto* const to = reinterpret_cast<std::uint16_t*>(before);
        for (std::size_t i = 0; i < 2 * kWindow; i += 8)
            vst1q_u16(to + i, vqsubq_u16(vld1q_u16(to + 2 * by + i), less));
    }
    const uint32x4_t less = vdupq_n_u32(std::uint32_t(by));
    for (auto& table : rows)
        for (std::size_t i = 0; i < std::size_t(1) << rowBits; i += 4)
            vst1q_u32(table + i, vqsubq_u32(vld1q_u32(table + i), less));
}

/// Makes the sequences of `size` bytes from `from` on, which are in the rows. `last`: there is no other round.
template <class Finder>
void Deflater::round(std::size_t from, std::size_t size, bool last, Finder finder) noexcept
{
    const std::uint8_t* const data = copy + kBefore;
    const std::uint32_t least = worth;
    const std::size_t count = (size + kGroup - 1) / kGroup;
    const std::size_t each = size < 128 ? 1 : Finder::kParts, parts = count * each, room = std::size(found) / parts;
    const auto partAt = [&](std::size_t k) { return std::uint32_t(from + (k == parts ? size : size / parts * k)); };
    Part part[kMostParts];
    for (std::size_t k = 0; k < parts; ++k)
        part[k] = {partAt(k), std::max(partAt(k + 1), std::uint32_t(kTail)) - std::uint32_t(kTail), partAt(k + 1), partAt(k), found + k * room, found + k * room};
    // (The processor searches in one part while it waits for another. One that is done gives its place to the next one.)
    if (parts >= 4) {
        unsigned which[4] = {0, 1, 2, 3}, next = 4;
        Part a = part[0], b = part[1], c = part[2], d = part[3];
        const auto goesOn = [&](Part& p, unsigned& k) __attribute__((always_inline)) {
            step(data, finder, least, p);
            if (p.at < p.stop) [[likely]]
                return true;
            part[k] = p;
            if (next == parts)
                return false;
            k = next++;
            p = part[k];
            return true;
        };
        while (goesOn(a, which[0]) && goesOn(b, which[1]) && goesOn(c, which[2]) && goesOn(d, which[3])) {
        }
        part[which[0]] = a;
        part[which[1]] = b;
        part[which[2]] = c;
        part[which[3]] = d;
    }
    for (bool more = true; more;) {
        more = false;
        for (std::size_t k = 0; k < parts; ++k)
            if (part[k].at < part[k].stop) {
                step(data, finder, least, part[k]);
                more = true;
            }
    }
    for (std::size_t k = 0; k < parts; k += each)
        gather(data, partAt(k), partAt(k + each), part + k, part + k + each, groups[groupCount++], to, lits);
    if (last)
        return;
    float bits = 0, literals = 0;
    for (std::size_t k = groupCount - count; k < groupCount; ++k) {
        const auto [b, n] = groups[k].counts.literals();
        bits += b;
        literals += n;
    }
    if (literals >= 64)
        worth = std::uint32_t(std::clamp(kWorth + kWorthLess * (kLiteral - bits / literals), float(kWorth), float(kMostWorth)));
}

/// Writes the groups: one goes into the block of the one before it when a code for both takes no more than two would.
void Deflater::blocks(Bits& bits, const std::uint8_t* data, bool last) noexcept
{
    for (std::size_t k = 0; k < groupCount;) {
        Group& first = groups[k];
        float cost = groupCount == 1 ? 0 : first.counts.bits();
        while (++k != groupCount) {
            Counts both = first.counts;
            both.add(groups[k].counts);
            const float together = both.bits();
            if (together > cost + groups[k].counts.bits() + kBlockBits)
                break;
            first.counts = both;
            first.size += groups[k].size;
            cost = together;
        }
        const bool end = k == groupCount;
        block(bits, data, first.size, first.sequences, end ? to : groups[k].sequences, first.literals, first.counts, end && last);
        data += first.size;
    }
    to = sequences;
    lits = literals;
    groupCount = 0;
}

void Deflater::run(std::string_view given, std::string_view window, bool last, std::string& made, unsigned looks)
{
    const auto* data = reinterpret_cast<const std::uint8_t*>(given.data());
    std::size_t used = std::min<std::size_t>(window.size(), kWindow);
    rowBits = std::min(looks > 2 ? kLongRowBits : kRowBits, unsigned(std::bit_width(given.size() + used)));
    std::memset(rows[0], 0, sizeof(std::uint32_t) << rowBits);
    std::memset(rows[1], 0, sizeof(std::uint32_t) << rowBits);
    to = sequences;
    lits = literals;
    groupCount = 0;
    worth = kWorth;
    std::uint8_t* const room = copy + kBefore;
    if (used)
        std::memcpy(room, window.data() + window.size() - used, used);
    Bits bits{out};
    const std::uint8_t* from = data;  // what is not written yet
    std::size_t entered = 0;
    unsigned now = looks == kAsPacked ? 2 : looks;
    for (const std::uint8_t* const end = data + given.size();;) {
        const std::size_t n = std::min<std::size_t>(end - data, (kRound - used) / kGroup * kGroup);
        std::memcpy(room + used, data, n);
        std::memset(room + used + n, 0, kMaxMatch + 64);
        enter(entered, used + n - entered);
        data += n;
        const bool whole = data == end;
        const Sequence* const first = to;
        const std::uint8_t* const firstLiteral = lits;
        now > 1 ? round(used, n, whole, Chained{before, now}) : round(used, n, whole, Nearest{before});
        if (looks == kAsPacked) {
            // (Three bytes a match, about. A second look finds more in the rows of icons, and costs much in those of photos.)
            const std::size_t packed = std::size_t(to - first) * 3 + std::size_t(lits - firstLiteral);
            now = packed * 8 < n ? 2 : 1;
        }
        if (whole || groupCount + kWindow / kGroup > kMostGroups) {
            blocks(bits, from, whole && last);
            from = data;
            if (whole && !last) {
                // (An empty block with no code: the next part begins at a byte.)
                bits.add(0, 3);
                bits.align();
                std::memcpy(bits.out, "\0\0\xff\xff", 4);
                bits.out += 4;
            } else if (whole) {
                bits.align();
            }
            made.append(reinterpret_cast<const char*>(out), bits.out - out);
            bits.out = out;
        }
        if (whole)
            return;
        slide(used + n - kWindow, now > 1);
        entered = used = kWindow;
    }
}

}  // namespace

bool deflate(std::string_view data, std::string_view window, bool last, std::string& out, unsigned looks)
{
    thread_local std::unique_ptr<Deflater> kept;
    if (!kept)
        kept.reset(new (std::nothrow) Deflater);
    if (!kept)
        return false;
    kept->run(data, window, last, out, std::min(looks, Chained::kMostLooks));
    return true;
}

std::uint32_t adler32(std::string_view given, std::uint32_t initial) noexcept
{
    const auto* data = reinterpret_cast<const std::uint8_t*>(given.data());
    std::size_t size = given.size();
    static constexpr std::uint8_t kWeights[16] = {16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1};
    constexpr std::uint32_t kPrime = 65521;
    const uint8x16_t weights = vld1q_u8(kWeights);
    std::uint32_t a = initial & 0xFFFF, b = initial >> 16;
    while (size) {
        const std::size_t part = std::min<std::size_t>(size, 5552);  // (no sum overflows in as many)
        const std::uint8_t *const end = data + part, *const whole = data + part / 16 * 16;
        for (; data != whole; data += 16) {
            const uint8x16_t v = vld1q_u8(data);
            b += 16 * a + vaddvq_u16(vmlal_high_u8(vmull_u8(vget_low_u8(v), vget_low_u8(weights)), v, weights));
            a += vaddlvq_u8(v);
        }
        for (; data != end; ++data)
            b += a += *data;
        a %= kPrime;
        b %= kPrime;
        size -= part;
    }
    return b << 16 | a;
}

}  // namespace pechka

#else

namespace pechka {

bool deflate(std::string_view, std::string_view, bool, std::string&, unsigned) { return false; }
std::uint32_t adler32(std::string_view, std::uint32_t) noexcept { return 0; }

}  // namespace pechka

#endif
