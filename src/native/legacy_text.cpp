// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include <algorithm>
#include <cstring>
#include <iterator>
#include <utility>
#include <vector>

#include "legacy_text.hpp"
#include "zip/zip.hpp"

namespace pechka {

namespace {

#include "encoding_tables.inc"

// In the order of the tables; the two names of iso-8859-8 are one encoding here.
constexpr std::string_view kSingles[] = {"ibm866", "iso-8859-2", "iso-8859-3", "iso-8859-4", "iso-8859-5", "iso-8859-6", "iso-8859-7",
    "iso-8859-8", "iso-8859-10", "iso-8859-13", "iso-8859-14", "iso-8859-15", "iso-8859-16", "koi8-r", "koi8-u", "macintosh", "windows-874",
    "windows-1250", "windows-1251", "windows-1253", "windows-1254", "windows-1255", "windows-1256", "windows-1257", "windows-1258",
    "x-mac-cyrillic"};
constexpr int kSingleCount = int(std::size(kSingles));
enum Multi { kUtf16le = kSingleCount, kUtf16be, kUser, kGb18030, kEucKr, kShiftJis, kEucJp, kIso2022Jp, kBig5 };

struct Tables
{
    std::vector<std::uint16_t> units;
    const std::uint16_t *gbk, *eucKr, *jis0208, *jis0212, *big5, *ranges;
    std::uint32_t rangeUnits;
    std::vector<std::uint32_t> high;  ///< the places in `units` of the code points of plane 2, in order

