// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0
#include "brotli_decode.hpp"

#include <algorithm>
#include <array>
#include <cstring>
#include <new>
#include <utility>
#include <vector>

#include "brotli_tables.hpp"

namespace pechka {

namespace {

using namespace brotli;

/// A place of a table for a prefix code: the bits of the code, and the symbol from bit 16 on. With `kLonger` the code has more bits
/// than the root of the table: from bit 16 on is the place of the table where it goes on, and from bit 8 on how many bits that asks.
using Entry = std::uint32_t;
constexpr Entry kLonger = 0x80;
constexpr Entry entry(unsigned symbol, unsigned bits) noexcept { return symbol << 16 | bits; }

/// The same with all that a command says: the lowest bits count its code and its extra bits together, so one shift takes them all.
/// Then the bits of the code from bit 8 on, the extra bits of the insert length from 12 on, those of the copy length from 17 on, its
/// context from 24 on, the flags, and the two lengths from 32 and 48 on. Or with all that the code of a distance says: the extra
/// bits from 12 on, `kShort`, and from 32 on the first distance of it, or the code.
using Wide = std::uint64_t;
constexpr Wide kNear = 1u << 26, kMany = 1u << 27, kShort = 1u << 28;

/// Room written past the end of what is made.
constexpr std::size_t kSlack = 64;
constexpr unsigned kLiteralRoot = 8, kSmallRoot = 5;

/// The bits of the stream, the lowest first. `tail`: 32 bytes for its use, and that of its copies.
class Bits
{
public:
    Bits(const std::uint8_t* data, std::size_t size, std::uint8_t* tail) noexcept : at_(data), end_(data + size), last_(data), tail_(tail)
    {
        if (size >= 8)
            last_ = end_ - 8;
        else
            toTail();
    }
    /// 56 bits or more are there to be looked at.
    void fill() noexcept
    {
        if (at_ > last_) [[unlikely]]
            toTail();
        std::uint64_t more;
        std::memcpy(&more, at_, 8);
        hold_ |= more << (count_ & 63);
        at_ += 7 - (count_ >> 3 & 7);
        count_ |= 56;
    }
    static constexpr std::size_t kTail = 32;
    std::uint64_t peek() const noexcept { return hold_; }
    /// Only the lowest six bits of `n` count, but bit 7 has to be zero: so an entry of a table can be given as it is.
    void drop(std::uint64_t n) noexcept
    {
        hold_ >>= n & 63;
        count_ -= n;
    }
    /// How many bits are there.
    unsigned count() const noexcept { return unsigned(count_ & 63); }
    std::uint32_t take(unsigned n) noexcept
    {
        const std::uint32_t v = std::uint32_t(hold_ & ((std::uint64_t(1) << n) - 1));
        drop(n);
        return v;
    }
    std::uint32_t read(unsigned n) noexcept
    {
        fill();
        return take(n);
    }
    /// Whether more was taken than there is.
    bool over() const noexcept { return at_ > end_ && std::size_t(at_ - end_) * 8 > count(); }
    /// Goes on at the next whole byte; false when a bit before it is set.
    bool align() noexcept { return take(count_ & 7) == 0; }
    /// The bytes from here on, after `align`; and `n` of them are read.
    const std::uint8_t* bytes(std::size_t n) noexcept
    {
        at_ -= count() >> 3;
        hold_ = count_ = 0;
        const std::size_t left = at_ < end_ ? std::size_t(end_ - at_) : 0;
        if (n > left)
            return nullptr;
        const std::uint8_t* const from = at_;
        at_ += n;
        return from;
    }
    /// Whether all is read but the bits that fill the last byte.
    bool ended() noexcept { return !over() && at_ - (count() >> 3) == end_; }

private:
    /// The last bytes are read from a copy that has zeros after them; past those, nothing but zeros comes.
    void toTail() noexcept
    {
        if (!inTail_) {
            inTail_ = true;
            // (With the bytes that are in the bits only: `bytes` goes back to them. Both are less than eight.)
            const std::size_t before = count() >> 3, rest = std::size_t(end_ - at_);
            std::memset(tail_, 0, kTail);
            if (before + rest)
                std::memcpy(tail_, at_ - before, before + rest);
            at_ = tail_ + before;
            end_ = at_ + rest;
            last_ = tail_ + kTail - 8;
        } else {
            at_ = last_;
        }
    }

