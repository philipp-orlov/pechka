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
constexpr unsigned kMostRowBits = 13;
constexpr std::size_t kLanes = 4;           // the parts that are searched in turn
constexpr std::size_t kOneLane = 4096;      // data below this is one part
constexpr std::size_t kTail = kLeastMatch;  // no match begins in the last bytes of a part
constexpr std::uint32_t kLong = 16;         // a match that is compared by its length alone
constexpr std::uint32_t kPatience = 128;    // no longer match is looked for after one as long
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
inline unsigned distExtra(unsigned slot) noexcept { return slot < 4 ? 0 : slot / 2 - 1; }
inline unsigned distBase(unsigned slot) noexcept { return slot < 4 ? slot : (2 + (slot & 1)) << (slot / 2 - 1); }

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

/// Literals, then a match.
struct Sequence
{
    std::uint32_t run;           ///< the literals before the match
    std::uint16_t length, away;  ///< the match, `away` its distance less one; length 0: only literals (the end of a block)
};

/// How often each symbol comes.
struct Counts
{
    std::uint32_t lit[288] = {}, dist[32] = {};

    /// About how many bits the symbols take with a code of their own.
    float bits() const noexcept { return of(lit, 288) + of(dist, 32); }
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

/// One of the parts that are searched in turn.
struct Lane
{
    std::uint32_t at, written;  ///< `written`: what the sequences cover
    Sequence* next;
    std::uint64_t held;  ///< a match that waits for a longer one after it: its place, its length and its distance less one
    std::uint32_t begin, stop, end;  ///< no search from `stop` on
    Sequence* first;
};

/// What one call works with.
struct Deflater
{
    /// The last two places of each hash, the last one low: of four bytes, and of sixteen.
    alignas(64) std::uint32_t rows[2][std::size_t(1) << kMostRowBits];
    alignas(64) std::uint64_t before[kDeflateMost + 16];  ///< for each place, what its two rows had
    alignas(64) std::uint16_t hashes[kDeflateMost + 64], longs[kDeflateMost + 48];
    Sequence found[kLanes][kDeflateMost / kLeastMatch / kLanes + 2];
    Sequence sequences[kDeflateMost / kLeastMatch + 1];
    Lane lane[kLanes];
    Counts counts[kLanes];
    std::uint8_t data[kDeflateMost + kMaxMatch + 64];  ///< a copy, for what reads past its end
    std::uint8_t out[kDeflateMost + 64];               ///< (a stream is a few bytes longer than its data at most)

