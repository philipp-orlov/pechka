// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The search for matches of the encoders of our own (zstd, deflate). It works in passes over some KB of the data: each pass does one
// step for many places, with next to no branch on what the data is. (For NEON only: see `kHasZstdEncoder`, `kHasDeflate`.)
#pragma once

#include <arm_neon.h>

#include <algorithm>
#include <array>
#include <bit>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string_view>
#include <utility>

#include "sys/vm.hpp"

namespace pechka::lz {

using Byte = std::uint8_t;
using U32 = std::uint32_t;
using U64 = std::uint64_t;

constexpr U32 kChunk = 16 * 1024;           // the data of one round of passes
constexpr std::size_t kPlaces = kChunk + 64, kAnchors = kChunk / 2 + 64;
constexpr U32 kFront = 16, kBack = 128;     // bytes before and after a place that a pass can read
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

// ----------------------------------------------------------- matches ---

/// What a level does.
struct Effort
{
    bool sparse;    ///< fewer anchors
    unsigned many;  ///< the bytes that the first table goes by
    /// Where the second table looks, which goes by 4 bytes: nowhere, but after data with few matches; at the anchors; and at all
    /// places too that no match of the first one has; at all places, as the first one, which then goes by 12 bytes; and so for the
    /// rows of pictures, but by 5 bytes, and with no first table after data that has short matches only.
    enum { Nowhere, Anchors, Gaps, All, Pixels } fours;
};
constexpr U32 kFours = 0x9E3779B1u;

/// Where sequences go: a run of literals, then a match of a length at a distance. And the literals of them all.
struct Found
{
    U32 *run, *length, *distance;
    Byte* literal;
};

/// The matches of a part of the data, no further away than `Window`.
template <U32 Window> class Matches
{
public:
    /// Whether there was memory for the tables.
    bool good() const noexcept { return tables_.get() != nullptr; }
    /// The next part: `size` bytes, after `window` bytes that are before them in memory. There can be read `kFront` bytes before these
    /// and `kBack` after the part when it is `padded`. `last`: what is after it cannot be read.
    /// The place of its first byte.
    U32 enter(const Byte* data, std::size_t size, std::size_t window, bool padded, bool last, const Effort& effort) noexcept;
    /// Adds the sequences of the data from `at` to `to`, a chunk or less; no match goes further than `bound`.
    void find(U32 at, U32 to, U32 bound, Found& found) noexcept;

    const Byte* data = nullptr;  ///< with a place added: its byte
    U32 done = 0;                ///< what the sequences reach
    /// What a literal takes, in quarters of a bit: the coder says it after some data.
    U32 literalCost = 23;

private:
    template <int Width, bool Bytes = false> std::size_t anchors(U32 begin, U32 end) noexcept;
    std::size_t anchors(U32 begin, U32 end) noexcept { return effort_.sparse ? anchors<2>(begin, end) : anchors<1>(begin, end); }
    template <bool Second> void look(std::size_t n) noexcept;
    template <bool Second> std::size_t candidates(std::size_t n) noexcept;
    std::size_t gaps(std::size_t n, U32 at, U32 end) noexcept;
    std::size_t all(U32 begin, U32 end, bool only) noexcept
    {
        return effort_.fours == Effort::All ? all<4, false>(begin, end, only) : short_ ? all<5, true>(begin, end, only) : all<5, false>(begin, end, only);
    }
    template <unsigned Bytes, bool Alone> std::size_t all(U32 begin, U32 end, bool only) noexcept;
    void lookFours(std::size_t n) noexcept;
    std::size_t candidatesOfFours(std::size_t n, std::size_t set) noexcept;
    std::size_t merge(std::size_t n, std::size_t m) noexcept;
    bool inRows(std::size_t n) noexcept;
    bool follow(U32 at, U32 to, U32 bound, Found& found) noexcept;
    U32 costOf(const Found& from, const Found& to) const noexcept;
    std::size_t runs(U32 at, U32 to, U32 bound) noexcept;
    void proceed(U32 bound, Found& found) noexcept;
    void search(U32 at, U32 to, U32 bound, Found& found, std::size_t n = 0) noexcept;
    template <bool Short = false> std::size_t compare(std::size_t first, std::size_t n, U32 end) noexcept;
    std::size_t further(std::size_t n) noexcept;
    void choose(std::size_t n, Found& found) noexcept;

    static constexpr U32 kSequence = 30;  // in quarters of a bit, about: a sequence with a distance of 1
    static constexpr unsigned kTableBits = Window > 32768 ? 16 : 15;  // the most of their sizes
    static constexpr std::size_t kTableBytes = (std::size_t(2) << kTableBits) * sizeof(U32);
    // The tables: the last place with a hash. The places go on from one part to the next, so that what is there of another one is too
    // far away; from time to time the tables are cleared. Backed by sys::vmMap (zero-filled lazily by the OS, no malloc retention).
    struct TableMap
    {
        sys::VmRegion region = sys::tryVmMap(kTableBytes);
        TableMap() noexcept
        {
            if (region.base)
                sys::vmAdviseNoHuge(region.base, region.bytes);
        }
        ~TableMap() noexcept
        {
            if (region.base)
                sys::vmUnmap(region.base, region.bytes);
        }
        TableMap(const TableMap&) = delete;
        TableMap& operator=(const TableMap&) = delete;
        U32* get() const noexcept { return static_cast<U32*>(region.base); }
        U32& operator[](std::size_t i) const noexcept { return get()[i]; }
    } tables_;
    U32 next_ = 0;         ///< the first place for the next part
    U32 begin_ = 0;        ///< the first place that a match can be compared from
    U32 beginSecond_ = 0;  ///< the same for the second table
    U32 stop_ = 0;         ///< the places before it can be looked at
    U32 bound_ = 0;        ///< no match goes further
    Effort effort_{};
    unsigned bits_ = 0;  ///< the tables' size
    U32 last_ = 0;       ///< the distance of the last match
    U32 lastButOne_ = 0;    ///< the one before that
    bool rows_ = false;  ///< many matches of the data before had the same distance
    int wait_ = 0, waited_ = 0;  ///< for so many chunks that look like rows `follow` is not tried, as it was no better before
    bool lean_ = false;  ///< there were few matches in the data before
    bool without_ = false;  ///< see `anchors`
    bool poor_ = false;  ///< there were next to no matches in the data before
    bool short_ = false;    ///< `Pixels`: the matches of the data before were short ones
    // A round.
    struct Four
    {
        U32 at, end, rank, unused;
    } four_[kPlaces];
    uint32x4_t entry_[kPlaces], old_[kPlaces];
    U32 rank_[kPlaces], merged_[4 * kPlaces];
    U32 anchor_[kAnchors], foundFirst_[kAnchors], foundSecond_[kAnchors], far_[kPlaces], before_[kPlaces], chosen_[kPlaces];
    U32 runFrom_[kChunk / 128 + 2], runTo_[kChunk / 128 + 2];
    int first_[kPlaces], end_[kPlaces], saves_[kPlaces];
    /// What the tables found: places, and how far before each the same is. Then where the matches begin and end.
    struct
    {
        U32 at[kPlaces], away[kPlaces], from[kPlaces], to[kPlaces];
    } set_;
};

/// The anchors: the places where the difference of a byte and the next one is less than at the `Width` places before and not more
/// than at those after. (`Bytes`: that of the bytes themselves.) The same text has the same anchors, wherever it is, and no two of
/// them are neighbors. `without_`: 64 bytes had none, as in a run of 128 bytes that are the same.
template <U32 Window> template <int Width, bool Bytes> std::size_t Matches<Window>::anchors(U32 begin, U32 end) noexcept
{
    static constexpr Byte kBits[16] = {1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128};
    const uint8x16_t bits = vld1q_u8(kBits);
    const uint32x4_t eight = vdupq_n_u32(8);
    const auto value = [&](U32 at) {
        const uint8x16_t v = vld1q_u8(data + at);
        return vreinterpretq_s8_u8(Bytes ? v : vsubq_u8(v, vld1q_u8(data + at + 1)));
    };
    // The least of a value and the ones after it, `Width` in all.
    const auto least = [](int8x16_t v, int8x16_t next) { return Width == 1 ? v : vminq_s8(v, vextq_s8(v, next, 1)); };
    U32* to = anchor_;
    unsigned without = 0;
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
        const U64 mask = vget_lane_u64(vreinterpret_u64_u8(masks), 0);
        without += mask == 0;
        const U64 ends = vget_lane_u64(vreinterpret_u64_u8(vcnt_u8(masks)), 0) * 0x0101010101010101u;
        uint32x4_t from = base;
        for (unsigned k = 0; k < 8; ++k, from = vaddq_u32(from, eight)) {
            const uint16x4_t places = vld1_u16(kPlacesOf[mask >> 8 * k & 255].data());
            vst1q_u32(to + (ends << 8 >> 8 * k & 255), vaddw_u16(from, places));
        }
        to += ends >> 56;
    }
    while (to != anchor_ && to[-1] >= end)
        --to;
    without_ = without != 0;
    if (std::size_t(to - anchor_) < (end - begin) / 64) [[unlikely]] {
        // (Where all these differences are the same there is none.)
        if constexpr (!Bytes)
            return anchors<Width, true>(begin, end);
    }
    return std::size_t(to - anchor_);
}

