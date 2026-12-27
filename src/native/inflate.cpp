// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "inflate.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cstring>

namespace pechka {

namespace {

static_assert(std::endian::native == std::endian::little);

constexpr unsigned kLitBits = 11, kFewLitBits = 9, kDistBits = 8;
constexpr unsigned kMaxMatch = 258;
constexpr std::size_t kRead = 40;                     // what a round reads
constexpr std::size_t kSlack = 32;                    // what a copy writes past its end at most
constexpr std::size_t kSpare = kMaxMatch + kSlack + 16;  // the room that one round of the fast loop asks for

// An entry of a table. The low byte has the bits to drop: those of the code and the extra ones.
//   literals: bit 31; how many (1 or 2) from bit 24; the bytes themselves from bit 8
//   length, distance: the bits of the code alone from bit 8; the base from bit 16
//   others: `kOther`, and with it `kStop` for the end of a block; without: the code is longer than the table has bits, or none
constexpr std::uint32_t kLiteral = 1u << 31, kOther = 1u << 30, kStop = 1u << 29;
constexpr std::uint32_t kNoDistance = 1u << 31;  // (`kOther` of the distances, whose base takes bit 30)
constexpr std::uint32_t literal(unsigned byte) noexcept { return kLiteral | 1u << 24 | byte << 8; }
constexpr std::uint32_t based(unsigned base, unsigned extra) noexcept { return base << 16 | extra; }

constexpr auto kLitEntries = [] {
    std::array<std::uint32_t, 288> t{};
    for (unsigned k = 0; k < 256; ++k)
        t[k] = literal(k);
    t[256] = kOther | kStop;
    for (unsigned k = 0, base = 3; k < 28; ++k) {
        const unsigned extra = k < 8 ? 0 : k / 4 - 1;
        t[257 + k] = based(base, extra);
        base += 1u << extra;
    }
    t[285] = based(258, 0);
    t[286] = t[287] = kOther;
    return t;
}();
constexpr auto kDistEntries = [] {
    std::array<std::uint32_t, 32> t{};
    for (unsigned k = 0, base = 1; k < 30; ++k) {
        const unsigned extra = k < 4 ? 0 : k / 2 - 1;
        t[k] = based(base, extra);
        base += 1u << extra;
    }
    t[30] = t[31] = kNoDistance;
    return t;
}();

constexpr std::uint32_t reversed(std::uint32_t code, unsigned length) noexcept
{
    code = (code & 0x5555) << 1 | (code >> 1 & 0x5555);
    code = (code & 0x3333) << 2 | (code >> 2 & 0x3333);
    code = (code & 0x0F0F) << 4 | (code >> 4 & 0x0F0F);
    code = (code & 0x00FF) << 8 | (code >> 8 & 0x00FF);
    return code >> (16 - length);
}

/// A code with its table. The codes of more than `bits` bits are found one length after another: they are rare.
template <unsigned kBits, unsigned kSymbols, std::uint32_t kNone> struct Code
{
    std::uint32_t table[1u << kBits];
    unsigned bits;
    std::uint16_t count[16], first[16];  ///< of each length: how many, and where they begin in `sorted`
    std::uint16_t code[16];              ///< the first code of each length
    std::uint16_t sorted[kSymbols];

    /// False: no code has such lengths. `most`: of the table.
    constexpr bool make(const std::uint8_t* length, unsigned symbols, const std::uint32_t* entries, unsigned most) noexcept
    {
        for (unsigned l = 0; l < 16; ++l)
            count[l] = 0;
        // The symbols that come at all: most do not.
        std::uint16_t names[kSymbols];
        unsigned used = 0;
        for (unsigned k = 0; k < symbols; k += 8) {
            std::uint64_t eight = 0;
            if consteval {
                for (unsigned i = 0; i < 8; ++i)
                    eight |= std::uint64_t(length[k + i]) << 8 * i;
            } else {
                std::memcpy(&eight, length + k, std::min(symbols - k, 8u));
            }
            while (eight) {
                const unsigned i = unsigned(std::countr_zero(eight)) / 8;
                ++count[eight >> 8 * i & 0xFF];
                names[used++] = std::uint16_t(k + i);
                eight &= ~(std::uint64_t(0xFF) << 8 * i);
            }
        }
        unsigned at = 0, next = 0, longest = 0;
        for (unsigned l = 0; l < 16; ++l) {
            first[l] = std::uint16_t(at);
            code[l] = std::uint16_t(next);
            at += count[l];
            next = (next + count[l]) << 1;
            if (count[l])
                longest = l;
        }
        // (`next` is twice what a complete code comes to with 15 bits.)
        if (next != 1u << 16 && !(used == 0 || (used == 1 && longest == 1)))
            return false;
        std::uint16_t to[16] = {};
        for (unsigned l = 0; l < 16; ++l)
            to[l] = first[l];
        for (unsigned i = 0; i < used; ++i)
            sorted[to[length[names[i]]]++] = names[i];
        bits = std::clamp(longest, 1u, most);
        table[0] = table[1] = kNone;
        // For each length the table of the shorter codes twice, then its own codes.
        for (unsigned l = 1; l <= bits; ++l) {
            const unsigned size = 1u << l;
            if (l > 1) {
                if consteval {
                    for (unsigned i = 0; i < size / 2; ++i)
                        table[size / 2 + i] = table[i];
                } else {
                    std::memcpy(table + size / 2, table, size / 2 * sizeof *table);
                }
            }
            unsigned c = code[l];
            for (unsigned i = first[l]; i < unsigned(first[l] + count[l]); ++i, ++c)
                table[reversed(c, l)] = entries[sorted[i]] + (l | l << 8 * !(entries[sorted[i]] & kLiteral));
        }
        return true;
    }
    /// The entry of a code that the table does not have; `kNone` when there is none.
    std::uint32_t longer(std::uint64_t held, const std::uint32_t* entries) const noexcept
    {
        std::uint32_t c = reversed(std::uint32_t(held & ((1u << bits) - 1)), bits);
        for (unsigned l = bits + 1; l < 16; ++l) {
            c = c << 1 | std::uint32_t(held >> (l - 1) & 1);
            if (c - code[l] < count[l]) {
                const std::uint32_t e = entries[sorted[first[l] + c - code[l]]];
                return e + (l | l << 8 * !(e & kLiteral));
            }
        }
        return kNone;
    }
};
using LitCode = Code<kLitBits, 288, kOther>;
using DistCode = Code<kDistBits, 32, kNoDistance>;

template <typename C, unsigned kSymbols, unsigned kMost> consteval C fixedCode(const std::array<std::uint32_t, kSymbols>& entries)
{
    std::uint8_t length[kSymbols] = {};
    for (unsigned k = 0; k < kSymbols; ++k)
        length[k] = kSymbols == 32 ? 5 : k < 144 ? 8 : k < 256 ? 9 : k < 280 ? 7 : 8;
    C c{};
    c.make(length, kSymbols, entries.data(), kMost);
    return c;
}
constexpr LitCode kFixedLit = fixedCode<LitCode, 288, kLitBits>(kLitEntries);
constexpr DistCode kFixedDist = fixedCode<DistCode, 32, kDistBits>(kDistEntries);

inline std::uint64_t load64(const std::uint8_t* p) noexcept
{
    std::uint64_t v;
    std::memcpy(&v, p, 8);
    return v;
}

/// Copies a match; up to `kSlack` bytes past its end are written too.
inline void copyMatch(std::uint8_t* out, std::size_t distance, std::size_t length) noexcept
{
    const std::uint8_t* from = out - distance;
    std::uint8_t* const end = out + length;
    if (distance >= 16) {
        do {
            std::memcpy(out, from, 16);
            std::memcpy(out + 16, from + 16, 16);
            out += 32;
            from += 32;
        } while (out < end);
        return;
    }
    // The bytes that repeat, so often that 16 are there.
    std::uint8_t some[32];
    std::memcpy(some, from, 16);
    for (std::size_t n = distance; n < 16; n *= 2)
        std::memcpy(some + n, some, 16);
    for (const std::size_t step = 16 - 16 % distance; out < end; out += step)
        std::memcpy(out, some, 16);
}

struct Decoder
{
    LitCode lit;
    DistCode dist;

