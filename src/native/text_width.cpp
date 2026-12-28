// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The columns that a text takes in a terminal, as Bun counts them. The rules and the tables are those of
// js/bun/ansi_color.js, which gives the tables as ranges of code points and does the slices.
#include "text_width.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <iterator>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

namespace pechka {
namespace {

// The classes of clusters (UAX #29), as `graphemeClass` numbers them.
enum Class : std::uint8_t { Other, Cr, Lf, Control, Extend, Zwj, Ri, Prepend, Spacing, L, V, T, Lv, Lvt, Pict, Modifier, Consonant, Linker };

// What is known of a code point: its class, then these.
constexpr std::uint16_t kZero = 1 << 5, kWide = 1 << 6, kAmbiguous = 1 << 7, kModBase = 1 << 8, kTextEmoji = 1 << 9;

/// A number for each code point, in pages of 256; pages of one number throughout are shared.
class Table
{
public:
    explicit Table(const std::vector<CodeRanges>& ranges)
    {
        pages_.emplace_back();
        // (`WidthRanges`: a later class goes over an earlier one, as the script asks for them in the opposite order.)
        static constexpr std::uint16_t what[] = {kZero, kWide, kAmbiguous, kModBase, kTextEmoji, Consonant, Pict, Spacing, Extend, Linker, Prepend};
        for (std::size_t i = 0; i < ranges.size() && i < std::size(what); ++i)
            for (std::size_t k = 0; k + 1 < ranges[i].size(); k += 2)
                add(ranges[i][k], ranges[i][k + 1], what[i]);
    }
    std::uint16_t operator[](std::uint32_t cp) const noexcept { return pages_[place_[cp >> 8]][cp & 255]; }

private:
    using Page = std::array<std::uint16_t, 256>;
    std::array<std::uint16_t, 0x1100> place_{};
    std::vector<Page> pages_;
    std::vector<std::pair<std::uint16_t, std::uint16_t>> uniform_{{0, 0}};  // the number throughout, the page

    static std::uint16_t with(std::uint16_t v, std::uint16_t what) noexcept { return what < 32 ? std::uint16_t((v & ~31) | what) : std::uint16_t(v | what); }
    void add(std::uint32_t first, std::uint32_t last, std::uint16_t what)
    {
        while (first <= last && first < 0x110000) {
            const std::uint32_t end = std::min(last, first | 255);
            std::uint16_t& place = place_[first >> 8];
            const auto shared = std::find_if(uniform_.begin(), uniform_.end(), [&](const auto& u) { return u.second == place; });
            if (shared != uniform_.end() && end - first == 255) {
                const std::uint16_t v = with(shared->first, what);
                auto same = std::find_if(uniform_.begin(), uniform_.end(), [&](const auto& u) { return u.first == v; });
                if (same == uniform_.end()) {
                    uniform_.emplace_back(v, std::uint16_t(pages_.size()));
                    pages_.emplace_back().fill(v);
                    same = uniform_.end() - 1;
                }
                place = same->second;
            } else {
                if (shared != uniform_.end()) {
                    const Page copy = pages_[place];
                    place = std::uint16_t(pages_.size());
                    pages_.push_back(copy);
                }
                for (std::uint32_t cp = first; cp <= end; ++cp)
                    pages_[place][cp & 255] = with(pages_[place][cp & 255], what);
            }
            first = end + 1;
        }
    }
};

Class classOf(std::uint32_t cp, std::uint16_t info) noexcept
{
    if (cp < 0x300) {
        if (cp >= 0x20 && cp < 0x7f)
            return Other;
        if (cp == 13)
            return Cr;
        if (cp == 10)
            return Lf;
        if (cp < 0xa0 || cp == 0xad)
            return Control;
        return cp == 0xa9 || cp == 0xae ? Pict : Other;
    }
    if (cp >= 0x1100 && cp < 0x1200)
        return cp <= 0x115f ? L : cp <= 0x11a7 ? V : T;
    if (cp >= 0xa960 && cp <= 0xa97c)
        return L;
    if (cp >= 0xac00 && cp <= 0xd7a3)
        return (cp - 0xac00) % 28 == 0 ? Lv : Lvt;
    if (cp >= 0xd7b0 && cp <= 0xdfff) {
        if (cp >= 0xd800)
            return Control;
        if (cp <= 0xd7c6)
            return V;
        if (cp >= 0xd7cb && cp <= 0xd7fb)
            return T;
    }
    if (cp == 0x200d)
        return Zwj;
    if (cp == 0x16d63 || (cp >= 0x16d67 && cp <= 0x16d6a))
        return V;
    if (cp >= 0x1f1e6 && cp <= 0x1f1ff)
        return Ri;
    if (cp >= 0x1f3fb && cp <= 0x1f3ff)
        return Modifier;
    return Class(info & 31);
}

int widthOf(std::uint32_t cp, std::uint16_t info, bool wide) noexcept
{
    if (cp < 0x7f)
        return cp >= 0x20;
    if (cp == 0x20e3 || (info & kZero))
        return 0;
    return (info & kWide) || (wide && (info & kAmbiguous)) ? 2 : 1;
}

/// `Cluster` of the script.
struct Cluster
{
    const bool wide;
    bool open = false, keycap = false, skin = false, zwj = false, ri = false, riOdd = false, modBase = false, emoji = false, textEmoji = false;
    Class prev = Other;
    int count = 0, pict = 0, conjunct = 0, vs = 0, sum = 0, base = 0;