/// Puts the anchors in the tables: `foundFirst_` and `foundSecond_` say how far before each the one was that was there, if they have
/// the same tag.
template <U32 Window> template <bool Second> void Matches<Window>::look(std::size_t n) noexcept
{
    const unsigned right = 64 - bits_ - (32 - kPlaceBits);
    const U64 many = 0x9E3779B185EBCA87u << (64 - 8 * effort_.many);
    U32 *const table = tables_.get(), *const table2 = table + (std::size_t(1) << kTableBits), *const found = own(foundFirst_), *const found2 = own(foundSecond_);
    const U32* const anchor = own(anchor_);
    const Byte* const data = this->data;
    for (std::size_t i = 0; i < n; ++i) {
        const U32 at = anchor[i];
        const U64 x = load<U64>(data + at);
        const U32 h = U32(x * many >> right), entry = h << kPlaceBits | at;
        found[i] = entry - std::exchange(table[h >> (32 - kPlaceBits)], entry);
        if constexpr (Second) {
            const U32 h2 = U32(x) * kFours >> (kPlaceBits - bits_), entry2 = h2 << kPlaceBits | at;
            found2[i] = entry2 - std::exchange(table2[h2 >> (32 - kPlaceBits)], entry2);
        }
    }
}

/// The places where the tables found something: of those one after another with the same distance the first one, as the others are
/// in its match.
template <U32 Window> template <bool Second> std::size_t Matches<Window>::candidates(std::size_t n) noexcept
{
    for (unsigned k = 0; k < 4; ++k)
        foundFirst_[n + k] = foundSecond_[n + k] = ~0u;
    const uint32x4_t window = vdupq_n_u32(Window), begin = vdupq_n_u32(begin_), beginSecond = vdupq_n_u32(beginSecond_);
    const uint32x4_t less = vdupq_n_u32(~0u);
    uint32x4_t before = less;
    std::size_t c = 0;
    for (std::size_t i = 0; i < n; i += 4) {
        const uint32x4_t a = vld1q_u32(anchor_ + i), most = vminq_u32(window, vsubq_u32(a, begin));
        uint32x4_t d = vld1q_u32(foundFirst_ + i);
        uint32x4_t in = vcltq_u32(vaddq_u32(d, less), most);
        if constexpr (Second) {
            const uint32x4_t d2 = vld1q_u32(foundSecond_ + i), in2 = vcltq_u32(vaddq_u32(d2, less), vminq_u32(window, vsubq_u32(a, beginSecond)));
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

/// The places from `at` to `end` that are in none of the matches, as fours. (And `before_` is made ready for `candidatesOfFours`.)
template <U32 Window> std::size_t Matches<Window>::gaps(std::size_t n, U32 at, U32 end) noexcept
{
    static constexpr U32 kStep[4] = {4, 0, 0, 0};
    const uint32x4_t step = vld1q_u32(kStep);
    const U32 *const froms = own(set_.from), *const tos = own(set_.to);
    U32* const befores = own(before_);
    Four* const fours = own(four_);
    std::size_t c = 0;
    for (std::size_t i = 0; i <= n; ++i) {
        const U32 to = i < n ? std::min(froms[i], end) : end;
        befores[i] = 0;
        const int size = int(to - at);
        uint32x4_t four = vsetq_lane_u32(U32(i), vsetq_lane_u32(to, vdupq_n_u32(at), 1), 2);
        for (int k = 0;;) {
            vst1q_u32(&fours[c + k].at, four);
            four = vaddq_u32(four, step);
            vst1q_u32(&fours[c + k + 1].at, four);
            four = vaddq_u32(four, step);
            k += 2;
            if (4 * k >= size) [[likely]]
                break;
        }
        c += unsigned((size + 3) & ~(size >> 31)) / 4;
        at = tos[i];
    }
    return c;
}

/// Puts the fours in the second table.
template <U32 Window> void Matches<Window>::lookFours(std::size_t n) noexcept
{
    static constexpr Byte kFirst[16] = {0, 1, 2, 3, 1, 2, 3, 4, 2, 3, 4, 5, 3, 4, 5, 6};
    const uint8x16_t bytes = vld1q_u8(kFirst);
    const int32x4_t right = vdupq_n_s32(int(bits_) + 32 - int(kPlaceBits) - 32);
    const uint32x4_t iota = vld1q_u32(kIota);
    U32* const table = own(tables_.get() + (std::size_t(1) << kTableBits));
    const Four* const fours = own(four_);
    uint32x4_t* const entries = own(entry_);
    U32* old = reinterpret_cast<U32*>(own(old_));
    const Byte* const data = this->data;
    for (std::size_t i = 0; i < n; ++i, old += 4) {
        const uint32x4_t v = vshlq_u32(vmulq_n_u32(vreinterpretq_u32_u8(vqtbl1q_u8(vld1q_u8(data + fours[i].at), bytes)), kFours), right);
        const uint32x4_t entry = vsliq_n_u32(vaddq_u32(vld1q_dup_u32(&fours[i].at), iota), v, kPlaceBits), index = vshrq_n_u32(v, 32 - kPlaceBits);
        entries[i] = entry;
        const U64 i0 = vgetq_lane_u64(vreinterpretq_u64_u32(index), 0), i1 = vgetq_lane_u64(vreinterpretq_u64_u32(index), 1);
        const U64 e0 = vgetq_lane_u64(vreinterpretq_u64_u32(entry), 0), e1 = vgetq_lane_u64(vreinterpretq_u64_u32(entry), 1);
        const U32 a = std::exchange(table[U32(i0)], U32(e0)), b = std::exchange(table[i0 >> 32], U32(e0 >> 32));
        const U32 c = std::exchange(table[U32(i1)], U32(e1)), d = std::exchange(table[i1 >> 32], U32(e1 >> 32));
        old[0] = a;
        old[1] = b;
        old[2] = c;
        old[3] = d;
    }
}

/// The places of the fours where the second table found something, behind the first `set` ones. How many come before the match of the
/// first table with a number is in `before_`.
template <U32 Window> std::size_t Matches<Window>::candidatesOfFours(std::size_t n, std::size_t set) noexcept
{
    const uint32x4_t window = vdupq_n_u32(Window), first = vdupq_n_u32(begin_), iota = vld1q_u32(kIota), less = vdupq_n_u32(~0u);
    uint32x4_t before = less;
    const Four* const fours = own(four_);
    U32 *const ats = own(set_.at + set), *const aways = own(set_.away + set), *const ranks = own(rank_), *const starts = own(before_);
    std::size_t c = 0;
    for (std::size_t i = 0; i < n; ++i) {
        const uint32x4_t four = vld1q_u32(&fours[i].at), at = vaddq_u32(vdupq_laneq_u32(four, 0), iota), d0 = vsubq_u32(entry_[i], old_[i]);
        // (Not 0 either: a place of two fours.)
        const uint32x4_t in = vandq_u32(vcltq_u32(vaddq_u32(d0, less), vminq_u32(window, vsubq_u32(at, first))), vcltq_u32(at, vdupq_laneq_u32(four, 1))), d = vornq_u32(d0, in);
        const unsigned m = laneMask(vbicq_u32(in, vceqq_u32(d, vextq_u32(before, d, 3))));
        before = d;
        const uint8x16_t order = orderOf(m);
        keep(ats + c, at, order);
        keep(aways + c, d, order);
        vst1q_u32(ranks + c, vdupq_laneq_u32(four, 2));
        c += kCount[m];
        starts[fours[i].rank] = U32(c);
    }
    return c;
}

/// The `n` matches of the first table and the `m` ones of the second one behind them, in order.
template <U32 Window> std::size_t Matches<Window>::merge(std::size_t n, std::size_t m) noexcept
{
    U32* const to = own(merged_);
    const auto put = [&](std::size_t o, std::size_t i) __attribute__((always_inline)) {
        to[4 * o] = set_.from[i];
        to[4 * o + 1] = set_.to[i];
        to[4 * o + 2] = set_.away[i];
    };
    for (std::size_t i = 0; i < m; ++i)
        put(i + rank_[i], n + i);
    U32 most = 0;
    for (std::size_t i = 0; i < n; ++i) {
        most = std::max(most, before_[i]);
        put(i + most, i);
    }
    for (std::size_t i = 0; i < n + m; i += 4) {
        const uint32x4x4_t v = vld4q_u32(to + 4 * i);
        vst1q_u32(set_.from + i, v.val[0]);
        vst1q_u32(set_.to + i, v.val[1]);
        vst1q_u32(set_.away + i, v.val[2]);
    }
    return n + m;
}

/// All places from `begin` to `end` go into both tables, and those where these found something are kept (`only`: they go in only).
/// The second table goes by `Bytes`; `Alone`: there is no first one.
template <U32 Window> template <unsigned Bytes, bool Alone> std::size_t Matches<Window>::all(U32 begin, U32 end, bool only) noexcept
{
    static constexpr Byte kFirst[16] = {0, 1, 2, 3, 1, 2, 3, 4, 2, 3, 4, 5, 3, 4, 5, 6};
    constexpr std::size_t kAtOnce = 1024;
    uint32x4_t entry[2][kAtOnce / 4], old[2][kAtOnce / 4];
    const uint8x16_t bytes = vld1q_u8(kFirst), more = vaddq_u8(bytes, vdupq_n_u8(4));
    const int32x4_t right = vdupq_n_s32(int(bits_) + 32 - int(kPlaceBits) - 32);
    const uint32x4_t iota = vld1q_u32(kIota), window = vdupq_n_u32(Window), first = vdupq_n_u32(begin_), stop = vdupq_n_u32(end), less = vdupq_n_u32(~0u);
    U32 *const table = tables_.get(), *const table2 = table + (std::size_t(1) << kTableBits);
    uint32x4_t before = less;
    std::size_t c = 0;
    for (U32 from = begin; from < end; from += kAtOnce) {
        const std::size_t n = (std::min<U32>(end - from, kAtOnce) + 3) / 4;
        for (std::size_t i = 0; i < n; ++i) {
            const U32 at = from + U32(4 * i);
            const uint8x16_t x = vld1q_u8(data + at), x8 = vld1q_u8(data + at + 8);
            const auto lanes = [](uint8x16_t v, uint8x16_t order) { return vreinterpretq_u32_u8(vqtbl1q_u8(v, order)); };
            const uint32x4_t four = vmulq_n_u32(lanes(x, bytes), kFours), eight = vmlaq_n_u32(four, lanes(x, more), 0x85EBCA77u);
            const uint32x4_t twelve = vmlaq_n_u32(eight, lanes(x8, bytes), 0xC2B2AE3Du), place = vaddq_u32(vdupq_n_u32(at), iota);
            const auto look = [&](uint32x4_t h, U32* t, unsigned k) __attribute__((always_inline)) {
                const uint32x4_t v = vshlq_u32(h, right), e = vsliq_n_u32(place, v, kPlaceBits), index = vshrq_n_u32(v, 32 - kPlaceBits);
                entry[k][i] = e;
                const U64 i0 = vgetq_lane_u64(vreinterpretq_u64_u32(index), 0), i1 = vgetq_lane_u64(vreinterpretq_u64_u32(index), 1);
                const U64 e0 = vgetq_lane_u64(vreinterpretq_u64_u32(e), 0), e1 = vgetq_lane_u64(vreinterpretq_u64_u32(e), 1);
                U32* const o = reinterpret_cast<U32*>(old[k] + i);
                o[0] = std::exchange(t[U32(i0)], U32(e0));
                o[1] = std::exchange(t[i0 >> 32], U32(e0 >> 32));
                o[2] = std::exchange(t[U32(i1)], U32(e1));
                o[3] = std::exchange(t[i1 >> 32], U32(e1 >> 32));
            };
            if constexpr (!Alone)
                look(twelve, table, 0);
            look(Bytes == 4 ? four : vmlaq_n_u32(four, lanes(x, vaddq_u8(bytes, vdupq_n_u8(Bytes - 4))), 0x85EBCA77u), table2, 1);
        }
        if (only)
            continue;
        for (std::size_t i = 0; i < n; ++i) {
            const uint32x4_t at = vaddq_u32(vdupq_n_u32(from + U32(4 * i)), iota), reach = vminq_u32(window, vsubq_u32(at, first));
            // (Not 0 either: a place that two calls put in.)
            uint32x4_t in = vdupq_n_u32(0), d = in;
            for (unsigned k = 2; k-- != unsigned(Alone);) {
                const uint32x4_t away = vsubq_u32(entry[k][i], old[k][i]), some = vcltq_u32(vaddq_u32(away, less), reach);
                d = vbslq_u32(some, away, d);
                in = vorrq_u32(in, some);
            }
            in = vandq_u32(in, vcltq_u32(at, stop));
            d = vornq_u32(d, in);
            const unsigned m = laneMask(vbicq_u32(in, vceqq_u32(d, vextq_u32(before, d, 3))));
            before = d;
            const uint8x16_t order = orderOf(m);
            keep(set_.at + c, at, order);
            keep(set_.away + c, d, order);
            c += kCount[m];
        }
    }
    return c;
}

/// Where the `n` matches from the one with the number `begin` on begin and end. The number after the last one. (`Short`: less is
/// compared at once.)
template <U32 Window> template <bool Short> std::size_t Matches<Window>::compare(std::size_t begin, std::size_t n, U32 end) noexcept
{
    if (n == 0)
        return 0;
    static constexpr Byte kBefore[16] = {15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0}, kAfter[16] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15};
    const uint8x16_t b0 = vld1q_u8(kBefore), a0 = vld1q_u8(kAfter), a1 = vaddq_u8(a0, vdupq_n_u8(16)), a2 = vaddq_u8(a0, vdupq_n_u8(32));
    const uint32x4_t low = vdupq_n_u32(255), all = vdupq_n_u32(Short ? 16 : kAhead), behind = vdupq_n_u32(kBehind), least = vdupq_n_u32(begin_), stop = vdupq_n_u32(end), four = vdupq_n_u32(4);
    n += begin;
    for (unsigned k = 0; k < 3; ++k) {
        set_.at[n + k] = set_.at[n - 1];
        set_.away[n + k] = set_.away[n - 1];
    }
    // A byte of a lane has the first place that differs of 16, or 255: the lowest one of those before, the others of those after. (Or
    // of 8: two of those before, two of those after.)
    const auto differs = [&](std::size_t i) {
        const Byte *const p = data + set_.at[i], *const q = p - set_.away[i];
        const auto at = [&](std::ptrdiff_t k, uint8x16_t places) { return vorrq_u8(vceqq_u8(vld1q_u8(p + k), vld1q_u8(q + k)), places); };
        const uint8x16_t near = vpminq_u8(at(-16, b0), at(0, a0));
        if constexpr (Short)
            return near;
        else
            return vpminq_u8(near, vpminq_u8(at(16, a1), at(32, a2)));
    };
    std::size_t f = 0;
    uint32x4_t index = vaddq_u32(vld1q_u32(kIota), vdupq_n_u32(U32(begin)));
    for (std::size_t i = begin; i < n; i += 4, index = vaddq_u32(index, four)) {
        const uint8x16_t bytes = vpminq_u8(vpminq_u8(differs(i), differs(i + 1)), vpminq_u8(differs(i + 2), differs(i + 3)));
        const uint32x4_t v = vreinterpretq_u32_u8(bytes);
        const uint8x16_t one = vreinterpretq_u8_u32(vshrq_n_u32(v, 8)), two = vreinterpretq_u8_u32(vshrq_n_u32(v, 16)), three = vreinterpretq_u8_u32(vshrq_n_u32(v, 24));
        const uint8x16_t before = Short ? vminq_u8(bytes, one) : bytes, after = Short ? vminq_u8(two, three) : vminq_u8(vminq_u8(one, two), three);
        const uint32x4_t length = vminq_u32(vandq_u32(vreinterpretq_u32_u8(after), low), all), at = vld1q_u32(set_.at + i);
        // (Before the first place there may be bytes that are not of the data.)
        const uint32x4_t most = vminq_u32(behind, vsubq_u32(vsubq_u32(at, vld1q_u32(set_.away + i)), least));
        vst1q_u32(set_.from + i, vsubq_u32(at, vminq_u32(vandq_u32(vreinterpretq_u32_u8(before), low), most)));
        vst1q_u32(set_.to + i, vminq_u32(vaddq_u32(at, length), stop));
        const unsigned m = laneMask(vceqq_u32(length, all));
        keep(far_ + f, index, orderOf(m));
        f += kCount[m];
    }
    // The long ones.
    U32 reach = 0, away = 0;
    int left = 8 * int(kChunk);  // (so many bytes are compared again for matches in one another)
    for (std::size_t k = 0; k < f && far_[k] < n; ++k) {
        const U32 i = far_[k], d = set_.away[i];
        U32 t = set_.to[i];
        if (t < reach && (d == away || left < 0))
            continue;  // (in the match of another one)
        for (; t < end; t += 16) {
            const uint8x16_t same = vceqq_u8(vld1q_u8(data + t), vld1q_u8(data + t - d));
            if (const U64 x = ~vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(same), 4)), 0)) {
                t += unsigned(std::countr_zero(x)) / 4;
                break;
            }
        }
        left -= int(t - set_.to[i]);
        set_.to[i] = t = std::min(t, end);
        if (t > reach) {
            reach = t;
            away = d;
        }
    }
    return n;
}

