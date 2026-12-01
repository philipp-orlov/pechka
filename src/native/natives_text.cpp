// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Text natives: strings to bytes and back in UTF-8 (with the WHATWG rules for bad input), latin1, UTF-16LE, base64 and
// hex. TextEncoder, TextDecoder, Buffer and atob/btoa stand on these.
#include <algorithm>
#include <array>
#include <cstring>
#include <string>
#include <type_traits>

#if defined(__aarch64__)
#include <arm_neon.h>
#endif

#include "base/encoding.hpp"
#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// A string as UTF-8, with each lone surrogate made U+FFFD (the engine gives them as three bytes of their own).
std::string utf8Of(const Value& v)
{
    std::string s = v.toString();
    for (std::size_t i = 0; i + 2 < s.size(); ++i) {
        const auto a = static_cast<unsigned char>(s[i]), b = static_cast<unsigned char>(s[i + 1]);
        if (a == 0xED && b >= 0xA0) {
            s[i] = char(0xEF);
            s[i + 1] = char(0xBF);
            s[i + 2] = char(0xBD);
            i += 2;
        }
    }
    return s;
}

/// The bytes of a view, from `start` to `end` (clamped).
std::string_view viewOf(const CallInfo& ci, std::size_t index)
{
    const Value::Bytes b = ci.arg(index).bytes();
    std::size_t start = ci.arg(index + 1).isUndefined() ? 0 : std::size_t(ci.arg(index + 1).toDouble());
    std::size_t end = ci.arg(index + 2).isUndefined() ? b.size : std::size_t(ci.arg(index + 2).toDouble());
    if (end > b.size)
        end = b.size;
    if (start > end)
        start = end;
    return std::string_view(reinterpret_cast<const char*>(b.data) + start, end - start);
}

