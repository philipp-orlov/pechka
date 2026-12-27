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

constexpr unsigned kMaxBits = 11;                     // of a table's index
constexpr unsigned kMaxMatch = 258;
constexpr std::size_t kRead = 40;                     // what a round reads
constexpr std::size_t kCopy = 32;                     // what a step of the fast loop copies at once
constexpr std::size_t kSpare = 4 * (kMaxMatch + kCopy);  // the room that one round of the fast loop asks for

// The decoder is a machine of two states, with a table for each: what comes next is a literal or a length, or it is a distance.
// A step looks up one entry, which has all that its bits say: up to two literals, then a length, then the distance of it if their
// codes are in the index too. Each step does the same work, whatever it finds, so that the processor has no branch to guess wrong.
//   bits 0-5: how many bits to drop, the extra ones included; 6-7: how many literals; 8-13: where the extra bits begin
//   kDistance: the distance comes next; kRare: the step is to look closer, at `kStop` (the end of a block), or else at a code that
//   the table does not have
//   bits 16-31: the literals (one alone: twice); 32-40: the length; from 48: the distance, less its extra bits
// With no distance here its place has `kFar`, so that a step has something to copy, of no length. A length whose distance comes next
// is there too, with its extra bits: added to `kFar`.
using Entry = std::uint64_t;
constexpr Entry kDistance = 1u << 14, kRare = Entry(1) << 15 | Entry(511) << 32, kStop = Entry(1) << 41;
constexpr Entry kNone = kRare | Entry(63) << 8;
constexpr unsigned kFar = 64;
constexpr bool isRare(Entry e) noexcept { return e >> 15 & 1; }
constexpr Entry literal(unsigned byte) noexcept { return Entry(kFar) << 48 | 1u << 6 | byte << 16 | Entry(byte) << 24; }
constexpr Entry lengthOf(unsigned base, unsigned extra) noexcept { return Entry(kFar + base) << 48 | kDistance | extra; }
/// The entry of a symbol whose code has `bits` bits.
constexpr Entry coded(Entry symbol, unsigned bits) noexcept { return symbol == kNone ? symbol : symbol + (bits | bits << 8); }

constexpr auto kLitEntries = [] {
    std::array<Entry, 288> t{};
    for (unsigned k = 0; k < 256; ++k)
        t[k] = literal(k);
    t[256] = kRare | kStop;
    for (unsigned k = 0, base = 3; k < 28; ++k) {
        const unsigned extra = k < 8 ? 0 : k / 4 - 1;
        t[257 + k] = lengthOf(base, extra);
        base += 1u << extra;
    }
    t[285] = lengthOf(258, 0);
    t[286] = t[287] = kNone;
    return t;
}();
constexpr auto kDistEntries = [] {
    std::array<Entry, 32> t{};
    for (unsigned k = 0, base = 1; k < 30; ++k) {
        const unsigned extra = k < 4 ? 0 : k / 2 - 1;
        t[k] = Entry(base) << 48 | extra;
        base += 1u << extra;
    }
    t[30] = t[31] = kNone;
    return t;
}();