/// Those that end after all the ones before them.
template <U32 Window> std::size_t Matches<Window>::further(std::size_t n) noexcept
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

/// Whether many of the `n` matches have the same distance, as in data with rows.
template <U32 Window> bool Matches<Window>::inRows(std::size_t n) noexcept
{
    constexpr std::size_t kSome = 32, kVotes = 4;
    if (n < 8)
        return false;
    U32 some[kSome];
    for (std::size_t i = 0; i < kSome; ++i)
        some[i] = set_.away[i * n / kSome];
    U32 most = 0;
    for (const U32 one : some) {
        uint32x4_t c = vdupq_n_u32(0);
        for (std::size_t i = 0; i < kSome; i += 4)
            c = vsubq_u32(c, vceqq_u32(vld1q_u32(some + i), vdupq_n_u32(one)));
        most = std::max(most, vaddvq_u32(c));
    }
    return most >= kVotes;
}

/// The search for data with rows, one place after another: at each it tries the last distance, which mostly goes on behind a byte that
/// is not the same, and then the first table. Whether the next data is to be searched so too.
template <U32 Window> bool Matches<Window>::follow(U32 at, U32 to, U32 bound, Found& found) noexcept
{
    const unsigned right = 64 - bits_ - (32 - kPlaceBits);
    const U64 many = 0x9E3779B185EBCA87u << (64 - 8 * effort_.many);
    U32* const table = tables_.get();
    const Byte* const data = this->data;
    const auto enter = [&](U32 p) {
        const U32 h = U32(load<U64>(data + p) * many >> right), entry = h << kPlaceBits | p;
        return entry - std::exchange(table[h >> (32 - kPlaceBits)], entry);
    };
    U32 p = std::max({at, done, begin_ + 1}), last = last_, before = lastButOne_, again = 0, all = 0;
    if (last - 1 >= p - begin_)
        last = 1;
    if (before - 1 >= p - begin_)
        before = 1;
    const auto put = [&](U32 from, U32 end, U32 away) {
        while (end + 16 <= bound) {
            const uint8x16_t same = vceqq_u8(vld1q_u8(data + end), vld1q_u8(data + end - away));
            const U64 x = ~vget_lane_u64(vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(same), 4)), 0);
            end += x ? unsigned(std::countr_zero(x)) / 4 : 16;
            if (x)
                break;
        }
        end = std::min(end, bound);
        const U32 run = from - done;
        vst1q_u8(found.literal, vld1q_u8(data + done));
        if (run > 16)
            std::memcpy(found.literal + 16, data + done + 16, run - 16);
        found.literal += run;
        *found.run++ = run;
        *found.length++ = end - from;
        *found.distance++ = away;
        done = p = end;
        ++all;
    };
    while (p < to) {
        U32 from = p + 1, away = last;
        if (load<U32>(data + p + 1) == load<U32>(data + p + 1 - last)) {
            enter(p);
            ++again;
        } else {
            away = enter(p);
            if (away - 1 >= std::min(Window, p - begin_) || load<U32>(data + p) != load<U32>(data + p - away)) {
                p += 1 + ((p - done) >> 6);
                continue;
            }
            from = p;
            while (from > done && from - away > begin_ && data[from - 1] == data[from - 1 - away])
                --from;
        }
        if (from + 4 > bound)
            break;
        put(from, (from > p ? from : p) + 4, away);
        if (away != last)
            before = std::exchange(last, away);
        if (p < to)
            enter(p - 2);
        while (p < to && p + 4 <= bound && load<U32>(data + p) == load<U32>(data + p - before)) {
            enter(p);
            std::swap(last, before);
            put(p, p + 4, last);
            ++again;
        }
    }
    last_ = last;
    lastButOne_ = before;
    // (In a deflate stream the last distance again saves less.)
    return again >= all / (Window > 32768 ? 6 : 2);
}

