// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0
#include "brotli_encode.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <limits>
#include <memory>
#include <new>
#include <string_view>
#include <utility>
#include <vector>

#include "brotli_tables.hpp"
#if defined(__ARM_NEON) && defined(__aarch64__)
#include "matches.hpp"
#endif

namespace pechka {

namespace {

using namespace brotli;
using Byte = std::uint8_t;
using U32 = std::uint32_t;
using U64 = std::uint64_t;

constexpr unsigned kLiterals = 256, kDistances = 64, kContexts = 64;
/// The most of the content that shares its codes.
constexpr std::size_t kPart = std::size_t(1) << 20;
/// Data up to this size has much that only the dictionary has.
// What copies cost, in quarters of a bit: a command and its distance, but for the size of this; and a distance that goes by one of the
// last four, but not the last one.
constexpr int kCopyCost = 28, kNearCost = 24;
constexpr U32 kSpelled = 32768;

template <typename T>
T load(const Byte* p) noexcept
{
    T v;
    std::memcpy(&v, p, sizeof v);
    return v;
}
constexpr unsigned log2Of(U32 v) noexcept { return unsigned(std::bit_width(v)) - 1; }

/// The base-2 logarithm, right to 1/1000 or so.
class Logs
{
public:
    float operator()(U32 v) const noexcept
    {
        if (v < 4096)
            return table_[v];
        const unsigned shift = log2Of(v) - 11;
        return table_[v >> shift] + float(shift);
    }

private:
    static const float* table() noexcept
    {
        static const auto all = [] {
            std::array<float, 4096> all{};
            for (unsigned i = 1; i < 4096; ++i)
                all[i] = std::log2(float(i));
            return all;
        }();
        return all.data();
    }
    const float* table_ = table();
};

/// Room for values that are written before they are read.
template <typename T>
class Buffer
{
public:
    T* get(std::size_t n)
    {
        if (n > size_) {
            size_ = 0;
            room_ = std::make_unique_for_overwrite<T[]>(n);
            size_ = n;
        }
        return room_.get();
    }

private:
    std::unique_ptr<T[]> room_;
    std::size_t size_ = 0;
};

/// Bits from the lowest on. After `flush` there are 7 at most, and 56 more fit.
class Writer
{
public:
    explicit Writer(std::string& out) noexcept : out_(out) {}
    /// Room for `n` more bytes, which the writes until the next call do not check.
    void room(std::size_t n)
    {
        const std::size_t at = at_ ? std::size_t(at_ - begin()) : out_.size();
        if (out_.size() < at + n + 8)
            out_.resize(std::max(at + n + 8, out_.size() + out_.size() / 2));
        at_ = begin() + at;
    }
    void put(U64 v, unsigned n) noexcept
    {
        hold_ |= v << count_;
        count_ += n;
    }
    void flush() noexcept
    {
        std::memcpy(at_, &hold_, 8);
        at_ += count_ >> 3;
        hold_ >>= count_ & 56;
        count_ &= 7;
    }
    void write(U64 v, unsigned n) noexcept
    {
        put(v, n);
        flush();
    }
    void align() noexcept
    {
        count_ = (count_ + 7) & ~7u;
        flush();
    }
    void bytes(const Byte* p, std::size_t n) noexcept
    {
        std::memcpy(at_, p, n);
        at_ += n;
    }
    /// How many bits are written; and goes back to where there were so many, of which the last byte had `last`.
    std::size_t size() const noexcept { return std::size_t(at_ - begin()) * 8 + count_; }
    U64 held() const noexcept { return hold_; }
    void back(std::size_t bits, U64 held) noexcept
    {
        at_ = begin() + (bits >> 3);
        count_ = bits & 7;
        hold_ = held;
    }
    void end() { out_.resize(std::size_t(at_ - begin()) + (count_ ? 1 : 0)); }

private:
    Byte* begin() const noexcept { return reinterpret_cast<Byte*>(out_.data()); }

    std::string& out_;
    Byte* at_ = nullptr;
    U64 hold_ = 0;
    unsigned count_ = 0;
};

// --- prefix codes -------------------------------------------------------------------------------------------------------------

/// The symbols that a code has, in their order, and how long the code of each is.
struct Used
{
    std::uint16_t symbol[kCommands];
    Byte length[kCommands];
    unsigned size = 0;
};

/// The lengths of the codes of the symbols that `counts` has, none over `limit`. (Of one symbol: 0.)
void lengthsOf(const U32* counts, unsigned alphabet, unsigned limit, Used& used) noexcept
{
    U64 leaves[kCommands];
    unsigned n = 0;
    unsigned s = 0;
    // (Most counts of the commands are zero.)
    for (; s + 8 <= alphabet; s += 8) {
        U32 any = 0;
        for (unsigned i = 0; i < 8; ++i)
            any |= counts[s + i];
        if (any)
            for (unsigned i = s; i < s + 8; ++i) {
                used.symbol[n] = std::uint16_t(i);
                leaves[n] = U64(counts[i]) << 16 | n;
                n += counts[i] != 0;
            }
    }
    for (; s < alphabet; ++s)
        if (counts[s]) {
            used.symbol[n] = std::uint16_t(s);
            leaves[n] = U64(counts[s]) << 16 | n;
            ++n;
        }
    used.size = n;
    used.length[0] = 0;
    if (n < 2)
        return;
    std::sort(leaves, leaves + n);
    U32 weight[2 * kCommands];
    std::uint16_t up[2 * kCommands];
    Byte depth[2 * kCommands];
    for (U32 least = 1;; least *= 2) {
        // The two lightest of the leaves and of the nodes made, again and again: both lists are in order.
        for (unsigned i = 0; i < n; ++i)
            weight[i] = std::max(U32(leaves[i] >> 16), least);
        unsigned leaf = 0, node = n, made = n;
        const auto lightest = [&] { return leaf < n && (node == made || weight[leaf] <= weight[node]) ? leaf++ : node++; };
        for (; made < 2 * n - 1; ++made) {
            const unsigned a = lightest(), b = lightest();
            weight[made] = weight[a] + weight[b];
            up[a] = up[b] = std::uint16_t(made);
        }
        depth[made - 1] = 0;
        for (unsigned i = made - 1; i-- > 0;)
            depth[i] = Byte(depth[up[i]] + 1);
        if (depth[0] <= limit)
            break;
    }
    for (unsigned i = 0; i < n; ++i)
        used.length[leaves[i] & 0xFFFF] = depth[i];
}

/// The codes, with their first bit lowest: each from bit 4 on, its length below. (Those of other symbols are left as they are.)
void codesOf(const Used& used, U32* codes) noexcept
{
    U32 counts[16] = {}, next[16], code = 0;
    for (unsigned i = 0; i < used.size; ++i)
        ++counts[used.length[i]];
    counts[0] = 0;
    for (unsigned n = 1; n < 16; ++n)
        next[n] = code = (code + counts[n - 1]) << 1;
    for (unsigned i = 0; i < used.size; ++i) {
        const unsigned n = used.length[i];
        U32 v = n ? next[n]++ : 0;
        v = (v >> 1 & 0x5555) | (v & 0x5555) << 1;
        v = (v >> 2 & 0x3333) | (v & 0x3333) << 2;
        v = (v >> 4 & 0x0F0F) | (v & 0x0F0F) << 4;
        v = (v >> 8 & 0x00FF) | (v & 0x00FF) << 8;
        codes[used.symbol[i]] = v >> (16 - n) << 4 | n;
    }
}

/// The code of a kind of symbols.
template <unsigned Most>
struct Code
{
    U32 codes[Most];

