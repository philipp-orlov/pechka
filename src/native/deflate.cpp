// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "deflate.hpp"

#if defined(__ARM_NEON) && defined(__aarch64__)

#include "matches.hpp"

#include <new>

namespace pechka {

namespace {

using namespace lz;

constexpr unsigned kWindow = 32768, kMaxMatch = 258;
constexpr std::size_t kMostGroups = 8;             // whose sequences are kept to make blocks of them: each of a chunk
constexpr std::size_t kBatch = kMostGroups * kChunk;
constexpr std::size_t kCopied = 64 * 1024;         // data up to this size is copied to where there are bytes around it
constexpr std::size_t kPiece = std::size_t(4) << 20;  // the most that is entered at once
constexpr unsigned kLitLenSymbols = 286, kDistSymbols = 30, kEnd = 256;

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

/// Data whose sequences are in the same block.
struct Group
{
    Counts counts;
    std::size_t size;
    const Sequence* sequences;
    const std::uint8_t* literals;
};

/// What a level does. (Those between two others that differ do what the one below does.)
constexpr Effort effortOf(int level) noexcept
{
    if (level == 1)
        return {true, 6, Effort::Nowhere};
    if (level > 6)
        return {false, 12, level == kLevelOfPixels ? Effort::Pixels : Effort::All};
    return {false, 8, level == 2 || level == 3 ? Effort::Anchors : Effort::Gaps};
}

/// What one call works with.
struct Deflater
{
    Matches<kWindow> matches;
    U32 run[kBatch / 3 + 64], length[kBatch / 3 + 64], distance[kBatch / 3 + 64];  ///< of a group
    Sequence sequences[kBatch / 3 + 8 * kMostGroups];
    std::uint8_t literals[kBatch + 64];
    Group groups[kMostGroups];
    std::uint8_t copy[kFront + kWindow + kCopied + kBack];  ///< small data and its window, for what reads past its ends
    std::uint8_t out[kBatch + 256];                         ///< (a block is a few bytes longer than its data at most)
    Sequence* to;
    std::uint8_t* lits;
    unsigned groupCount;