/// Runs of one byte from `at` on, that go on to `bound` at most: those of 128 bytes or more, as short ones have a table's match. How many there are.
template <U32 Window> std::size_t Matches<Window>::runs(U32 at, U32 to, U32 bound) noexcept
{
    const auto same = [&](U32 p) { return vceqq_u8(vld1q_u8(data + p), vld1q_u8(data + p - 1)); };
    std::size_t c = 0;
    // (One of 127 bytes that are the one before has 64 of them at one of these places.)
    for (at = std::max(at, begin_ + 1); at < to; at += 64) {
        if (vminvq_u8(vandq_u8(vandq_u8(same(at), same(at + 16)), vandq_u8(same(at + 32), same(at + 48)))) == 0) [[likely]]
            continue;
        U32 from = at, end = at + 64;
        for (const U32 least = std::max({begin_ + 1, done, c ? runTo_[c - 1] : 0}); from > least && data[from - 1] == data[from - 2];)
            --from;
        for (; end < bound && vminvq_u8(same(end)); end += 16) {
        }
        for (; end < bound && data[end] == data[end - 1]; ++end) {
        }
        end = std::min(end, bound);
        if (end < from + 128)
            continue;
        runFrom_[c] = from;
        runTo_[c++] = end;
        at += (end - at) / 64 * 64 - 64;
    }
    return c;
}