    void put(Writer& to, unsigned symbol) const noexcept { to.put(codes[symbol] >> 4, codes[symbol] & 15); }
    /// Makes the code for `counts` and writes it.
    void make(const U32* counts, unsigned alphabet, Writer& to);
};

/// Writes how long the codes are (section 3.5).
void writeLengths(const Used& used, Writer& to) noexcept
{
    Byte symbols[2 * kCommands], extras[2 * kCommands];
    unsigned n = 0, before = 8;
    U32 counts[18] = {};
    const auto add = [&](unsigned symbol, unsigned extra) {
        symbols[n] = Byte(symbol);
        extras[n++] = Byte(extra);
        ++counts[symbol];
    };
    // `run` more symbols of the length `v`, which was the one before.
    const auto repeat = [&](unsigned v, unsigned run) {
        const unsigned bits = v ? 2 : 3;
        if (run == (v ? 7u : 11u)) {
            add(v, 0);
            --run;
        }
        if (run < 3) {
            while (run--)
                add(v, 0);
            return;
        }
        // One such code after another counts on: the digits of the count, the highest first.
        Byte digits[8];
        unsigned k = 0;
        for (run -= 3;; --run) {
            digits[k++] = Byte(run & ((1u << bits) - 1));
            run >>= bits;
            if (!run)
                break;
        }
        while (k)
            add(v ? 16 : 17, digits[--k]);
    };
    for (unsigned i = 0, next = 0; i < used.size;) {
        if (used.symbol[i] != next)
            repeat(0, used.symbol[i] - next);
        const unsigned v = used.length[i], from = i;
        for (next = used.symbol[i]; i < used.size && used.symbol[i] == next && used.length[i] == v; ++i)
            ++next;
        if (v != before)
            add(v, 0);
        repeat(v, i - from - (v != before));
        before = v;
    }
    Used own;
    lengthsOf(counts, 18, 5, own);
    Byte first[18] = {};
    for (unsigned i = 0; i < own.size; ++i)
        first[own.symbol[i]] = own.size == 1 ? 4 : own.length[i];
    unsigned most = 18;
    if (own.size > 1)
        while (!first[kLengthOrder[most - 1]])
            --most;
    const unsigned skip = first[1] || first[2] ? 0 : first[3] ? 2 : 3;
    to.write(skip, 2);
    static constexpr Byte kCode[6][2] = {{0, 2}, {7, 4}, {3, 3}, {2, 2}, {1, 2}, {15, 4}};
    for (unsigned i = skip; i < most; ++i)
        to.write(kCode[first[kLengthOrder[i]]][0], kCode[first[kLengthOrder[i]]][1]);
    U32 codes[18];
    codesOf(own, codes);
    for (unsigned i = 0; i < n; ++i) {
        const unsigned s = symbols[i], c = codes[s];
        to.put(c >> 4 | U64(extras[i]) << (c & 15), (c & 15) + (s < 16 ? 0 : s - 14));
        to.flush();
    }
}

template <unsigned Most>
void Code<Most>::make(const U32* counts, unsigned alphabet, Writer& to)
{
    Used used;
    lengthsOf(counts, alphabet, 15, used);
    codesOf(used, codes);
    const unsigned n = used.size;
    to.room(2 * std::size_t(n) + 64);
    if (n > 4) {
        writeLengths(used, to);
        return;
    }
    // The symbols themselves, the shortest code first (section 3.4).
    unsigned list[4] = {};
    for (unsigned i = 0; i < n && i < 4; ++i)
        list[i] = unsigned(used.length[i]) << 16 | used.symbol[i];
    for (unsigned i = 1; i < std::min(n, 4u); ++i)
        for (unsigned k = i; k && list[k] < list[k - 1]; --k)
            std::swap(list[k], list[k - 1]);
    const unsigned width = unsigned(std::bit_width(alphabet - 1));
    to.put(1, 2);
    to.write(std::max(n, 1u) - 1, 2);
    for (unsigned i = 0; i < std::max(n, 1u); ++i)
        to.write(list[i] & 0xFFFF, width);
    if (n == 4)
        to.write(list[0] >> 16 == 1, 1);
}

// --- commands ------------------------------------------------------------------------------------------------------------------

/// Literals, and a copy of what was before.
struct Command
{
    U32 insert, copy;  ///< in bytes of the content; at the end `copy` can be 0
    U32 away;          ///< the distance and 15, or below 16 the code that says it by the last ones
    U32 coded;         ///< the length of the copy that is written: for a word of the dictionary, the word's
};

constexpr auto kInsertCode = [] {
    std::array<Byte, 130> all{};
    for (unsigned v = 0, c = 0; v < 130; ++v) {
        if (v == kInsert[c + 1].base)
            ++c;
        all[v] = Byte(c);
    }
    return all;
}();
constexpr auto kCopyCode = [] {
    std::array<Byte, 134> all{};
    for (unsigned v = 2, c = 0; v < 134; ++v) {
        if (v == kCopy[c + 1].base)
            ++c;
        all[v] = Byte(c);
    }
    return all;
}();
unsigned insertCode(U32 v) noexcept
{
    if (v < 130)
        return kInsertCode[v];
    return v < 2114 ? log2Of(v - 66) + 10 : v < 6210 ? 21 : v < 22594 ? 22 : 23;
}
unsigned copyCode(U32 v) noexcept
{
    if (v < 134)
        return kCopyCode[v];
    return v < 2118 ? log2Of(v - 70) + 12 : 23;
}
/// The symbol of a command; `near`: its distance is the last one, and is not written if the symbol can say so.
unsigned commandOf(unsigned insert, unsigned copy, bool near) noexcept
{
    static constexpr Byte kCell[3][3] = {{2, 3, 6}, {4, 5, 8}, {7, 9, 10}};
    const unsigned cell = near && insert < 8 && copy < 16 ? copy >> 3 : kCell[insert >> 3][copy >> 3];
    return cell << 6 | (insert & 7) << 3 | (copy & 7);
}
/// The code of a distance, and its extra bits.
struct Away
{
    unsigned code, bits;
    U32 extra;
};
Away awayOf(U32 away) noexcept
{
    if (away < 16)
        return {away, 0, 0};
    const U32 v = away - 12;
    const unsigned bits = log2Of(v) - 1;
    return {16 + 2 * (bits - 1) + (v >> bits & 1), bits, v & ((1u << bits) - 1)};
}

/// The contexts of literals (section 7.1): by the letters before in text, by the size of the bytes in other data.
class Contexts
{
public:
    Contexts() = default;
    Contexts(const Byte* data, U32 size) noexcept
    {
        // (Some bytes of all show it: what is no text has many that are control characters, or no UTF-8.)
        U32 some = 0, odd = 0;
        for (U32 at = 1, step = std::max(size / 64, 64u); at + 64 <= size; at += step, some += 64)
            for (U32 i = at; i < at + 64; ++i) {
                const Byte c = data[i], before = data[i - 1];
                odd += U32(c < 9) | (U32(c > 13) & U32(c < 32)) | (U32(c > 0x7F) & U32(c < 0xC0) & U32(before < 0x80)) | (U32(c > 0xBF) & U32(before > 0xBF));
            }
        mode = odd * 8 > some ? 3 : 2;
        table_ = _kBrotliContextLookupTable + (mode << 9);
    }
    unsigned operator()(const Byte* data, U32 at) const noexcept { return at > 1 ? table_[data[at - 1]] | table_[256 + data[at - 2]] : at ? table_[data[0]] | table_[256] : table_[0] | table_[256]; }

    unsigned mode = 2;

private:
    const Byte* table_ = nullptr;
};

/// The last four distances, the newest first.
struct Lasts
{
    U32 of[4] = {4, 11, 15, 16};

    /// How `distance` is said: by one of these if it can.
    U32 awayFor(U32 distance) const noexcept
    {
        if (distance == of[0])
            return 0;
        if (distance == of[1])
            return 1;
        const U32 a = distance + 3 - of[0], b = distance + 3 - of[1];
        if (a < 7)
            return "\x08\x06\x04\x00\x05\x07\x09"[a];
        if (b < 7)
            return "\x0E\x0C\x0A\x00\x0B\x0D\x0F"[b];
        return distance == of[2] ? 2 : distance == of[3] ? 3 : distance + 15;
    }
    /// The distance that a code below 16 says; 0 or less: none.
    std::int64_t at(unsigned code) const noexcept { return std::int64_t(of[unsigned(kNearOf[code])]) + kNearBy[code]; }
    void push(U32 distance) noexcept
    {
        of[3] = of[2];
        of[2] = of[1];
        of[1] = of[0];
        of[0] = distance;
    }
};

/// How many bytes are the same, up to `most`.
inline U32 sameBytes(const Byte* a, const Byte* b, U32 most) noexcept
{
    U32 n = 0;
    for (; n + 8 <= most; n += 8)
        if (const U64 x = load<U64>(a + n) ^ load<U64>(b + n))
            return n + U32(std::countr_zero(x) >> 3);
    while (n < most && a[n] == b[n])
        ++n;
    return n;
}

// --- the words of the dictionary ------------------------------------------------------------------------------------------------------

/// The words that a place begins with, as they are or changed. (A decoder takes a distance further than the content goes as a word.)
class Words
{
public:
    static const Words& all()
    {
        static const Words words;
        return words;
    }

    /// Calls `f(n, length, word)` for words that make the `n` bytes at `p`, of which `most` are to be made: `length` is the word's own,
    /// and `word` what a distance is more than the furthest one, less one.
    template <typename F>
    void each(const Byte* p, U32 most, F&& f) const
    {
        if (most < 5)
            return;
        look(p, most, 0, 0, f);
        const auto upper = [](Byte c) { return unsigned(c - 'A') < 26; };
        if (upper(p[0]))
            look(p, most, 0, upper(p[1]) ? 2 : 1, f);
        if (p[0] == ' ') {
            look(p + 1, most - 1, 1, 0, f);
            if (upper(p[1]))
                look(p + 1, most - 1, 1, upper(p[2]) ? 2 : 1, f);
        }
    }

private:
    static constexpr unsigned kBits = 14, kSomeBits = 17;
    struct Word
    {
        U32 four;            ///< its first bytes
        const Byte* bytes;
        std::uint16_t number;
        Byte length;
    };
    struct After
    {
        U64 text, mask;
        Byte transform, size;
    };

    Words()
    {
        const BrotliDictionary& d = *BrotliGetDictionary();
        const auto each = [&](auto&& f) {
            for (unsigned length = 4; length < 25; ++length)
                for (U32 i = 0; i < 1u << d.size_bits_by_length[length]; ++i)
                    f(Word{load<U32>(d.data + d.offsets_by_length[length] + i * length), d.data + d.offsets_by_length[length] + i * length, std::uint16_t(i), Byte(length)});
        };
        std::copy_n(d.size_bits_by_length, 25, bits_);
        each([&](const Word& w) {
            ++begin_[hash(w.four) + 1];
            const U32 bit = w.four * 0x85EBCA77u >> (32 - kSomeBits);
            some_[bit >> 6] |= U64(1) << (bit & 63);
        });
        for (std::size_t i = 1; i < std::size(begin_); ++i)
            begin_[i] = std::uint16_t(begin_[i] + begin_[i - 1]);
        words_.resize(begin_[std::size(begin_) - 1]);
        std::vector<std::uint16_t> next(begin_, begin_ + std::size(begin_) - 1);
        each([&](const Word& w) { words_[next[hash(w.four)]++] = w; });
        // What each change does is seen from what it makes of a word that has none of what the changes add.
        constexpr char kWord[] = "qjxk0123456789qj", kUpper[] = "QJXK0123456789QJ";
        for (unsigned t = 0; t < 121; ++t) {
            Byte made[64];
            const std::string_view text(reinterpret_cast<char*>(made), std::size_t(BrotliTransformDictionaryWord(made, reinterpret_cast<const Byte*>(kWord), 16, BrotliGetTransforms(), int(t))));
            const std::string_view word(kWord, 16);
            for (unsigned space = 0; space < 2; ++space) {
                if (space && text[0] != ' ')
                    continue;
                const std::string_view rest = text.substr(space);
                const unsigned mode = rest.substr(0, 16) == word ? 0 : rest.substr(0, 16) == std::string_view(kUpper, 16) ? 2 : rest.substr(0, 16) == "Qjxk0123456789qj" ? 1 : 3;
                const std::size_t more = rest.size() - 16;
                if (mode < 3 && more <= 8) {
                    char bytes[8] = {};
                    rest.copy(bytes, 8, 16);
                    after_[space][mode].push_back({load<U64>(reinterpret_cast<Byte*>(bytes)), more == 8 ? ~U64(0) : (U64(1) << 8 * more) - 1, Byte(t), Byte(more)});
                }
            }
            if (text.size() < 16 && text.size() > 6 && text == word.substr(0, text.size()))
                shorter_[16 - text.size()] = Byte(t);
        }
        for (unsigned k = 0; k < 6; ++k) {
            std::vector<After>& after = after_[k / 3][k % 3];
            std::stable_sort(after.begin(), after.end(), [](const After& a, const After& b) { return (a.text & 255) < (b.text & 255); });
            for (unsigned c = 0, i = 0; c < 257; ++c) {
                afterBegin_[k / 3][k % 3][c] = Byte(i);
                while (i < after.size() && (after[i].text & 255) == c)
                    ++i;
            }
        }
    }
    static U32 hash(U32 four) noexcept { return four * 0x9E3779B1u >> (32 - kBits); }