    const std::uint8_t *at_, *end_, *last_;
    std::uint64_t hold_ = 0;
    std::uint64_t count_ = 0;  ///< the lowest six bits of it; what is above them is left over
    std::uint8_t* tail_;
    bool inTail_ = false;
};

/// The place of the next symbol of a code, of which the bits are there.
template <unsigned Root>
inline Entry next(Bits& in, const Entry* table) noexcept
{
    Entry e = table[in.peek() & ((1u << Root) - 1)];
    if (e & kLonger) [[unlikely]] {
        in.drop(Root);
        e = table[(e >> 16) + (in.peek() & ((1u << (e >> 8 & 15)) - 1))];
    }
    in.drop(e);
    return e;
}
template <unsigned Root>
inline unsigned symbol(Bits& in, const Entry* table) noexcept { return next<Root>(in, table) >> 16; }

/// The next code after `key` of `n` bits, both with their first bit lowest.
inline std::uint32_t after(std::uint32_t key, unsigned n) noexcept
{
    std::uint32_t step = 1u << (n - 1);
    while (key & step)
        step >>= 1;
    return step ? (key & (step - 1)) + step : 0;
}

/// The symbols that a code has, in their order: runs of those with one length.
struct Used
{
    struct Run
    {
        std::uint16_t symbol, many, length;
    };
    Run list[kCommands];
    unsigned size = 0;
    std::uint16_t counts[16] = {};  ///< of the symbols of each length