    Tables() : units(kUnits)
    {
        std::string bytes;
        zip::inflate(zip::Format::Raw, {reinterpret_cast<const char*>(kPacked), sizeof kPacked}, bytes);
        for (std::size_t i = 0; i < kUnits; ++i)
            units[i] = std::uint16_t(std::uint8_t(bytes[i]) | std::uint8_t(bytes[kUnits + i]) << 8);
        gbk = units.data() + 128 * kSingleCount;
        eucKr = gbk + 126 * 190;
        jis0208 = eucKr + 126 * 190;
        jis0212 = jis0208 + 60 * 188;
        big5 = jis0212 + 94 * 94;
        const std::uint16_t* p = big5 + 126 * 157;
        high.resize(*p++);
        for (std::uint32_t& place : high) {
            place = p[0] | std::uint32_t(p[1]) << 16;
            p += 2;
        }
        rangeUnits = *p++;
        ranges = p;
    }
    std::uint32_t big5Of(std::uint32_t pointer) const
    {
        const std::uint32_t c = big5[pointer];
        return std::binary_search(high.begin(), high.end(), std::uint32_t(big5 + pointer - units.data())) ? c + 0x20000 : c;
    }
    std::uint32_t gbFour(std::uint32_t pointer) const
    {
        if (pointer == 7457)
            return 0xE7C7;
        if (pointer > 39419)
            return pointer >= 189000 && pointer <= 1237575 ? pointer - 189000 + 0x10000 : 0;
        std::uint32_t at = 0;
        for (std::uint32_t step = 1u << 9; step; step >>= 1)
            if ((at + step) * 2 < rangeUnits && ranges[(at + step) * 2] <= pointer)
                at += step;
        return pointer - ranges[at * 2] + ranges[at * 2 + 1];
    }
};

const Tables& tables()
{
    static const Tables t;
    return t;
}

bool between(std::uint32_t b, std::uint32_t from, std::uint32_t to) { return b - from <= to - from; }

/// The bytes a state kept, then those of the piece.
class Source
{
public:
    Source(LegacyState& s, std::string_view in) : size_(std::min<std::size_t>(s.kept, sizeof kept_)), in_(in)
    {
        std::memcpy(kept_, s.bytes, sizeof kept_);
        s.kept = 0;
    }
    std::size_t left() const { return size_ - at_ + in_.size(); }
    std::uint8_t operator[](std::size_t i) const
    {
        const std::size_t few = size_ - at_;
        return i < few ? kept_[at_ + i] : std::uint8_t(in_[i - few]);
    }
    void skip(std::size_t n)
    {
        const std::size_t few = std::min(n, size_ - at_);
        at_ += few;
        in_.remove_prefix(n - few);
    }
    /// The bytes of the piece when no kept ones are before them.
    std::string_view rest() const { return at_ == size_ ? in_ : std::string_view(); }

private:
    std::uint8_t kept_[3];
    std::size_t at_ = 0, size_;
    std::string_view in_;
};

/// What the bytes at the front of a source are: `cp` in `used` bytes; an error of `used` bytes (`cp` is 0); or, with `used` 0,
/// the start of a character.
struct Char
{
    std::uint32_t cp;
    std::uint32_t used;
    std::uint32_t second = 0;  ///< Big5 has four that are two code points
};

/// Two bytes with no character: an ASCII one is read again.
Char bad(std::uint8_t trail) { return {0, trail < 0x80 ? 1u : 2u}; }

Char gb18030(const Tables& t, const Source& s)
{
    const std::uint8_t b = s[0];
    if (b == 0x80)
        return {0x20AC, 1};
    if (b == 0xFF)
        return {0, 1};
    if (s.left() < 2)
        return {0, 0};
    const std::uint8_t c = s[1];
    if (between(c, 0x30, 0x39)) {
        if (s.left() < 3)
            return {0, 0};
        if (!between(s[2], 0x81, 0xFE))
            return {0, 1};
        if (s.left() < 4)
            return {0, 0};
        if (!between(s[3], 0x30, 0x39))
            return {0, 1};
        const std::uint32_t cp = t.gbFour((b - 0x81u) * 12600 + (c - 0x30u) * 1260 + (s[2] - 0x81u) * 10 + s[3] - 0x30u);
        return {cp, 4};
    }
    if (between(c, 0x40, 0x7E) || between(c, 0x80, 0xFE))
        if (const std::uint32_t cp = t.gbk[(b - 0x81u) * 190 + c - (c < 0x7F ? 0x40u : 0x41u)])
            return {cp, 2};
    return bad(c);
}

Char eucKr(const Tables& t, const Source& s)
{
    const std::uint8_t b = s[0];
    if (!between(b, 0x81, 0xFE))
        return {0, 1};
    if (s.left() < 2)
        return {0, 0};
    const std::uint8_t c = s[1];
    if (between(c, 0x41, 0xFE))
        if (const std::uint32_t cp = t.eucKr[(b - 0x81u) * 190 + c - 0x41u])
            return {cp, 2};
    return bad(c);
}

Char shiftJis(const Tables& t, const Source& s)
{
    const std::uint8_t b = s[0];
    if (b == 0x80)
        return {0x80, 1};
    if (between(b, 0xA1, 0xDF))
        return {0xFF61u - 0xA1 + b, 1};
    if (!between(b, 0x81, 0x9F) && !between(b, 0xE0, 0xFC))
        return {0, 1};
    if (s.left() < 2)
        return {0, 0};
    const std::uint8_t c = s[1];
    if (between(c, 0x40, 0x7E) || between(c, 0x80, 0xFC))
        if (const std::uint32_t cp = t.jis0208[(b - (b < 0xA0 ? 0x81u : 0xC1u)) * 188 + c - (c < 0x7F ? 0x40u : 0x41u)])
            return {cp, 2};
    return bad(c);
}

Char eucJp(const Tables& t, const Source& s)
{
    const std::uint8_t b = s[0];
    if (b != 0x8E && b != 0x8F && !between(b, 0xA1, 0xFE))
        return {0, 1};
    if (s.left() < 2)
        return {0, 0};
    const std::uint8_t c = s[1];
    if (b == 0x8E && between(c, 0xA1, 0xDF))
        return {0xFF61u - 0xA1 + c, 2};
    if (b == 0x8F && between(c, 0xA1, 0xFE)) {
        if (s.left() < 3)
            return {0, 0};
        const std::uint8_t d = s[2];
        if (between(d, 0xA1, 0xFE))
            if (const std::uint32_t cp = t.jis0212[(c - 0xA1u) * 94 + d - 0xA1u])
                return {cp, 3};
        return {0, d < 0x80 ? 2u : 3u};
    }
    if (between(b, 0xA1, 0xFE) && between(c, 0xA1, 0xFE))
        if (const std::uint32_t cp = t.jis0208[(b - 0xA1u) * 94 + c - 0xA1u])
            return {cp, 2};
    return bad(c);
}

Char big5(const Tables& t, const Source& s)
{
    const std::uint8_t b = s[0];
    if (!between(b, 0x81, 0xFE))
        return {0, 1};
    if (s.left() < 2)
        return {0, 0};
    const std::uint8_t c = s[1];
    if (between(c, 0x40, 0x7E) || between(c, 0xA1, 0xFE)) {
        const std::uint32_t pointer = (b - 0x81u) * 157 + c - (c < 0x7F ? 0x40u : 0x62u);
        switch (pointer) {
            case 1133: return {0xCA, 2, 0x304};
            case 1135: return {0xCA, 2, 0x30C};
            case 1164: return {0xEA, 2, 0x304};
            case 1166: return {0xEA, 2, 0x30C};
        }
        if (const std::uint32_t cp = t.big5Of(pointer))
            return {cp, 2};
    }
    return bad(c);
}

void put(std::u16string& out, std::uint32_t cp)
{
    if (cp > 0xFFFF) {
        out.push_back(char16_t(0xD7C0 + (cp >> 10)));
        cp = 0xDC00 + (cp & 0x3FF);
    }
    out.push_back(char16_t(cp));
}

/// The encodings that have ASCII as it is, and characters of one to four bytes.
template <class Next>
bool decodeBytes(Next next, std::string_view in, bool fatal, bool last, LegacyState& state, std::u16string& out)
{
    const Tables& t = tables();
    Source s(state, in);
    while (s.left()) {
        const std::string_view rest = s.rest();
        std::size_t n = 0;
        while (n < rest.size() && std::uint8_t(rest[n]) < 0x80)
            ++n;
        if (n) {
            const std::size_t at = out.size();
            out.resize(at + n);
            std::transform(rest.begin(), rest.begin() + std::ptrdiff_t(n), out.begin() + std::ptrdiff_t(at), [](char c) { return char16_t(c); });
            s.skip(n);
            continue;
        }
        if (s[0] < 0x80) {
            out.push_back(s[0]);
            s.skip(1);
            continue;
        }
        const Char c = next(t, s);
        if (c.used == 0) {
            if (!last) {
                state.kept = std::uint8_t(s.left());
                for (std::size_t i = 0; i < s.left(); ++i)
                    state.bytes[i] = s[i];
                return true;
            }
            if (fatal)
                return false;
            out.push_back(0xFFFD);
            return true;
        }
        s.skip(c.used);
        if (c.cp == 0) {
            if (fatal)
                return false;
            out.push_back(0xFFFD);
            continue;
        }
        put(out, c.cp);
        if (c.second)
            put(out, c.second);
    }
    return true;
}

bool decodeUtf16(bool big, std::string_view in, bool fatal, bool last, LegacyState& state, std::u16string& out)
{
    Source s(state, in);
    out.reserve(s.left() / 2 + 1);
    const auto unit = [&](std::size_t i) { return char16_t(big ? s[i] << 8 | s[i + 1] : s[i + 1] << 8 | s[i]); };
    const auto keep = [&] {
        state.kept = std::uint8_t(s.left());
        for (std::size_t i = 0; i < state.kept; ++i)
            state.bytes[i] = s[i];
    };
    while (s.left() >= 2) {
        // The units up to the next surrogate at once.
        const std::string_view rest = s.rest();
        std::size_t n = 0;
        while (n + 2 <= rest.size() && (std::uint8_t(rest[n + !big]) & 0xF8) != 0xD8)
            n += 2;
        if (n) {
            const std::size_t at = out.size();
            out.resize(at + n / 2);
            for (std::size_t i = 0; i < n; i += 2)
                out[at + i / 2] = char16_t(std::uint8_t(rest[i + !big]) << 8 | std::uint8_t(rest[i + big]));
            s.skip(n);
            continue;
        }
        const char16_t u = unit(0);
        std::size_t used = 2;
        if (u >= 0xD800 && u < 0xE000) {
            if (u < 0xDC00 && s.left() < 4)
                break;
            const char16_t low = u < 0xDC00 ? unit(2) : u'\0';
            if (low < 0xDC00 || low >= 0xE000) {
                if (fatal) {
                    // (The character that the end cuts is the start of the next piece, as in Bun.)
                    if (!last) {
                        const std::size_t odd = s.left() % 2, end = s.left() - odd;
                        const bool half = end > 2 && (unit(end - 2) & 0xFC00) == 0xD800;
                        s.skip(half ? end - 2 : end);
                        keep();
                    }
                    return false;
                }
                out.push_back(0xFFFD);
                s.skip(2);
                continue;
            }
            out.push_back(u);
            out.push_back(low);
            used = 4;
        } else {
            out.push_back(u);
        }
        s.skip(used);
    }
    if (s.left() == 0)
        return true;
    if (last) {
        if (fatal)
            return false;
        out.push_back(0xFFFD);
        return true;
    }
    keep();
    return true;
}

enum Mode : std::uint8_t { kAscii, kRoman, kKatakana, kTwo };

bool decodeIso2022Jp(std::string_view in, bool fatal, bool last, LegacyState& state, std::u16string& out)
{
    const Tables& t = tables();
    Source s(state, in);
    const auto keep = [&] {
        state.kept = std::uint8_t(s.left());
        for (std::size_t i = 0; i < state.kept; ++i)
            state.bytes[i] = s[i];
    };
    while (s.left()) {
        const std::uint8_t b = s[0];
        std::uint32_t cp = 0;
        std::size_t used = 1;
        if (b == 0x1B) {
            if (s.left() < 3 && !last && (s.left() < 2 || s[1] == 0x24 || s[1] == 0x28)) {
                keep();
                return true;
            }
            int mode = -1;
            if (s.left() >= 3) {
                if (s[1] == 0x28)
                    mode = s[2] == 0x42 ? kAscii : s[2] == 0x4A ? kRoman : s[2] == 0x49 ? kKatakana : -1;
                else if (s[1] == 0x24 && (s[2] == 0x40 || s[2] == 0x42))
                    mode = kTwo;
            }
            if (mode >= 0) {
                s.skip(3);
                state.mode = std::uint8_t(mode);
                if (!std::exchange(state.switched, true))
                    continue;
            } else {
                s.skip(1);
                state.switched = false;
            }
            if (fatal)
                return false;
            out.push_back(0xFFFD);
            continue;
        }
        state.switched = false;
        if (state.mode == kTwo) {
            if (between(b, 0x21, 0x7E)) {
                if (s.left() < 2) {
                    if (!last) {
                        keep();
                        return true;
                    }
                } else if (s[1] == 0x1B) {
                    // (the escape is read next)
                } else {
                    used = 2;
                    if (between(s[1], 0x21, 0x7E))
                        cp = t.jis0208[(b - 0x21u) * 94 + s[1] - 0x21u];
                }
            }
        } else if (state.mode == kKatakana) {
            if (between(b, 0x21, 0x5F))
                cp = 0xFF61u - 0x21 + b;
        } else if (b < 0x80 && b != 0x0E && b != 0x0F) {
            cp = state.mode == kRoman && b == 0x5C ? 0xA5 : state.mode == kRoman && b == 0x7E ? 0x203E : b;
            if (b == 0) {
                out.push_back(0);
                s.skip(1);
                continue;
            }
        }
        s.skip(used);
        if (cp == 0 && fatal)
            return false;
        put(out, cp ? cp : 0xFFFD);
    }
    return true;
}

}  // namespace

int legacyEncoding(std::string_view name)
{
    if (name == "iso-8859-8-i")
        name = "iso-8859-8";
    for (int i = 0; i < kSingleCount; ++i)
        if (kSingles[i] == name)
            return i;
    constexpr std::pair<std::string_view, int> kOthers[] = {{"utf-16le", kUtf16le}, {"utf-16be", kUtf16be}, {"x-user-defined", kUser},
        {"gbk", kGb18030}, {"gb18030", kGb18030}, {"euc-kr", kEucKr}, {"shift_jis", kShiftJis}, {"euc-jp", kEucJp},
        {"iso-2022-jp", kIso2022Jp}, {"big5", kBig5}};
    for (const auto& [other, number] : kOthers)
        if (other == name)
            return number;
    return -1;
}

bool isSingleByte(int encoding) { return encoding >= 0 && encoding < kSingleCount; }

bool decodeSingleByte(int encoding, std::string_view in, char16_t* to)
{
    const std::uint16_t* const table = tables().units.data() + 128 * encoding;
    bool none = false;
    for (const char ch : in) {
        const auto b = std::uint8_t(ch);
        const std::uint16_t c = b < 0x80 ? b : table[b - 0x80];
        const bool good = c != 0 || b == 0;
        none |= !good;
        *to++ = good ? char16_t(c) : u'\xFFFD';
    }
    return !none;
}

bool decodeLegacy(int encoding, std::string_view in, bool fatal, bool last, LegacyState& state, std::u16string& out)
{
    if (isSingleByte(encoding)) {
        const std::size_t at = out.size();
        out.resize(at + in.size());
        return decodeSingleByte(encoding, in, out.data() + at) || !fatal;
    }
    switch (encoding) {
        case kUtf16le:
        case kUtf16be: return decodeUtf16(encoding == kUtf16be, in, fatal, last, state, out);
        case kUser:
            for (const char c : in)
                out.push_back(char16_t(std::uint8_t(c) < 0x80 ? std::uint8_t(c) : 0xF700 + std::uint8_t(c)));
            return true;
        case kGb18030: return decodeBytes(gb18030, in, fatal, last, state, out);
        case kEucKr: return decodeBytes(eucKr, in, fatal, last, state, out);
        case kShiftJis: return decodeBytes(shiftJis, in, fatal, last, state, out);
        case kEucJp: return decodeBytes(eucJp, in, fatal, last, state, out);
        case kIso2022Jp: return decodeIso2022Jp(in, fatal, last, state, out);
        default: return decodeBytes(big5, in, fatal, last, state, out);
    }
}

}  // namespace pechka