    template <typename F>
    void look(const Byte* p, U32 most, unsigned space, unsigned mode, F&& f) const
    {
        if (most < 4)
            return;
        const U32 text = load<U32>(p);
        // (Where all letters are to be capital ones there is no other one, and nothing beyond ASCII.)
        if (mode == 2 && ((text & 0x80808080) || letters(text ^ 0x20202020)))
            return;
        const U32 four = text ^ (mode == 1 ? 0x20u : mode == 2 ? letters(text) : 0u), h = hash(four), bit = four * 0x85EBCA77u >> (32 - kSomeBits);
        if (!(some_[bit >> 6] >> (bit & 63) & 1)) [[likely]]
            return;
        for (U32 i = begin_[h]; i < begin_[h + 1]; ++i) {
            const Word& w = words_[i];
            if (w.four != four)
                continue;
            const U32 room = std::min<U32>(w.length, most);
            U32 n = 4;
            if (mode < 2)
                while (n < room && p[n] == w.bytes[n])
                    ++n;
            else
                while (n < room && w.bytes[n] < 0x80 && p[n] == (unsigned(w.bytes[n] - 'a') < 26 ? w.bytes[n] ^ 32 : w.bytes[n]))
                    ++n;
            if (n == w.length) {
                U64 next = 0;
                if (most - n >= 8)
                    next = load<U64>(p + n);
                else
                    std::memcpy(&next, p + n, most - n);
                const auto& after = after_[space][mode];
                const auto take = [&](const After& a) {
                    if ((next & a.mask) == a.text && a.size <= most - n)
                        f(space + n + a.size, w.length, U32(a.transform) << bits_[w.length] | w.number);
                };
                for (auto a = after.begin(); a != after.end() && !a->size; ++a)
                    take(*a);
                if (const unsigned c = next & 255)
                    for (unsigned k = afterBegin_[space][mode][c]; k < afterBegin_[space][mode][c + 1]; ++k)
                        take(after[k]);
            } else if (!space && !mode && w.length - n < 10) {
                f(n, w.length, U32(shorter_[w.length - n]) << bits_[w.length] | w.number);
            }
        }
    }
    /// The bit that makes other letters of the capital ones.
    static U32 letters(U32 v) noexcept
    {
        U32 bits = 0;
        for (unsigned i = 0; i < 32; i += 8)
            bits |= unsigned((v >> i & 255) - 'A') < 26 ? 0x20u << i : 0;
        return bits;
    }

    Byte bits_[25] = {};
    Byte shorter_[10] = {};  ///< the change that takes so many bytes from the end
    std::vector<After> after_[2][3];  ///< in the order of their first bytes, the ones that add nothing first
    Byte afterBegin_[2][3][257];
    std::uint16_t begin_[(1u << kBits) + 1] = {};
    std::vector<Word> words_;
    U64 some_[(1u << kSomeBits) / 64] = {};  ///< of what no word begins with, most have no bit here
};

// --- finding what was before ------------------------------------------------------------------------------------------------------

/// Tables of places by what is there, kept from one call to the next. (A place is written as a number that is over all of the calls
/// before, so there is nothing to clear.)
struct Tables
{
    std::vector<U32> heads, before;
    U32 base = 1;

    void start(unsigned bits, std::size_t size, bool chains)
    {
        if (base > (1u << 31) - kBrotliMost || heads.size() < std::size_t(1) << bits) {
            heads.assign(std::max(heads.size(), std::size_t(1) << bits), 0);
            base = 1;
        }
        if (chains && before.size() < size)
            before.resize(size);
        data = nullptr;
        shift = 32 - bits;
    }
    const Byte* data = nullptr;
    unsigned shift = 0;
};

struct Found
{
    U32 length = 0, distance = 0;
    int score = 0;
    U32 word = 0;  ///< the length of the dictionary's word that this is
};
constexpr int kLeastScore = 100;
constexpr int scoreOf(U32 length, U32 distance) noexcept { return int(135 * length) - int(30 * log2Of(distance)); }

struct Effort
{
    unsigned bits, chain, near, lazy;
    U32 nice;
};
constexpr Effort kEfforts[12] = {{14, 1, 1, 0, 16},  {14, 1, 1, 0, 16},  {15, 2, 1, 0, 32},   {15, 3, 1, 1, 32},    {15, 4, 1, 1, 48},     {15, 8, 4, 4, 64},
                                 {15, 16, 4, 4, 96}, {15, 32, 4, 4, 128}, {15, 64, 10, 4, 256}, {15, 128, 10, 4, 512}, {15, 32, 10, 4, 256}, {15, 32, 10, 4, 256}};

class Chains
{
public:
    Chains(Tables& tables, const Byte* data, U32 size, U32 reach, const Effort& effort, const Words* words) noexcept
        : words_(words), heads_(tables.heads.data()), before_(tables.before.data()), base_(tables.base), shift_(32 - effort.bits), data_(data), size_(size), reach_(reach), effort_(effort)
    {
    }

    /// The copies of `data` that are worth it, one after another. `lasts` goes on from part to part.
    void parse(U32 begin, U32 end, Lasts& lasts, std::vector<Command>& to);

private:
    U32 hash(U32 at) const noexcept { return load<U32>(data_ + at) * 0x9E3779B1u >> shift_; }
    void add(U32 at) noexcept
    {
        U32& head = heads_[hash(at)];
        before_[at] = head;
        head = at + base_;
    }
    /// The best copy at `at` that is better than `best`. The place is added.
    void find(U32 at, U32 end, const Lasts& lasts, Found& best) noexcept;

    const Words* const words_;
    U32 *const heads_, *const before_;
    const U32 base_;
    const unsigned shift_;
    const Byte* const data_;
    const U32 size_, reach_;
    const Effort effort_;
};

void Chains::find(U32 at, U32 end, const Lasts& lasts, Found& best) noexcept
{
    const Byte* const here = data_ + at;
    const U32 most = end - at, furthest = std::min(at, reach_);
    const auto better = [&](U32 distance) { return best.length < most && here[best.length] == here[std::ptrdiff_t(best.length) - std::ptrdiff_t(distance)]; };
    for (unsigned code = 0; code < effort_.near; ++code) {
        const std::int64_t distance = lasts.at(code);
        if (distance <= 0 || distance > furthest || !better(U32(distance)))
            continue;
        const U32 n = sameBytes(here, here - distance, most);
        if (n < 3 && (n < 2 || code > 1))
            continue;
        const int score = int(135 * n) + 15 - (code ? 39 + (0x1CA10 >> (code & 14) & 14) : 0);
        if (score > best.score)
            best = {n, U32(distance), score, 0};
    }
    U32& head = heads_[hash(at)];
    U32 next = head;
    before_[at] = head;
    head = at + base_;
    if (best.length >= effort_.nice)
        return;
    const U32 four = load<U32>(here);
    for (unsigned k = effort_.chain; k && next >= base_; --k) {
        const U32 place = next - base_, distance = at - place;
        if (distance > furthest)
            break;
        next = before_[place];
        if (load<U32>(data_ + place) != four || !better(distance))
            continue;
        const U32 n = 4 + sameBytes(here + 4, data_ + place + 4, most - 4);
        const int score = scoreOf(n, distance);
        if (score > best.score) {
            best = {n, distance, score, 0};
            if (n >= effort_.nice)
                break;
        }
    }
    if (words_ && best.length < 8)
        words_->each(here, most, [&](U32 made, U32 length, U32 word) {
            const U32 distance = furthest + 1 + word;
            if (const int score = scoreOf(made, distance); score > best.score)
                best = {made, distance, score, length};
        });
}

void Chains::parse(U32 begin, U32 end, Lasts& lasts, std::vector<Command>& to)
{
    U32 at = begin, from = begin;
    const U32 last = end >= 4 + begin ? end - 4 : begin;
    unsigned misses = 0;
    while (at < last) {
        Found best{0, 0, kLeastScore, 0};
        find(at, end, lasts, best);
        if (!best.length) {
            // (Where nothing is found for long, not every place is asked.)
            at += 1 + (++misses >> 6);
            continue;
        }
        U32 added = at;
        for (unsigned k = effort_.lazy; k && at + 1 < last && best.length < effort_.nice; --k) {
            Found next{0, 0, best.score + 175 - 1, 0};
            find(added = at + 1, end, lasts, next);
            if (!next.length)
                break;
            best = next;
            ++at;
        }
        misses = 0;
        const U32 away = best.word ? best.distance + 15 : lasts.awayFor(best.distance);
        to.push_back({at - from, best.length, away, best.word ? best.word : best.length});
        if (away && !best.word)
            lasts.push(best.distance);
        const U32 stop = std::min(at + best.length, last);
        for (U32 i = added + 1; i < stop; ++i)
            add(i);
        from = at = at + best.length;
    }
    if (from < end)
        to.push_back({end - from, 0, 0, 0});
}

// --- a part of the content --------------------------------------------------------------------------------------------------------

/// The symbols of a kind, in blocks that each have a type.
struct Split
{
    std::vector<Byte> types;
    std::vector<U32> lengths;
    unsigned count = 1;  ///< of types

