// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "zstd_decode.hpp"
#include "workspaces.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cstring>
#include <memory>
#include <utility>

namespace pechka {

namespace {

static_assert(std::endian::native == std::endian::little);

using Byte = std::uint8_t;
typedef std::uint8_t Sixteen __attribute__((vector_size(16), aligned(1), may_alias));

constexpr std::size_t kBlock = 128 * 1024;                  // the most that one block makes
constexpr std::size_t kLiterals = 32, kMatch = 48;          // what a sequence copies at once of the literals, and of the match
constexpr std::size_t kAtOnce = 256;                        // so many sequences are read before the last of them is copied
constexpr std::size_t kFront = 32;                          // the bytes before a block that can be read
constexpr std::size_t kSlack = kAtOnce * kLiterals + 64;    // what can be read after the literals

template <typename T> T load(const Byte* p) noexcept
{
    T v;
    std::memcpy(&v, p, sizeof v);
    return v;
}
/// `value >> (bits & 63)`, `value << (bits & 63)`: one instruction where the processor looks at six bits of the second alone.
inline std::uint64_t right(std::uint64_t value, std::uint64_t bits) noexcept
{
#ifdef __aarch64__
    std::uint64_t r;
    asm("lsr %0, %1, %2" : "=r"(r) : "r"(value), "r"(bits));
    return r;
#else
    return value >> (bits & 63);
#endif
}
inline std::uint64_t left(std::uint64_t value, std::uint64_t bits) noexcept
{
#ifdef __aarch64__
    std::uint64_t r;
    asm("lsl %0, %1, %2" : "=r"(r) : "r"(value), "r"(bits));
    return r;
#else
    return value << (bits & 63);
#endif
}
/// The first `n` (0 to 63) of the bits that `held` begins with at its top.
inline std::uint64_t top(std::uint64_t held, std::uint64_t n) noexcept { return right(held >> 1, ~n); }

/// A stream of bits that is read from its end to its begin. The bits that come next are the high ones of `held`.
struct Backward
{
    std::uint64_t held = 0;
    std::uint64_t count = 0;  ///< how many of them are there for sure
    const Byte* at = nullptr;  ///< the bytes before it are not held yet
    const Byte* begin = nullptr;