void appendUtf8(std::string& out, std::uint32_t cp)
{
    if (cp < 0x80) {
        out.push_back(char(cp));
    } else if (cp < 0x800) {
        out.push_back(char(0xC0 | (cp >> 6)));
        out.push_back(char(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        out.push_back(char(0xE0 | (cp >> 12)));
        out.push_back(char(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(char(0x80 | (cp & 0x3F)));
    } else {
        out.push_back(char(0xF0 | (cp >> 18)));
        out.push_back(char(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(char(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(char(0x80 | (cp & 0x3F)));
    }
}

/// WHATWG UTF-8 decode: `in` made valid, each maximal bad subpart one U+FFFD. False (with `fatal`) at the first error.
/// `pending` gets the bytes of an incomplete sequence at the end when `stream` is set, instead of a U+FFFD.
bool sanitizeUtf8(std::string_view in, std::string& out, bool fatal, bool stream, std::string* pending)
{
    out.reserve(out.size() + in.size());
    std::size_t i = 0;
    const std::size_t n = in.size();
    while (i < n) {
        const auto c = static_cast<unsigned char>(in[i]);
        if (c < 0x80) {
            std::size_t end = i + 1;
            while (end < n && static_cast<unsigned char>(in[end]) < 0x80)
                ++end;
            out.append(in.data() + i, end - i);
            i = end;
            continue;
        }
        std::size_t need = 0;
        unsigned lower = 0x80, upper = 0xBF;
        std::uint32_t cp = 0;
        if (c >= 0xC2 && c <= 0xDF) {
            need = 1;
            cp = c & 0x1F;
        } else if (c >= 0xE0 && c <= 0xEF) {
            need = 2;
            cp = c & 0x0F;
            if (c == 0xE0)
                lower = 0xA0;
            if (c == 0xED)
                upper = 0x9F;
        } else if (c >= 0xF0 && c <= 0xF4) {
            need = 3;
            cp = c & 0x07;
            if (c == 0xF0)
                lower = 0x90;
            if (c == 0xF4)
                upper = 0x8F;
        } else {
            if (fatal)
                return false;
            out += "\xEF\xBF\xBD";
            ++i;
            continue;
        }
        std::size_t k = 1;
        bool bad = false;
        for (; k <= need; ++k) {
            if (i + k >= n)
                break;
            const auto b = static_cast<unsigned char>(in[i + k]);
            if (b < lower || b > upper) {
                bad = true;
                break;
            }
            lower = 0x80;
            upper = 0xBF;
            cp = (cp << 6) | (b & 0x3F);
        }
        if (!bad && k <= need) {
            // The input ends inside a sequence.
            if (stream && pending) {
                pending->assign(in.data() + i, n - i);
                return true;
            }
            if (fatal)
                return false;
            out += "\xEF\xBF\xBD";
            i = n;
            continue;
        }
        if (bad) {
            if (fatal)
                return false;
            out += "\xEF\xBF\xBD";
            i += k;  // the bytes that were good so far go with the lead byte
            continue;
        }
        appendUtf8(out, cp);
        i += need + 1;
    }
    return true;
}

/// The code points of valid UTF-8.
template <class F>
void eachCodePoint(std::string_view s, F&& f)
{
    for (std::size_t i = 0; i < s.size();) {
        const auto c = static_cast<unsigned char>(s[i]);
        std::uint32_t cp;
        std::size_t len;
        if (c < 0x80) {
            cp = c;
            len = 1;
        } else if (c < 0xE0) {
            cp = c & 0x1F;
            len = 2;
        } else if (c < 0xF0) {
            cp = c & 0x0F;
            len = 3;
        } else {
            cp = c & 0x07;
            len = 4;
        }
        for (std::size_t k = 1; k < len && i + k < s.size(); ++k)
            cp = (cp << 6) | (static_cast<unsigned char>(s[i + k]) & 0x3F);
        f(cp, len);
        i += len;
    }
}

/// A Uint8Array of `size` zero bytes; of the prototype `proto` when that is an object (node:buffer gives Buffer's).
Value newBytes(script::Context& ctx, std::size_t size, const Value& proto = Value())
{
    return proto.isObject() ? ctx.newUint8Array(size, proto) : ctx.newUint8Array(size);
}

Value bytesValue(script::Context& ctx, const void* data, std::size_t size, const Value& proto = Value())
{
    Value u8 = newBytes(ctx, size, proto);
    if (size)
        std::memcpy(u8.bytes().data, data, size);
    return u8;
}

/// Each code point of UTF-16 `in`, a lone surrogate as U+FFFD (the WHATWG encoder's rule).
template <class F>
void eachUnitCodePoint(std::u16string_view in, F&& f)
{
    const std::size_t n = in.size();
    for (std::size_t i = 0; i < n; ++i) {
        std::uint32_t c = in[i];
        if (c < 0x80) [[likely]] {
            f(c);
            continue;
        }
        if (c >= 0xD800 && c < 0xE000) {
            if (c < 0xDC00 && i + 1 < n && in[i + 1] >= 0xDC00 && in[i + 1] < 0xE000) {
                c = 0x10000 + ((c - 0xD800) << 10) + (in[i + 1] - 0xDC00);
                ++i;
            } else {
                c = 0xFFFD;
            }
        }
        f(c);
    }
}

bool isAscii(std::string_view in)
{
    // Eight bytes at a time: any high bit is a byte of 0x80 or more.
    const char* p = in.data();
    std::size_t n = in.size();
    std::uint64_t any = 0;
    for (; n >= 32; p += 32, n -= 32) {
        std::uint64_t w[4];
        std::memcpy(w, p, 32);
        any |= w[0] | w[1] | w[2] | w[3];
        if (any & 0x8080808080808080ull)
            return false;
    }
    for (; n >= 8; p += 8, n -= 8) {
        std::uint64_t w;
        std::memcpy(&w, p, 8);
        any |= w;
    }
    for (; n; ++p, --n)
        any |= static_cast<unsigned char>(*p);
    return (any & 0x8080808080808080ull) == 0;
}

/// True when `in` is valid UTF-8 (the WHATWG decoder would change nothing), with its length in UTF-16 units.
bool validUtf8Units(std::string_view in, std::size_t& unitsOut)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t n = in.size();
    std::size_t i = 0, units = 0;
    while (i < n) {
        if (i + 8 <= n) {
            std::uint64_t w;
            std::memcpy(&w, p + i, 8);
            if (!(w & 0x8080808080808080ull)) {
                i += 8;
                units += 8;
                continue;
            }
        }
        const unsigned c = p[i];
        if (c < 0x80) {
            ++i;
            ++units;
        } else if (c >= 0xC2 && c <= 0xDF) {
            if (i + 1 >= n || (p[i + 1] & 0xC0) != 0x80)
                return false;
            i += 2;
            ++units;
        } else if (c >= 0xE0 && c <= 0xEF) {
            if (i + 2 >= n)
                return false;
            const unsigned b1 = p[i + 1];
            if (b1 < (c == 0xE0 ? 0xA0u : 0x80u) || b1 > (c == 0xED ? 0x9Fu : 0xBFu) || (p[i + 2] & 0xC0) != 0x80)
                return false;
            i += 3;
            ++units;
        } else if (c >= 0xF0 && c <= 0xF4) {
            if (i + 3 >= n)
                return false;
            const unsigned b1 = p[i + 1];
            if (b1 < (c == 0xF0 ? 0x90u : 0x80u) || b1 > (c == 0xF4 ? 0x8Fu : 0xBFu) || (p[i + 2] & 0xC0) != 0x80 || (p[i + 3] & 0xC0) != 0x80)
                return false;
            i += 4;
            units += 2;
        } else {
            return false;
        }
    }
    unitsOut = units;
    return true;
}

/// Valid UTF-8 of `units` UTF-16 units, decoded straight into `o`.
void writeValidUtf8(std::string_view in, char16_t* o)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t n = in.size();
    for (std::size_t i = 0; i < n;) {
        if (i + 8 <= n) {
            std::uint64_t w;
            std::memcpy(&w, p + i, 8);
            if (!(w & 0x8080808080808080ull)) {
                for (int k = 0; k < 8; ++k)
                    o[k] = char16_t(p[i + k]);
                o += 8;
                i += 8;
                continue;
            }
        }
        const unsigned c = p[i];
        if (c < 0x80) {
            *o++ = char16_t(c);
            i += 1;
        } else if (c < 0xE0) {
            *o++ = char16_t(((c & 0x1F) << 6) | (p[i + 1] & 0x3F));
            i += 2;
        } else if (c < 0xF0) {
            *o++ = char16_t(((c & 0x0F) << 12) | ((p[i + 1] & 0x3F) << 6) | (p[i + 2] & 0x3F));
            i += 3;
        } else {
            const std::uint32_t cp = ((c & 0x07) << 18) | ((p[i + 1] & 0x3F) << 12) | ((p[i + 2] & 0x3F) << 6) | (p[i + 3] & 0x3F);
            *o++ = char16_t(0xD800 + ((cp - 0x10000) >> 10));
            *o++ = char16_t(0xDC00 + ((cp - 0x10000) & 0x3FF));
            i += 4;
        }
    }
}

bool isAsciiUnits(std::u16string_view in)
{
    // In blocks, each a loop the compiler makes vector code of; the first block with another character ends it.
    const char16_t* p = in.data();
    std::size_t n = in.size();
    for (; n >= 64; p += 64, n -= 64) {
        unsigned any = 0;
        for (int k = 0; k < 64; ++k)
            any |= p[k];
        if (any >= 0x80)
            return false;
    }
    unsigned any = 0;
    for (; n; ++p, --n)
        any |= *p;
    return any < 0x80;
}

/// The ASCII characters at the front of `in` as bytes into `out`: the count, which stops at the first other character.
template <class C>
std::size_t narrowAsciiPrefix(const C* in, std::size_t n, std::uint8_t* out)
{
    std::size_t i = 0;
#if defined(__aarch64__)
    if constexpr (sizeof(C) == 2) {
        for (; i + 16 <= n; i += 16) {
            const uint16x8_t a = vld1q_u16(reinterpret_cast<const std::uint16_t*>(in + i));
            const uint16x8_t b = vld1q_u16(reinterpret_cast<const std::uint16_t*>(in + i + 8));
            if (vmaxvq_u16(vorrq_u16(a, b)) >= 0x80)
                break;
            vst1q_u8(out + i, vcombine_u8(vmovn_u16(a), vmovn_u16(b)));
        }
    } else {
        for (; i + 16 <= n; i += 16) {
            const uint8x16_t a = vld1q_u8(reinterpret_cast<const std::uint8_t*>(in + i));
            if (vmaxvq_u8(a) >= 0x80)
                break;
            vst1q_u8(out + i, a);
        }
    }
#endif
    for (; i < n && std::make_unsigned_t<C>(in[i]) < 0x80; ++i)
        out[i] = std::uint8_t(in[i]);
    return i;
}

/// The size of UTF-16 `in` as UTF-8, a lone surrogate as the three bytes of U+FFFD.
std::size_t utf8Length(std::u16string_view in)
{
    // One byte for each unit, one more from 0x80, one more from 0x800: loops the compiler makes vector code of. A
    // surrogate is three bytes so; a pair is four, which the second pass takes off.
    const char16_t* p = in.data();
    const std::size_t n = in.size();
    std::size_t size = n, i = 0;
    bool surrogates = false;
#if defined(__aarch64__)
    while (n - i >= 8) {
        // Each lane counts up to two for a unit: 16384 blocks stay inside 16 bits.
        const std::size_t end = i + std::min<std::size_t>((n - i) / 8, 16384) * 8;
        uint16x8_t more = vdupq_n_u16(0), any = vdupq_n_u16(0);
        for (; i < end; i += 8) {
            const uint16x8_t c = vld1q_u16(reinterpret_cast<const std::uint16_t*>(p + i));
            more = vsubq_u16(more, vcgeq_u16(c, vdupq_n_u16(0x80)));
            more = vsubq_u16(more, vcgeq_u16(c, vdupq_n_u16(0x800)));
            any = vorrq_u16(any, vceqq_u16(vandq_u16(c, vdupq_n_u16(0xF800)), vdupq_n_u16(0xD800)));
        }
        size += vaddlvq_u16(more);
        surrogates = surrogates || vmaxvq_u16(any) != 0;
    }
#endif
    for (; i < n; ++i) {
        const std::uint32_t c = p[i];
        size += (c >= 0x80) + (c >= 0x800);
        surrogates = surrogates || (c & 0xF800) == 0xD800;
    }
    if (surrogates)
        for (i = 0; i + 1 < n; ++i)
            if (p[i] >= 0xD800 && p[i] < 0xDC00 && p[i + 1] >= 0xDC00 && p[i + 1] < 0xE000) {
                size -= 2;
                ++i;
            }
    return size;
}

/// True when `in` has one of & < > " '
template <class C>
bool hasHtmlSpecial(std::basic_string_view<C> in)
{
    std::size_t i = 0;
    const std::size_t n = in.size();
#if defined(__aarch64__)
    if constexpr (sizeof(C) == 2) {
        for (; i + 8 <= n; i += 8) {
            const uint16x8_t c = vld1q_u16(reinterpret_cast<const std::uint16_t*>(in.data() + i));
            // & and ' are 0x26 and 0x27; < and > are 0x3C and 0x3E.
            const uint16x8_t hit = vorrq_u16(vorrq_u16(vceqq_u16(vorrq_u16(c, vdupq_n_u16(1)), vdupq_n_u16(0x27)), vceqq_u16(c, vdupq_n_u16('"'))),
                                             vceqq_u16(vorrq_u16(c, vdupq_n_u16(2)), vdupq_n_u16(0x3E)));
            if (vmaxvq_u16(hit))
                return true;
        }
    }
#endif
    for (; i < n; ++i) {
        const auto c = std::make_unsigned_t<C>(in[i]);
        if (c == '&' || c == '<' || c == '>' || c == '"' || c == '\'')
            return true;
    }
    return false;
}

/// `in` with the five characters HTML gives a meaning to written as entities, into `out` (null: only the size).
template <class C, class O>
std::size_t escapeHtmlInto(std::basic_string_view<C> in, O* out)
{
    std::size_t size = 0;
    for (const C ch : in) {
        const char* entity = nullptr;
        switch (std::make_unsigned_t<C>(ch)) {
            case '&': entity = "&amp;"; break;
            case '<': entity = "&lt;"; break;
            case '>': entity = "&gt;"; break;
            case '"': entity = "&quot;"; break;
            case '\'': entity = "&#x27;"; break;
            default: break;
        }
        if (!entity) [[likely]] {
            if (out)
                out[size] = O(std::make_unsigned_t<C>(ch));
            ++size;
            continue;
        }
        for (; *entity; ++entity, ++size)
            if (out)
                out[size] = O(*entity);
    }
    return size;
}

/// Valid UTF-8 (as sanitizeUtf8 makes it) as a string, decoded straight into it: one pass to count the UTF-16 units,
/// one to write them.
Value validUtf8String(script::Context& ctx, std::string_view in)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t n = in.size();
    std::size_t units = 0;
    for (std::size_t i = 0; i < n; ++i)
        units += (p[i] & 0xC0) != 0x80 ? (p[i] >= 0xF0 ? 2 : 1) : 0;
    return ctx.strFill(units, [&](char16_t* o) { writeValidUtf8(in, o); });
}

Value asciiString(script::Context& ctx, std::string_view in)
{
    return ctx.strFill(in.size(), [&](char16_t* units) {
        for (std::size_t i = 0; i < in.size(); ++i)
            units[i] = char16_t(static_cast<unsigned char>(in[i]));
    });
}

#if defined(__aarch64__)
/// The value of each hex digit in `c`, and in `bad` a set bit for each byte that is not one.
inline uint8x16_t hexNibbles(uint8x16_t c, uint8x16_t& bad)
{
    const uint8x16_t digit = vsubq_u8(c, vdupq_n_u8('0'));
    const uint8x16_t letter = vsubq_u8(vorrq_u8(c, vdupq_n_u8(0x20)), vdupq_n_u8('a'));
    const uint8x16_t isDigit = vcleq_u8(digit, vdupq_n_u8(9));
    const uint8x16_t isLetter = vcleq_u8(letter, vdupq_n_u8(5));
    bad = vorrq_u8(bad, vmvnq_u8(vorrq_u8(isDigit, isLetter)));
    return vbslq_u8(isDigit, digit, vaddq_u8(letter, vdupq_n_u8(10)));
}
#endif

#if defined(__aarch64__)
/// 32 hex digits at `p` as their 16 high and 16 low nibbles; false when a character is not a hex digit.
inline bool hexBlock(const char16_t* p, uint8x16_t& hi, uint8x16_t& lo)
{
    const uint16x8x2_t a = vld2q_u16(reinterpret_cast<const std::uint16_t*>(p));
    const uint16x8x2_t b = vld2q_u16(reinterpret_cast<const std::uint16_t*>(p) + 16);
    const uint16x8_t wide = vorrq_u16(vorrq_u16(a.val[0], a.val[1]), vorrq_u16(b.val[0], b.val[1]));
    uint8x16_t bad = vdupq_n_u8(0);
    hi = hexNibbles(vcombine_u8(vmovn_u16(a.val[0]), vmovn_u16(b.val[0])), bad);
    lo = hexNibbles(vcombine_u8(vmovn_u16(a.val[1]), vmovn_u16(b.val[1])), bad);
    return vmaxvq_u16(wide) <= 0x7F && vmaxvq_u8(bad) == 0;
}
inline bool hexBlock(const char* p, uint8x16_t& hi, uint8x16_t& lo)
{
    const uint8x16x2_t a = vld2q_u8(reinterpret_cast<const std::uint8_t*>(p));
    uint8x16_t bad = vdupq_n_u8(0);
    hi = hexNibbles(a.val[0], bad);
    lo = hexNibbles(a.val[1], bad);
    return vmaxvq_u8(bad) == 0;
}
#endif

/// The value of a hex digit, -1 for any other character.
inline int hexDigit(unsigned c) noexcept
{
    static const auto table = [] {
        std::array<signed char, 256> t{};
        t.fill(-1);
        for (int c = '0'; c <= '9'; ++c) t[c] = static_cast<signed char>(c - '0');
        for (int c = 'a'; c <= 'f'; ++c) t[c] = static_cast<signed char>(c - 'a' + 10);
        for (int c = 'A'; c <= 'F'; ++c) t[c] = static_cast<signed char>(c - 'A' + 10);
        return t;
    }();
    return c < 256 ? table[c] : -1;
}

/// Hex digits `in` (UTF-16 units, or a byte each) as bytes into `out`, in pairs up to the first that is not one; the
/// count of bytes.
template <class C>
std::size_t decodeHexText(std::basic_string_view<C> in, unsigned char* out)
{
    const std::size_t pairs = in.size() / 2;
    std::size_t i = 0;
#if defined(__aarch64__)
    // 32 characters to 16 bytes; a block with anything else goes to the loop below, which stops at it.
    for (; i + 16 <= pairs; i += 16) {
        uint8x16_t hi, lo;
        if (!hexBlock(in.data() + 2 * i, hi, lo))
            break;
        vst1q_u8(out + i, vorrq_u8(vshlq_n_u8(hi, 4), lo));
    }
#endif
    for (; i < pairs; ++i) {
        const int hi = hexDigit(std::make_unsigned_t<C>(in[2 * i])), lo = hexDigit(std::make_unsigned_t<C>(in[2 * i + 1]));
        if ((hi | lo) < 0)
            break;
        out[i] = static_cast<unsigned char>(hi * 16 + lo);
    }
    return i;
}

/// `in` as lower case hex digits into `out`, two characters (a byte each) for each byte.
void encodeHexBytes(std::string_view in, std::uint8_t* out)
{
    static constexpr char kDigits[] = "0123456789abcdef";
    std::size_t i = 0;
#if defined(__aarch64__)
    const uint8x16_t digits = vld1q_u8(reinterpret_cast<const std::uint8_t*>(kDigits));
    for (; i + 16 <= in.size(); i += 16) {
        const uint8x16_t b = vld1q_u8(reinterpret_cast<const std::uint8_t*>(in.data()) + i);
        uint8x16x2_t pair;
        pair.val[0] = vqtbl1q_u8(digits, vshrq_n_u8(b, 4));
        pair.val[1] = vqtbl1q_u8(digits, vandq_u8(b, vdupq_n_u8(15)));
        vst2q_u8(out + 2 * i, pair);
    }
#endif
    for (; i < in.size(); ++i) {
        const unsigned char b = static_cast<unsigned char>(in[i]);
        out[2 * i] = std::uint8_t(kDigits[b >> 4]);
        out[2 * i + 1] = std::uint8_t(kDigits[b & 15]);
    }
}

#if defined(__aarch64__)
/// Whole groups of 48 bytes as 64 base64 characters (a byte each); the count of bytes taken.
std::size_t encodeBase64Blocks(const unsigned char* p, std::size_t size, const char* alphabet, std::uint8_t* o)
{
    const uint8x16x4_t table = vld1q_u8_x4(reinterpret_cast<const std::uint8_t*>(alphabet));
    const uint8x16_t six = vdupq_n_u8(63);
    std::size_t i = 0;
    for (; i + 48 <= size; i += 48, o += 64) {
        const uint8x16x3_t in = vld3q_u8(p + i);
        uint8x16x4_t c;
        c.val[0] = vqtbl4q_u8(table, vshrq_n_u8(in.val[0], 2));
        c.val[1] = vqtbl4q_u8(table, vandq_u8(vorrq_u8(vshlq_n_u8(in.val[0], 4), vshrq_n_u8(in.val[1], 4)), six));
        c.val[2] = vqtbl4q_u8(table, vandq_u8(vorrq_u8(vshlq_n_u8(in.val[1], 2), vshrq_n_u8(in.val[2], 6)), six));
        c.val[3] = vqtbl4q_u8(table, vandq_u8(in.val[2], six));
        vst4q_u8(o, c);
    }
    return i;
}

/// 64 characters at `p` as four vectors of every fourth one; false when a unit is above 127.
inline bool base64Load(const char16_t* p, uint8x16_t c[4])
{
    const uint16x8x4_t a = vld4q_u16(reinterpret_cast<const std::uint16_t*>(p));
    const uint16x8x4_t b = vld4q_u16(reinterpret_cast<const std::uint16_t*>(p) + 32);
    uint16x8_t wide = vorrq_u16(vorrq_u16(a.val[0], a.val[1]), vorrq_u16(a.val[2], a.val[3]));
    wide = vorrq_u16(wide, vorrq_u16(vorrq_u16(b.val[0], b.val[1]), vorrq_u16(b.val[2], b.val[3])));
    for (int k = 0; k < 4; ++k)
        c[k] = vcombine_u8(vmovn_u16(a.val[k]), vmovn_u16(b.val[k]));
    return vmaxvq_u16(wide) <= 0x7F;
}
inline bool base64Load(const char* p, uint8x16_t c[4])
{
    const uint8x16x4_t a = vld4q_u8(reinterpret_cast<const std::uint8_t*>(p));
    for (int k = 0; k < 4; ++k)
        c[k] = a.val[k];
    return vmaxvq_u8(vorrq_u8(vorrq_u8(c[0], c[1]), vorrq_u8(c[2], c[3]))) <= 0x7F;
}

/// Whole groups of 64 base64 digits (either alphabet) as 48 bytes each, up to the first group with any other
/// character; the count of characters taken. `table` gives a digit's value, and a negative one for the others.
template <class C>
std::size_t decodeBase64Blocks(const C* in, std::size_t n, const signed char* table, unsigned char* out)
{
    const uint8x16x4_t low = vld1q_u8_x4(reinterpret_cast<const std::uint8_t*>(table));
    const uint8x16x4_t high = vld1q_u8_x4(reinterpret_cast<const std::uint8_t*>(table) + 64);
    std::size_t i = 0;
    for (; i + 64 <= n; i += 64, out += 48) {
        uint8x16_t c[4];
        if (!base64Load(in + i, c))
            break;
        uint8x16_t v[4];
        uint8x16_t bad = vdupq_n_u8(0);
        for (int k = 0; k < 4; ++k) {
            // An index past a table's 64 entries gives zero, so one of the two lookups is the answer.
            v[k] = vorrq_u8(vqtbl4q_u8(low, c[k]), vqtbl4q_u8(high, veorq_u8(c[k], vdupq_n_u8(0x40))));
            bad = vorrq_u8(bad, v[k]);
        }
        if (vmaxvq_u8(bad) > 0x7F)
            break;
        uint8x16x3_t bytes;
        bytes.val[0] = vorrq_u8(vshlq_n_u8(v[0], 2), vshrq_n_u8(v[1], 4));
        bytes.val[1] = vorrq_u8(vshlq_n_u8(v[1], 4), vshrq_n_u8(v[2], 2));
        bytes.val[2] = vorrq_u8(vshlq_n_u8(v[2], 6), v[3]);
        vst3q_u8(out, bytes);
    }
    return i;
}
#endif

/// The value of each ASCII character as a base64 digit (both alphabets), -2 for '=', -1 for the characters skipped.
const std::array<signed char, 128>& base64Table() noexcept
{
    static const auto table = [] {
        std::array<signed char, 128> t{};
        t.fill(-1);
        for (int c = 'A'; c <= 'Z'; ++c) t[c] = static_cast<signed char>(c - 'A');
        for (int c = 'a'; c <= 'z'; ++c) t[c] = static_cast<signed char>(c - 'a' + 26);
        for (int c = '0'; c <= '9'; ++c) t[c] = static_cast<signed char>(c - '0' + 52);
        t['+'] = t['-'] = 62;
        t['/'] = t['_'] = 63;
        t['='] = -2;
        return t;
    }();
    return table;
}

/// base64 text `in` (UTF-16 units, or a byte each) as bytes into `out`, which has room for `in.size() / 4 * 3 + 3`:
/// both alphabets, padding optional, white space and other characters skipped (Node's rule). The count of bytes.
template <class C>
std::size_t decodeBase64Text(std::basic_string_view<C> in, unsigned char* out)
{
    const std::array<signed char, 128>& table = base64Table();
    auto sextet = [&table](C c) -> int {
        const auto u = std::make_unsigned_t<C>(c);
        return u < 128 ? table[u] : -1;
    };
    // One pass: 64 characters at a time while they are all digits, four at a time around anything else, then one.
    const std::size_t n = in.size();
    std::size_t o = 0, i = 0;
    std::uint32_t acc = 0;
    unsigned taken = 0;  // digits in `acc`
#if defined(__aarch64__)
    unsigned slow = 0;  // characters to take one group at a time before the blocks are tried again
#endif
    while (i < n) {
#if defined(__aarch64__)
        if (taken == 0 && i + 64 <= n && !slow) {
            const std::size_t took = decodeBase64Blocks(in.data() + i, n - i, table.data(), out + o);
            o += took / 4 * 3;
            i += took;
            slow = 64;  // what stopped the blocks is within the next 64 characters
            continue;
        }
        if (slow)
            --slow;
#endif
        if (taken == 0 && i + 4 <= n) {
            const int a = sextet(in[i]), b = sextet(in[i + 1]), c = sextet(in[i + 2]), d = sextet(in[i + 3]);
            if ((a | b | c | d) >= 0) {
                const std::uint32_t v = (std::uint32_t(a) << 18) | (std::uint32_t(b) << 12) | (std::uint32_t(c) << 6) | std::uint32_t(d);
                out[o] = static_cast<unsigned char>(v >> 16);
                out[o + 1] = static_cast<unsigned char>(v >> 8);
                out[o + 2] = static_cast<unsigned char>(v);
                o += 3;
                i += 4;
                continue;
            }
        }
        const int v = sextet(in[i++]);
        if (v == -2)
            break;  // '=': the end
        if (v < 0)
            continue;
        acc = (acc << 6) | std::uint32_t(v);
        if (++taken == 4) {
            out[o++] = static_cast<unsigned char>(acc >> 16);
            out[o++] = static_cast<unsigned char>(acc >> 8);
            out[o++] = static_cast<unsigned char>(acc);
            acc = 0;
            taken = 0;
        }
    }
    if (taken == 3) {
        out[o++] = static_cast<unsigned char>(acc >> 10);
        out[o++] = static_cast<unsigned char>(acc >> 2);
    } else if (taken == 2) {
        out[o++] = static_cast<unsigned char>(acc >> 4);
    }
    return o;
}

/// `in` as base64 into `out`, which has room for it (base64url: no padding).
void encodeBase64Into(std::string_view in, bool url, std::uint8_t* out)
{
    const char* alphabet = url ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
                               : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t whole = in.size() / 3 * 3;
    std::uint8_t* o = out;
    std::size_t i = 0;
#if defined(__aarch64__)
    i = encodeBase64Blocks(p, whole, alphabet, o);
    o += i / 3 * 4;
#endif
    for (; i < whole; i += 3) {
        const std::uint32_t v = (std::uint32_t(p[i]) << 16) | (std::uint32_t(p[i + 1]) << 8) | p[i + 2];
        o[0] = std::uint8_t(alphabet[v >> 18]);
        o[1] = std::uint8_t(alphabet[(v >> 12) & 63]);
        o[2] = std::uint8_t(alphabet[(v >> 6) & 63]);
        o[3] = std::uint8_t(alphabet[v & 63]);
        o += 4;
    }
    const std::size_t rest = in.size() - whole;
    if (rest) {
        const std::uint32_t v = (std::uint32_t(p[whole]) << 16) | (rest == 2 ? std::uint32_t(p[whole + 1]) << 8 : 0);
        *o++ = std::uint8_t(alphabet[v >> 18]);
        *o++ = std::uint8_t(alphabet[(v >> 12) & 63]);
        if (rest == 2)
            *o++ = std::uint8_t(alphabet[(v >> 6) & 63]);
        if (!url) {
            if (rest == 1)
                *o++ = '=';
            *o++ = '=';
        }
    }
}

/// A string argument as bytes when it is kept so (`Value::latin1`), else as its UTF-16 units; a value that is no
/// string as the units of its text, in `owned`.
struct TextArg
{
    std::string_view bytes;       ///< `data()` null: use `units`
    std::u16string_view units;
    std::u16string owned;

    explicit TextArg(const Value& arg)
    {
        if (!arg.isString()) {
            const std::string utf8 = arg.toString();
            owned.assign(utf8.begin(), utf8.end());
            units = owned;
            return;
        }
        bytes = arg.latin1();
        if (!bytes.data())
            units = arg.units();
    }
    std::size_t size() const noexcept { return bytes.data() ? bytes.size() : units.size(); }
};

}  // namespace

script::Value utf8String(script::Context& ctx, std::string_view bytes)
{
    if (isAscii(bytes))
        return asciiString(ctx, bytes);
    std::size_t units = 0;
    if (validUtf8Units(bytes, units))
        return ctx.strFill(units, [&](char16_t* o) { writeValidUtf8(bytes, o); });
    std::string out;
    sanitizeUtf8(bytes, out, false, false, nullptr);
    return validUtf8String(ctx, out);
}

void installTextNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value text = ctx.object();
    native.set("text", text);

    // The encoders and decoders that make bytes take, last, the prototype for the result (see `newBytes`).
    def(ctx, text, "encodeUtf8", [&ctx](CallInfo& ci) -> Value {
        const Value arg = ci.arg(0);
        const Value proto = ci.arg(1);
        if (!arg.isString()) {
            const std::string s = utf8Of(arg);
            return bytesValue(ctx, s.data(), s.size(), proto);
        }
        // From the string's own UTF-16 units straight into the result: one pass to size it, one to write it.
        const std::u16string_view in = arg.units();
        // ASCII (the common case) narrows unit for unit.
        if (isAsciiUnits(in)) {
            Value u8 = newBytes(ctx, in.size(), proto);
            if (!in.empty())
                narrowAsciiPrefix(in.data(), in.size(), u8.bytes().data);
            return u8;
        }
        std::size_t size = 0;
        eachUnitCodePoint(in, [&](std::uint32_t cp) { size += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4; });
        Value u8 = newBytes(ctx, size, proto);
        if (size) {
            auto* o = u8.bytes().data;
            eachUnitCodePoint(in, [&](std::uint32_t cp) {
                if (cp < 0x80) {
                    *o++ = std::uint8_t(cp);
                } else if (cp < 0x800) {
                    *o++ = std::uint8_t(0xC0 | (cp >> 6));
                    *o++ = std::uint8_t(0x80 | (cp & 0x3F));
                } else if (cp < 0x10000) {
                    *o++ = std::uint8_t(0xE0 | (cp >> 12));
                    *o++ = std::uint8_t(0x80 | ((cp >> 6) & 0x3F));
                    *o++ = std::uint8_t(0x80 | (cp & 0x3F));
                } else {
                    *o++ = std::uint8_t(0xF0 | (cp >> 18));
                    *o++ = std::uint8_t(0x80 | ((cp >> 12) & 0x3F));
                    *o++ = std::uint8_t(0x80 | ((cp >> 6) & 0x3F));
                    *o++ = std::uint8_t(0x80 | (cp & 0x3F));
                }
            });
        }
        return u8;
    }, 2);
    // encodeUtf8Into(string, view, offset) -> [UTF-16 units read, bytes written]: whole characters only.
    // writeUtf8(string, view, at) -> bytes written: the caller leaves room for three bytes a unit.
    def(ctx, text, "writeUtf8", [](CallInfo& ci) -> Value {
        const std::u16string_view in = ci.arg(0).units();
        const Value::Bytes b = ci.arg(1).bytes();
        const std::size_t at = std::size_t(ci.arg(2).toDouble());
        if (at > b.size || b.size - at < in.size() * 3)
            ci.fail(script::ErrorCode::RangeError, "writeUtf8: no room");
        std::uint8_t* const start = b.data + at;
        const std::size_t ascii = narrowAsciiPrefix(in.data(), in.size(), start);
        std::uint8_t* o = start + ascii;
        eachUnitCodePoint(in.substr(ascii), [&](std::uint32_t cp) {
            if (cp < 0x80) {
                *o++ = std::uint8_t(cp);
            } else if (cp < 0x800) {
                *o++ = std::uint8_t(0xC0 | (cp >> 6));
                *o++ = std::uint8_t(0x80 | (cp & 0x3F));
            } else if (cp < 0x10000) {
                *o++ = std::uint8_t(0xE0 | (cp >> 12));
                *o++ = std::uint8_t(0x80 | ((cp >> 6) & 0x3F));
                *o++ = std::uint8_t(0x80 | (cp & 0x3F));
            } else {
                *o++ = std::uint8_t(0xF0 | (cp >> 18));
                *o++ = std::uint8_t(0x80 | ((cp >> 12) & 0x3F));
                *o++ = std::uint8_t(0x80 | ((cp >> 6) & 0x3F));
                *o++ = std::uint8_t(0x80 | (cp & 0x3F));
            }
        });
        return Value(double(o - start));
    }, 3);
    // encodeUtf8Into(string, view, offset, limit): the bytes written when the whole string went in, else [UTF-16 units
    // read, bytes written]. Whole characters only; `limit` (optional) caps the bytes.
    def(ctx, text, "encodeUtf8Into", [&ctx](CallInfo& ci) -> Value {
        const Value::Bytes b = ci.arg(1).bytes();
        std::size_t at = ci.arg(2).isUndefined() ? 0 : std::size_t(ci.arg(2).toDouble());
        if (at > b.size)
            at = b.size;
        std::size_t room = b.size - at;
        if (!ci.arg(3).isUndefined())
            room = std::min(room, std::size_t(ci.arg(3).toDouble()));
        const Value source = ci.arg(0);
        if (!source.isString()) {
            const std::string s = utf8Of(source);
            std::size_t read = 0, written = 0;
            bool full = false;
            eachCodePoint(s, [&](std::uint32_t cp, std::size_t len) {
                if (full || written + len > room) {
                    full = true;
                    return;
                }
                written += len;
                read += cp >= 0x10000 ? 2 : 1;
            });
            if (written)
                std::memcpy(b.data + at, s.data(), written);
            return ctx.array({Value(double(read)), Value(double(written))});
        }
        const std::u16string_view in = source.units();
        const std::size_t n = in.size();
        std::uint8_t* const o = b.data + at;
        std::size_t i = 0, written = 0;
        while (i < n) {
            // A run of ASCII, then one other character.
            const std::size_t run = narrowAsciiPrefix(in.data() + i, std::min(n - i, room - written), o + written);
            i += run;
            written += run;
            if (i == n || written == room || in[i] < 0x80)
                break;
            std::uint32_t c = in[i];
            std::size_t units = 1;
            if (c >= 0xD800 && c < 0xE000) {
                if (c < 0xDC00 && i + 1 < n && in[i + 1] >= 0xDC00 && in[i + 1] < 0xE000) {
                    c = 0x10000 + ((c - 0xD800) << 10) + (in[i + 1] - 0xDC00);
                    units = 2;
                } else {
                    c = 0xFFFD;
                }
            }
            const std::size_t len = c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
            if (written + len > room)
                break;
            std::uint8_t* p = o + written;
            if (len == 2) {
                p[0] = std::uint8_t(0xC0 | (c >> 6));
                p[1] = std::uint8_t(0x80 | (c & 0x3F));
            } else if (len == 3) {
                p[0] = std::uint8_t(0xE0 | (c >> 12));
                p[1] = std::uint8_t(0x80 | ((c >> 6) & 0x3F));
                p[2] = std::uint8_t(0x80 | (c & 0x3F));
            } else {
                p[0] = std::uint8_t(0xF0 | (c >> 18));
                p[1] = std::uint8_t(0x80 | ((c >> 12) & 0x3F));
                p[2] = std::uint8_t(0x80 | ((c >> 6) & 0x3F));
                p[3] = std::uint8_t(0x80 | (c & 0x3F));
            }
            written += len;
            i += units;
        }
        if (i == n)
            return Value(double(written));
        return ctx.array({Value(double(i)), Value(double(written))});
    }, 4);
    def(ctx, text, "byteLengthUtf8", [](CallInfo& ci) -> Value {
        const Value s = ci.arg(0);
        if (!s.isString())
            return Value(double(utf8Of(s).size()));
        if (const std::string_view bytes = s.latin1(); bytes.data()) {
            std::size_t size = bytes.size();
            for (const char c : bytes)
                size += static_cast<unsigned char>(c) >> 7;
            return Value(double(size));
        }
        return Value(double(utf8Length(s.units())));
    }, 1);
    // escapeHtml(string): the string itself when it has none of & < > " '
    def(ctx, text, "escapeHtml", [&ctx](CallInfo& ci) -> Value {
        const Value s = ci.arg(0);
        if (const std::string_view bytes = s.latin1(); bytes.data()) {
            if (!hasHtmlSpecial(bytes))
                return s;
            const std::size_t size = escapeHtmlInto<char, std::uint8_t>(bytes, nullptr);
            return ctx.strFill8(size, [&](std::uint8_t* out) { escapeHtmlInto(bytes, out); });
        }
        const std::u16string_view in = s.units();
        if (!hasHtmlSpecial(in))
            return s;
        const std::size_t size = escapeHtmlInto<char16_t, char16_t>(in, nullptr);
        return ctx.strFill(size, [&](char16_t* out) { escapeHtmlInto(in, out); });
    }, 1);
    // decodeUtf8(view, start, end, fatal, stream) -> string, or [string, pendingBytes] with stream; null when fatal
    // and the bytes are not UTF-8.
    def(ctx, text, "decodeUtf8", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        const bool fatal = ci.arg(3).toBool(), stream = ci.arg(4).toBool();
        if (!stream && isAscii(in))
            return asciiString(ctx, in);  // most text: no checked copy, widened straight into the string
        // Valid text (nearly all of it): counted in one pass and decoded in the next, with no checked copy between.
        std::size_t units = 0;
        if (validUtf8Units(in, units)) {
            Value text = ctx.strFill(units, [&](char16_t* o) { writeValidUtf8(in, o); });
            if (!stream)
                return text;
            return ctx.array({text, bytesValue(ctx, nullptr, 0)});
        }
        std::string out, pending;
        if (!sanitizeUtf8(in, out, fatal, stream, &pending))
            return Value::null();
        if (!stream)
            return validUtf8String(ctx, out);
        return ctx.array({validUtf8String(ctx, out), bytesValue(ctx, pending.data(), pending.size())});
    }, 5);
    def(ctx, text, "decodeLatin1", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        const unsigned mask = ci.arg(3).toBool() ? 0x7F : 0xFF;
        // Each byte is one character: copied into a string that keeps a long text as bytes.
        return ctx.strFill8(in.size(), [&](std::uint8_t* out) {
            if (mask == 0xFF) {
                std::memcpy(out, in.data(), in.size());
                return;
            }
            for (std::size_t i = 0; i < in.size(); ++i)
                out[i] = std::uint8_t(static_cast<unsigned char>(in[i]) & mask);
        });
    }, 4);
    def(ctx, text, "encodeLatin1", [&ctx](CallInfo& ci) -> Value {
        // The low byte of each UTF-16 unit, from the string's own characters.
        const TextArg in(ci.arg(0));
        if (in.bytes.data())
            return bytesValue(ctx, in.bytes.data(), in.bytes.size(), ci.arg(1));
        Value u8 = newBytes(ctx, in.units.size(), ci.arg(1));
        if (!in.units.empty()) {
            std::uint8_t* out = u8.bytes().data;
            for (std::size_t i = 0; i < in.units.size(); ++i)
                out[i] = std::uint8_t(in.units[i]);
        }
        return u8;
    }, 2);
    // UTF-16LE is the string's own units: copied as they are, lone surrogates too (Node's and Bun's rule).
    def(ctx, text, "decodeUtf16le", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        const bool replace = ci.arg(3).toBool();  // TextDecoder: a lone surrogate becomes U+FFFD
        const std::size_t n = in.size() / 2;
        return ctx.strFill(n, [&](char16_t* units) {
            std::memcpy(units, in.data(), n * 2);
            if (!replace)
                return;
            for (std::size_t i = 0; i < n; ++i) {
                const char16_t u = units[i];
                if (u < 0xD800 || u >= 0xE000)
                    continue;
                if (u < 0xDC00 && i + 1 < n && units[i + 1] >= 0xDC00 && units[i + 1] < 0xE000)
                    ++i;
                else
                    units[i] = 0xFFFD;
            }
        });
    }, 4);
    def(ctx, text, "encodeUtf16le", [&ctx](CallInfo& ci) -> Value {
        const Value arg = ci.arg(0);
        if (arg.isString()) {
            const std::u16string_view in = arg.units();
            return bytesValue(ctx, in.data(), in.size() * 2, ci.arg(1));
        }
        const std::string s = utf8Of(arg);
        std::string out;
        out.reserve(s.size() * 2);
        auto unit = [&](std::uint32_t u) {
            out.push_back(char(u & 0xFF));
            out.push_back(char(u >> 8));
        };
        eachCodePoint(s, [&](std::uint32_t cp, std::size_t) {
            if (cp >= 0x10000) {
                const std::uint32_t v = cp - 0x10000;
                unit(0xD800 + (v >> 10));
                unit(0xDC00 + (v & 0x3FF));
            } else {
                unit(cp);
            }
        });
        return bytesValue(ctx, out.data(), out.size(), ci.arg(1));
    }, 2);
    // encodeBase64(view, start, end, url)
    def(ctx, text, "encodeBase64", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        const bool url = ci.arg(3).toBool();
        // base64url has no padding: a last group of one byte is 2 characters, of two bytes 3.
        const std::size_t length = url ? in.size() / 3 * 4 + (in.size() % 3 ? in.size() % 3 + 1 : 0) : base::base64Size(in.size());
        // Encoded straight into the string, a byte for each character: three bytes to four characters.
        return ctx.strFill8(length, [&](std::uint8_t* out) { encodeBase64Into(in, url, out); });
    }, 4);
    // btoa(string): null when a character is above 255. atob(string): null when the text is not base64 (the HTML rule:
    // white space left out, padding optional).
    def(ctx, text, "btoa", [&ctx](CallInfo& ci) -> Value {
        const Value s = ci.arg(0);
        std::string narrow;
        std::string_view in = s.latin1();
        if (!in.data()) {
            const std::u16string_view units = s.units();
            narrow.resize(units.size());
            for (std::size_t i = 0; i < units.size(); ++i) {
                if (units[i] > 255)
                    return Value::null();
                narrow[i] = char(units[i]);
            }
            in = narrow;
        }
        return ctx.strFill8(base::base64Size(in.size()), [&](std::uint8_t* out) { encodeBase64Into(in, false, out); });
    }, 1);
    def(ctx, text, "atob", [&ctx](CallInfo& ci) -> Value {
        const TextArg in(ci.arg(0));
        std::string digits;
        digits.reserve(in.size());
        const std::size_t n = in.size();
        for (std::size_t i = 0; i < n; ++i) {
            const unsigned c = in.bytes.data() ? static_cast<unsigned char>(in.bytes[i]) : unsigned(in.units[i]);
            if (c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r')
                continue;
            if (c > 127)
                return Value::null();
            digits.push_back(char(c));
        }
        if (digits.size() % 4 == 0)
            for (int k = 0; k < 2 && !digits.empty() && digits.back() == '='; ++k)
                digits.pop_back();
        if (digits.size() % 4 == 1)
            return Value::null();
        for (const char c : digits)
            if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/'))
                return Value::null();
        std::string bytes(digits.size() / 4 * 3 + 3, '\0');
        const std::size_t size = decodeBase64Text(std::string_view(digits), reinterpret_cast<unsigned char*>(bytes.data()));
        return ctx.strFill8(size, [&](std::uint8_t* out) { std::memcpy(out, bytes.data(), size); });
    }, 1);
    // decodeBase64(string): both alphabets, padding optional, white space and other characters skipped (Node's rule).
    def(ctx, text, "decodeBase64", [&ctx](CallInfo& ci) -> Value {
        // One pass from the string's own characters into a result of the size of the clean case: digits only, then
        // padding. Text with other characters (rare) gives fewer bytes, and is copied to its own size.
        const TextArg in(ci.arg(0));
        std::size_t digits = in.size();
        while (digits && (in.bytes.data() ? in.bytes[digits - 1] == '=' : in.units[digits - 1] == u'='))
            --digits;
        const std::size_t room = digits / 4 * 3 + (digits % 4 == 3 ? 2 : digits % 4 == 2 ? 1 : 0);
        Value u8 = newBytes(ctx, room, ci.arg(1));
        if (!room)
            return u8;
        auto* out = reinterpret_cast<unsigned char*>(u8.bytes().data);
        const std::size_t o = in.bytes.data() ? decodeBase64Text(in.bytes, out) : decodeBase64Text(in.units, out);
        if (o == room)
            return u8;
        return bytesValue(ctx, out, o, ci.arg(1));
    }, 2);
    def(ctx, text, "encodeHex", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        return ctx.strFill8(in.size() * 2, [&](std::uint8_t* out) { encodeHexBytes(in, out); });
    }, 3);
    // decodeHex(string): pairs of hex digits up to the first that is not one (Node's rule).
    def(ctx, text, "decodeHex", [&ctx](CallInfo& ci) -> Value {
        const TextArg in(ci.arg(0));
        // One pass into room for the clean case. Text that stops early (rare) is copied to its own size.
        const std::size_t room = in.size() / 2;
        Value u8 = newBytes(ctx, room, ci.arg(1));
        if (!room)
            return u8;
        auto* out = reinterpret_cast<unsigned char*>(u8.bytes().data);
        const std::size_t pairs = in.bytes.data() ? decodeHexText(in.bytes, out) : decodeHexText(in.units, out);
        if (pairs == room)
            return u8;
        return bytesValue(ctx, u8.bytes().data, pairs, ci.arg(1));
    }, 2);
}

}  // namespace pechka