    void add(unsigned symbol, unsigned length, unsigned many = 1) noexcept
    {
        list[size++] = {std::uint16_t(symbol), std::uint16_t(many), std::uint16_t(length)};
        counts[length] = std::uint16_t(counts[length] + many);
    }
};

/// The numbers of up to 10 bits with their bits in the other order; those of n bits begin at 1 << n.
constexpr auto kTurned = [] {
    std::array<std::uint16_t, 2048> all{};
    for (unsigned n = 1; n < 11; ++n)
        for (unsigned i = 0; i < 1u << (n - 1); ++i) {
            // (Of the numbers of n - 1 bits: a zero in front goes behind.)
            all[(1u << n) + 2 * i] = all[(1u << (n - 1)) + i];
            all[(1u << n) + 2 * i + 1] = std::uint16_t(all[(1u << (n - 1)) + i] | 1u << (n - 1));
        }
    return all;
}();

/// The place of a table for a code of `n` bits, from what `all` has for its symbol; and the one for longer codes.
constexpr Entry placeOf(Entry said, unsigned n) noexcept { return said | n; }
constexpr Wide placeOf(Wide said, unsigned n) noexcept { return said + (n << 8 | n); }
template <typename T>
constexpr T longer(std::size_t sub, unsigned wide) noexcept { return T(sub) << (sizeof(T) == 8 ? 32 : 16) | wide << 8 | kLonger; }

/// Appends the table of a code, which is whole. (So its codes fill it, and none is too long.) `all`: what the places say of each
/// symbol, or none: the symbol.
template <typename T>
void build(std::vector<T>& to, const Used& used, unsigned root, const T* all = nullptr)
{
    const std::uint16_t* const counts = used.counts;
    std::uint16_t starts[16];
    T sorted[kCommands];
    unsigned sum = 0;
    for (unsigned n = 1; n < 16; ++n) {
        starts[n] = std::uint16_t(sum);
        sum += counts[n];
    }
    for (unsigned i = 0; i < used.size; ++i) {
        const auto [symbol, many, length] = used.list[i];
        T* const to = sorted + starts[length];
        starts[length] = std::uint16_t(starts[length] + many);
        for (unsigned k = 0; k < many; ++k)
            to[k] = all ? all[symbol + k] : T(entry(symbol + k, 0));
    }
    const std::size_t base = to.size();
    to.resize(base + (std::size_t(1) << root));
    T* table = to.data() + base;
    std::uint32_t key = 0;
    unsigned next = 0;
    // (A table of n bits is twice the one of n - 1, and the codes of n bits are where that had none.)
    for (unsigned n = 1; n <= root; ++n) {
        const std::size_t half = std::size_t(1) << (n - 1);
        std::memcpy(table + half, table, half * sizeof(T));
        for (unsigned k = counts[n]; k; --k) {
            table[key] = placeOf(sorted[next++], n);
            key = after(key, n);
        }
    }
    // The longer ones: their codes go up by one from table to table, and so do the places, whose bits are in the other order.
    for (unsigned n = root + 1, k = 0; n < 16;) {
        if (k == counts[n]) {
            ++n;
            k = 0;
            continue;
        }
        // As wide as the codes that begin so need: those of each length until the table is full.
        unsigned wide = n - root;
        int left = (1 << wide) - (counts[n] - int(k));
        for (unsigned m = n + 1; left > 0 && m < 16; ++m) {
            left = 2 * left - counts[m];
            ++wide;
        }
        const std::size_t sub = to.size() - base;
        to.resize(to.size() + (std::size_t(1) << wide));
        table = to.data() + base;
        table[key] = longer<T>(sub, wide);
        const std::uint16_t* const place = kTurned.data() + (std::size_t(1) << wide);
        for (unsigned at = 0; at < 1u << wide;) {
            for (; k == counts[n]; k = 0)
                ++n;
            const unsigned many = 1u << (wide - (n - root));
            const unsigned some = std::min(counts[n] - k, ((1u << wide) - at) / many);
            k += some;
            if (many == 1)
                for (const unsigned end = at + some; at < end; ++at)
                    table[sub + place[at]] = placeOf(sorted[next++], n - root);
            else
                for (const unsigned end = at + some * many; at < end;) {
                    const T e = placeOf(sorted[next++], n - root);
                    for (unsigned i = 0; i < many; ++i)
                        table[sub + place[at++]] = e;
                }
        }
        key = after(key, root);
    }
}

/// Reads a prefix code (section 3.4 and 3.5) and appends its table. False: a fault.
template <typename T>
bool readCode(Bits& in, std::vector<T>& to, unsigned alphabet, unsigned root, const T* all = nullptr)
{
    in.fill();
    Used used;
    const unsigned skip = in.take(2);
    const auto only = [&](unsigned s) { to.insert(to.end(), std::size_t(1) << root, all ? all[s] : T(entry(s, 0))); };
    if (skip == 1) {
        unsigned width = 0;
        while ((alphabet - 1) >> width)
            ++width;
        const unsigned n = in.take(2) + 1;
        unsigned s[4];
        for (unsigned i = 0; i < n; ++i) {
            s[i] = in.take(width);
            if (s[i] >= alphabet)
                return false;
            for (unsigned k = 0; k < i; ++k)
                if (s[k] == s[i])
                    return false;
        }
        if (n == 1) {
            only(s[0]);
            return true;
        }
        const bool deep = n == 4 && in.take(1);
        static constexpr std::uint8_t kLengths[4][4] = {{1, 1}, {1, 2, 2}, {2, 2, 2, 2}, {1, 2, 3, 3}};
        // (Those of one length are in the order of the symbols, whatever order they came in.)
        const std::uint8_t* const lengths = kLengths[deep ? 3 : n - 2];
        for (unsigned length = 1; length < 4; ++length) {
            const auto [from, end] = std::equal_range(lengths, lengths + n, length);
            std::sort(s + (from - lengths), s + (end - lengths));
            for (auto l = from; l < end; ++l)
                used.add(s[l - lengths], length);
        }
        build(to, used, root, all);
        return true;
    }
    std::uint8_t first[18] = {};
    int space = 32;
    unsigned codes = 0, one = 0;
    for (unsigned i = skip; i < 18 && space > 0; ++i) {
        // (0, 3, 4 with two bits; 2 with three; 1 and 5 with four.)
        static constexpr std::uint8_t kBits[16] = {2, 2, 2, 3, 2, 2, 2, 4, 2, 2, 2, 3, 2, 2, 2, 4}, kValue[16] = {0, 4, 3, 2, 0, 4, 3, 1, 0, 4, 3, 2, 0, 4, 3, 5};
        in.fill();
        const unsigned k = in.peek() & 15;
        in.drop(kBits[k]);
        if (const unsigned v = kValue[k]) {
            first[kLengthOrder[i]] = std::uint8_t(v);
            space -= 32 >> v;
            ++codes;
            one = kLengthOrder[i];
        }
    }
    if (codes != 1 && space != 0)
        return false;
    static thread_local std::vector<Entry> small;
    small.clear();
    if (codes == 1) {
        small.insert(small.end(), std::size_t(1) << kSmallRoot, entry(one, 0));
    } else {
        for (unsigned i = 0; i < 18; ++i)
            if (first[i])
                used.add(i, first[i]);
        build<Entry>(small, used, kSmallRoot);
        used.size = 0;
        std::fill_n(used.counts, 16, std::uint16_t(0));
    }
    int room = 32768;
    unsigned s = 0, repeat = 0, before = 8, was = 0;
    while (s < alphabet && room > 0) {
        in.fill();
        const unsigned v = symbol<kSmallRoot>(in, small.data());
        if (v < 16) {
            repeat = 0;
            if (v) {
                used.add(s, v);
                before = v;
                room -= 32768 >> v;
            }
            ++s;
            continue;
        }
        // The one before again, or a zero; one such code after another counts on.
        const unsigned extra = v == 16 ? 2 : 3, again = v == 16 ? before : 0;
        if (repeat == 0 || was != again)
            repeat = 0;
        was = again;
        const unsigned old = repeat;
        if (repeat > 0)
            repeat = (repeat - 2) << extra;
        repeat += in.take(extra) + 3;
        const unsigned n = repeat - old;
        if (s + n > alphabet)
            return false;
        if (again) {
            used.add(s, again, n);
            room -= int(n) << (15 - again);
        }
        s += n;
    }
    if (room != 0)
        return false;
    build(to, used, root, all);
    return true;
}

/// A number from 1 to 256 (section 9.2).
unsigned upTo256(Bits& in) noexcept
{
    in.fill();
    if (!in.take(1))
        return 1;
    const unsigned n = in.take(3);
    return 1 + (1u << n) + in.take(n);
}

/// Which tree each context has.
bool readMap(Bits& in, std::vector<std::uint8_t>& map, std::size_t size, unsigned trees)
{
    map.assign(size, 0);
    if (trees == 1)
        return true;
    in.fill();
    const unsigned most = in.take(1) ? in.take(4) + 1 : 0;
    thread_local std::vector<Entry> table;
    table.clear();
    if (!readCode(in, table, trees + most, kLiteralRoot))
        return false;
    for (std::size_t i = 0; i < size;) {
        in.fill();
        const unsigned v = symbol<kLiteralRoot>(in, table.data());
        if (v == 0) {
            ++i;
        } else if (v <= most) {
            const std::size_t n = (std::size_t(1) << v) + in.take(v);
            if (n > size - i)
                return false;
            i += n;
        } else {
            map[i++] = std::uint8_t(v - most);
        }
    }
    if (in.read(1)) {
        // Each is a place in a list, and what is there goes to its front.
        std::uint8_t list[256];
        for (unsigned i = 0; i < 256; ++i)
            list[i] = std::uint8_t(i);
        for (std::uint8_t& m : map) {
            const unsigned at = m;
            const std::uint8_t v = list[at];
            std::memmove(list + 1, list, at);
            list[0] = m = v;
        }
    }
    return true;
}

/// The blocks of one of the three kinds of symbols: which type it is, and how many symbols are left.
struct Blocks
{
    unsigned types = 1, type = 0, before = 1;
    std::uint32_t left = 0;
    std::vector<Entry> tables;
    std::size_t counts = 0;  ///< where the table of the counts is