/// Makes sequences of the matches that save most together: a match saves what its bytes would take as literals, less what its
/// sequence takes, and has only the bytes that no other one has.
template <U32 Window> void Matches<Window>::choose(std::size_t n, Found& found) noexcept
{
    if (n == 0)
        return;
    const uint32x4_t begin = vdupq_n_u32(done);
    const uint32x4_t fixed = vdupq_n_u32(kSequence + 4 * 31);
    for (std::size_t i = 0; i < n; i += 4) {
        const uint32x4_t from = vmaxq_u32(vld1q_u32(set_.from + i), begin), to = vld1q_u32(set_.to + i);
        const uint32x4_t cost = vsubq_u32(fixed, vshlq_n_u32(vclzq_u32(vld1q_u32(set_.away + i)), 2));
        const uint32x4_t first = vmulq_n_u32(from, literalCost), end = vmulq_n_u32(to, literalCost);
        vst1q_u32(set_.from + i, from);
        vst1q_s32(first_ + i, vreinterpretq_s32_u32(first));
        vst1q_s32(end_ + i, vreinterpretq_s32_u32(end));
        vst1q_s32(saves_ + i, vreinterpretq_s32_u32(vsubq_u32(vsubq_u32(end, first), cost)));
    }
    // The most that matches save of which one is the last, and where it ends, in the same unit: they save less by each literal before
    // that. A match goes by the last three, and by the best one of all others.
    struct Last
    {
        int saves, end;
        U32 which;
        /// What a match that begins at `at` takes from it: 0 or less.
        int lost(int at) const noexcept { return (at - end) & ((at - end) >> 31); }
        void orBetter(const Last& b) noexcept
        {
            asm("cmp %w0, %w3\n\tcsel %w0, %w0, %w3, ge\n\tcsel %w1, %w1, %w4, ge\n\tcsel %w2, %w2, %w5, ge" : "+&r"(saves), "+&r"(end), "+&r"(which) : "r"(b.saves), "r"(b.end), "r"(b.which) : "cc");
        }
    };
    constexpr U32 kNone = ~0u;
    const Last none{0, int(done * literalCost), kNone};
    Last one = none, two = none, three = none, best = none;
    const int *const firsts = own(first_), *const ends = own(end_), *const saves = own(saves_);
    U32* const befores = own(before_);
    for (std::size_t i = 0; i < n; ++i) {
        const int at = firsts[i], own = saves[i];
        int most = best.saves + best.lost(at);
        U32 which = best.which;
        const auto orBetter = [&](int v, U32 w) __attribute__((always_inline)) {
            asm("cmp %w0, %w2\n\tcsel %w0, %w0, %w2, ge\n\tcsel %w1, %w1, %w3, ge" : "+&r"(most), "+&r"(which) : "r"(v), "r"(w) : "cc");
        };
        orBetter(three.saves + three.lost(at), three.which);
        orBetter(two.saves + two.lost(at), two.which);
        // (What the one before saves is known last. So it takes part in as little as can be.)
        most += own;
        int rest = one.lost(at) + own;
        asm("" : "+r"(rest));
        orBetter(one.saves + rest, one.which);
        befores[i] = which;
        best.orBetter(three);
        three = two;
        two = one;
        one = {most, ends[i], U32(i)};
    }
    best.orBetter(three);
    best.orBetter(two);
    best.orBetter(one);
    const U32 *const froms = own(set_.from), *const tos = own(set_.to), *const aways = own(set_.away);
    U32* chosen = chosen_ + n;
    for (U32 i = best.which; i != kNone;) {
        // (Two bytes are no match. Such a one can be there when the one before was not among the last ones any more.)
        const U32 before = befores[i], end = before == kNone ? done : tos[before];
        if (tos[i] - std::max(froms[i], end) >= 3) [[likely]]
            *--chosen = i;
        i = before;
    }
    const std::size_t c = std::size_t(chosen_ + n - chosen);
    U32 at = done;
    Byte* literal = found.literal;
    const Byte* const data = this->data;
    U32 *const runs = found.run, *const lengths = found.length, *const distances = found.distance;
    for (std::size_t k = 0; k < c; ++k) {
        const U32 i = chosen[k], from = froms[i], begin = ifNotOver(from, at, at, from), run = begin - at;
        vst1q_u8(literal, vld1q_u8(data + at));
        if (run > 16) [[unlikely]]
            std::memcpy(literal + 16, data + at + 16, run - 16);
        literal += run;
        runs[k] = run;
        at = tos[i];
        lengths[k] = at - begin;
        distances[k] = aways[i];
    }
    done = at;
    if (c)
        last_ = distances[c - 1];
    found = {runs + c, lengths + c, distances + c, literal};
}