    void one(std::size_t symbols)
    {
        types.assign(1, 0);
        lengths.assign(1, U32(symbols));
        count = 1;
    }
};

/// Counts, and what goes into how many bits their symbols take.
struct Sum
{
    U32 total = 0;
    unsigned used = 0;
    float logs = 0;  ///< of each count times its logarithm

    /// With what the code itself takes, about.
    float bits(const Logs& log) const noexcept
    {
        if (used < 2)
            return 12;
        return std::max(float(total) * log(total) - logs, float(total)) + (used <= 4 ? 20 + 8 * float(used) : 30 + 5 * float(used));
    }
};

/// Gives each of `n` histograms of `width` symbols a cluster (in `map`), so that all together take few bits. Makes the counts of
/// the clusters, at most `most`; how many there are.
unsigned cluster(const U32* counts, unsigned n, unsigned width, unsigned most, Byte* map, std::vector<U32>& to)
{
    const Logs log;
    struct Count
    {
        U32 symbol, count;
    };
    struct One
    {
        unsigned from, number;
        Sum sum;
    };
    std::vector<Count> all;
    std::vector<One> order;
    for (unsigned i = 0; i < n; ++i) {
        map[i] = 0;
        One one{unsigned(all.size()), i, {}};
        const U32* const mine = counts + std::size_t(i) * width;
        for (unsigned s = 0; s < width; s += 8) {
            U32 any = 0;
            for (unsigned k = 0; k < 8; ++k)
                any |= mine[s + k];
            for (unsigned k = s; any && k < s + 8; ++k)
                if (const U32 c = mine[k]) {
                    all.push_back({k, c});
                    one.sum.total += c;
                    one.sum.logs += float(c) * log(c);
                }
        }
        one.sum.used = unsigned(all.size()) - one.from;
        if (one.sum.used)
            order.push_back(one);
    }
    std::sort(order.begin(), order.end(), [](const One& a, const One& b) { return a.sum.total != b.sum.total ? a.sum.total > b.sum.total : a.number < b.number; });
    to.assign(width, 0);
    std::vector<Sum> sums;
    for (const One& one : order) {
        const float alone = one.sum.bits(log);
        float best = sums.size() < most ? alone + 6 : std::numeric_limits<float>::max();
        std::size_t at = sums.size();
        Sum with = one.sum;
        for (std::size_t c = 0; c < sums.size(); ++c) {
            const U32* const its = to.data() + c * width;
            Sum both = sums[c];
            for (unsigned k = one.from; k < one.from + one.sum.used; ++k) {
                const U32 had = its[all[k].symbol], now = had + all[k].count;
                both.used += had == 0;
                both.logs += float(now) * log(now) - float(had) * log(had);
            }
            both.total += one.sum.total;
            if (const float more = both.bits(log) - sums[c].bits(log); more < best) {
                best = more;
                at = c;
                with = both;
            }
        }
        if (at == sums.size()) {
            sums.push_back(with);
            to.resize(sums.size() * width);
        } else {
            sums[at] = with;
        }
        for (unsigned k = one.from; k < one.from + one.sum.used; ++k)
            to[at * width + all[k].symbol] += all[k].count;
        map[one.number] = Byte(at);
    }
    return std::max(unsigned(sums.size()), 1u);
}

/// Writes a number from 1 to 256 (section 9.2).
void writeUpTo256(unsigned v, Writer& to) noexcept
{
    if (v == 1) {
        to.write(0, 1);
        return;
    }
    const unsigned n = log2Of(v - 1);
    to.write(1 | n << 1 | (v - 1 - (1u << n)) << 4, 4 + n);
}

/// Writes which of the trees each context has.
void writeMap(const Byte* map, std::size_t size, unsigned trees, Writer& to)
{
    writeUpTo256(trees, to);
    if (trees == 1)
        return;
    std::vector<std::uint16_t> symbols;
    std::vector<U32> extras;
    Byte list[256];
    for (unsigned i = 0; i < 256; ++i)
        list[i] = Byte(i);
    U32 zeros = 0, most = 0;
    // (Each is its place in a list that has the last ones at its front; what is not zero is told from the runs of zeros at the end.)
    constexpr std::uint16_t kValue = 0x100;
    const auto flush = [&] {
        while (zeros) {
            const unsigned n = std::min(log2Of(zeros), 6u);
            const U32 k = std::min(zeros, (2u << n) - 1);
            symbols.push_back(std::uint16_t(n));
            extras.push_back(k - (1u << n));
            most = std::max(most, n);
            zeros -= k;
        }
    };
    for (std::size_t i = 0; i < size; ++i) {
        const unsigned at = unsigned(std::find(list, list + 255, map[i]) - list);
        std::memmove(list + 1, list, at);
        list[0] = map[i];
        if (!at) {
            ++zeros;
            continue;
        }
        flush();
        symbols.push_back(std::uint16_t(kValue | at));
        extras.push_back(0);
    }
    flush();
    U32 counts[256 + 16] = {};
    for (std::uint16_t& s : symbols) {
        if (s & kValue)
            s = std::uint16_t((s & 0xFF) + most);
        ++counts[s];
    }
    to.write(most ? 1 | (most - 1) << 1 : 0, most ? 5 : 1);
    static thread_local Code<256 + 16> code;
    code.make(counts, trees + most, to);
    to.room(symbols.size() * 3 + 64);
    for (std::size_t i = 0; i < symbols.size(); ++i) {
        code.put(to, symbols[i]);
        if (symbols[i] && symbols[i] <= most)
            to.put(extras[i], symbols[i]);
        to.flush();
    }
    to.write(1, 1);
}

/// The blocks of a kind as they are written: a code for their types and one for their lengths, and where a block ends the next one's.
class Turns
{
public:
    Turns(const Split& split, Writer& to) : split_(split)
    {
        writeUpTo256(split.count, to);
        if (split.count == 1) {
            left = ~U32(0);
            return;
        }
        U32 types[258] = {}, lengths[26] = {};
        for (std::size_t i = 0; i < split.types.size(); ++i) {
            if (i)
                ++types[next(split.types[i])];
            ++lengths[codeOf(split.lengths[i])];
        }
        types_.make(types, split.count + 2, to);
        lengths_.make(lengths, 26, to);
        type_ = 0;
        before_ = 1;
        left = split.lengths[0];
        writeLength(left, to);
    }
    /// The next block: its type.
    unsigned turn(Writer& to) noexcept
    {
        const unsigned type = split_.types[++at_];
        types_.put(to, next(type));
        left = split_.lengths[at_];
        writeLength(left, to);
        return type;
    }

    U32 left = 0;  ///< symbols until the block ends

private:
    static unsigned codeOf(U32 n) noexcept
    {
        unsigned c = 25;
        while (kBlockCount[c].base > n)
            --c;
        return c;
    }
    unsigned next(unsigned type) noexcept
    {
        const unsigned code = type == type_ + 1 ? 1 : type == before_ ? 0 : type + 2;
        before_ = type_;
        type_ = type;
        return code;
    }
    void writeLength(U32 n, Writer& to) noexcept
    {
        const unsigned c = codeOf(n);
        lengths_.put(to, c);
        to.put(n - kBlockCount[c].base, kBlockCount[c].bits);
        to.flush();
    }

    const Split& split_;
    std::size_t at_ = 0;
    unsigned type_ = 0, before_ = 1;
    Code<258> types_;
    Code<26> lengths_;
};

/// Cuts symbols into blocks where what comes changes: a block that is like the one before goes on with it, and one like the one
/// before that takes its codes.
class Cutter
{
public:
    Cutter(unsigned width, U32 least, float worth, Split& to) : width_(width), least_(least), aim_(least), worth_(worth), to_(to), now_(width), sum_(2 * std::size_t(width))
    {
        to.types.clear();
        to.lengths.clear();
        to.count = 0;
    }
    void add(unsigned symbol)
    {
        ++now_[symbol];
        if (++size_ == aim_)
            close();
    }
    void end() { close(); }

private:
    void close()
    {
        if (!size_ && !to_.types.empty())
            return;
        const auto start = [&](unsigned type) {
            to_.types.push_back(Byte(type));
            to_.lengths.push_back(size_);
            again_ = 0;
            aim_ = least_;
        };
        if (to_.types.empty()) {
            counts_ = now_;
            costs_.push_back(entropy(now_.data()));
            to_.count = 1;
            before_ = type_ = 0;
            start(0);
        } else {
            const float mine = entropy(now_.data());
            float both[2], more[2];
            for (unsigned k = 0; k < 2; ++k) {
                const U32* const its = counts_.data() + std::size_t(k ? before_ : type_) * width_;
                for (unsigned s = 0; s < width_; ++s)
                    sum_[k * width_ + s] = now_[s] + its[s];
                both[k] = entropy(sum_.data() + k * width_);
                more[k] = both[k] - mine - costs_[k ? before_ : type_];
            }
            if (to_.count < 48 && more[0] > worth_ && more[1] > worth_) {
                before_ = type_;
                type_ = to_.count++;
                counts_.insert(counts_.end(), now_.begin(), now_.end());
                costs_.push_back(mine);
                start(type_);
            } else if (more[1] < more[0] - 20) {
                std::copy_n(sum_.data() + width_, width_, counts_.data() + std::size_t(before_) * width_);
                costs_[before_] = both[1];
                std::swap(before_, type_);
                start(type_);
            } else {
                to_.lengths.back() += size_;
                std::copy_n(sum_.data(), width_, counts_.data() + std::size_t(type_) * width_);
                costs_[type_] = both[0];
                if (++again_ > 1)
                    aim_ += least_;
            }
        }
        std::fill(now_.begin(), now_.end(), 0);
        size_ = 0;
    }
    float entropy(const U32* counts) const noexcept
    {
        U32 total = 0;
        float sum = 0;
        for (unsigned i = 0; i < width_; ++i) {
            total += counts[i];
            sum -= float(counts[i]) * logs_(counts[i]);
        }
        return std::max(sum + float(total) * logs_(total), float(total));
    }