    std::uint32_t count(Bits& in) noexcept
    {
        in.fill();
        const Range r = kBlockCount[symbol<kLiteralRoot>(in, tables.data() + counts)];
        return r.base + in.take(r.bits);
    }
    bool read(Bits& in)
    {
        types = upTo256(in);
        type = 0;
        before = 1;
        left = 1u << 28;  // (more than a part has)
        if (types == 1)
            return true;
        tables.clear();
        if (!readCode(in, tables, types + 2, kLiteralRoot))
            return false;
        counts = tables.size();
        if (!readCode(in, tables, 26, kLiteralRoot))
            return false;
        left = count(in);
        return true;
    }
    void next(Bits& in) noexcept
    {
        if (types == 1) {
            left = 1u << 28;
            return;
        }
        in.fill();
        const unsigned code = symbol<kLiteralRoot>(in, tables.data());
        unsigned to = code == 0 ? before : code == 1 ? type + 1 : code - 2;
        if (to >= types)
            to -= types;
        before = type;
        type = to;
        left = count(in);
    }
};

/// All that a command says, as in `Wide`.
constexpr std::array<Wide, kCommands> commands() noexcept
{
    std::array<Wide, kCommands> all{};
    for (unsigned c = 0; c < kCommands; ++c) {
        const Range i = kInsert[kInsertCell[c >> 6] + (c >> 3 & 7)], k = kCopy[kCopyCell[c >> 6] + (c & 7)];
        all[c] = Wide(i.bits + k.bits) | Wide(i.bits) << 12 | Wide(k.bits) << 17 | Wide(distanceContext(k.base)) << 24 | (c < 128 ? kNear : 0) |
                 (i.bits + k.bits > 41 ? kMany : 0) | Wide(i.base) << 32 | Wide(k.base) << 48;
    }
    return all;
}
constexpr std::array<Wide, kCommands> kAll = commands();

constexpr std::uint64_t low(std::uint64_t v, unsigned bits) noexcept { return v & ~(~std::uint64_t(0) << bits); }

/// `n` bytes of the output again, from `back` bytes before; up to 31 more are written.
inline void again(std::uint8_t* to, std::size_t back, std::size_t n) noexcept
{
    const std::uint8_t* from = to - back;
    if (back >= 16) {
        std::uint8_t* const end = to + n;
        do {
            std::memcpy(to, from, 16);
            std::memcpy(to + 16, from + 16, 16);
            std::memcpy(to + 32, from + 32, 16);
            std::memcpy(to + 48, from + 48, 16);
            to += 64;
            from += 64;
        } while (to < end);
        return;
    }
    if (back == 1) {
        std::memset(to, *from, n);
        return;
    }
    // (What repeats is written until 16 bytes of it are there.)
    std::size_t whole = back;
    while (whole < 16)
        whole += back;
    for (std::size_t i = 0; i < std::min(whole, n); ++i)
        to[i] = from[i];
    for (std::size_t i = whole; i < n; i += 16)
        std::memcpy(to + i, to + i - whole, 16);
}

/// The literals, and what each is as the context of the next one, from bit 8 on, and of the one after that, from bit 24 on.
const Entry* contextsOf(unsigned mode) noexcept
{
    static const auto all = [] {
        std::array<Entry, 1024> to;
        for (unsigned i = 0; i < 1024; ++i) {
            const std::uint8_t* const of = _kBrotliContextLookupTable + ((i >> 8) << 9) + (i & 255);
            to[i] = Entry(of[0]) << 8 | Entry(of[256]) << 24 | entry(i & 255, 0);
        }
        return to;
    }();
    return all.data() + (mode << 8);
}

/// What a part is read by. A thread keeps it, as few bytes are read faster than it is made.
struct Tables
{
    std::vector<std::uint8_t> modes_, literalMap_, distanceMap_;
    std::vector<Entry> literals_;
    std::vector<Wide> commands_, distances_;
    std::vector<std::uint32_t> literalAt_, commandAt_, distanceAt_;
};

class Decoder : Tables
{
public:
    /// The tables, back for the next one.
    Tables tables() noexcept { return std::move(*this); }