    void group(U32 at, U32 end, U32 bound) noexcept;
    void blocks(Bits& bits, const std::uint8_t* data, bool last) noexcept;
    void pack(std::string_view given, std::string_view window, bool last, std::string& made, const Effort& effort);
};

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
        run.code(ifNotOver(1, left, lit[p[0]], 0));
        run.code(ifNotOver(2, left, lit[p[1]], 0));
        run.code(ifNotOver(3, left, lit[p[2]], 0));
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

/// Whether the bytes and the one before them are all the same.
bool isRun(const std::uint8_t* p, U32 size) noexcept
{
    for (; size >= 16; size -= 16, p += 16)
        if (vminvq_u8(vceqq_u8(vld1q_u8(p), vld1q_u8(p - 1))) == 0)
            return false;
    for (; size; --size, ++p)
        if (*p != p[-1])
            return false;
    return true;
}

/// Makes the sequences of the data from `at` to `end`, a chunk or less; the last match may go on to `bound`.
void Deflater::group(U32 at, U32 end, U32 bound) noexcept
{
    if (groupCount) {
        const auto [size, n] = groups[groupCount - 1].counts.literals();
        if (n >= 256)
            matches.literalCost = std::clamp(U32(4 * size / n), 8u, 32u);
    }
    Group& g = groups[groupCount++];
    Counts& counts = g.counts;
    std::memset(&counts.lit, 0, sizeof counts.lit);
    std::memset(&counts.dist, 0, sizeof counts.dist);
    g.sequences = to;
    g.literals = lits;
    const U32 begin = matches.done;
    Found found{run, length, distance, lits};
    matches.find(at, end, bound, found);
    const std::size_t n = std::size_t(found.run - run);
    Sequence* s = to;
    at = begin;
    for (std::size_t i = 0; i < n; ++i) {
        U32 r = run[i], l = length[i];
        const U32 away = distance[i] - 1;
        const auto put = [&](U32 some, U32 away) __attribute__((always_inline)) {
            const std::uint8_t slot = kLengthSlot[some], far = std::uint8_t(distSlot(away));
            ++counts.lit[257 + slot];
            ++counts.dist[far];
            *s++ = {std::uint16_t(r), std::uint16_t(some), std::uint16_t(away), slot, far};
        };
        if (l > kMaxMatch) [[unlikely]] {
            // Many, of which each says its distance: that is 1 where it says the least and all bytes are the same.
            const std::uint8_t* p = matches.data + at + r;
            for (at += r + l; l; r = 0) {
                const U32 some = l <= kMaxMatch ? l : std::min(kMaxMatch, l - 3);
                put(some, away && isRun(p, some) ? 0 : away);
                p += some;
                l -= some;
            }
            continue;
        }
        at += r + l;
        put(l, away);
    }
    // What is left are literals, unless the match goes on.
    if (matches.done < end) {
        const U32 rest = end - matches.done;
        std::memcpy(found.literal, matches.data + matches.done, rest);
        found.literal += rest;
        *s++ = {std::uint16_t(rest), 0, 0, 0, 0};
        matches.done = end;
    }
    g.size = matches.done - begin;
    for (const std::uint8_t* p = lits; p != found.literal; ++p)
        ++counts.lit[*p];
    to = s;
    lits = found.literal;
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

void Deflater::pack(std::string_view given, std::string_view window, bool last, std::string& made, const Effort& effort)
{
    to = sequences;
    lits = literals;
    groupCount = 0;
    Bits bits{out};
    window = window.substr(window.size() - std::min<std::size_t>(window.size(), kWindow));
    do {
        // (What is small, or has its window elsewhere, is copied: later parts of the same data have theirs before them.)
        const bool apart = !window.empty() && window.data() + window.size() != given.data(), copied = apart || (given.size() <= kCopied && window.empty());
        const std::size_t size = std::min(given.size(), copied ? kCopied : kPiece);
        const auto* bytes = reinterpret_cast<const std::uint8_t*>(given.data());
        if (copied) {
            std::uint8_t* const room = copy + kFront;
            std::memset(copy, 0, kFront);
            if (!window.empty())
                std::memcpy(room, window.data(), window.size());
            std::memcpy(room + window.size(), bytes, size);
            std::memset(room + window.size() + size, 0, kBack);
            bytes = room + window.size();
        }
        const std::uint8_t* from = reinterpret_cast<const std::uint8_t*>(given.data());  // what is not written yet
        const U32 begin = matches.enter(bytes, size, window.size(), copied, size == given.size(), effort), end = begin + U32(size);
        given.remove_prefix(size);
        for (U32 at = begin; at < end; at += kBatch) {
            const U32 stop = std::min<U32>(end, at + kBatch);
            for (U32 chunk = at; chunk < stop; chunk += kChunk)
                group(chunk, std::min(chunk + kChunk, stop), stop);
            blocks(bits, from, stop == end && given.empty() && last);
            from += stop - at;
            made.append(reinterpret_cast<const char*>(out), bits.out - out);
            bits.out = out;
        }
        window = std::string_view(given.data() - std::min<std::size_t>(size, kWindow), std::min<std::size_t>(size, kWindow));
    } while (!given.empty());
    if (last) {
        bits.align();
    } else {
        // (An empty block with no code: the next part begins at a byte.)
        bits.add(0, 3);
        bits.align();
        std::memcpy(bits.out, "\0\0\xff\xff", 4);
        bits.out += 4;
    }
    made.append(reinterpret_cast<const char*>(out), bits.out - out);
}

}  // namespace

bool deflate(std::string_view data, std::string_view window, bool last, std::string& out, int level)
{
    thread_local std::unique_ptr<Deflater> kept;
    if (!kept)
        kept.reset(new (std::nothrow) Deflater);
    if (!kept || !kept->matches.good())
        return false;
    kept->pack(data, window, last, out, effortOf(level));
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

bool deflate(std::string_view, std::string_view, bool, std::string&, int) { return false; }
std::uint32_t adler32(std::string_view, std::uint32_t) noexcept { return 0; }

}  // namespace pechka

#endif