    Inflated run(const std::uint8_t* data, std::size_t size, std::uint8_t* out, std::size_t room) noexcept;
};

Inflated Decoder::run(const std::uint8_t* const data, const std::size_t size, std::uint8_t* const begin, const std::size_t room) noexcept
{
    static constexpr std::uint8_t kOrder[19] = {16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15};
    const std::uint8_t *in = data, *inEnd = data + size;
    std::uint8_t* out = begin;
    std::uint8_t* const outEnd = begin + room;
    // The last bytes are read from a copy that zeros follow. `gone`: what was before it.
    std::uint8_t last[96] = {};
    std::size_t gone = 0;
    std::uint64_t held = 0;
    unsigned count = 0;
    // 56 bits or more are there after it. (Whole bytes only: those above `count` are the same that come next.)
    const auto refill = [&] {
        held |= load64(in) << count;
        in += (63 - count) >> 3;
        count |= 56;
    };
    // Makes sure that three refills have what they read. False: the stream has ended before.
    const auto near = [&] {
        if (inEnd - in >= std::ptrdiff_t(kRead))
            return true;
        if (!gone) {
            const std::size_t left = std::size_t(inEnd - in);
            gone = std::size_t(in - data) + 1;
            std::memcpy(last, in, left);
            in = last;
            inEnd = last + left;
            return true;
        }
        return in <= last + sizeof last - kRead;
    };
    const auto drop = [&](unsigned n) { held >>= n; count -= n; };
    const auto take = [&](unsigned n) {
        const auto v = std::uint32_t(held & ((std::uint64_t(1) << n) - 1));
        drop(n);
        return v;
    };
    // What was taken of the stream, in whole bytes.
    const auto consumed = [&] { return (gone ? gone - 1 + std::size_t(in - last) : std::size_t(in - data)) - count / 8; };

    for (bool final = false; !final;) {
        if (!near())
            return {};
        refill();
        final = take(1);
        const unsigned type = take(2);
        if (type == 3)
            return {};
        if (type == 0) {
            const std::size_t at = consumed();
            if (at + 4 > size)
                return {};
            const std::size_t n = data[at] | data[at + 1] << 8;
            if ((n ^ 0xFFFF) != std::size_t(data[at + 2] | data[at + 3] << 8) || n > size - at - 4 || n > std::size_t(outEnd - out))
                return {};
            std::memcpy(out, data + at + 4, n);
            out += n;
            in = data + at + 4 + n;
            inEnd = data + size;
            gone = held = count = 0;
            std::memset(last, 0, sizeof last);
            continue;
        }
        const LitCode* codes = &kFixedLit;
        const DistCode* dists = &kFixedDist;
        if (type == 2) {
            const unsigned lits = take(5) + 257, distances = take(5) + 1, orders = take(4) + 4;
            if (lits > 286 || distances > 30)
                return {};
            std::uint8_t runLength[19] = {}, length[286 + 30 + 138];
            for (unsigned i = 0; i < orders; ++i) {
                if (i == 13)
                    refill();  // (19 lengths take 57 bits: 14 and 39 of the first 56)
                runLength[kOrder[i]] = std::uint8_t(take(3));
            }
            if (!near())
                return {};
            // The code of the code lengths: a table for its 7 bits.
            std::uint8_t runTable[128];
            unsigned of[8] = {}, next = 0;
            for (const std::uint8_t l : runLength)
                ++of[l];
            of[0] = 0;
            unsigned from[8] = {};
            for (unsigned l = 1; l < 8; ++l)
                from[l] = next = (next + of[l - 1]) << 1;
            if (next + of[7] != 128)
                return {};
            for (unsigned k = 0; k < 19; ++k)
                if (const unsigned l = runLength[k])
                    for (unsigned c = reversed(from[l]++, l); c < 128; c += 1u << l)
                        runTable[c] = std::uint8_t(k | l << 5);
            const unsigned all = lits + distances;
            for (unsigned i = 0; i < all;) {
                if (count < 14) {
                    if (!near())
                        return {};
                    refill();
                }
                const unsigned e = runTable[held & 127], k = e & 31;
                drop(e >> 5);
                if (k < 16) {
                    length[i++] = std::uint8_t(k);
                    continue;
                }
                if (k == 16 && i == 0)
                    return {};
                const unsigned n = k == 16 ? 3 + take(2) : k == 17 ? 3 + take(3) : 11 + take(7);
                std::memset(length + i, k == 16 ? length[i - 1] : 0, n);
                i += n;
                if (i > all)
                    return {};
            }
            if (!length[256])
                return {};
            if (!lit.make(length, lits, kLitEntries.data(), 10) || !dist.make(length + lits, distances, kDistEntries.data(), kDistBits))
                return {};
            codes = &lit;
            dists = &dist;
        }

        // While there is room for all that a round reads and writes.
        const std::uint32_t litMask = (1u << codes->bits) - 1, distMask = (1u << dists->bits) - 1;
        for (bool more = true; more;) {
            if (!near())
                return {};
            const std::uint8_t* const inStop = gone ? last + sizeof last - kRead : inEnd - kRead;
            std::uint8_t* const outStop = outEnd - out >= std::ptrdiff_t(kSpare) ? outEnd - kSpare : out;
            const bool careful = outStop == out;
            refill();
            std::uint32_t e = codes->table[held & litMask];
            do {
                if (e & kLiteral) {
                    // (At least 36 bits are there: two literals, and the look for the next one.)
                    const auto put = [&] {
                        *out++ = std::uint8_t(e >> 8);
                        drop(e & 0xFF);
                        e = codes->table[held & litMask];
                    };
                    if (careful) {
                        if (out == outEnd)
                            return {};
                        put();
                        break;
                    }
                    put();
                    if (e & kLiteral)
                        put();
                    refill();
                    if (e & kLiteral) {
                        put();
                        if (e & kLiteral) {
                            put();
                            refill();
                            continue;
                        }
                    }
                }
                if (e & kOther) [[unlikely]] {
                    if (!(e & kStop)) {
                        e = codes->longer(held, kLitEntries.data());
                        if (e & kLiteral) {
                            if (out == outEnd)
                                return {};
                            *out++ = std::uint8_t(e >> 8);
                            drop(e & 0xFF);
                            refill();
                            e = codes->table[held & litMask];
                            if (careful)
                                break;
                            continue;
                        }
                    }
                    if (e & kOther) {
                        if (!(e & kStop))
                            return {};
                        drop(e & 0xFF);
                        more = false;
                        break;
                    }
                }
                // (A length takes up to 20 bits, a distance 28. A refill goes on while an entry is loaded.)
                const auto value = [&](std::uint32_t entry) {
                    const auto low = std::uint32_t(held & ((std::uint64_t(1) << (entry & 0xFF)) - 1));
                    return (entry >> 16) + (low >> (entry >> 8 & 0xFF));
                };
                const std::size_t length = value(e);
                drop(e & 0xFF);
                std::uint32_t d = dists->table[held & distMask];
                refill();
                if (d & kNoDistance) [[unlikely]] {
                    d = dists->longer(held, kDistEntries.data());
                    if (d & kNoDistance)
                        return {};
                }
                const std::size_t distance = value(d);
                drop(d & 0xFF);
                if (distance > std::size_t(out - begin))
                    return {};
                if (careful) {
                    if (length > std::size_t(outEnd - out))
                        return {};
                    for (const std::uint8_t* const end = out + length; out != end; ++out)
                        *out = *(out - distance);
                    break;
                }
                e = codes->table[held & litMask];
                copyMatch(out, distance, length);
                out += length;
            } while (in <= inStop && out <= outStop);
        }
    }
    const std::size_t used = consumed();
    if (used > size)
        return {};
    return {true, used, std::size_t(out - begin)};
}

}  // namespace

Inflated inflateWhole(const std::uint8_t* data, std::size_t size, std::uint8_t* out, std::size_t room) noexcept
{
    if (!size)
        return {};
    thread_local Decoder decoder;
    return decoder.run(data, size, out, room);
}

}  // namespace pechka