    Decoder(Tables&& tables, const std::uint8_t* data, std::size_t size, std::size_t most, Unbrotlied& out) noexcept : Tables(std::move(tables)), in_(data, size, tail_), most_(most ? most : ~std::size_t(0) >> 1), out_(out) {}

    bool all()
    {
        if (!window())
            return false;
        for (;;) {
            in_.fill();
            const bool last = in_.take(1);
            if (last && in_.take(1))
                break;
            const unsigned nibbles = in_.take(2) + 4;
            if (nibbles == 7) {
                // Data that is none of the content.
                if (last || in_.take(1))
                    return false;
                const unsigned n = in_.take(2);
                const std::size_t skip = n ? std::size_t(in_.take(8 * n)) + 1 : 0;
                if ((n > 1 && (skip - 1) >> (8 * (n - 1)) == 0) || !in_.align() || !in_.bytes(skip))
                    return false;
                continue;
            }
            const std::size_t size = std::size_t(in_.take(4 * nibbles)) + 1;
            if (nibbles > 4 && (size - 1) >> (4 * (nibbles - 1)) == 0)
                return false;
            if (size > most_ - made_ || in_.over() || !room(size, last))
                return false;
            if (!last && in_.take(1)) {
                if (!in_.align())
                    return false;
                const std::uint8_t* const from = in_.bytes(size);
                if (!from)
                    return false;
                std::memcpy(base_ + made_, from, size);
                made_ += size;
            } else if (!part(size)) {
                return false;
            }
            if (last)
                break;
        }
        out_.size = made_;
        return in_.align() && in_.ended();
    }

private:
    bool window() noexcept
    {
        unsigned bits = 16;
        in_.fill();
        if (in_.take(1)) {
            if (const unsigned n = in_.take(3)) {
                bits = 17 + n;
            } else {
                const unsigned m = in_.take(3);
                if (m == 1)
                    return false;
                bits = m ? 8 + m : 17;
            }
        }
        reach_ = (std::size_t(1) << bits) - 16;
        return true;
    }