template <U32 Window> U32 Matches<Window>::enter(const Byte* bytes, std::size_t size, std::size_t window, bool padded, bool last, const Effort& effort) noexcept
{
    effort_ = effort;
    poor_ = false;
    lean_ = false;
    short_ = false;
    last_ = lastButOne_ = 0;
    literalCost = 23;
    rows_ = false;
    wait_ = waited_ = 0;
    // (Small data has few places: the less of a table it uses, the less of it has to come to the processor.)
    bits_ = std::min(kTableBits, log2Of(U32(size)) + 1);
    if (next_ + kFront + window + size > std::size_t(1) << kPlaceBits) {
        std::memset(tables_.get(), 0, (std::size_t(2) << kTableBits) * sizeof(U32));
        next_ = 0;
    }
    const U32 begin = next_ + kFront + U32(window), end = begin + U32(size);
    data = reinterpret_cast<const Byte*>(reinterpret_cast<std::uintptr_t>(bytes) - begin);
    done = begin;
    next_ = end;
    begin_ = begin - U32(window) + (padded ? 0 : kFront);
    beginSecond_ = effort_.fours ? begin_ : begin;
    stop_ = padded ? end - U32(std::min<std::size_t>(size, 7)) : last ? end - std::min<U32>(U32(size), kBack) : end;
    bound_ = padded || !last ? end : end - 16;
    const U32 known = std::min(begin, padded || !last ? end : end - std::min(end, kBack));
    U32 at = begin_;
    if constexpr (constexpr U32 kNear = 256 * 1024, kStep = 128; Window > kNear) {
        // (Of what is further away the first table gets a few places: a long repeat is found by them.)
        const unsigned right = 64 - bits_ - (32 - kPlaceBits);
        const U64 many = 0x9E3779B185EBCA87u << (64 - 8 * std::min(effort_.many, 8u));
        U32* const table = own(tables_.get());
        for (; at + kNear < begin; at += kStep) {
            const U32 h = U32(load<U64>(this->data + at) * many >> right);
            table[h >> (32 - kPlaceBits)] = h << kPlaceBits | at;
        }
    }
    for (; at < known; at += kChunk) {
        const U32 to = std::min(at + kChunk, known);
        if (effort_.fours >= Effort::All) {
            all(at, to, true);
        } else {
            const std::size_t n = anchors(at, to);
            effort_.fours ? look<true>(n) : look<false>(n);
        }
    }
    return begin;
}