    const Logs logs_;
    const unsigned width_;
    const U32 least_;
    U32 aim_;
    const float worth_;
    Split& to_;
    std::vector<U32> now_, sum_, counts_;
    std::vector<float> costs_;
    U32 size_ = 0;
    unsigned type_ = 0, before_ = 0, again_ = 0;
};

// --- the best commands ----------------------------------------------------------------------------------------------------------------

/// What all symbols take, in 32nds of a bit.
struct Costs
{
    static constexpr U32 kRow = 326;  ///< copies are tried with all lengths below that

    int literal[8][kLiterals];
    Byte map[kContexts];
    int command[kCommands];
    int distance[4][kDistances];
    /// By the code of the insert length, whether the distance is the last one, and the length of the copy.
    int row[24][2][kRow + 3];
    int least;  ///< of all commands that copy
    U32 made[24][2];  ///< up to which length

    const int* rowOf(unsigned insert, bool near, U32 most) noexcept
    {
        int* const to = row[insert][near];
        U32& n = made[insert][near];
        if (n <= most)
            for (const U32 end = std::min(2 * most + 16, kRow); n < end; ++n)
                to[n] = commandCost(insert, n, near);
        return to;
    }
    int commandCost(unsigned insert, U32 copy, bool near) const noexcept
    {
        const unsigned code = copyCode(copy);
        return command[commandOf(insert, code, near)] + 32 * (kInsert[insert].bits + kCopy[code].bits);
    }
    int distanceCost(unsigned context, U32 away) const noexcept
    {
        const Away a = awayOf(away);
        return distance[context][a.code] + 32 * int(a.bits);
    }

    /// From the commands of some data, and a guess where that has none.
    void make(const Byte* data, U32 at, const std::vector<Command>& commands, const Contexts& context)
    {
        const Logs logs;
        const auto costs = [&](const U32* counts, unsigned n, int* to) {
            U32 total = 0, none = 0;
            for (unsigned i = 0; i < n; ++i) {
                total += counts[i];
                none += !counts[i];
            }
            const float all = logs(total + none / 4 + 1);
            for (unsigned i = 0; i < n; ++i)
                to[i] = std::max(32, int(32 * (counts[i] ? all - logs(counts[i]) : all + 2)));
        };
        std::vector<U32> literals(kContexts * kLiterals), sums;
        U32 commandCounts[kCommands] = {}, distanceCounts[4][kDistances] = {};
        for (const Command& c : commands) {
            for (U32 k = 0; k < c.insert; ++k, ++at)
                ++literals[context(data, at) * kLiterals + data[at]];
            at += c.copy;
            const unsigned symbol = commandOf(insertCode(c.insert), c.copy ? copyCode(c.coded) : 0, !c.away);
            ++commandCounts[symbol];
            if (c.copy && symbol >= 128)
                ++distanceCounts[distanceContext(c.coded)][awayOf(c.away).code];
        }
        const unsigned n = cluster(literals.data(), kContexts, kLiterals, 8, map, sums);
        for (unsigned i = 0; i < n; ++i)
            costs(sums.data() + i * kLiterals, kLiterals, literal[i]);
        costs(commandCounts, kCommands, command);
        least = *std::min_element(command, command + kCommands);
        for (unsigned i = 0; i < kDistances; ++i)
            distanceCounts[0][i] += distanceCounts[1][i] + distanceCounts[2][i];
        costs(distanceCounts[0], kDistances, distance[0]);
        std::copy_n(distance[0], kDistances, distance[1]);
        std::copy_n(distance[0], kDistances, distance[2]);
        costs(distanceCounts[3], kDistances, distance[3]);
        std::fill_n(&made[0][0], 48, 2);
    }
};

/// The commands that take the least, by costs of the symbols.
class Best
{
public:
    static constexpr U32 kSegment = 1u << 16;
    static constexpr U32 kNice = Costs::kRow - 1;
    static constexpr U32 kWord = 27;  ///< from this bit on the copy's place has the length of the dictionary's word

    void start(const Byte* data, U32 size, U32 reach, unsigned depth, unsigned passes, const Contexts& contexts)
    {
        context_ = contexts;
        data_ = data;
        size_ = size;
        reach_ = reach;
        depth_ = depth;
        passes_ = passes;
        const unsigned bits = std::clamp(unsigned(std::bit_width(size)), 10u, 17u);
        shift_ = 32 - bits;
        if (base_ > (1u << 31) - kBrotliMost || heads_.size() < std::size_t(1) << bits) {
            heads_.assign(std::size_t(1) << bits, 0);
            threes_.assign(1u << 15, 0);
            twos_.assign(1u << 16, 0);
            base_ = 1;
        }
        if (children_.size() < 2 * std::size_t(size))
            children_.resize(2 * std::size_t(size));
    }
    void end() noexcept { base_ += size_; }
    std::size_t held() const noexcept { return children_.size() * 4; }

    /// Appends the commands of the data from `begin` to `end`. `costs`: at first of commands for the same data.
    void parse(U32 begin, U32 end, Lasts& lasts, Costs& costs, std::vector<Command>& to);

private:
    struct Match
    {
        U32 length, distance;
    };
    /// A command: where its copy and its literals begin, and its distance as in `Command`.
    struct Way
    {
        U32 copy, start, away;
    };
    /// The first `made` bytes at a place by a word of the dictionary; see `Words::each`.
    struct Spelled
    {
        Byte made, length;
        U32 word;
    };
    /// A place where a copy ended.
    struct Start
    {
        U32 at;
        int cost;    ///< without that of the literals before it
        bool ready;  ///< `lasts_` has its distances
    };

    void matches(U32 begin, U32 end);
    void add(U32 at, U32 end, Match* found, std::size_t& n) noexcept;
    U32 run(U32 begin, U32 end, U32 before, const Lasts& lasts, Costs& costs);
    void relax(int cost, const int* row, U32 at, U32 from, U32 to, U32 start, U32 away) noexcept;
    /// The same for one length.
    void one(int cost, U32 copy, U32 to, U32 start, U32 away) noexcept
    {
        if (cost >= cost_[to])
            return;
        cost_[to] = cost;
        way_[to] = U32(waysMade_);
        ways_[waysMade_++] = {copy, start, away};
    }
    U32 nearby(U32 at, const Lasts& lasts, U32 room) const noexcept;
    /// The last distances after the best command that ends at a place.
    Lasts after(U32 at) const noexcept
    {
        const Way& w = ways_[way_[at]];
        Lasts now = lasts_[w.start];
        if (!(w.copy >> kWord) && w.away)
            now.push(w.away < 16 ? U32(now.at(w.away)) : w.away - 15);
        return now;
    }