    /// Room for `more` bytes; `last`: no more come after them.
    bool room(std::size_t more, bool last) noexcept
    {
        const std::size_t need = made_ + more + kSlack;
        if (need <= room_)
            return true;
        const std::size_t size = last ? need : std::max(need, room_ + room_ / 2);
        auto* const p = static_cast<std::uint8_t*>(std::realloc(out_.bytes.get(), size));
        if (!p)
            return false;
        (void)out_.bytes.release();
        out_.bytes.reset(p);
        base_ = p;
        room_ = size;
        return true;
    }

    /// One part of the content, `size` bytes, by its own codes.
    bool part(std::size_t size)
    {
        for (Blocks& b : blocks_)
            if (!b.read(in_))
                return false;
        in_.fill();
        const unsigned postfix = in_.take(2), direct = in_.take(4) << postfix;
        modes_.resize(blocks_[0].types);
        for (std::uint8_t& m : modes_)
            m = std::uint8_t(in_.read(2));
        const unsigned literalTrees = upTo256(in_);
        if (!readMap(in_, literalMap_, std::size_t(blocks_[0].types) << 6, literalTrees))
            return false;
        const unsigned distanceTrees = upTo256(in_);
        if (!readMap(in_, distanceMap_, std::size_t(blocks_[2].types) << 2, distanceTrees))
            return false;
        const unsigned distances = 16 + direct + (48u << postfix);
        // (Small tables for a few commands: they take longer to make than to read.)
        const bool few = size < 4096;
        // (Their places say what the literals are as contexts, if that is one thing for all blocks.)
        told_ = literalTrees > 1 && std::count(modes_.begin(), modes_.end(), modes_[0]) == std::ptrdiff_t(modes_.size());
        if (!trees(literals_, literalAt_, literalTrees, 256, kLiteralRoot, told_ ? contextsOf(modes_[0]) : nullptr) || !trees(commands_, commandAt_, blocks_[1].types, kCommands, few ? 7 : 9, kAll.data()))
            return false;
        Wide all[16 + 120 + 384];
        for (unsigned d = 0; d < 16; ++d)
            all[d] = Wide(d) << 32 | kShort;
        for (unsigned d = 16; d < distances; ++d) {
            if (d < 16 + direct) {
                all[d] = Wide(d - 15) << 32;
                continue;
            }
            const unsigned v = d - 16 - direct, high = v >> postfix, rest = v & ((1u << postfix) - 1), bits = 1 + (high >> 1);
            all[d] = Wide(((((2 + (high & 1)) << bits) - 4) << postfix) + rest + direct + 1) << 32 | bits << 12 | bits;
        }
        if (!trees(distances_, distanceAt_, distanceTrees, distances, few ? 6 : 8, all) || in_.over())
            return false;
        return few ? body<7, 6>(size, postfix) : body<9, 8>(size, postfix);
    }

    /// Reads `n` codes: their tables one after another in `to`, each from its place in `at` on.
    template <typename T>
    bool trees(std::vector<T>& to, std::vector<std::uint32_t>& at, unsigned n, unsigned alphabet, unsigned root, const T* all)
    {
        to.clear();
        at.clear();
        for (unsigned i = 0; i < n; ++i) {
            at.push_back(std::uint32_t(to.size()));
            if (!readCode(in_, to, alphabet, root, all))
                return false;
        }
        return true;
    }

    /// The tables of the contexts of the literals' block type.
    void literalType() noexcept
    {
        const unsigned type = blocks_[0].type;
        const std::uint8_t* const map = literalMap_.data() + (std::size_t(type) << 6);
        same_ = true;
        for (unsigned c = 0; c < 64; ++c) {
            of_[c] = literals_.data() + literalAt_[map[c]];
            same_ &= map[c] == map[0];
        }
        context_ = _kBrotliContextLookupTable + (std::size_t(modes_[type]) << 9);
    }