/// `find` for data with no run. `n`: how many anchors it has, when they are made.
template <U32 Window> void Matches<Window>::search(U32 at, U32 to, U32 bound, Found& found, std::size_t n) noexcept
{
    if (effort_.fours >= Effort::All) {
        // (What a match has already goes into the tables only.)
        const U32 from = std::clamp(done, at, to);
        all(at, from, true);
        n = all(from, to, false);
    } else {
        const bool second = lean_ || effort_.fours != Effort::Nowhere;
        if (n == 0)
            n = anchors(at, to);
        second ? look<true>(n) : look<false>(n);
        n = second ? candidates<true>(n) : candidates<false>(n);
    }
    n = further(short_ ? compare<true>(0, n, bound) : compare(0, n, bound));
    if (effort_.fours == Effort::Gaps) {
        const std::size_t left = gaps(n, std::max(done, at), to);
        lookFours(left);
        if (const std::size_t m = candidatesOfFours(left, n)) {
            compare(n, m, bound);
            n = further(merge(n, m));
        }
    }
    if (effort_.fours == Effort::Pixels) {
        const Found before = found;
        const U32 from = done;
        choose(n, found);
        const U32 count = U32(found.run - before.run), bytes = done - from - U32(found.literal - before.literal);
        if (count > 64)
            short_ = bytes < 10 * count;
        return;
    }
    if (effort_.fours >= Effort::Gaps || !inRows(n) || wait_-- > 0)
        return choose(n, found);
    // The better one of both. (The second one goes into arrays that are free now: a block's literals fit.)
    static_assert(sizeof merged_ >= 144 * 1024 + 16);
    const U32 from = done;
    const Found start = found, other{chosen_, before_, rank_, reinterpret_cast<Byte*>(merged_)};
    choose(n, found);
    const U32 end = done, last = last_, cost = costOf(start, found);
    Found second = other;
    done = from;
    const bool rows = follow(at, to, bound, second);
    if (costOf(other, second) + literalCost * end >= cost + literalCost * done) {
        done = end;
        last_ = last;
        wait_ = waited_ = 2 * waited_ + 1;
        return;
    }
    // (A deflate stream gains less by it: with the second table both are made of each chunk.)
    rows_ = rows && (Window > 32768 || effort_.fours == Effort::Nowhere);
    wait_ = waited_ = 0;
    const std::size_t count = std::size_t(second.run - other.run), literals = std::size_t(second.literal - other.literal);
    std::memcpy(start.run, other.run, count * sizeof(U32));
    std::memcpy(start.length, other.length, count * sizeof(U32));
    std::memcpy(start.distance, other.distance, count * sizeof(U32));
    std::memcpy(start.literal, other.literal, literals);
    found = {start.run + count, start.length + count, start.distance + count, start.literal + literals};
}