    const Byte* data_ = nullptr;
    Contexts context_;
    U32 size_ = 0, reach_ = 0, base_ = 1;
    unsigned depth_ = 0, passes_ = 0, shift_ = 0;
    std::vector<U32> heads_, threes_, twos_, children_;
    // A segment.
    std::vector<Match> matches_;
    std::vector<U32> first_;  ///< where the matches of a place begin
    std::vector<Spelled> spelled_;
    std::vector<U32> firstSpelled_;  ///< the same for `spelled_`
    std::vector<int> literals_;  ///< what the literals before a place take
    std::vector<int> cost_;
    std::vector<U32> way_;    ///< of `ways_`, the best one to a place
    std::vector<Way> ways_;
    std::size_t waysMade_ = 0;
    std::vector<Lasts> lasts_;
};

/// Puts the place in the tables. The matches there, each longer than the one before and further away.
void Best::add(U32 at, U32 end, Match* found, std::size_t& n) noexcept
{
    const Byte* const here = data_ + at;
    const U32 most = std::min(size_ - at, kNice), room = end - at, now = at + base_;
    U32 best = 1;
    const auto take = [&](U32 length, U32 distance) {
        if (length > best && found) {
            best = length;
            found[n++] = {std::min(length, room), distance};
        }
    };
    if (most < 4)
        return;
    const U32 four = load<U32>(here);
    U32 &two = twos_[four & 0xFFFF], &three = threes_[(four << 8) * 0x9E3779B1u >> 17];
    if (found) {
        if (two >= base_ && now - two < 1024)
            take(2 + (data_[two - base_ + 2] == here[2] ? 1 : 0), now - two);
        if (three >= base_ && now - three < 65536 && !((load<U32>(data_ + (three - base_)) ^ four) << 8))
            take(3, now - three);
    }
    two = three = now;
    U32& head = heads_[four * 0x9E3779B1u >> shift_];
    U32 next = head;
    head = now;
    U32 *less = &children_[2 * std::size_t(at)], *more = less + 1;
    const U32 sorted = std::min(most, 64u);  // (the tree's order goes by so many bytes)
    U32 lessLength = 0, moreLength = 0, length = 0;
    for (unsigned k = depth_; k && next >= base_ && now - next <= reach_; --k) {
        const Byte* const there = data_ + (next - base_);
        U32* const its = &children_[2 * std::size_t(next - base_)];
        length += sameBytes(here + length, there + length, sorted - length);
        if (length > 3)
            take(length == sorted && found ? length + sameBytes(here + length, there + length, most - length) : length, now - next);
        if (length == sorted) {
            *less = its[0];
            *more = its[1];
            return;
        }
        if (there[length] < here[length]) {
            *less = next;
            less = &its[1];
            next = *less;
            lessLength = length;
        } else {
            *more = next;
            more = &its[0];
            next = *more;
            moreLength = length;
        }
        length = std::min(lessLength, moreLength);
    }
    *less = *more = 0;
}

void Best::matches(U32 begin, U32 end)
{
    const Words& words = Words::all();
    matches_.clear();
    first_.resize(end - begin + 1);
    spelled_.clear();
    firstSpelled_.resize(end - begin + 1);
    for (U32 at = begin; at < end; ++at) {
        firstSpelled_[at - begin] = U32(spelled_.size());
        const std::size_t before = spelled_.size();
        words.each(data_ + at, end - at, [&](U32 made, U32 length, U32 word) {
            for (std::size_t k = before; k < spelled_.size(); ++k)
                if (Spelled& s = spelled_[k]; s.made == made) {
                    if (word < s.word)
                        s = {Byte(made), Byte(length), word};
                    return;
                }
            spelled_.push_back({Byte(made), Byte(length), word});
        });
        first_[at - begin] = U32(matches_.size());
        Match found[kNice];
        std::size_t n = 0;
        add(at, end, found, n);
        if (n && found[n - 1].length >= std::min(kNice, end - at)) {
            // A long one: only that, with all of its length, and nothing for the places in it.
            Match m = found[n - 1];
            m.length += sameBytes(data_ + at + m.length, data_ + at + m.length - m.distance, end - at - m.length);
            matches_.push_back(m);
            for (const U32 stop = at + m.length; at + 1 < stop;) {
                ++at;
                first_[at - begin] = U32(matches_.size());
                firstSpelled_[at - begin] = U32(spelled_.size());
                add(at, end, nullptr, n);
            }
            continue;
        }
        matches_.insert(matches_.end(), found, found + n);
    }
    first_[end - begin] = U32(matches_.size());
    firstSpelled_[end - begin] = U32(spelled_.size());
}

inline void Best::relax(int cost, const int* row, U32 at, U32 from, U32 to, U32 start, U32 away) noexcept
{
    // (Four lengths at once; those over `to` stay as they are.)
    typedef int Four __attribute__((vector_size(16)));
    const auto all = [](int v) { return Four{v, v, v, v}; };
    int *const costs = cost_.data() + at, *const ways = reinterpret_cast<int*>(way_.data()) + at;
    const Four base = all(cost), mine = all(int(waysMade_)), last = all(int(to));
    Four n = all(int(from)) + Four{0, 1, 2, 3};
    ways_[waysMade_++] = {at, start, away};
    for (U32 k = from; k <= to; k += 4, n += 4) {
        const Four c = base + load<Four>(reinterpret_cast<const Byte*>(row + k)), had = load<Four>(reinterpret_cast<const Byte*>(costs + k)), way = load<Four>(reinterpret_cast<const Byte*>(ways + k));
        const Four less = (c < had) & (n <= last), cheapest = (c & less) | (had & ~less), best = (mine & less) | (way & ~less);
        std::memcpy(costs + k, &cheapest, 16);
        std::memcpy(ways + k, &best, 16);
    }
}

/// For which codes of the last distances the first two bytes at `at` are the same: a bit for each. (Some can be further than there is.)
U32 Best::nearby(U32 at, const Lasts& lasts, U32 room) const noexcept
{
    const Byte* const here = data_ + at;
    const std::uint16_t two = load<std::uint16_t>(here);
    U32 hits = 0;
    if (room < 16 || lasts.of[0] + 3 > at || lasts.of[1] + 3 > at) {
        for (unsigned c = 0; c < 16; ++c)
            if (const std::int64_t distance = lasts.at(c); distance > 0 && distance <= at)
                hits |= U32(load<std::uint16_t>(here - distance) == two) << c;
        return hits;
    }
    // Each of the first two distances with those next to it: seven places, one byte after another.
    constexpr U64 kOnes = 0x0101010101010101u;
    constexpr Byte kNext[2][7] = {{9, 7, 5, 0, 4, 6, 8}, {15, 13, 11, 1, 10, 12, 14}};
    const U64 first = kOnes * here[0], second = kOnes * here[1];
    for (unsigned k = 0; k < 2; ++k) {
        const Byte* const from = here - lasts.of[k] - 3;
        const U64 differs = (load<U64>(from) ^ first) | (load<U64>(from + 1) ^ second);
        // (The highest bit of a byte that is zero; of one after such a one too, perhaps: that is seen when the lengths are.)
        for (U64 same = (differs - kOnes) & ~differs & (kOnes << 7 >> 8); same; same &= same - 1) {
            const unsigned at = unsigned(std::countr_zero(same)) >> 3;
            hits |= 1u << kNext[k][at];
        }
    }
    for (unsigned k = 2; k < 4; ++k)
        if (lasts.of[k] <= at)
            hits |= U32(load<std::uint16_t>(here - lasts.of[k]) == two) << k;
    return hits;
}

/// Finds the best way to each place of the segment, which has `before` literals waiting before it. Where the last copy of the best
/// way ends.
U32 Best::run(U32 begin, U32 end, U32 before, const Lasts& lasts, Costs& costs)
{
    constexpr int kFar = 1 << 30;
    constexpr U32 kWords = 6;  // words are tried where no longer copy is known
    constexpr unsigned kStarts = 2;
    constexpr int kWorse = 32 * 8;  // (about what a start's last distances can bring it)
    const U32 n = end - begin;
    const Byte* const data = data_ + begin;
    literals_.resize(n + 1);
    cost_.assign(n + 5, kFar);
    way_.resize(n + 5);
    waysMade_ = 0;
    lasts_.resize(n + 1);
    literals_[0] = 0;
    for (U32 i = 0; i < n; ++i) {
        literals_[i + 1] = literals_[i] + costs.literal[costs.map[context_(data_, begin + i)]][data[i]];
    }
    cost_[0] = 0;
    lasts_[0] = lasts;
    Start all[kStarts + 1];
    Start* starts[kStarts + 1];  // the best ones first; the last one is free
    for (unsigned k = 0; k <= kStarts; ++k)
        starts[k] = &all[k];
    unsigned count = 0;
    for (U32 i = 0; i < n; ++i) {
        const U32 at = begin + i, furthest = std::min(at, reach_);
        if (cost_[i] < kFar) {
            const int own = cost_[i] - literals_[i];
            if (count < kStarts || own < starts[kStarts - 1]->cost) {
                Start* const s = starts[kStarts];
                s->at = i;
                s->cost = own;
                s->ready = false;
                unsigned k = count < kStarts ? count++ : kStarts - 1;
                starts[kStarts] = starts[k];
                for (; k && starts[k - 1]->cost >= own; --k)
                    starts[k] = starts[k - 1];
                starts[k] = s;
            }
        }
        const U32 room = n - i, m0 = first_[i], m1 = first_[i + 1], w0 = firstSpelled_[i], w1 = firstSpelled_[i + 1];
        // Lengths that take no less from here than what is known for them already are not tried.
        const int floor = starts[0]->cost + literals_[i] + costs.least;
        const U32 most = std::min(room, m0 < m1 ? std::max(matches_[m1 - 1].length, kWords) : kWords);
        U32 least = 2;
        while (least <= most && cost_[i + least] <= floor)
            ++least;
        if (least > most)
            continue;
        if (ways_.size() < waysMade_ + kStarts * (16 + m1 - m0) + w1 - w0)
            ways_.resize(2 * ways_.size() + 65536);
        for (unsigned k = 0; k < count; ++k) {
            Start& s = *starts[k];
            if (s.cost > starts[0]->cost + kWorse)
                break;
            const U32 insert = i - s.at + (s.at ? 0 : before);
            const unsigned code = insertCode(insert);
            const int cost = s.cost + literals_[i];
            if (!s.ready) {
                s.ready = true;
                if (s.at)
                    lasts_[s.at] = after(s.at);
            }
            const Lasts& its = lasts_[s.at];
            U32 longest = least - 1;
            for (U32 hits = nearby(at, its, std::min(room, size_ - at)); hits && longest < room; hits &= hits - 1) {
                const unsigned c = unsigned(std::countr_zero(hits));
                const std::int64_t distance = its.at(c);
                if (distance <= 0 || distance > furthest)
                    continue;
                const Byte* const from = data + i - distance;
                if (data[i + longest] != from[longest])
                    continue;
                const U32 length = sameBytes(data + i, from, room);
                if (length <= longest)
                    continue;
                // (The last distance itself needs no code, if the command can say so.)
                const int near = code < 8 && c == 0 ? 0 : costs.distance[3][c];
                const U32 since = std::exchange(longest, length);
                if (cost_[i + length] <= cost + near + costs.least)
                    continue;  // (what takes less further away takes less nearer too)
                if (since < Costs::kRow - 1)
                    relax(cost + near, costs.rowOf(code, c == 0, std::min(length, Costs::kRow - 1)), i, since + 1, std::min(length, Costs::kRow - 1), s.at, c);
                if (length >= Costs::kRow)
                    one(cost + costs.commandCost(code, length, c == 0) + costs.distance[3][c], i, i + length, s.at, c);
            }
            if (k > 1)
                continue;
            U32 from = least;
            // (When the longest one takes no less, the others do not either.)
            if (m0 < m1 && cost_[i + matches_[m1 - 1].length] <= cost + costs.distanceCost(3, matches_[m1 - 1].distance + 15) + costs.least)
                from = matches_[m1 - 1].length + 1;
            for (U32 m = m0; m < m1; ++m) {
                const Match& match = matches_[m];
                if (match.length < from)
                    continue;
                const U32 away = match.distance + 15, first = std::exchange(from, match.length + 1);
                const int far = cost + costs.distanceCost(3, away);
                if (cost_[i + match.length] <= far + costs.least)
                    continue;
                if (match.length >= Costs::kRow)
                    one(far + costs.commandCost(code, match.length, false), i, i + match.length, s.at, away);
                else
                    relax(far, costs.rowOf(code, false, match.length), i, first, match.length, s.at, away);
            }
            for (U32 w = k == 0 ? w0 : w1; w < w1; ++w) {
                const Spelled& word = spelled_[w];
                if (word.made < least)
                    continue;
                const U32 away = furthest + 1 + word.word + 15;
                one(cost + costs.commandCost(code, word.length, false) + costs.distanceCost(distanceContext(word.length), away), i | U32(word.length) << kWord, i + word.made, s.at, away);
            }
        }
        // Where a long match goes from here, nothing else is tried in it.
        if (m1 - m0 == 1 && matches_[m0].length >= kNice)
            i += matches_[m0].length - 1;
    }
    if (cost_[n] < kFar && cost_[n] - literals_[n] <= starts[0]->cost) {
        lasts_[n] = after(n);
        return n;
    }
    return starts[0]->at;
}

void Best::parse(U32 begin, U32 end, Lasts& lasts, Costs& costs, std::vector<Command>& to)
{
    U32 before = 0;  // literals that wait
    std::vector<Command> mine;
    for (U32 at = begin; at < end;) {
        const U32 stop = end - at > kSegment + kSegment / 2 ? at + kSegment : end;
        matches(at, stop);
        const unsigned passes = at == begin ? passes_ : 1;
        for (unsigned k = 0; k < passes; ++k) {
            const U32 last = run(at, stop, before, lasts, costs);
            mine.clear();
            for (U32 i = last; i;) {
                const Way& w = ways_[way_[i]];
                const U32 copy = w.copy & ((1u << kWord) - 1), length = w.copy >> kWord;
                mine.push_back({copy - w.start + (w.start ? 0 : before), i - copy, w.away, length ? length : i - copy});
                i = w.start;
            }
            std::reverse(mine.begin(), mine.end());
            const bool final = k + 1 == passes;
            if (final) {
                lasts = lasts_[last];
                to.insert(to.end(), mine.begin(), mine.end());
            }
            if (!final || stop < end) {
                const U32 from = at - before;
                if (!mine.empty())
                    costs.make(data_, from, mine, context_);
            }
            if (final)
                before = (last ? 0 : before) + stop - at - last;
        }
        at = stop;
    }
    if (before)
        to.push_back({before, 0, 0, 0});
}

/// What the calls of a thread share: tables, and room for the symbols of a part.
struct Kept
{
    Tables tables;
    Best best;
    Costs costs;
#if defined(__ARM_NEON) && defined(__aarch64__)
    std::unique_ptr<lz::Matches<(1u << 21)>> matches;
#endif
    std::vector<Command> commands;
    Buffer<U32> numbers;
    Buffer<Byte> bytes, literals;
    Buffer<std::uint16_t> symbols;
    Buffer<U64> extras;
    std::vector<U32> counts[3], sums[2];
    Buffer<Code<kLiterals>> literalCodes;
    Buffer<Code<kCommands>> commandCodes;
    Buffer<Code<kDistances>> distanceCodes;
    bool inParts = false;  ///< much data took no more of it than a part does
};

class Encoder
{
public:
    Encoder(const Byte* data, U32 size, int quality, Kept& kept, std::string& out) : data_(data), size_(size), quality_(quality), context_(data, deep() ? size : 0), kept_(kept), to_(out) {}
    void all();

private:
    bool quick();
    /// Writes the content from `begin` to `end`, which `commands` say.
    void part(U32 begin, U32 end, bool last);
    void head(U32 size, bool last, bool plain) noexcept
    {
        to_.put(last, 1);
        if (last)
            to_.put(0, 1);
        const unsigned nibbles = std::max(4u, (unsigned(std::bit_width(size - 1)) + 3) / 4);
        to_.put(nibbles - 4, 2);
        to_.put(size - 1, 4 * nibbles);
        if (!last)
            to_.put(plain, 1);
        to_.flush();
    }