    template <unsigned CommandRoot, unsigned DistanceRoot>
    bool body(std::size_t size, unsigned postfix) noexcept
    {
        // (All that a turn asks is in variables whose address nobody has: a byte written could be any other.)
        Bits in = in_;
        std::uint8_t* to = base_ + made_;
        std::uint8_t *const begin = base_, *const end = to + size;
        const std::size_t reach = reach_;
        std::uint32_t literalsLeft = blocks_[0].left, commandsLeft = blocks_[1].left, distancesLeft = blocks_[2].left;
        std::size_t last0 = last_[0], last1 = last_[1], last2 = last_[2], last3 = last_[3];
        literalType();
        const bool told = told_;
        bool same = same_;
        const std::uint8_t* context = context_;
        const Entry* const* const of = of_;
        const Entry* literal = of_[0];
        const Wide* command = commands_.data() + commandAt_[0];
        const Wide *distance[4], *anyDistance = nullptr;
        constexpr std::uint32_t commandMask = (1u << CommandRoot) - 1, distanceMask = (1u << DistanceRoot) - 1;
        const auto distances = [&](unsigned type) {
            for (unsigned c = 0; c < 4; ++c)
                distance[c] = distances_.data() + distanceAt_[distanceMap_[type * 4 + c]];
            // (Which table it is need not wait for the command when all are one.)
            anyDistance = std::all_of(distance, distance + 4, [&](const Wide* d) { return d == distance[0]; }) ? distance[0] : nullptr;
        };
        distances(0);
        const auto turn = [&](Blocks& blocks) {
            Bits now = in;
            blocks.next(now);
            in = now;
            return blocks.left;
        };
        in.fill();
        while (to < end) {
            if (!commandsLeft) [[unlikely]] {
                commandsLeft = turn(blocks_[1]);
                command = commands_.data() + commandAt_[blocks_[1].type];
                in.fill();
            }
            --commandsLeft;
            Wide c = command[in.peek() & commandMask];
            if (c & kLonger) [[unlikely]] {
                in.drop(CommandRoot);
                c = command[(c >> 32) + low(in.peek(), c >> 8 & 15)];
            }
            std::size_t insert = c >> 32 & 0xFFFF, copy = c >> 48;
            const unsigned insertBits = c >> 12 & 31, copyBits = c >> 17 & 31;
            const std::uint64_t extra = in.peek() >> (c >> 8 & 15);
            if (c & kMany) [[unlikely]] {
                in.drop((c >> 8 & 15) + insertBits);
                insert += low(extra, insertBits);
                in.fill();
                copy += low(in.peek(), copyBits);
                in.drop(copyBits);
            } else {
                insert += low(extra, insertBits);
                copy += low(extra >> insertBits, copyBits);
                in.drop(c);
            }
            if (in.count() < 39)
                in.fill();
            if (insert) {
                if (insert > std::size_t(end - to)) [[unlikely]]
                    return false;
                if (same && insert <= literalsLeft) [[likely]] {
                    literalsLeft -= std::uint32_t(insert);
                    std::uint8_t* const stop = to + insert;
                    // (The bits of two are there.)
                    to[0] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                    if (insert > 1) {
                        to[1] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                        for (to += 2; to < stop; to += 3) {
                            in.fill();
                            to[0] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                            if (stop - to == 1)
                                break;
                            to[1] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                            if (stop - to == 2)
                                break;
                            to[2] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                        }
                    }
                    to = stop;
                    insert = 0;
                }
                while (insert) {
                    if (!literalsLeft) [[unlikely]] {
                        literalsLeft = turn(blocks_[0]);
                        literalType();
                        same = same_;
                        context = context_;
                        literal = of_[0];
                    }
                    std::size_t n = std::min<std::size_t>(insert, literalsLeft);
                    insert -= n;
                    literalsLeft -= std::uint32_t(n);
                    if (same) {
                        for (; n >= 3; n -= 3, to += 3) {
                            in.fill();
                            to[0] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                            to[1] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                            to[2] = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                        }
                        in.fill();
                        for (; n; --n)
                            *to++ = std::uint8_t(symbol<kLiteralRoot>(in, literal));
                        continue;
                    }
                    unsigned p1 = to > begin ? to[-1] : 0, p2 = to > begin + 1 ? to[-2] : 0;
                    if (told) [[likely]] {
                        unsigned c1 = context[p1], c2 = context[256 + p1], before = context[256 + p2];
                        const auto one = [&] {
                            const Entry e = pechka::next<kLiteralRoot>(in, of[c1 | before]);
                            before = std::exchange(c2, e >> 24);
                            c1 = e >> 8 & 63;
                            *to++ = std::uint8_t(e >> 16);
                        };
                        for (; n >= 3; n -= 3) {
                            in.fill();
                            one();
                            one();
                            one();
                        }
                        in.fill();
                        for (; n; --n)
                            one();
                        continue;
                    }
                    const auto one = [&] {
                        const unsigned v = symbol<kLiteralRoot>(in, of[context[p1] | context[256 + p2]]);
                        p2 = p1;
                        p1 = v;
                        *to++ = std::uint8_t(v);
                    };
                    for (; n >= 3; n -= 3) {
                        in.fill();
                        one();
                        one();
                        one();
                    }
                    in.fill();
                    for (; n; --n)
                        one();
                }
                if (to == end)
                    break;
                in.fill();
            }
            const std::size_t most = std::min(std::size_t(to - begin), reach);
            std::size_t back = last0;
            if (!(c & kNear)) {
                if (!distancesLeft) [[unlikely]] {
                    distancesLeft = turn(blocks_[2]);
                    distances(blocks_[2].type);
                    in.fill();
                }
                --distancesLeft;
                const Wide* table = anyDistance;
                if (!table)
                    table = distance[c >> 24 & 3];
                Wide d = table[in.peek() & distanceMask];
                if (d & kLonger) [[unlikely]] {
                    in.drop(DistanceRoot);
                    d = table[(d >> 32) + low(in.peek(), d >> 8 & 15)];
                }
                back = (d >> 32) + (low(in.peek() >> (d >> 8 & 15), d >> 12 & 31) << postfix);
                in.drop(d);
                bool again = false;
                if (d & kShort) {
                    const std::size_t lasts[4] = {last0, last1, last2, last3};
                    const std::int64_t v = std::int64_t(lasts[std::uint8_t(kNearOf[back])]) + kNearBy[back];
                    if (v <= 0)
                        return false;
                    again = back == 0;
                    back = std::size_t(v);
                }
                if (!again && back <= most) {
                    last3 = last2;
                    last2 = last1;
                    last1 = last0;
                    last0 = back;
                }
            }
            in.fill();
            if (back <= most) [[likely]] {
                if (copy > std::size_t(end - to)) [[unlikely]]
                    return false;
                pechka::again(to, back, copy);
                to += copy;
                continue;
            }
            // A word of the dictionary, perhaps changed.
            const BrotliDictionary* const words = BrotliGetDictionary();
            if (copy < 4 || copy > 24 || !words->size_bits_by_length[copy])
                return false;
            const std::size_t word = back - most - 1, bits = words->size_bits_by_length[copy], change = word >> bits;
            if (change > 120)
                return false;
            const std::uint8_t* const from = words->data + words->offsets_by_length[copy] + low(word, unsigned(bits)) * copy;
            std::size_t made = copy;
            if (change == 0)
                std::memcpy(to, from, 24);
            else
                made = std::size_t(BrotliTransformDictionaryWord(to, from, int(copy), BrotliGetTransforms(), int(change)));
            if (made > std::size_t(end - to) || in.over())  // (a word can come to nothing)
                return false;
            to += made;
        }
        last_[0] = last0;
        last_[1] = last1;
        last_[2] = last2;
        last_[3] = last3;
        made_ += size;
        in_ = in;
        return !in.over();
    }

    std::uint8_t tail_[Bits::kTail];
    Bits in_;
    std::size_t most_;
    Unbrotlied& out_;
    std::uint8_t* base_ = nullptr;
    std::size_t room_ = 0, made_ = 0, reach_ = 0;
    std::size_t last_[4] = {4, 11, 15, 16};  ///< the last distances, the newest first
    Blocks blocks_[3];
    const Entry* of_[64];
    bool same_ = true, told_ = false;
    const std::uint8_t* context_ = nullptr;
};

}  // namespace

bool unbrotli(const std::uint8_t* data, std::size_t size, std::size_t most, Unbrotlied& out) noexcept
{
    try {
        static thread_local Tables kept;
        Decoder d(std::move(kept), data, size, most, out);
        const bool good = size && d.all();
        kept = d.tables();
        return good;
    } catch (const std::bad_alloc&) {
        return false;
    }
}

}  // namespace pechka