/// What sequences take, about, in the unit of `literalCost`.
template <U32 Window> U32 Matches<Window>::costOf(const Found& from, const Found& to) const noexcept
{
    U32 cost = literalCost * U32(to.literal - from.literal), last = 0, before = 0;
    for (const U32* d = from.distance; d != to.distance; ++d) {
        // (A deflate stream has no sign for the last distance, but its code gets short then.)
        const U32 far = 4 * log2Of(*d), again = Window > 32768 ? far : std::min(far, U32(6));
        cost += kSequence + far - (*d == last || *d == before ? again : 0);
        if (*d != last)
            before = std::exchange(last, *d);
    }
    return cost;
}

/// The match that ended at `done`, where no one could go further, goes on: of a long one there is a part in each call for `bound`.
template <U32 Window> void Matches<Window>::proceed(U32 bound, Found& found) noexcept
{
    U32 end = done;
    const auto same = [&](U32 at) { return vceqq_u8(vld1q_u8(data + at), vld1q_u8(data + at - last_)); };
    while (end + 64 <= bound && vminvq_u8(vandq_u8(vandq_u8(same(end), same(end + 16)), vandq_u8(same(end + 32), same(end + 48)))))
        end += 64;
    while (end < bound && vminvq_u8(same(end)))
        end += 16;
    if (end < done + 64)
        return;
    end = std::min(end, bound);
    *found.run++ = 0;
    *found.length++ = end - done;
    *found.distance++ = last_;
    done = end;
}

template <U32 Window> void Matches<Window>::find(U32 at, U32 to, U32 bound, Found& found) noexcept
{
    at = std::max(at, begin_);
    to = std::min(to, stop_);
    bound = std::min(bound, bound_);
    if (at < to && done == at && last_)
        proceed(bound, found);
    if (at >= to || done >= to)
        return;  // (the tables do not get what a match has with all of the chunk)
    if (rows_) {
        rows_ = follow(at, to, bound, found);
        return;
    }
    std::size_t some = 0, n = 0;
    if (!poor_ && effort_.fours < Effort::All)
        some = anchors(at, to);
    if (some == 0 || without_) {
        n = runs(at, to, bound);
        some = n ? 0 : some;
    }
    const U32 size = to - at, before = done;
    const Byte* const literal = found.literal;
    const auto matched = [&] { return done - before - U32(found.literal - literal); };
    if (constexpr U32 kSome = 1024; poor_ && n == 0 && size > kSome) {
        // After data with next to no matches the first part shows whether that goes on. (When the same data comes again, one of these
        // parts finds that before long, and the match goes on from there.)
        search(at, at + kSome, bound, found);
        if (matched() < kSome / 32)
            return;
        at += kSome;
    }
    // (The tables have the first places of a run and the last ones, from where the same can be further on.)
    for (std::size_t r = 0; r < n; ++r) {
        const U32 from = runFrom_[r], end = runTo_[r];
        if (at < from)
            search(at, std::min(from + 4, to), bound, found);
        at = end - 16;
        if (done + 3 > end)
            continue;
        const U32 begin = std::max(done, from), run = begin - done;
        std::memcpy(found.literal, data + done, run);
        found.literal += run;
        *found.run++ = run;
        *found.length++ = end - begin;
        *found.distance++ = 1;
        done = end;
        last_ = 1;
    }
    if (at < to)
        search(at, to, bound, found, some);
    poor_ = matched() < size / 32;
    lean_ = matched() < size / 32 * 27;
}

}  // namespace pechka::lz