    explicit Cluster(bool w) : wide(w) {}
    bool breaks(Class c) const noexcept
    {
        if (prev == Cr && c == Lf)
            return false;
        if (c <= Control && c >= Cr)
            return true;
        if (prev >= L && prev <= Lvt && c >= L && c <= Lvt) {
            if (prev == L)
                return c == T;
            return c != T && (c != V || (prev != Lv && prev != V));
        }
        if (c == Extend || c == Zwj || c == Linker || c == Spacing)
            return false;
        if (prev <= Control && prev >= Cr)
            return true;
        if (prev == Prepend)
            return false;
        if (c == Modifier)
            return !modBase;
        return !(c == Consonant && conjunct == 2) && !(prev == Zwj && c == Pict && pict == 2) && !(prev == Ri && c == Ri && riOdd);
    }
    static bool isModBase(std::uint32_t cp, std::uint16_t info) noexcept { return cp > 0x2000 && (info & kModBase) && widthOf(cp, info, false) != 0; }
    void start(std::uint32_t cp, std::uint16_t info, Class c) noexcept
    {
        open = true;
        prev = c;
        count = 1;
        pict = c == Pict;
        conjunct = c == Consonant;
        ri = riOdd = c == Ri;
        keycap = cp == 0x20e3;
        skin = c == Modifier;
        zwj = false;
        vs = 0;
        sum = base = widthOf(cp, info, wide);
        modBase = c == Pict && isModBase(cp, info);
        // Bun's emoji base: no (c), (r) and four wide CJK symbols.
        emoji = skin || (c == Pict && cp > 0xff && (base == 2 ? cp != 0x3030 && cp != 0x303d && cp != 0x3297 && cp != 0x3299 : (info & kTextEmoji) != 0));
        textEmoji = base == 1 && (emoji || cp == 0xa9 || cp == 0xae);
    }
    void add(std::uint32_t cp, std::uint16_t info, Class c) noexcept
    {
        ++count;
        if (c == Pict)
            pict = 1;
        else if (c == Zwj)
            pict = pict == 1 ? 2 : 0;
        else if ((c != Extend && c != Modifier) || pict != 1)
            pict = 0;
        if (c == Consonant)
            conjunct = 1;
        else if (c == Linker)
            conjunct = conjunct ? 2 : 0;
        else if (c != Extend && c != Zwj)
            conjunct = 0;
        riOdd = c == Ri && !riOdd;
        modBase = c == Pict && isModBase(cp, info);
        prev = c;
        if (cp == 0x20e3) {
            keycap = true;
        } else if (c == Ri) {
            ri = true;
        } else if (c == Modifier) {
            skin = true;
            sum += 2;
        } else if (c == Zwj) {
            zwj = true;
        } else if (cp == 0xfe0f) {
            vs = 16;
        } else if (cp == 0xfe0e) {
            vs = 15;
        } else {
            sum += widthOf(cp, info, wide);
        }
    }
    /// The columns of the cluster, by Bun's rules for emoji sequences.
    int width() const noexcept
    {
        if (keycap)
            return 2;
        if (count == 1)
            return base;
        if (ri || (emoji && (skin || zwj)))
            return 2;
        return vs ? (vs == 16 && textEmoji ? 2 : base) : sum;
    }
};

/// The end of the escape sequence that starts at `s[i]` (ESC or a C1 control), 0 when the character starts none. (`parseAnsi`, but
/// for a control string with no end, which goes to the end of the text here.)
template <class C>
std::size_t escapeEnd(std::basic_string_view<C> s, std::size_t i) noexcept
{
    const auto at = [&](std::size_t k) { return k < s.size() ? std::uint32_t(std::make_unsigned_t<C>(s[k])) : ~0u; };
    const std::uint32_t c = at(i);
    std::size_t j = i + 1;
    bool csi = c == 0x9b, osc = c == 0x9d, str = c == 0x90 || c == 0x98 || c == 0x9e || c == 0x9f;
    if (c == 0x1b) {
        const std::uint32_t d = at(j);
        ++j;
        if (d == 0x5b)
            csi = true;
        else if (d == 0x5d)
            osc = true;
        else if (d == 0x50 || d == 0x58 || d == 0x5e || d == 0x5f)
            str = true;
        else if (d == 0x1b)
            return i + 1;
        else if (d >= 0x20 && d <= 0x2f)
            return std::min(i + 3, s.size());
        else
            return (d >= 0x30 && d <= 0x7e) || d == 0x9c ? i + 2 : i + 1;
    } else if (c == 0x9c) {
        return j;
    }
    if (csi) {
        for (; j < s.size(); ++j)
            if (at(j) == 0x1b)
                return j;
            else if ((at(j) >= 0x40 && at(j) <= 0x7e) || at(j) == 0x9c)
                return j + 1;
        return s.size();
    }
    if (!osc && !str)
        return 0;
    for (; j < s.size(); ++j) {
        if (at(j) == 0x9c || (osc && at(j) == 7))
            return j + 1;
        if (at(j) == 0x1b)
            return at(j + 1) == 0x5c ? j + 2 : j;
    }
    return s.size();
}

std::atomic<const Table*> table{nullptr};  // made once, by the first text that needs it, and kept

template <class C>
int widthOfText(std::basic_string_view<C> s, bool wide, bool countEscapes)
{
    const std::size_t n = s.size();
    const auto at = [&](std::size_t k) { return std::uint32_t(std::make_unsigned_t<C>(s[k])); };
    bool plain = true;  // printable ASCII and nothing else
    std::size_t k = 0;
    for (; plain && k + 8 <= n; k += 8) {
        unsigned other = 0;
        for (std::size_t j = 0; j < 8; ++j)
            other |= unsigned(at(k + j) - 0x20 >= 0x5f);
        plain = !other;
    }
    for (; plain && k < n; ++k)
        plain = at(k) - 0x20 < 0x5f;
    if (plain)
        return int(n);
    const Table* const made = table.load();
    if (!made)
        return -1;
    const Table& infos = *made;
    Cluster cluster(wide);
    int width = 0;
    for (std::size_t i = 0; i < n;) {
        const std::uint32_t c = at(i);
        // A letter that nothing joins, from ASCII or Latin: one column. (ASCII starts a cluster even after a Prepend, as in Bun.)
        const bool ascii = c >= 0x20 && c < 0x7f;
        if ((ascii || (c >= 0xc0 && c < 0x300 && !wide)) && (i + 1 == n || at(i + 1) < 0x300) && (ascii || !cluster.open || cluster.breaks(Other))) {
            if (cluster.open)
                width += cluster.width();
            cluster.open = false;
            const std::size_t from = i++;
            while (i < n && at(i) - 0x20 < 0x5f)
                ++i;
            if (i < n && at(i) >= 0x300 && i > from + 1)
                --i;  // (what comes may join it)
            width += int(i - from);
            continue;
        }
        if (!countEscapes && (c == 0x1b || (c >= 0x80 && c <= 0x9f && c != 0x9c)))
            if (const std::size_t end = escapeEnd(s, i)) {
                i = end;
                continue;
            }
        std::uint32_t cp = c;
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < n && at(i + 1) >= 0xdc00 && at(i + 1) <= 0xdfff)
            cp = (c - 0xd800) * 0x400 + at(i + 1) + 0x2400;
        else if (c >= 0xd800 && c <= 0xdfff) {
            ++i;  // (Bun passes over half a pair.)
            continue;
        }
        const std::uint16_t info = cp < 0x7f ? 0 : infos[cp];
        const Class cls = classOf(cp, info);
        if (cluster.open && !ascii && !cluster.breaks(cls)) {
            cluster.add(cp, info, cls);
        } else {
            if (cluster.open)
                width += cluster.width();
            cluster.start(cp, info, cls);
        }
        i += cp > 0xffff ? 2 : 1;
    }
    return cluster.open ? width + cluster.width() : width;
}

template <class C>
bool stripped(std::basic_string_view<C> s, std::basic_string<C>& out)
{
    const auto starts = [](C c) { const auto u = std::make_unsigned_t<C>(c); return u == 0x1b || (u >= 0x80 && u <= 0x9f); };
    std::size_t from = 0;
    for (std::size_t i = 0; i < s.size(); ++i) {
        if (!starts(s[i]))
            continue;
        const std::size_t end = std::make_unsigned_t<C>(s[i]) == 0x9c ? 0 : escapeEnd(s, i);
        if (!end)
            continue;
        out.append(s, from, i - from);
        from = end;
        i = end - 1;
    }
    if (!from)
        return false;
    out.append(s, from, s.size() - from);
    return true;
}

}  // namespace

bool stripEscapes(std::u16string_view s, std::u16string& out) { return stripped(s, out); }
bool stripEscapes(std::string_view s, std::string& out) { return stripped(s, out); }

bool textWidthReady() { return table.load() != nullptr; }

void setTextWidths(const std::vector<CodeRanges>& ranges)
{
    static const Table made(ranges);
    table = &made;
}

int textWidth(std::u16string_view s, bool wide, bool countEscapes) { return widthOfText(s, wide, countEscapes); }
int textWidth(std::string_view s, bool wide, bool countEscapes) { return widthOfText(s, wide, countEscapes); }

}  // namespace pechka