    const Byte* const data_;
    const U32 size_;
    /// Whether the literals have contexts, and the parts blocks.
    bool deep() const noexcept { return quality_ >= 10 || (quality_ >= 5 && size_ > 4096); }

    const int quality_;
    const Contexts context_;
    Kept& kept_;
    Writer to_;
};

void Encoder::part(U32 begin, U32 end, bool last)
{
    const std::vector<Command>& commands = kept_.commands;
    const std::size_t n = commands.size();
    // The symbols: the commands with their extra bits (the count of these from bit 56 on), the literals with their contexts, and the
    // distances with theirs.
    std::uint16_t* const symbols = kept_.symbols.get(n);
    U64* const extras = kept_.extras.get(2 * n + 1);
    Byte *const literal = kept_.bytes.get(2 * std::size_t(end - begin) + 64 + 2 * n), *const contexts = literal + (end - begin) + 32, *const away = contexts + (end - begin) + 32,
                *const awayContext = away + n;
    U64* const awayExtras = extras + n;
    U32 literals = 0, distances = 0;
    const bool deep = this->deep();
    {
        U32 at = begin;
        for (std::size_t i = 0; i < n; ++i) {
            const Command& c = commands[i];
            const unsigned insert = insertCode(c.insert), copy = c.copy ? copyCode(c.coded) : 0, symbol = commandOf(insert, copy, !c.away), bits = kInsert[insert].bits;
            symbols[i] = std::uint16_t(symbol);
            extras[i] = U64(c.insert - kInsert[insert].base) | U64(c.copy ? c.coded - kCopy[copy].base : 0) << bits | U64(bits + kCopy[copy].bits) << 56;
            if (size_ - at >= c.insert + 16)
                for (U32 k = 0; k < c.insert; k += 16)
                    std::memcpy(literal + literals + k, data_ + at + k, 16);
            else
                std::memcpy(literal + literals, data_ + at, c.insert);
            if (deep)
                for (U32 k = 0; k < c.insert; ++k)
                    contexts[literals + k] = Byte(context_(data_, at + k));
            literals += c.insert;
            at += c.insert + c.copy;
            if (c.copy && symbol >= 128) {
                const Away a = awayOf(c.away);
                away[distances] = Byte(a.code);
                awayContext[distances] = Byte(distanceContext(c.coded));
                awayExtras[distances++] = U64(a.extra) | U64(a.bits) << 56;
            }
        }
    }
    // Where their blocks end.
    Split splits[3];
    if (deep) {
        Cutter literalCutter(kLiterals, 512, 400, splits[0]), commandCutter(kCommands, 1024, 500, splits[1]), distanceCutter(kDistances, 512, 100, splits[2]);
        for (U32 i = 0; i < literals; ++i)
            literalCutter.add(literal[i]);
        for (std::size_t i = 0; i < n; ++i)
            commandCutter.add(symbols[i]);
        for (U32 i = 0; i < distances; ++i)
            distanceCutter.add(away[i]);
        literalCutter.end();
        commandCutter.end();
        distanceCutter.end();
    } else {
        splits[0].one(literals);
        splits[1].one(n);
        splits[2].one(distances);
    }
    // The counts of each type, and of each context of it.
    std::vector<U32>&literalCounts = kept_.counts[0], &commandCounts = kept_.counts[1], &distanceCounts = kept_.counts[2];
    literalCounts.assign(std::size_t(splits[0].count) * (deep ? kContexts : 1) * kLiterals, 0);
    commandCounts.assign(std::size_t(splits[1].count) * kCommands, 0);
    distanceCounts.assign(std::size_t(splits[2].count) * 4 * kDistances, 0);
    const auto each = [](const Split& split, auto&& count) {
        U32 at = 0;
        for (std::size_t b = 0; b < split.types.size(); at += split.lengths[b++])
            count(split.types[b], at, at + split.lengths[b]);
    };
    each(splits[0], [&](unsigned type, U32 from, U32 to) {
        U32* const counts = literalCounts.data() + std::size_t(type) * (deep ? kContexts : 1) * kLiterals;
        if (deep)
            for (U32 i = from; i < to; ++i)
                ++counts[contexts[i] * kLiterals + literal[i]];
        else
            for (U32 i = from; i < to; ++i)
                ++counts[literal[i]];
    });
    each(splits[1], [&](unsigned type, U32 from, U32 to) {
        U32* const counts = commandCounts.data() + std::size_t(type) * kCommands;
        for (U32 i = from; i < to; ++i)
            ++counts[symbols[i]];
    });
    each(splits[2], [&](unsigned type, U32 from, U32 to) {
        U32* const counts = distanceCounts.data() + std::size_t(type) * 4 * kDistances;
        for (U32 i = from; i < to; ++i)
            ++counts[(deep ? awayContext[i] * kDistances : 0) + away[i]];
    });
    std::vector<Byte> literalMap(std::size_t(splits[0].count) * kContexts), distanceMap(std::size_t(splits[2].count) * 4);
    std::vector<U32>&literalSums = kept_.sums[0], &distanceSums = kept_.sums[1];
    unsigned literalTrees = 1, distanceTrees = 1;
    if (deep) {
        literalTrees = cluster(literalCounts.data(), splits[0].count * kContexts, kLiterals, 128, literalMap.data(), literalSums);
        distanceTrees = cluster(distanceCounts.data(), splits[2].count * 4, kDistances, 128, distanceMap.data(), distanceSums);
    } else {
        literalSums.swap(literalCounts);
        distanceSums.swap(distanceCounts);
    }

    // What the part begins with.
    const std::size_t bits = to_.size();
    const U64 held = to_.held();
    to_.room(3 * (258 + 26) * 2 + (literalMap.size() + distanceMap.size()) * 2 + splits[0].count + 256);
    head(end - begin, last, false);
    Turns turns[3] = {{splits[0], to_}, {splits[1], to_}, {splits[2], to_}};
    to_.write(0, 6);  // (no distances with a code of their own)
    for (unsigned i = 0; i < splits[0].count; ++i)
        to_.write(context_.mode, 2);
    writeMap(literalMap.data(), literalMap.size(), literalTrees, to_);
    writeMap(distanceMap.data(), distanceMap.size(), distanceTrees, to_);
    auto* const literalCodes = kept_.literalCodes.get(literalTrees);
    auto* const commandCodes = kept_.commandCodes.get(splits[1].count);
    auto* const distanceCodes = kept_.distanceCodes.get(distanceTrees);
    for (unsigned i = 0; i < literalTrees; ++i)
        literalCodes[i].make(literalSums.data() + std::size_t(i) * kLiterals, kLiterals, to_);
    for (unsigned i = 0; i < splits[1].count; ++i)
        commandCodes[i].make(commandCounts.data() + std::size_t(i) * kCommands, kCommands, to_);
    for (unsigned i = 0; i < distanceTrees; ++i)
        distanceCodes[i].make(distanceSums.data() + std::size_t(i) * kDistances, kDistances, to_);

    // The symbols. (More than the data takes is not to be written: so much is there, and a command more.)
    const std::size_t most = bits + (std::size_t(end - begin) + 4) * 8;
    to_.room(std::size_t(literals) * 2 + n * 16 + (splits[0].types.size() + splits[1].types.size() + splits[2].types.size()) * 8 + 64);
    unsigned type[3] = {};
    const auto next = [&](unsigned k) {
        if (!turns[k].left) [[unlikely]]
            type[k] = turns[k].turn(to_);
        --turns[k].left;
    };
    U32 l = 0, d = 0;
    for (std::size_t i = 0; i < n; ++i) {
        next(1);
        const U32 code = commandCodes[type[1]].codes[symbols[i]];
        const U64 extra = extras[i];
        const unsigned extraBits = unsigned(extra >> 56);
        to_.put(code >> 4, code & 15);
        if (extraBits > 40) [[unlikely]]
            to_.flush();
        to_.put(extra << 8 >> 8, extraBits);
        to_.flush();
        const U32 insert = commands[i].insert;
        if (deep) {
            for (const U32 stop = l + insert; l < stop; ++l) {
                next(0);
                literalCodes[literalMap[type[0] * kContexts + contexts[l]]].put(to_, literal[l]);
                to_.flush();
            }
        } else {
            const Code<kLiterals>& codes = literalCodes[0];
            const U32 stop = l + insert;
            for (; l + 3 <= stop; l += 3) {
                codes.put(to_, literal[l]);
                codes.put(to_, literal[l + 1]);
                codes.put(to_, literal[l + 2]);
                to_.flush();
            }
            for (; l < stop; ++l)
                codes.put(to_, literal[l]);
            to_.flush();
        }
        if (commands[i].copy && symbols[i] >= 128) {
            next(2);
            distanceCodes[deep ? distanceMap[type[2] * 4 + awayContext[d]] : 0].put(to_, away[d]);
            to_.put(awayExtras[d] << 8 >> 8, unsigned(awayExtras[d] >> 56));
            to_.flush();
            ++d;
        }
    }
    // As it is, if that is shorter.
    if (to_.size() > most) {
        to_.back(bits, held);
        head(end - begin, false, true);
        to_.align();
        to_.bytes(data_ + begin, end - begin);
        if (last)
            to_.write(3, 2);
    }
}

#if defined(__ARM_NEON) && defined(__aarch64__)
/// What one of these literals takes, about, in quarters of a bit.
U32 quartersOf(const Byte* literals, std::size_t n) noexcept
{
    U32 counts[kLiterals] = {};
    for (std::size_t i = 0; i < n; ++i)
        ++counts[literals[i]];
    double bits = 0;
    for (const U32 count : counts)
        if (count)
            bits += count * std::log2(double(n) / count);
    return U32(4 * bits / double(n));
}

/// With the search of the other encoders of our own.
bool Encoder::quick()
{
    using Matches = lz::Matches<(1u << 21)>;
    if (!kept_.matches)
        kept_.matches = std::make_unique<Matches>();
    kept_.inParts = true;
    Matches& matches = *kept_.matches;
    if (!matches.good())
        throw std::bad_alloc();
    constexpr U32 kMost = 1u << 18, kCopied = 64 * 1024;
    const lz::Effort effort = quality_ < 2 ? lz::Effort{true, 6, lz::Effort::Nowhere} : quality_ < 4 ? lz::Effort{false, 6, lz::Effort::Nowhere} : quality_ == 4 ? lz::Effort{false, 8, lz::Effort::Anchors} : quality_ < 7 ? lz::Effort{false, 8, lz::Effort::Gaps} : lz::Effort{false, 12, lz::Effort::All};
    U32* const runs = kept_.numbers.get(3 * std::size_t(std::min(size_, kMost) / 3 + 64));
    const U32 places = std::min(size_, kMost) / 3 + 64;
    std::unique_ptr<Byte[]> copy;
    const Byte* data = data_;
    const bool padded = size_ <= kCopied;
    if (padded) {
        copy = std::make_unique_for_overwrite<Byte[]>(lz::kFront + size_ + lz::kBack);
        std::memset(copy.get(), 0, lz::kFront);
        std::memcpy(copy.get() + lz::kFront, data_, size_);
        std::memset(copy.get() + lz::kFront + size_, 0, lz::kBack);
        data = copy.get() + lz::kFront;
    }
    const U32 first = matches.enter(data, size_, 0, padded, true, effort);
    matches.literalCost = 20;
    Lasts lasts;
    for (U32 at = 0; at < size_;) {
        const U32 end = size_ - at > kMost ? at + kMost : size_;
        matches.done = first + at;
        lz::Found found{runs, runs + places, runs + 2 * places, kept_.literals.get(end - at + 64)};
        for (U32 k = at; k < end; k += lz::kChunk) {
            const Byte* const from = found.literal;
            matches.find(first + k, std::min(first + k + lz::kChunk, first + end), first + end, found);
            if (const std::size_t n = std::size_t(found.literal - from); n >= 128)
                matches.literalCost = std::clamp(quartersOf(from, n), 12u, 23u);
        }
        const std::size_t n = std::size_t(found.run - runs);
        std::vector<Command>& to = kept_.commands;
        to.clear();
        U32 done = at, place = at;  // what the commands reach, and what the matches do
        const unsigned near = quality_ < 5 ? 1 : 4;
        const int literalCost = int(matches.literalCost);
        for (std::size_t i = 0; i < n; ++i) {
            U32 from = place + runs[i], length = runs[places + i], distance = runs[2 * places + i];
            place = from + length;
            if (from < done) {  // (what is before went further than its match)
                if (place < done + 4)
                    continue;
                length = place - done;
                from = done;
            }
            // A copy from one of the last distances takes less: it can be better with some bytes fewer at an end. What it has more
            // than the match counts too, but not as much: the next match may have it.
            if (distance != lasts.of[0]) {
                const U32 start = from, stop = place;
                int most = literalCost * int(length) - 4 * int(log2Of(distance)) - kCopyCost;
                bool better = most > 0;
                for (unsigned code = 0; code < near; ++code) {
                    const std::int64_t last = lasts.at(code);
                    if (last <= 0 || last >= start)
                        continue;
                    const Byte* const there = data_ - last;
                    U32 begin = start, same, more = 0;
                    if (stop - start >= 4 && load<U32>(data_ + start) == load<U32>(there + start)) {
                        same = sameBytes(data_ + start, there + start, end - start);
                        more = same - std::min(same, stop - start);
                        for (; begin > done && begin > last && data_[begin - 1] == there[begin - 1]; ++same)
                            --begin;
                    } else {
                        if (load<U32>(data_ + stop - 4) != load<U32>(there + stop - 4))
                            continue;
                        for (begin = stop; begin > start && data_[begin - 1] == there[begin - 1];)
                            --begin;
                        if (begin > start + 3)
                            continue;
                        more = sameBytes(data_ + stop, there + stop, end - stop);
                        same = stop - begin + more;
                    }
                    if (const int worth = literalCost * int(same - more) + 2 * int(std::min(more, 16u)) - (code ? kNearCost : 0); worth > most) {
                        better = true;
                        most = worth;
                        from = begin;
                        length = same;
                        distance = U32(last);
                    }
                }
                if (!better)
                    continue;
            }
            // Of the first literals some may be a copy from the last distance.
            if (const U32 last = lasts.of[0]; from >= done + 3 && last <= done) {
                for (U32 k = done, end = std::min(from, done + 8); k + 3 <= end;) {
                    if (std::memcmp(data_ + k, data_ + k - last, 3)) {
                        ++k;
                        continue;
                    }
                    const U32 same = sameBytes(data_ + k, data_ + k - last, from - k);
                    to.push_back({k - done, same, 0, same});
                    done = k += same;
                }
            }
            const U32 away = lasts.awayFor(distance);
            to.push_back({from - done, length, away, length});
            if (away)
                lasts.push(distance);
            done = from + length;
        }
        if (done < end)
            to.push_back({end - done, 0, 0, 0});
        part(at, end, end == size_);
        at = end;
    }
    return true;
}
#else
bool Encoder::quick() { return false; }
#endif

void Encoder::all()
{
    const bool small = size_ <= 65520;
    to_.room(16);
    to_.write(small ? 0 : 0b1011, small ? 1 : 4);
    if (!size_)
        to_.write(3, 2);
    else if (const bool spelled = quality_ >= 4 && size_ <= kSpelled; spelled || quality_ >= 10 || size_ < 32 || !quick()) {
        kept_.inParts = false;
        const Effort& effort = kEfforts[quality_];
        kept_.tables.start(effort.bits, size_, true);
        Chains chains(kept_.tables, data_, size_, small ? 65520 : (1u << 22) - 16, effort, spelled && quality_ < 10 ? &Words::all() : nullptr);
        if (quality_ >= 10)
            kept_.best.start(data_, size_, small ? 65520 : (1u << 22) - 16, 32, quality_ == 10 ? 1 : 2, context_);
        Lasts lasts;
        for (U32 at = 0; at < size_;) {
            const U32 end = size_ - at > kPart + kPart / 2 ? at + U32(kPart) : size_;
            kept_.commands.clear();
            if (quality_ < 10) {
                chains.parse(at, end, lasts, kept_.commands);
            } else {
                Lasts guess = lasts;
                chains.parse(at, end, guess, kept_.commands);
                kept_.costs.make(data_, at, kept_.commands, context_);
                kept_.commands.clear();
                kept_.best.parse(at, end, lasts, kept_.costs, kept_.commands);
            }
            part(at, end, end == size_);
            at = end;
        }
        kept_.tables.base += size_;
        if (quality_ >= 10)
            kept_.best.end();
    }
    to_.end();
}

}  // namespace

bool brotlied(const std::uint8_t* data, std::size_t size, int quality, std::string& out) noexcept
{
    const std::size_t before = out.size();
    try {
        static thread_local std::unique_ptr<Kept> kept;
        std::unique_ptr<Kept> mine = kept ? std::move(kept) : std::make_unique<Kept>();
        Encoder(data, U32(size), quality, *mine, out).all();
        if (size <= 256 * 1024 || mine->inParts)
            kept = std::move(mine);
        return true;
    } catch (const std::bad_alloc&) {
        out.resize(before);
        return false;
    }
}

}  // namespace pechka