    std::size_t run(const std::uint8_t* data, std::size_t size) noexcept;
};

/// The hashes of the four bytes (`out`) and of the sixteen (`longs`) at each of the first `n` places, `n` rounded up to 16.
void hashAll(const std::uint8_t* p, std::uint16_t* out, std::uint16_t* longs, std::size_t n, unsigned bits) noexcept
{
    static constexpr std::uint8_t kLow[16] = {0, 1, 2, 3, 1, 2, 3, 4, 2, 3, 4, 5, 3, 4, 5, 6};
    const uint8x16_t low = vld1q_u8(kLow), high = vaddq_u8(low, vdupq_n_u8(4));
    const uint32x4_t factor = vdupq_n_u32(0x9E3779B1u);
    const int16x8_t down = vdupq_n_s16(std::int16_t(int(bits) - 16));
    for (std::size_t i = 0; i < n + 16; i += 8) {
        const uint8x16_t v = vld1q_u8(p + i);
        const uint32x4_t x = vmulq_u32(vreinterpretq_u32_u8(vqtbl1q_u8(v, low)), factor);
        const uint32x4_t y = vmulq_u32(vreinterpretq_u32_u8(vqtbl1q_u8(v, high)), factor);
        vst1q_u16(out + i, vuzp2q_u16(vreinterpretq_u16_u32(x), vreinterpretq_u16_u32(y)));
    }
    const auto longer = [&](std::size_t i) {
        uint16x8_t h = vmlaq_n_u16(vld1q_u16(out + i), vld1q_u16(out + i + 4), 0x9E37);
        h = vmlaq_n_u16(h, vld1q_u16(out + i + 8), 0x79B1);
        return vshlq_u16(vmlaq_n_u16(h, vld1q_u16(out + i + 12), 0xC2B3), down);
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

/// What a match saves, in bits about: four for each byte, less those that its distance less one (`away`) takes above its
/// highest one. One that saves less than `kWorth` is none.
constexpr std::uint32_t kWorth = 20;
constexpr std::uint32_t worth(std::uint32_t length, std::uint32_t away) noexcept
{
    return std::min(length, kLong) * 4 + unsigned(std::countl_zero(std::uint16_t(away)));
}

/// The best match at `at` (the low half) and at `at + 1`, each what it is worth, its length (16: that or more) and the complement
/// of its distance less one, in 8, 8 and 16 bits: of two as good the nearer one is the greater number. `places`: the candidates
/// of both.
inline std::uint64_t search(const std::uint8_t* data, std::size_t at, const std::uint16_t* places) noexcept
{
    static constexpr std::uint8_t kIndex[16] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15};
    static constexpr std::uint16_t kLess[8] = {1, 1, 1, 1, 0, 0, 0, 0};
    const uint8x16_t index = vld1q_u8(kIndex), here = vld1q_u8(data + at), there = vld1q_u8(data + at + 1);
    // Where a candidate differs its index, else 255: the least of them is its length.
    const auto differs = [&](unsigned k, uint8x16_t bytes) { return vorrq_u8(vceqq_u8(vld1q_u8(data + places[k]), bytes), index); };
    const uint8x16_t a = vpminq_u8(vpminq_u8(differs(0, here), differs(1, here)), vpminq_u8(differs(2, here), differs(3, here)));
    const uint8x16_t b = vpminq_u8(vpminq_u8(differs(4, there), differs(5, there)), vpminq_u8(differs(6, there), differs(7, there)));
    const uint8x16_t both = vminq_u8(vpminq_u8(a, b), vdupq_n_u8(kLong));
    const uint16x8_t length = vmovl_u8(vget_low_u8(vpminq_u8(both, both)));
    // (A place that is none is 0: too far, or as good as any other.)
    const uint16x8_t away = vsubq_u16(vsubq_u16(vdupq_n_u16(std::uint16_t(at)), vld1q_u16(kLess)), vld1q_u16(places));
    const uint16x8_t worth = vsliq_n_u16(length, vaddq_u16(vclzq_u16(away), vshlq_n_u16(length, 2)), 8);
    const uint16x8_t near = vcltq_u16(away, vdupq_n_u16(std::uint16_t(std::min<std::size_t>(at, kWindow))));
    const uint16x8_t good = vandq_u16(worth, vandq_u16(near, vcgeq_u16(length, vdupq_n_u16(kLeastMatch))));
    const uint16x8_t below = vmvnq_u16(away);
    const uint32x4_t best = vpmaxq_u32(vreinterpretq_u32_u16(vzip1q_u16(below, good)), vreinterpretq_u32_u16(vzip2q_u16(below, good)));
    return vgetq_lane_u64(vreinterpretq_u64_u32(vpmaxq_u32(best, best)), 0);
}

/// Of the eight candidates of `at` and `at + 1` the longest match above `length`, 15 or more, whose place and distance it puts.
inline void longest(const std::uint8_t* data, std::size_t at, const std::uint16_t* places, std::uint32_t& length, std::uint32_t& distance, std::size_t& from) noexcept
{
    for (unsigned k = 0; k < 8; ++k) {
        const std::size_t here = at + k / 4;
        const std::uint32_t away = std::uint32_t(here) - places[k];
        // (What does not go on where the longest one so far ends is shorter.)
        if (load64(data + places[k] + length - 7) != load64(data + here + length - 7) || away - 1 >= kWindow)
            continue;
        const auto n = std::uint32_t(matchLength(data + here, data + places[k], kMaxMatch));
        if (n > length) {
            length = n;
            distance = away;
            from = here;
        }
    }
}

/// Looks for a match at the place of a lane and at the one after it, and takes the better one. It waits for the next look, which
/// may find a better one: a short one once, one of 16 bytes or more until it has `kPatience`. Without a match the lane goes on by
/// two literals.
[[gnu::always_inline]] inline void step(const std::uint8_t* data, const std::uint64_t* before, Lane& lane) noexcept
{
    const std::size_t at = lane.at;
    const auto* const places = reinterpret_cast<const std::uint16_t*>(before + at);
    const std::uint64_t both = search(data, at, places);
    const std::uint32_t first = std::uint32_t(both), second = std::uint32_t(both >> 32);
    const std::uint32_t late = second >> 24 > first >> 24, best = late ? second : first;
    std::uint32_t length = best >> 16 & 0xFF, distance = std::uint16_t(~best) + 1u;
    std::size_t from = at + late;
    const std::uint64_t held = lane.held;
    const auto heldLength = std::uint32_t(held >> 32 & 0xFFFF);
    const bool isLong = length >= kLong;
    if (isLong) {
        length = std::max(heldLength, kLong - 1);
        longest(data, at, places, length, distance, from);
    }
    length = std::min(length, lane.end - std::uint32_t(from));
    // (With no branch on what was found, and few words written: one store goes in a cycle.)
    const bool better = isLong ? length > heldLength : best >> 24 > std::max(worth(heldLength, std::uint32_t(held >> 48)), kWorth - 1);
    const std::uint64_t found = from | std::uint64_t(length) << 32 | std::uint64_t(distance - 1) << 48, chosen = better ? found : held;
    const bool wait = better && (isLong ? length < kPatience : !held), out = chosen && !wait;
    const std::uint64_t sequence = chosen - lane.written;
    std::memcpy(lane.next, &sequence, 8);
    lane.next += out;
    const std::uint32_t end = std::uint32_t(chosen) + std::uint32_t(chosen >> 32 & 0xFFFF);
    lane.at = out ? end : wait ? std::uint32_t(from) + 1 : std::uint32_t(at) + 2;
    lane.written = out ? end : lane.written;
    lane.held = wait ? found : 0;
}

/// Counts the symbols of a lane. (A match may begin earlier than it was found: its first bytes had other places in the table.)
void countSymbols(const std::uint8_t* data, const Lane& lane, Counts& counts) noexcept
{
    const std::uint8_t* p = data + lane.begin;
    for (Sequence* s = lane.first; s != lane.next; ++s) {
        const std::uint8_t* e = p + s->run;
        const std::ptrdiff_t distance = s->away + std::ptrdiff_t(1);
        while (s->run && e - data > distance && e[-1] == e[-1 - distance] && s->length < kMaxMatch) {
            --e;
            --s->run;
            ++s->length;
        }
        for (; p != e; ++p)
            ++counts.lit[*p];
        ++counts.lit[257 + kLengthSlot[s->length]];
        ++counts.dist[distSlot(s->away)];
        p += s->length;
    }
    for (const std::uint8_t* const e = data + lane.end; p != e; ++p)
        ++counts.lit[*p];
}

void block(Bits& bits, const std::uint8_t* data, std::size_t size, const Sequence* s, Counts& counts, bool last) noexcept
{
    static constexpr std::uint8_t kOrder[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
    std::uint8_t length[288 + kDistSymbols] = {}, distLength[kDistSymbols] = {};
    counts.lit[kEnd] = 1;
    Symbols litUsed(counts.lit, 288), distUsed(counts.dist, 32);
    std::uint64_t extra = 0, fixed = 3, dynamic = 3;
    for (const unsigned k : litUsed) {
        fixed += std::uint64_t(counts.lit[k]) * fixedLength(k);
        extra += std::uint64_t(counts.lit[k]) * (k > kEnd ? kLengthExtra[k - kEnd - 1] : 0);
    }
    for (const unsigned k : distUsed) {
        fixed += std::uint64_t(counts.dist[k]) * 5;
        extra += std::uint64_t(counts.dist[k]) * distExtra(k);
    }
    std::uint16_t runs[kLitLenSymbols + kDistSymbols];
    std::uint8_t runLength[19] = {};
    std::uint32_t run[19];
    unsigned lits = kLitLenSymbols, dists = kDistSymbols, runCount = 0, orders = 19;
    // (Less than the codes alone take: not tried.)
    if (fixed <= kLeastCodes) {
        dynamic = ~std::uint64_t(0);
    } else {
        codeLengths(counts.lit, litUsed, 15, length);
        codeLengths(counts.dist, distUsed, 15, distLength);
        while (lits > 257 && !length[lits - 1])
            --lits;
        while (dists > 1 && !distLength[dists - 1])
            --dists;
        // The lengths of both codes as runs: symbol, and its extra bits.
        std::memcpy(length + lits, distLength, dists);
        std::uint32_t runFreq[32] = {};
        const auto put = [&](unsigned symbol, unsigned more) {
            runs[runCount++] = std::uint16_t(symbol | more << 8);
            ++runFreq[symbol];
        };
        for (unsigned i = 0; i < lits + dists;) {
            const unsigned v = length[i];
            unsigned r = 1;
            while (i + r < lits + dists && length[i + r] == v)
                ++r;
            i += r;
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
            for (; r; --r)
                put(v, 0);
        }
        Symbols runUsed(runFreq, 32);
        codeLengths(runFreq, runUsed, 7, runLength);
        codesOf(runLength, runUsed, run);
        while (orders > 4 && !runLength[kOrder[orders - 1]])
            --orders;
        dynamic += 14 + 3 * orders;
        for (const unsigned k : runUsed)
            dynamic += std::uint64_t(runFreq[k]) * (runLength[k] + (k == 16 ? 2 : k == 17 ? 3 : k == 18 ? 7 : 0));
        for (const unsigned k : litUsed)
            dynamic += std::uint64_t(counts.lit[k]) * length[k];
        for (const unsigned k : distUsed)
            dynamic += std::uint64_t(counts.dist[k]) * distLength[k];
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
            const unsigned k = runs[i] & 0xFF;
            bits.code(run[k]);
            bits.add(runs[i] >> 8, k == 16 ? 2 : k == 17 ? 3 : k == 18 ? 7 : 0);
            bits.flush();
        }
        codesOf(length, litUsed, litCode);
        codesOf(distLength, distUsed, distCode);
        lit = litCode;
        dist = distCode;
    }

    Bits b = bits;
    for (const std::uint8_t* p = data;; ++s) {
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
        const std::uint32_t x = left > 0 ? lit[p[0]] : 0, y = left > 1 ? lit[p[1]] : 0, z = left > 2 ? lit[p[2]] : 0;
        b.code(x);
        b.code(y);
        b.code(z);
        b.flush();
        if (!q.length)
            break;
        p = stop + q.length;
        const unsigned slot = kLengthSlot[q.length], far = distSlot(q.away);
        b.code(lit[257 + slot]);
        b.add(q.length - kLengthBase[slot], kLengthExtra[slot]);
        b.code(dist[far]);
        b.add(q.away - distBase(far), distExtra(far));
    }
    b.code(lit[kEnd]);
    b.flush();
    bits = b;
}

std::size_t Deflater::run(const std::uint8_t* given, std::size_t size) noexcept
{
    std::memcpy(data, given, size);
    std::memset(data + size, 0, sizeof(this->data) - kDeflateMost);
    const unsigned rowBits = std::min(kMostRowBits, unsigned(std::bit_width(size)));
    std::memset(rows[0], 0, sizeof(std::uint32_t) << rowBits);
    std::memset(rows[1], 0, sizeof(std::uint32_t) << rowBits);
    hashAll(data, hashes, longs, size, rowBits);
    std::memset(hashes + size, 0, 6);
    std::memset(longs + size, 0, 6);  // (the places are taken by fours)
    // Four at a time: a store takes a cycle whatever its size, so the fewer the better. That is also why only every other
    // place goes into the table of sixteen bytes.
    for (std::uint64_t i = 0; i < size; i += 4) {
        std::uint64_t h, l;
        std::memcpy(&h, hashes + i, 8);
        std::memcpy(&l, longs + i, 8);
        const auto last = [&](unsigned k) {
            std::uint32_t& row = rows[0][h >> 16 * k & 0xFFFF];
            const std::uint32_t was = row;
            row = std::uint32_t(was << 16 | (i + k));
            return was;
        };
        const std::uint64_t a = last(0), b = last(1), c = last(2), d = last(3);
        std::uint32_t& one = rows[1][l & 0xFFFF];
        const std::uint64_t e = one, f = rows[1][l >> 16 & 0xFFFF];
        one = std::uint32_t(e << 16 | i);
        std::uint32_t& two = rows[1][l >> 32 & 0xFFFF];
        const std::uint64_t g = two, m = rows[1][l >> 48];
        two = std::uint32_t(g << 16 | (i + 2));
        const uint64x2_t x{a | e << 32, b | f << 32}, y{c | g << 32, d | m << 32};
        vst1q_u64(before + i, x);
        vst1q_u64(before + i + 2, y);
    }

    const std::size_t lanes = size < kOneLane ? 1 : kLanes, part = size / lanes;
    for (std::size_t k = 0; k < lanes; ++k) {
        const auto begin = std::uint32_t(part * k), end = std::uint32_t(k + 1 == lanes ? size : begin + part);
        lane[k] = {begin, begin, found[k], 0, begin, end - std::uint32_t(kTail), end, found[k]};
        counts[k] = {};
    }
    // (The processor searches for one while it waits for another.)
    if (lanes == kLanes)
        while (lane[0].at < lane[0].stop && lane[1].at < lane[1].stop && lane[2].at < lane[2].stop && lane[3].at < lane[3].stop)
            for (Lane& l : lane)
                step(data, before, l);
    for (bool more = true; more;) {
        more = false;
        for (std::size_t k = 0; k < lanes; ++k)
            if (lane[k].at < lane[k].stop) {
                step(data, before, lane[k]);
                more = true;
            }
    }
    for (std::size_t k = 0; k < lanes; ++k) {
        if (const std::uint64_t held = lane[k].held) {
            const std::uint64_t sequence = held - lane[k].written;
            std::memcpy(lane[k].next++, &sequence, 8);
            lane[k].written = std::uint32_t(held) + std::uint32_t(held >> 32 & 0xFFFF);
        }
        countSymbols(data, lane[k], counts[k]);
    }

    // The blocks: a lane goes into that of the one before it when a code for both takes no more than two would.
    Bits bits{out};
    for (std::size_t k = 0; k < lanes;) {
        const std::size_t first = k;
        Counts& all = counts[first];
        float cost = lanes == 1 ? 0 : all.bits();
        Sequence* to = sequences;
        std::uint32_t run = 0;  // the literals that no sequence has yet
        do {
            for (const Sequence* s = lane[k].first; s != lane[k].next; ++s) {
                *to = *s;
                to++->run += std::exchange(run, 0);
            }
            run += std::uint32_t(lane[k].end - lane[k].written);
            if (++k == lanes)
                break;
            Counts both = all;
            both.add(counts[k]);
            const float together = both.bits(), apart = cost + counts[k].bits() + kBlockBits;
            if (together > apart)
                break;
            all = both;
            cost = together;
        } while (true);
        *to = {run, 0, 0};
        block(bits, data + lane[first].begin, lane[k - 1].end - lane[first].begin, sequences, all, k == lanes);
    }
    bits.align();
    return std::size_t(bits.out - out);
}

}  // namespace

std::string_view deflateSmall(const std::uint8_t* data, std::size_t size) noexcept
{
    thread_local std::unique_ptr<Deflater> kept;
    if (!kept)
        kept.reset(new (std::nothrow) Deflater);
    return kept ? std::string_view(reinterpret_cast<const char*>(kept->out), kept->run(data, size)) : std::string_view();
}

std::uint32_t adler32(const std::uint8_t* data, std::size_t size) noexcept
{
    static constexpr std::uint8_t kWeights[16] = {16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1};
    constexpr std::uint32_t kPrime = 65521;
    const uint8x16_t weights = vld1q_u8(kWeights);
    std::uint32_t a = 1, b = 0;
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

std::string_view deflateSmall(const std::uint8_t*, std::size_t) noexcept { return {}; }
std::uint32_t adler32(const std::uint8_t*, std::size_t) noexcept { return 0; }

}  // namespace pechka

#endif