/// Of the code of the code lengths. Bits 0-13 as above; from 16 the length that is written, `kAgain`: the one before it again; from
/// 32: how often, less the extra bits.
constexpr Entry kAgain = 1u << 20;
constexpr auto kRunEntries = [] {
    std::array<Entry, 19> t{};
    for (unsigned k = 0; k < 16; ++k)
        t[k] = Entry(1) << 32 | k << 16;
    t[16] = Entry(3) << 32 | kAgain | 2;
    t[17] = Entry(3) << 32 | 3;
    t[18] = Entry(11) << 32 | 7;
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
template <typename T> constexpr void copyOf(T* to, const T* from, std::size_t n) noexcept
{
    if consteval {
        for (std::size_t i = 0; i < n; ++i)
            to[i] = from[i];
    } else {
        std::memcpy(to, from, n * sizeof(T));
    }
}

/// A code. Those of its codes that are longer than a table's index are found one length after another: they are rare.
template <unsigned kSymbols> struct Code
{
    unsigned longest = 0;
    std::uint16_t count[16], first[16];  ///< of each length: how many, and where they begin in `sorted`
    std::uint16_t code[16];              ///< the first code of each length
    std::uint16_t sorted[kSymbols];

    /// `names`: the `used` symbols that have a length, in order, each with `shift` added. False: no code has such lengths.
    constexpr bool make(const std::uint8_t* length, const std::uint16_t* names, unsigned used, unsigned shift = 0) noexcept
    {
        for (unsigned l = 0; l < 16; ++l)
            count[l] = 0;
        for (unsigned i = 0; i < used; ++i)
            ++count[length[names[i]]];
        unsigned at = 0, next = 0;
        longest = 0;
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
            sorted[to[length[names[i]]]++] = std::uint16_t(names[i] - shift);
        return true;
    }
    /// The table for `bits` bits, one symbol an entry.
    constexpr void tabulate(Entry* table, unsigned bits, const Entry* entries) const noexcept
    {
        table[0] = table[1] = kNone;
        // For each length the table of the shorter codes twice, then its own codes.
        for (unsigned l = 1; l <= bits; ++l) {
            const unsigned size = 1u << l;
            if (l > 1)
                copyOf(table + size / 2, table, size / 2);
            unsigned c = code[l];
            for (unsigned i = first[l]; i < unsigned(first[l] + count[l]); ++i, ++c)
                table[reversed(c, l)] = coded(entries[sorted[i]], l);
        }
    }
    /// The entry of a code that the table does not have; `kNone` when there is none.
    Entry longer(std::uint64_t held, unsigned bits, const Entry* entries) const noexcept
    {
        std::uint32_t c = reversed(std::uint32_t(held & ((1u << bits) - 1)), bits);
        for (unsigned l = bits + 1; l < 16; ++l) {
            c = c << 1 | std::uint32_t(held >> (l - 1) & 1);
            if (c - code[l] < count[l])
                return coded(entries[sorted[first[l] + c - code[l]]], l);
        }
        return kNone;
    }
};
using LitCode = Code<288>;
using DistCode = Code<32>;

/// Puts into the entries of `lit` what follows their symbol if its code is in the index too: a distance after a length, and
/// one more literal, or a length, after a literal.
constexpr void join(const LitCode& code, Entry* lit, const Entry* dist, unsigned bits) noexcept
{
    constexpr unsigned kLeast = 3;  // (bits that are left: with fewer nothing follows)
    const auto within = [](Entry e) { return unsigned(e >> 8 & 63); };
    for (unsigned l = 1; l + kLeast <= bits; ++l) {
        unsigned c = code.code[l];
        for (unsigned i = code.first[l]; i < unsigned(code.first[l] + code.count[l]); ++i, ++c) {
            if (code.sorted[i] <= 256)
                continue;
            const Entry e = kLitEntries[code.sorted[i]];
            const unsigned extra = e & 63, start = reversed(c, l), taken = l + extra;
            if (taken + kLeast > bits)
                continue;
            for (unsigned v = 0; v < 1u << extra; ++v) {
                const Entry add = (Entry((e >> 48) - kFar + v) << 32) + (taken | taken << 8);
                for (unsigned u = 0, at = start | v << l; at < 1u << bits; ++u, at += 1u << taken)
                    if (within(dist[u]) <= bits - taken)
                        lit[at] = dist[u] + add;
            }
        }
    }
    unsigned least = 1;
    while (least < 16 && !code.count[least])
        ++least;
    Entry next[1u << (kMaxBits - 1)];
    if (least + kLeast > bits)
        return;
    copyOf(next, lit, 1u << (bits - least));
    for (unsigned l = least; l + kLeast <= bits; ++l) {
        unsigned c = code.code[l];
        for (unsigned i = code.first[l]; i < unsigned(code.first[l] + code.count[l]); ++i, ++c) {
            if (code.sorted[i] >= 256)
                continue;
            const Entry byte = Entry(code.sorted[i]) << 16, add = l | l << 8 | 1u << 6;
            const Entry alone = coded(kLitEntries[code.sorted[i]], l);
            for (unsigned u = 0, at = reversed(c, l); at < 1u << bits; ++u, at += 1u << l) {
                const Entry e = next[u];
                lit[at] = within(e) + l <= bits ? ((e & ~Entry(0xFF0000)) | byte) + add : alone;
            }
        }
    }
}

struct Codes
{
    LitCode lit;
    DistCode dist;
    unsigned bits;                   ///< of the index
    Entry table[2][1u << kMaxBits];  ///< `kDistance` in an entry is how many bytes the second is after the first

    /// `length`: of the literals and lengths, then of the distances. `names`: see `Code`; the first `split` are of the former.
    constexpr bool make(const std::uint8_t* length, unsigned literals, const std::uint16_t* names, unsigned split, unsigned used, unsigned most) noexcept
    {
        bits = most;
        if (!lit.make(length, names, split) || !dist.make(length, names + split, used - split, literals))
            return false;
        lit.tabulate(table[0], bits, kLitEntries.data());
        dist.tabulate(table[1], bits, kDistEntries.data());
        if (bits > 8)
            join(lit, table[0], table[1], bits);
        return true;
    }
};
static_assert(sizeof(Entry) << kMaxBits == kDistance);
constexpr Codes kFixed = [] {
    std::uint8_t length[320] = {};
    std::uint16_t names[320] = {};
    for (unsigned k = 0; k < 320; ++k) {
        length[k] = k < 144 ? 8 : k < 256 ? 9 : k < 280 ? 7 : k < 288 ? 8 : 5;
        names[k] = std::uint16_t(k);
    }
    Codes c{};
    c.make(length, 288, names, 288, 320, kMaxBits);
    return c;
}();

inline std::uint64_t load64(const std::uint8_t* p) noexcept
{
    std::uint64_t v;
    std::memcpy(&v, p, 8);
    return v;
}

/// `value >> (bits & 63)` and `value << (bits & 63)`: one instruction where the processor looks at six bits of the second alone.
inline std::uint64_t right(std::uint64_t value, std::uint64_t bits) noexcept
{
#ifdef __aarch64__
    asm("lsr %0, %0, %1" : "+r"(value) : "r"(bits));
    return value;
#else
    return value >> (bits & 63);
#endif
}
inline std::uint64_t left(std::uint64_t value, std::uint64_t bits) noexcept
{
#ifdef __aarch64__
    asm("lsl %0, %0, %1" : "+r"(value) : "r"(bits));
    return value;
#else
    return value << (bits & 63);
#endif
}

/// Copies a match; up to 95 bytes past its end are written too.
inline void copyMatch(std::uint8_t* out, std::size_t distance, std::size_t length) noexcept
{
    const std::uint8_t* from = out - distance;
    std::uint8_t* const end = out + length;
    if (distance >= 16) {
        // (Most that are long have no more than 96 bytes: no loop to leave at a place that nobody foresees.)
        for (int i = 0; i < 6; ++i, out += 16, from += 16)
            std::memcpy(out, from, 16);
        while (out < end) {
            std::memcpy(out, from, 16);
            std::memcpy(out + 16, from + 16, 16);
            out += 32;
            from += 32;
        }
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

/// The matches of one distance that follow each other: all that they made repeats every `distance` bytes, so one more can be copied
/// from any whole number of distances before. A copy of bytes that are written just now waits for them.
struct Run
{
    static constexpr std::size_t kFarEnough = 1024;
    const std::uint8_t* end = nullptr;
    std::size_t distance = 0, far = 0, made = 0;

    void copy(std::uint8_t* out, std::size_t back, std::size_t length) noexcept
    {
        if (out != end || back != distance) {
            distance = far = back;
            made = 0;
        } else if (far < kFarEnough) {
            far = distance + made / distance * distance;
        }
        copyMatch(out, far, length);
        made += length;
        end = out + length;
    }
};

struct Lookup
{
    const Entry* table;
    std::uint64_t mask;
    const std::uint8_t* begin;
    const std::uint8_t *outStop, *inStop;
};
/// The entry of what is held, after the entry `before`.
inline Entry entryAt(const Entry* table, std::uint64_t mask, Entry before, std::uint64_t held) noexcept
{
    const auto* at = reinterpret_cast<const Entry*>(reinterpret_cast<const char*>(table) + (before & kDistance));
#ifdef __aarch64__
    asm("" : "+r"(at));  // (in this order: the two sums are made at the same time)
#endif
    return at[held & mask];
}
struct State
{
    const std::uint8_t* in;
    std::uint8_t* out;
    std::uint64_t held;
    unsigned count;
    std::uint32_t pending;  ///< the length whose distance comes next
};

/// Steps from `e` on, the entry of what is held: until there is no more room or input (0), or up to an entry that asks for a closer
/// look, which is given back.
[[gnu::noinline]] Entry steps(const Lookup& by, State& state, Entry e) noexcept
{
    typedef std::uint8_t Sixteen __attribute__((vector_size(16), aligned(1), may_alias));
    const Lookup the = by;
    const std::uint8_t* in = state.in;
    std::uint8_t* out = state.out;
    std::uint64_t held = state.held, count = state.count, pending = state.pending;  // (of `count` the low six bits)
    Run run;
    // False: the step of `e` has not been done.
    const auto step = [&] __attribute__((always_inline)) {
        const std::uint64_t rest = right(held, e);
        const Entry next = entryAt(the.table, the.mask, e, rest);
        const std::uint64_t distance = (e >> 48) + right(held & ~left(~std::uint64_t(0), e), e >> 8), length = pending + (e >> 32 & 511);
        std::memcpy(out, reinterpret_cast<const char*>(&e) + 2, 2);
        std::uint8_t* const to = out + (e >> 6 & 3);
        if (length > kCopy || distance < 16 || distance > std::size_t(to - the.begin)) [[unlikely]] {
            if (isRare(e) || (length && distance > std::size_t(to - the.begin)))
                return false;
            if (length)
                run.copy(to, distance, length);
        } else {
            for (unsigned i = 0; i < kCopy; i += 16)
                *reinterpret_cast<Sixteen*>(to + i) = *reinterpret_cast<const Sixteen*>(to - distance + i);
        }
        out = to + length;
        pending = (distance - kFar) & -(e >> 14 & 1);
        held = rest;
        count -= e;
        e = next;
        return true;
    };
    bool done;
    do {
        done = step();
        if (!done)
            break;
        done = step();
        if (!done)
            break;
        // (After the look for `e`, which has all of its bits already.)
        held |= left(load64(in), count);
        in += ~count >> 3 & 7;
        count |= 56;
    } while (in <= the.inStop && out <= the.outStop);
    state = {in, out, held, unsigned(count & 63), std::uint32_t(pending)};
    return done ? 0 : e;
}

struct Decoder
{
    Codes codes;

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
        const Codes* now = &kFixed;
        if (type == 2) {
            const unsigned literals = take(5) + 257, distances = take(5) + 1, orders = take(4) + 4;
            if (literals > 286 || distances > 30)
                return {};
            std::uint8_t runLength[19] = {}, length[286 + 30 + 144];
            std::uint16_t names[286 + 30 + 8];
            for (unsigned i = 0; i < orders; ++i) {
                if (i == 13)
                    refill();  // (19 lengths take 57 bits: 14 and 39 of the first 56)
                runLength[kOrder[i]] = std::uint8_t(take(3));
            }
            if (!near())
                return {};
            Code<19> run;
            Entry runTable[128];
            unsigned used = 0;
            for (unsigned k = 0; k < 19; ++k) {
                names[used] = std::uint16_t(k);
                used += runLength[k] != 0;
            }
            if (!run.make(runLength, names, used) || run.longest == 0 || (run.longest == 1 && run.count[1] == 1))
                return {};
            run.tabulate(runTable, 7, kRunEntries.data());
            const unsigned all = literals + distances;
            if (runTable[held & 127] & kAgain)
                return {};
            using Eight [[gnu::vector_size(16)]] = std::uint16_t;
            used = 0;
            for (unsigned i = 0, before = 0; i < all;) {
                if (!near())
                    return {};
                refill();
                // (Four take 56 bits at most.)
                for (int k = 0; k < 4 && i < all; ++k) {
                    const Entry e = runTable[held & 127];
                    const unsigned n = unsigned(e >> 32) + unsigned(right(held & ~left(~std::uint64_t(0), e), e >> 8));
                    before = e & kAgain ? before : e >> 16 & 15;
                    held = right(held, e);
                    count -= e & 63;
                    const std::uint64_t eight = before * 0x0101010101010101u;
                    std::memcpy(length + i, &eight, 8);
                    for (unsigned at = 8; at < n; at += 8)
                        std::memcpy(length + i + at, &eight, 8);
                    // (No more than six that are not 0 come at once.)
                    const Eight some = std::uint16_t(i) + Eight{0, 1, 2, 3, 4, 5, 6, 7};
                    std::memcpy(names + used, &some, 16);
                    used += before ? n : 0;
                    i += n;
                }
                if (i > all)
                    return {};
            }
            unsigned split = used;
            while (split && names[split - 1] >= literals)
                --split;
            if (!length[256])
                return {};
            // (A large table is worth its making for a long stream.)
            const std::size_t left = size - consumed();
            if (!codes.make(length, literals, names, split, used, left < 200 ? 8 : left < 1000 ? 9 : left < 5000 ? 10 : kMaxBits))
                return {};
            now = &codes;
        }

        const std::uint64_t mask = (1u << now->bits) - 1;
        std::uint32_t pending = 0;  // the length whose distance comes next
        const auto entry = [&](Entry before) { return entryAt(now->table[0], mask, before, held); };
        // The end of the block, or what the table does not have: a longer code, or none.
        const auto rare = [&](Entry& e) {
            if (!(e & kStop))
                e = pending ? now->dist.longer(held, now->bits, kDistEntries.data()) : now->lit.longer(held, now->bits, kLitEntries.data());
        };
        const auto extraOf = [&](Entry e) { return std::uint32_t((held & ~(~std::uint64_t(0) << (e & 63))) >> (e >> 8 & 63)); };
        for (bool more = true; more;) {
            if (!near())
                return {};
            refill();
            const std::uint8_t* const inStop = gone ? last + sizeof last - kRead : inEnd - kRead;
            Entry e = entry(pending ? kDistance : 0);
            if (outEnd - out < std::ptrdiff_t(kSpare)) {
                // Near the end of the room: one step, with a look at each byte's place.
                if (isRare(e))
                    rare(e);
                if (isRare(e) && !(e & kStop))
                    return {};
                const unsigned n = e >> 6 & 3;
                const std::size_t distance = (e >> 48) + extraOf(e), length = pending + (isRare(e) ? 0 : e >> 32 & 511);
                if (n > std::size_t(outEnd - out))
                    return {};
                for (unsigned i = 0; i < n; ++i)
                    *out++ = std::uint8_t(e >> (16 + 8 * i));
                drop(e & 63);
                if (length) {
                    if (distance > std::size_t(out - begin) || length > std::size_t(outEnd - out))
                        return {};
                    for (const std::uint8_t* const end = out + length; out != end; ++out)
                        *out = *(out - distance);
                }
                pending = e & kDistance ? std::uint32_t(distance - kFar) : 0;
                more = !(e & kStop);
                continue;
            }
            const Lookup by{now->table[0], mask, begin, outEnd - kSpare, inStop};
            State now_{in, out, held, count, pending};
            for (;;) {
                e = steps(by, now_, e);
                in = now_.in, out = now_.out, held = now_.held, count = now_.count, pending = now_.pending;
                if (e == 0)
                    break;
                // `e` is the next entry, whose step has not been done.
                if (!isRare(e))
                    return {};
                refill();
                rare(e);
                if (isRare(e)) {
                    if (!(e & kStop))
                        return {};
                    out[0] = std::uint8_t(e >> 16);
                    out += e >> 6 & 3;
                    drop(e & 63);
                    more = false;
                    break;
                }
                // (`steps` looks at the ends only after a round. Codes that the table does not have can come one after another.)
                if (in > inStop || out > by.outStop)
                    break;
                now_ = {in, out, held, count, pending};
            }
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