    /// The stream is `size` bytes at `data`. What is before it can be read, `kFront` bytes. False: it has no end mark.
    bool open(const Byte* data, std::size_t size) noexcept
    {
        if (size == 0 || data[size - 1] == 0)
            return false;
        begin = data;
        at = data + size;
        held = count = 0;
        refill();
        drop(std::countl_zero(data[size - 1]) + 1u);
        refill();
        return true;
    }
    /// 56 bits or more are there after it: zeros, or what is before the stream, when it has fewer.
    void refill() noexcept
    {
        held |= right(load<std::uint64_t>(at - 8), count);
        at -= (63 - count) >> 3;
        count |= 56;
    }
    void drop(unsigned n) noexcept
    {
        held <<= n;
        count -= n;
    }
    unsigned take(unsigned n) noexcept
    {
        const auto v = unsigned(top(held, n));
        drop(n);
        return v;
    }
    /// How many bits of the stream are left: negative when more were read than there are.
    std::ptrdiff_t left() const noexcept { return (at - begin) * 8 + std::ptrdiff_t(count); }
};

// ---- finite state entropy ----

/// An entry of a table for sequences. The entries of three can be added: bits 0-5 and 32-39 are then sums.
///   bits 0-5: how many extra bits the value has; 8-11: how many bits the next state takes; 16-31: the next state without its bits;
///   32-39: the two counts of bits together; 46-63: the value without its extra bits (not of an offset: that has one more bit at its top)
using Entry = std::uint64_t;

struct Kind
{
    unsigned symbols, mostLog;
    const std::uint64_t* values;     ///< of each symbol: the value and its extra bits, as an entry has them
    const std::int16_t* usual;       ///< the distribution that is known without a table
    unsigned usualSymbols, usualLog;
};
constexpr Entry valued(unsigned base, unsigned extra) noexcept { return Entry(base) << 46 | Entry(extra) << 32 | extra; }
constexpr auto kLiteralValues = [] {
    std::array<Entry, 36> t{};
    constexpr std::uint8_t extra[36] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
    for (unsigned k = 0, base = 0; k < 36; base += 1u << extra[k++])
        t[k] = valued(k == 25 ? base = 64 : base, extra[k]);
    return t;
}();
constexpr auto kMatchValues = [] {
    std::array<Entry, 53> t{};
    constexpr std::uint8_t extra[21] = {1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
    for (unsigned k = 0, base = 3; k < 53; ++k) {
        const unsigned bits = k < 32 ? 0 : extra[k - 32];
        t[k] = valued(base, bits);
        base += 1u << bits;
    }
    return t;
}();
constexpr auto kOffsetValues = [] {
    std::array<Entry, 32> t{};
    for (unsigned k = 0; k < 32; ++k)
        t[k] = valued(0, k);
    return t;
}();
constexpr std::int16_t kLiteralUsual[36] = {4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1};
constexpr std::int16_t kMatchUsual[53] = {1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
                                          1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1};
constexpr std::int16_t kOffsetUsual[29] = {1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1};
constexpr Kind kKinds[] = {{36, 9, kLiteralValues.data(), kLiteralUsual, 36, 6}, {32, 8, kOffsetValues.data(), kOffsetUsual, 29, 5}, {53, 9, kMatchValues.data(), kMatchUsual, 53, 6}};

/// The table of a distribution, whose parts come to `1 << log` (one of -1 is less than one part, and has one state).
template <typename Values> void spread(Entry* table, const std::int16_t* parts, unsigned symbols, unsigned log, Values&& values) noexcept
{
    const unsigned size = 1u << log, step = (size >> 1) + (size >> 3) + 3;
    std::uint16_t next[64];
    Byte symbol[512 + 8];
    unsigned high = size - 1;
    for (unsigned s = 0; s < symbols; ++s) {
        next[s] = std::uint16_t(parts[s]);
        if (parts[s] == -1) {
            symbol[high--] = Byte(s);
            next[s] = 1;
        }
    }
    if (high == size - 1) {
        // None of -1: first the symbols in order, then each to its place.
        Byte inOrder[512 + 64];
        unsigned at = 0;
        for (unsigned s = 0; s < symbols; ++s) {
            const std::uint64_t eight = s * 0x0101010101010101u;
            std::memcpy(inOrder + at, &eight, 8);
            for (int i = 8; i < parts[s]; i += 8)
                std::memcpy(inOrder + at + i, &eight, 8);
            at += unsigned(parts[s]);
        }
        for (unsigned i = 0, to = 0; i < size; i += 2, to = (to + 2 * step) & (size - 1)) {
            symbol[to] = inOrder[i];
            symbol[(to + step) & (size - 1)] = inOrder[i + 1];
        }
    } else {
        for (unsigned s = 0, to = 0; s < symbols; ++s)
            for (int i = 0; i < parts[s]; ++i) {
                symbol[to] = Byte(s);
                do
                    to = (to + step) & (size - 1);
                while (to > high);
            }
    }
    for (unsigned i = 0; i < size; ++i) {
        const unsigned s = symbol[i], n = next[s]++, bits = log - unsigned(std::bit_width(n) - 1);
        table[i] = values(s) + (Entry(bits) << 32 | Entry((n << bits) - size) << 16 | bits << 8);
    }
}

/// Reads a distribution: how many bytes it takes, or 0 when it has a fault.
std::size_t readParts(const Byte* data, std::size_t size, std::int16_t* parts, unsigned& symbols, unsigned& log, unsigned mostSymbols, unsigned mostLog) noexcept
{
    Byte padded[8 + 128] = {};
    const std::size_t have = std::min(size, sizeof padded - 8);
    std::memcpy(padded, data, have);
    std::size_t at = 4;  // in bits
    const auto look = [&] { return load<std::uint32_t>(padded + (at >> 3)) >> (at & 7); };
    log = (padded[0] & 15) + 5u;
    if (log > mostLog)
        return 0;
    int left = (1 << log) + 1, threshold = 1 << log;
    unsigned bits = log + 1, s = 0;
    bool zero = false;
    while (left > 1 && s < mostSymbols) {
        if (at > have * 8)
            return 0;
        if (zero) {
            // How many more of 0 follow, two bits at a time.
            for (;;) {
                const unsigned more = look() & 3;
                at += 2;
                for (unsigned i = 0; i < more; ++i) {
                    if (s >= mostSymbols)
                        return 0;
                    parts[s++] = 0;
                }
                if (more != 3)
                    break;
                if (at > have * 8)
                    return 0;
            }
            zero = false;
            continue;
        }
        const std::uint32_t v = look();
        const int most = 2 * threshold - 1 - left;
        int n;
        if (int(v & unsigned(threshold - 1)) < most) {
            n = int(v & unsigned(threshold - 1));
            at += bits - 1;
        } else {
            n = int(v & unsigned(2 * threshold - 1));
            if (n >= threshold)
                n -= most;
            at += bits;
        }
        --n;  // (0 is written as 1, and less than one part as 0)
        left -= n < 0 ? 1 : n;
        parts[s++] = std::int16_t(n);
        zero = n == 0;
        while (left < threshold && threshold > 1) {
            --bits;
            threshold >>= 1;
        }
    }
    // (Zeros can follow the last part.)
    if (left != 1 || at > have * 8)
        return 0;
    symbols = s;
    return (at + 7) / 8;
}

constexpr unsigned kMostLog = 9;
struct States
{
    unsigned log = 0;
    bool there = false;  ///< a block can say that it uses the table of the one before
    bool usual = false;  ///< the table is the one that is known without a block that has it: it is kept, also for the next frame
};

// ---- the decoder ----

/// An entry of the table for literals: how many bits they take, how many there are from bit 8, the bytes from bit 16: one or two.
using Pair = std::uint32_t;
constexpr unsigned kHuffLog = 11;

struct Decoder
{
    Entry tables[3 << kMostLog];  ///< of the literals' lengths, the offsets, the matches' lengths: what a state says is the place here
    States states[3];
    Pair one[1 << kHuffLog], two[1 << kHuffLog];  ///< one byte an entry, and up to two
    unsigned huffLog = 0;                         ///< 0: there is no table yet
    bool pairs = false;                           ///< `two` is made
    std::uint32_t repeat[3];
    Byte buffer[kBlock + kSlack];
    Byte firstBlock[kFront + kBlock];  ///< a copy, for the bytes before it

    bool frame(const Byte* data, std::size_t size, std::size_t head, bool check, Byte* out, std::size_t room) noexcept;
    bool block(const Byte* data, std::size_t size, const Byte* begin, Byte*& out, Byte* end) noexcept;
    std::size_t huffTree(const Byte* data, std::size_t size) noexcept;
    void makePairs() noexcept;
    bool huffStreams(const Byte* data, std::size_t size, unsigned streams, Byte* out, std::size_t made) noexcept;
    std::size_t table(unsigned which, unsigned mode, const Byte* data, std::size_t size) noexcept;
    bool sequences(const Byte* data, std::size_t size, unsigned count, const Byte* lits, const Byte* litEnd, const Byte* begin, Byte*& out, Byte* end) noexcept;
};

/// Of each number up to 15: 1 in the byte of that number.
alignas(16) constexpr auto kOneOf = [] {
    std::array<std::array<Byte, 16>, 16> t{};
    for (unsigned i = 0; i < 16; ++i)
        t[i][i] = 1;
    return t;
}();

/// The tree for literals: how many bytes it takes, or 0 for a fault.
std::size_t Decoder::huffTree(const Byte* data, std::size_t size) noexcept
{
    if (size == 0)
        return 0;
    Byte weight[256 + 16];
    unsigned symbols = 0;
    std::size_t used = 1;
    if (data[0] >= 128) {
        symbols = data[0] - 127u;
        used += (symbols + 1) / 2;
        if (used > size)
            return 0;
        for (unsigned i = 0; i < symbols; i += 2) {
            weight[i] = data[1 + i / 2] >> 4;
            weight[i + 1] = data[1 + i / 2] & 15;
        }
    } else {
        used += data[0];
        if (used > size)
            return 0;
        std::int16_t parts[16];
        unsigned count, log;
        const std::size_t head = readParts(data + 1, data[0], parts, count, log, 13, 6);
        if (!head || head >= data[0])
            return 0;
        Entry table[64];
        spread(table, parts, count, log, [](unsigned s) { return valued(s, 0); });
        // (Two states by turns, until the stream has no more bits. Bytes before it are there: the distribution and the head.)
        Byte padded[kFront + 128] = {};
        std::memcpy(padded + kFront, data + 1 + head, data[0] - head);
        Backward in;
        if (!in.open(padded + kFront, data[0] - head))
            return 0;
        Entry state = table[in.take(log)], other = table[in.take(log)];
        const auto next = [&](Entry e) { return table[(e >> 16 & 0xFFFF) + in.take(e >> 8 & 15)]; };
        for (; in.left() >= 4 * 6 && symbols <= 251; symbols += 4) {
            in.refill();
            weight[symbols] = Byte(state >> 46);
            weight[symbols + 1] = Byte(other >> 46);
            state = next(state);
            other = next(other);
            weight[symbols + 2] = Byte(state >> 46);
            weight[symbols + 3] = Byte(other >> 46);
            state = next(state);
            other = next(other);
        }
        for (;;) {
            if (symbols >= 255)
                return 0;
            weight[symbols++] = Byte(state >> 46);
            if (in.left() < std::ptrdiff_t(state >> 8 & 15)) {
                if (in.left() < 0)
                    return 0;
                weight[symbols++] = Byte(other >> 46);
                break;
            }
            in.refill();
            state = std::exchange(other, next(state));
        }
    }
    if (symbols > 255)
        return 0;
    // How many there are of each weight: sums of bytes, four by turns, as no more than 255 are counted.
    std::memset(weight + symbols, 0, 8);
    Sixteen sums[4] = {};
    for (unsigned i = 0; i < symbols; i += 4)
        for (unsigned k = 0; k < 4; ++k)
            sums[k] += load<Sixteen>(kOneOf[weight[i + k]].data());
    sums[0] += sums[1] + (sums[2] + sums[3]);
    std::uint32_t rank[16], total = 0;
    for (unsigned w = 0; w < 16; ++w)
        rank[w] = sums[0][w];
    for (unsigned w = 1; w <= kHuffLog + 1; ++w)
        total += rank[w] << (w - 1);
    if (total == 0 || rank[13] || rank[14] || rank[15])
        return 0;
    const unsigned log = unsigned(std::bit_width(total)), rest = (1u << log) - total;
    if (log > kHuffLog || !std::has_single_bit(rest))
        return 0;
    const unsigned last = unsigned(std::bit_width(rest));
    weight[symbols++] = Byte(last);
    ++rank[last];
    // (At least two codes of the greatest length, and an even count of them.)
    if (rank[1] < 2 || (rank[1] & 1))
        return 0;
    // The symbols by their weights: a bit for each that is not 0, as many are. Then the entries of each.
    std::uint64_t some[4] = {};
    for (unsigned i = 0; i < symbols; i += 8) {
        const std::uint64_t bits = (load<std::uint64_t>(weight + i) + 0x7F7F7F7F7F7F7F7Fu) >> 7 & 0x0101010101010101u;
        some[i / 64] |= bits * 0x0102040810204080u >> 56 << i % 64;
    }
    Byte ordered[256];
    std::uint32_t at[16];
    std::uint32_t before = 0;
    for (unsigned w = 1; w < 16; ++w)
        at[w] = std::exchange(before, before + rank[w]);
    for (unsigned i = 0; i < symbols; i += 64)
        for (std::uint64_t bits = some[i / 64]; bits; bits &= bits - 1) {
            const unsigned s = i + unsigned(std::countr_zero(bits));
            ordered[at[weight[s]]++] = Byte(s);
        }
    using Four [[gnu::vector_size(16)]] = Pair;
    const Byte* next = ordered;
    Pair* to = one;
    for (unsigned w = 1; w <= log; ++w) {
        const std::uint32_t n = 1u << (w - 1);
        const Pair bits = (log + 1 - w) | 1u << 8;
        // (Four entries are written at once: those too many are written again after, and there is room, for codes this short make few.)
        for (unsigned k = rank[w]; k; --k, to += n) {
            const Four v = Four{} + (bits | Pair(*next++) << 16);
            for (std::uint32_t i = 0; i < n; i += 4)
                std::memcpy(to + i, &v, 16);
        }
    }
    huffLog = log;
    pairs = false;
    return used;
}

void Decoder::makePairs() noexcept
{
    // The code of a symbol of n bits is the same for `size >> n` places; what follows it in the place's number is the start of
    // the next code. The longest codes come first in the table.
    const unsigned log = huffLog, size = 1u << log, fewest = one[size - 1] & 63;
    using Four [[gnu::vector_size(16)]] = Pair;
    Pair next[(1 << kHuffLog) + 4];  // of each n: the entries of the codes after it
    unsigned from[kHuffLog + 1] = {};
    unsigned i = 0;
    for (unsigned n = log; n > log - fewest; --n)
        for (; i < size && (one[i] & 63) == n; i += size >> n)
            for (unsigned k = 0; k < size >> n; ++k)
                two[i + k] = one[i + k];
    unsigned filled = 0;
    while (i < size) {
        const Pair first = one[i];
        const unsigned n = first & 63, places = size >> n;
        if (!from[n]) {
            from[n] = filled + 1;
            for (unsigned k = 0; k < places; ++k) {
                const Pair second = one[k << n];
                const bool fits = n + (second & 63) <= log;
                next[filled + k] = fits ? (second & 63) + (1u << 8) + ((second >> 16) << 24) : 0;
            }
            filled += std::max(places, 4u);
        }
        const Pair* const after = next + from[n] - 1;
        for (unsigned k = 0; k < places; k += 4) {
            Four v;
            std::memcpy(&v, after + k, 16);
            v += first;
            std::memcpy(two + i + k, &v, 16);
        }
        i += places;
    }
    pairs = true;
}

bool Decoder::huffStreams(const Byte* data, std::size_t size, unsigned streams, Byte* out, std::size_t made) noexcept
{
    Backward in[4];
    Byte *to[4], *stop[4];
    if (streams == 1) {
        if (!in[0].open(data, size))
            return false;
        to[0] = out;
        stop[0] = out + made;
    } else {
        if (size < 10 || made < 6)
            return false;
        const std::size_t part = (made + 3) / 4;
        std::size_t at = 6;
        for (unsigned k = 0; k < 4; ++k) {
            const std::size_t n = k < 3 ? load<std::uint16_t>(data + 2 * k) : size - at;
            if (at + n > size || !in[k].open(data + at, n))
                return false;
            at += n;
            to[k] = out + part * k;
            stop[k] = k < 3 ? to[k] + part : out + made;
        }
        if (to[3] > stop[3])
            return false;
    }
    if (!pairs && made > 2048)
        makePairs();
    const std::uint64_t shift = 64 - huffLog;
    // The last bytes of a stream, one by one. False: the stream has more bits, or fewer.
    const auto finish = [&](unsigned k) {
        Backward& b = in[k];
        while (to[k] < stop[k]) {
            if (b.left() <= 0)
                return false;
            b.refill();
            for (int i = 0; i < 5 && to[k] < stop[k]; ++i) {
                const Pair e = one[b.held >> shift];
                *to[k]++ = Byte(e >> 16);
                b.drop(e & 63);
            }
        }
        return b.left() == 0;
    };
    // Four streams by turns. One that is at its end goes on with zeros, for nothing, until all are.
    static constexpr Byte kZeros[kFront + 7 * 32] = {};
    Byte nothing[10 * 32 + 8];
    for (unsigned done = 0; streams == 4;) {
        std::ptrdiff_t times = 32;
        for (unsigned k = 0; k < 4; ++k) {
            // (Each time a stream moves by 7 bytes at most, and writes 10. The bytes before its begin can be read.)
            const std::ptrdiff_t n = done >> k & 1 ? 0 : std::min((in[k].at - in[k].begin + 16) / 7, (stop[k] - to[k]) / 10);
            if (n > 0) {
                times = std::min(times, n);
                continue;
            }
            if (!(done >> k & 1) && !finish(k))
                return false;
            done |= 1u << k;
            in[k] = {0, 56, kZeros + sizeof kZeros, kZeros};
            to[k] = nothing;
        }
        if (done == 15)
            break;
        const Pair* const table = pairs ? two : one;
        std::uint64_t h0 = in[0].held, h1 = in[1].held, h2 = in[2].held, h3 = in[3].held;
        std::uint64_t c0 = in[0].count, c1 = in[1].count, c2 = in[2].count, c3 = in[3].count;
        const Byte *a0 = in[0].at, *a1 = in[1].at, *a2 = in[2].at, *a3 = in[3].at;
        Byte *o0 = to[0], *o1 = to[1], *o2 = to[2], *o3 = to[3];
        const auto look = [table, shift](std::uint64_t& h, std::uint64_t& s, Byte*& o) __attribute__((always_inline)) {
            const std::uint64_t e = table[h >> shift];
            h = left(h, e);
            s += e;
            const auto both = std::uint16_t(e >> 16);
            std::memcpy(o, &both, 2);
            o += e >> 8 & 3;
        };
        // (Where the next bytes are is known since the refill before: the load does not wait for the looks.)
        const auto fill = [](std::uint64_t& h, std::uint64_t& c, const Byte*& a, std::uint64_t s) __attribute__((always_inline)) {
            const auto more = load<std::uint64_t>(a - 8);
            c -= s & 255;
            h |= right(more, c);
            a -= ~c >> 3 & 7;
            c |= 56;
        };
        for (; times; --times) {
            std::uint64_t s0 = 0, s1 = 0, s2 = 0, s3 = 0;
            for (int i = 0; i < 5; ++i) {
                look(h0, s0, o0);
                look(h1, s1, o1);
                look(h2, s2, o2);
                look(h3, s3, o3);
            }
            fill(h0, c0, a0, s0);
            fill(h1, c1, a1, s1);
            fill(h2, c2, a2, s2);
            fill(h3, c3, a3, s3);
        }
        in[0].held = h0, in[1].held = h1, in[2].held = h2, in[3].held = h3;
        in[0].count = c0, in[1].count = c1, in[2].count = c2, in[3].count = c3;
        in[0].at = a0, in[1].at = a1, in[2].at = a2, in[3].at = a3;
        to[0] = o0, to[1] = o1, to[2] = o2, to[3] = o3;
    }
    return streams == 4 || finish(0);
}

/// The table that a block says for one of the three: how many bytes it takes in the block; `npos`: a fault.
constexpr std::size_t npos = ~std::size_t(0);
std::size_t Decoder::table(unsigned which, unsigned mode, const Byte* data, std::size_t size) noexcept
{
    const Kind& kind = kKinds[which];
    States& to = states[which];
    const unsigned first = which << kMostLog;
    const auto value = [&](unsigned s) { return kind.values[s] + (first << 16); };
    if (mode == 0) {
        if (!to.usual)
            spread(tables + first, kind.usual, kind.usualSymbols, kind.usualLog, value);
        to = {kind.usualLog, true, true};
        return 0;
    }
    if (mode == 3)
        return to.there ? 0 : npos;
    to.usual = false;
    if (mode == 1) {
        if (size == 0 || data[0] >= kind.symbols)
            return npos;
        tables[first] = value(data[0]);
        to = {0, true, false};
        return 1;
    }
    std::int16_t parts[64];
    unsigned symbols, log;
    const std::size_t used = readParts(data, size, parts, symbols, log, kind.symbols, kind.mostLog);
    if (!used)
        return npos;
    spread(tables + first, parts, symbols, log, value);
    to = {log, true, false};
    return used;
}

/// Copies a match of any length and distance. With `few` nothing is written past its end.
inline void copyMatch(Byte* out, std::size_t distance, std::size_t length, bool few) noexcept
{
    const Byte* from = out - distance;
    Byte* const end = out + length;
    if (few) {
        while (out < end)
            *out++ = *from++;
        return;
    }
    if (distance < 16) {
        // The bytes that repeat, so often that 16 are there.
        Byte some[32];
        std::memcpy(some, from, 16);
        for (std::size_t n = distance; n < 16; n *= 2)
            std::memcpy(some + n, some, 16);
        for (const std::size_t step = 16 - 16 % distance; out < end; out += step)
            std::memcpy(out, some, 16);
        return;
    }
    // (A copy of bytes that are written just now waits for them: a long one goes on from further back, by a number of whole
    // distances.)
    while (out < end) {
        const std::size_t made = std::size_t(out - from), n = made < 512 ? std::min(made, std::size_t(end - out)) : std::size_t(end - out);
        for (std::size_t i = 0; i < n; i += 16)
            *reinterpret_cast<Sixteen*>(out + i) = *reinterpret_cast<const Sixteen*>(from + i);
        out += n;
        if (made >= 512)
            from += n;
    }
}

/// What a sequence copies: literals, and then what the output has at a distance.
struct Copy
{
    std::uint32_t literals, match;
    std::uint64_t distance;
};

bool Decoder::sequences(const Byte* data, std::size_t size, unsigned count, const Byte* lits, const Byte* const litEnd, const Byte* const begin, Byte*& outRef,
                        Byte* const end) noexcept
{
    if (size == 0 || data[size - 1] == 0)
        return false;
    const Entry* const table = tables;
    // `used`: how many bits are read. The next 57, or more, are the high ones of `held`.
    const Byte* const from = data + size - 8;
    const std::uint64_t all = size * 8;
    std::uint64_t used = std::countl_zero(data[size - 1]) + 1u, held;
    const auto look = [&] __attribute__((always_inline)) { held = left(load<std::uint64_t>(from - (used >> 3)), used & 7); };
    const auto take = [&](unsigned n) {
        const std::uint64_t v = top(held, n);
        used += n;
        held = left(held, n);
        return v;
    };
    look();
    std::uint64_t ls = take(states[0].log), os = (1 << kMostLog) + take(states[1].log), ms = (2 << kMostLog) + take(states[2].log), next = 0;
    std::uint64_t r0 = repeat[0], r1 = repeat[1], r2 = repeat[2];
    Byte* out = outRef;
    Byte* const outMost = std::size_t(end - out) > kLiterals + kMatch ? end - kLiterals - kMatch : out;
    Copy copies[kAtOnce], *to, *now;

    // Copies the start of what `now` says, and goes on to the next one when that was all: no branch looks at a match's length.
    // (Past the end of the literals there is something to read, for all that one round of `copies` can ask for.)
    const auto copy = [&] __attribute__((always_inline)) {
        const std::uint64_t literal = now->literals, match = now->match, distance = now->distance;
        Byte* const mid = out + literal;
        // (A match of 2 KB or more is copied at once too.)
        if ((literal | match >> 6) > kLiterals || distance < 16 || distance > std::uint64_t(mid - begin) || out >= outMost) [[unlikely]] {
            if (std::ptrdiff_t(literal) > litEnd - lits || std::uint64_t(end - out) < literal + match || distance == 0 || distance > std::uint64_t(mid - begin))
                return false;
            std::memcpy(out, lits, literal);
            copyMatch(mid, distance, match, std::size_t(end - out) < literal + match + kMatch);
            lits += literal;
            out = mid + match;
            ++now;
            return true;
        }
        std::memcpy(out, lits, kLiterals);
        for (unsigned i = 0; i < kMatch; i += 16)
            *reinterpret_cast<Sixteen*>(mid + i) = *reinterpret_cast<const Sixteen*>(mid - distance + i);
        lits += literal;
        Copy& same = *now;
        same.literals = 0;
#ifdef __aarch64__
        std::uint64_t rest, some;
        asm("subs %[rest], %[match], %[most]\n\t"
            "csel %[some], %[match], %[most], ls\n\t"
            "csel %[now], %[next], %[now], ls"
            : [rest] "=&r"(rest), [some] "=&r"(some), [now] "+&r"(now)
            : [match] "r"(match), [most] "r"(kMatch), [next] "r"(now + 1)
            : "cc");
        same.match = std::uint32_t(rest);
        out = mid + some;
#else
        same.match = std::uint32_t(match - kMatch);
        out = mid + (match < kMatch ? match : kMatch);
        now += match <= kMatch;
#endif
        return true;
    };

    while (count) {
        const unsigned some = std::min<unsigned>(count, std::size(copies));
        count -= some;
        to = now = copies;
        for (const Copy* const last = copies + some; to != last;) {
            const Entry l = table[ls], o = table[os], m = table[ms], both = l + m, sums = both + o;
            std::uint64_t h, value, match, literal;
            look();
            const std::uint64_t bits = sums >> 32 & 0xFF;
            if (bits > 57 || used > all) [[unlikely]] {
                if (used > all)
                    return false;
                value = 1u << (o & 63) | take(o & 63);
                look();
                match = take(m & 63);
                literal = take(l & 63);
                look();
                h = held;
                used += bits - (o & 63) - (m & 63) - (l & 63);
            } else {
                value = right(held >> 1 | std::uint64_t(1) << 63, ~o);
                h = left(held, o);
                match = top(h, m);
                h = left(h, m);
                literal = top(h, l);
                h = left(held, sums);
                used += bits;
            }
            match += m >> 46;
            literal += l >> 46;
            // The next states.
            ls = (l >> 16 & 0xFFFF) + top(h, l >> 8);
            ms = (m >> 16 & 0xFFFF) + top(left(h, l >> 8), m >> 8);
            os = (o >> 16 & 0xFFFF) + top(left(h, both >> 8), o >> 8);
            // One of the last three offsets, or a new one.
            if (value == 3 && literal == 0) [[unlikely]] {
                r2 = r1;
                r1 = r0;
                r0 -= 1;
            } else {
#ifdef __aarch64__
                std::uint64_t which, distance;
                asm("cmp %[literal], #0\n\t"
                    "cinc %[which], %[value], eq\n\t"
                    "cmp %[which], #2\n\t"
                    "csel %[which], %[r1], %[r0], eq\n\t"
                    "csel %[which], %[r2], %[which], hi\n\t"
                    "csel %[r2], %[r1], %[r2], hi\n\t"
                    "csel %[r1], %[r0], %[r1], hs\n\t"
                    "subs %[d], %[value], #3\n\t"
                    "csel %[r0], %[d], %[which], hi"
                    : [d] "=&r"(distance), [r0] "+&r"(r0), [r1] "+&r"(r1), [r2] "+&r"(r2), [which] "=&r"(which)
                    : [literal] "r"(literal), [value] "r"(value)
                    : "cc");
#else
                const std::uint64_t which = value + (literal == 0), distance = which == 2 ? r1 : which > 2 ? r2 : r0;
                r2 = which > 2 ? r1 : r2;
                r1 = which >= 2 ? r0 : r1;
                r0 = value > 3 ? value - 3 : distance;
#endif
            }
            *to++ = {std::uint32_t(literal), std::uint32_t(match), r0};
            next = (l >> 8 & 15) + (m >> 8 & 15) + (o >> 8 & 15);
            if (!copy())
                return false;
        }
        while (now != to)
            if (!copy())
                return false;
        if (lits > litEnd)
            return false;
    }
    // (The last sequence has no next states.)
    if (used - next != all)
        return false;
    const auto rest = std::uint64_t(litEnd - lits);
    if (rest > std::uint64_t(end - out))
        return false;
    std::memcpy(out, lits, rest);
    outRef = out + rest;
    repeat[0] = std::uint32_t(r0), repeat[1] = std::uint32_t(r1), repeat[2] = std::uint32_t(r2);
    return true;
}

bool Decoder::block(const Byte* data, std::size_t size, const Byte* begin, Byte*& out, Byte* end) noexcept
{
    const Byte* const stop = data + size;
    if (size < 2)
        return false;
    // The literals.
    const unsigned type = data[0] & 3, format = data[0] >> 2 & 3;
    const Byte* lits;
    std::size_t litSize;
    if (type < 2) {
        const unsigned head = format == 1 ? 2 : format == 3 ? 3 : 1;
        if (size < head + (type == 1))
            return false;
        litSize = head == 1 ? data[0] >> 3 : head == 2 ? load<std::uint16_t>(data) >> 4 : (data[0] | data[1] << 8 | data[2] << 16) >> 4;
        data += head;
        if (litSize > kBlock)
            return false;
        if (type == 1) {
            std::memset(buffer, *data++, litSize);
            lits = buffer;
        } else {
            if (litSize > std::size_t(stop - data))
                return false;
            lits = data;
            // (What copies the literals reads past their end.)
            if (std::size_t(stop - data) < litSize + kSlack) {
                std::memcpy(buffer, data, litSize);
                lits = buffer;
            }
            data += litSize;
        }
    } else {
        const unsigned head = format < 2 ? 3 : format + 2, bits = format < 2 ? 10 : format == 2 ? 14 : 18;
        if (size < head)
            return false;
        std::uint64_t v = 0;
        std::memcpy(&v, data, head);
        litSize = v >> 4 & ((1u << bits) - 1);
        std::size_t packed = v >> (4 + bits) & ((1u << bits) - 1);
        data += head;
        if (litSize > kBlock || packed > std::size_t(stop - data) || litSize == 0)
            return false;
        const Byte* from = data;
        data += packed;
        if (type == 2) {
            const std::size_t tree = huffTree(from, packed);
            if (!tree)
                return false;
            from += tree;
            packed -= tree;
        } else if (!huffLog) {
            return false;
        }
        if (!huffStreams(from, packed, format == 0 ? 1 : 4, buffer, litSize))
            return false;
        lits = buffer;
    }
    // The sequences.
    if (data == stop)
        return false;
    unsigned count = *data++;
    if (count == 0) {
        if (data != stop || litSize > std::size_t(end - out))
            return false;
        std::memcpy(out, lits, litSize);
        out += litSize;
        return true;
    }
    if (count >= 128) {
        const unsigned more = count == 255 ? 2 : 1;
        if (std::size_t(stop - data) < more)
            return false;
        count = more == 2 ? load<std::uint16_t>(data) + 0x7F00u : (count - 128) << 8 | data[0];
        data += more;
    }
    if (data == stop || (*data & 3))
        return false;
    const unsigned modes = *data++;
    for (unsigned which = 0; which < 3; ++which) {
        const std::size_t used = table(which, modes >> (6 - 2 * which) & 3, data, std::size_t(stop - data));
        if (used == npos)
            return false;
        data += used;
        if (data > stop)
            return false;
    }
    return sequences(data, std::size_t(stop - data), count, lits, lits + litSize, begin, out, end);
}

struct Head
{
    std::size_t bytes = 0;    ///< 0: no frame, or one that is not for this decoder
    std::uint64_t content = 0;
    bool check = false;
};
Head headOf(const Byte* data, std::size_t size) noexcept
{
    if (size < 9 || load<std::uint32_t>(data) != 0xFD2FB528u)
        return {};
    const unsigned d = data[4], single = d >> 5 & 1, dictionary = d & 3, kind = d >> 6;
    const std::size_t bytes = kind == 0 ? single : std::size_t(1) << kind, at = 5 + (single ? 0 : 1);
    // (No dictionary, the size of the content is there, and no window is past the 2 GB that libzstd takes.)
    if ((d & 8) || dictionary || !bytes || size < at + bytes + 3 || (!single && data[5] >> 3 > 21))
        return {};
    Head h{at + bytes, 0, (d & 4) != 0};
    std::memcpy(&h.content, data + at, bytes);
    h.content += kind == 1 ? 256 : 0;
    return h;
}

/// The low 32 bits of XXH64.
std::uint32_t checkOf(const Byte* p, std::size_t size) noexcept
{
    constexpr std::uint64_t k1 = 0x9E3779B185EBCA87u, k2 = 0xC2B2AE3D27D4EB4Fu, k3 = 0x165667B19E3779F9u, k4 = 0x85EBCA77C2B2AE63u, k5 = 0x27D4EB2F165667C5u;
    const Byte* const end = p + size;
    const auto round = [](std::uint64_t a, std::uint64_t in) { return std::rotl(a + in * k2, 31) * k1; };
    std::uint64_t h;
    if (size >= 32) {
        std::uint64_t v[4] = {k1 + k2, k2, 0, 0 - k1};
        for (; end - p >= 32; p += 32)
            for (int i = 0; i < 4; ++i)
                v[i] = round(v[i], load<std::uint64_t>(p + 8 * i));
        h = std::rotl(v[0], 1) + std::rotl(v[1], 7) + std::rotl(v[2], 12) + std::rotl(v[3], 18);
        for (const std::uint64_t a : v)
            h = (h ^ round(0, a)) * k1 + k4;
    } else {
        h = k5;
    }
    h += size;
    for (; end - p >= 8; p += 8)
        h = std::rotl(h ^ round(0, load<std::uint64_t>(p)), 27) * k1 + k4;
    if (end - p >= 4) {
        h = std::rotl(h ^ load<std::uint32_t>(p) * k1, 23) * k2 + k3;
        p += 4;
    }
    for (; p < end; ++p)
        h = std::rotl(h ^ *p * k5, 11) * k1;
    h = (h ^ h >> 33) * k2;
    h = (h ^ h >> 29) * k3;
    return std::uint32_t(h ^ h >> 32);
}

bool Decoder::frame(const Byte* data, std::size_t size, std::size_t head, bool check, Byte* const begin, std::size_t room) noexcept
{
    for (States& s : states)
        s.there = false;
    huffLog = 0;
    repeat[0] = 1, repeat[1] = 4, repeat[2] = 8;
    Byte* out = begin;
    Byte* const end = begin + room;
    const Byte *at = data + head, *const stop = data + size - (check ? 4 : 0);
    for (bool last = false; !last;) {
        if (stop - at < 3)
            return false;
        const unsigned h = at[0] | at[1] << 8 | at[2] << 16, type = h >> 1 & 3, n = h >> 3;
        at += 3;
        last = h & 1;
        if (type == 3 || n > kBlock || (type != 1 && n > std::size_t(stop - at)))
            return false;
        if (type == 2) {
            const Byte* from = at;
            if (at - data < std::ptrdiff_t(kFront)) {
                std::memcpy(firstBlock + kFront, at, n);
                from = firstBlock + kFront;
            }
            const Byte* const before = out;
            if (!block(from, n, begin, out, end) || std::size_t(out - before) > kBlock)
                return false;
            at += n;
        } else {
            if (n > std::size_t(end - out) || at == stop)
                return false;
            if (type == 0)
                std::memcpy(out, at, n);
            else
                std::memset(out, *at, n);
            at += type == 0 ? n : 1;
            out += n;
        }
    }
    return at == stop && out == end && (!check || load<std::uint32_t>(stop) == checkOf(begin, room));
}

}  // namespace

std::size_t unzstdSize(const std::uint8_t* data, std::size_t size) noexcept
{
    const Head h = headOf(data, size);
    // (A block of three bytes and one makes 128 KB at most.)
    return h.bytes && h.content <= size * (kBlock / 4) && h.content <= std::size_t(1) << 30 ? std::size_t(h.content) : 0;
}

bool unzstdWhole(const std::uint8_t* data, std::size_t size, std::uint8_t* out, std::size_t room) noexcept
{
    const Head h = headOf(data, size);
    if (!h.bytes || h.content != room)
        return false;
    const Workspace<Decoder> decoder;
    return decoder && decoder->frame(data, size, h.bytes, h.check, out, room);
}

}  // namespace pechka
