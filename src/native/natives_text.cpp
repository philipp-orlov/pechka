// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Text natives: strings to bytes and back in UTF-8 (with the WHATWG rules for bad input), latin1, UTF-16LE, base64 and
// hex. TextEncoder, TextDecoder, Buffer and atob/btoa stand on these.
#include <algorithm>
#include <array>
#include <cstring>
#include <string>

#if defined(__aarch64__)
#include <arm_neon.h>
#endif

#include "base/encoding.hpp"
#include "rt/runtime.hpp"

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

Value bytesValue(script::Context& ctx, const void* data, std::size_t size)
{
    Value u8 = ctx.newUint8Array(size);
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

/// Hex digits `in` as bytes into `out`, in pairs up to the first that is not one; the count of bytes.
std::size_t decodeHexUnits(std::u16string_view in, unsigned char* out)
{
    static const auto table = [] {
        std::array<signed char, 128> t{};
        t.fill(-1);
        for (int c = '0'; c <= '9'; ++c) t[c] = static_cast<signed char>(c - '0');
        for (int c = 'a'; c <= 'f'; ++c) t[c] = static_cast<signed char>(c - 'a' + 10);
        for (int c = 'A'; c <= 'F'; ++c) t[c] = static_cast<signed char>(c - 'A' + 10);
        return t;
    }();
    auto digit = [](char16_t c) -> int { return c < 128 ? table[c] : -1; };
    const std::size_t pairs = in.size() / 2;
    std::size_t i = 0;
#if defined(__aarch64__)
    // 32 characters to 16 bytes; a block with anything else goes to the loop below, which stops at it.
    for (; i + 16 <= pairs; i += 16) {
        const uint16x8x2_t a = vld2q_u16(reinterpret_cast<const std::uint16_t*>(in.data()) + 2 * i);
        const uint16x8x2_t b = vld2q_u16(reinterpret_cast<const std::uint16_t*>(in.data()) + 2 * i + 16);
        const uint16x8_t wide = vorrq_u16(vorrq_u16(a.val[0], a.val[1]), vorrq_u16(b.val[0], b.val[1]));
        uint8x16_t bad = vdupq_n_u8(0);
        const uint8x16_t hi = hexNibbles(vcombine_u8(vmovn_u16(a.val[0]), vmovn_u16(b.val[0])), bad);
        const uint8x16_t lo = hexNibbles(vcombine_u8(vmovn_u16(a.val[1]), vmovn_u16(b.val[1])), bad);
        if (vmaxvq_u16(wide) > 0x7F || vmaxvq_u8(bad) != 0)
            break;
        vst1q_u8(out + i, vorrq_u8(vshlq_n_u8(hi, 4), lo));
    }
#endif
    for (; i < pairs; ++i) {
        const int hi = digit(in[2 * i]), lo = digit(in[2 * i + 1]);
        if ((hi | lo) < 0)
            break;
        out[i] = static_cast<unsigned char>(hi * 16 + lo);
    }
    return i;
}

/// `in` as lower case hex digits into `units`, two for each byte.
void encodeHexUnits(std::string_view in, char16_t* units)
{
    static constexpr char kDigits[] = "0123456789abcdef";
    std::size_t i = 0;
#if defined(__aarch64__)
    const uint8x16_t digits = vld1q_u8(reinterpret_cast<const std::uint8_t*>(kDigits));
    for (; i + 16 <= in.size(); i += 16) {
        const uint8x16_t b = vld1q_u8(reinterpret_cast<const std::uint8_t*>(in.data()) + i);
        const uint8x16_t hi = vqtbl1q_u8(digits, vshrq_n_u8(b, 4));
        const uint8x16_t lo = vqtbl1q_u8(digits, vandq_u8(b, vdupq_n_u8(15)));
        // A unit is the digit and a zero byte: the high digit's unit, then the low digit's.
        uint16x8x2_t first, second;
        first.val[0] = vmovl_u8(vget_low_u8(hi));
        first.val[1] = vmovl_u8(vget_low_u8(lo));
        second.val[0] = vmovl_u8(vget_high_u8(hi));
        second.val[1] = vmovl_u8(vget_high_u8(lo));
        vst2q_u16(reinterpret_cast<std::uint16_t*>(units) + 2 * i, first);
        vst2q_u16(reinterpret_cast<std::uint16_t*>(units) + 2 * i + 16, second);
    }
#endif
    for (; i < in.size(); ++i) {
        const unsigned char b = static_cast<unsigned char>(in[i]);
        units[2 * i] = char16_t(kDigits[b >> 4]);
        units[2 * i + 1] = char16_t(kDigits[b & 15]);
    }
}

#if defined(__aarch64__)
/// Whole groups of 48 bytes as 64 base64 characters each; the count of bytes taken.
std::size_t encodeBase64Blocks(const unsigned char* p, std::size_t size, const char* alphabet, char16_t* o)
{
    const uint8x16x4_t table = vld1q_u8_x4(reinterpret_cast<const std::uint8_t*>(alphabet));
    const uint8x16_t six = vdupq_n_u8(63);
    std::size_t i = 0;
    for (; i + 48 <= size; i += 48, o += 64) {
        const uint8x16x3_t in = vld3q_u8(p + i);
        const uint8x16_t c0 = vqtbl4q_u8(table, vshrq_n_u8(in.val[0], 2));
        const uint8x16_t c1 = vqtbl4q_u8(table, vandq_u8(vorrq_u8(vshlq_n_u8(in.val[0], 4), vshrq_n_u8(in.val[1], 4)), six));
        const uint8x16_t c2 = vqtbl4q_u8(table, vandq_u8(vorrq_u8(vshlq_n_u8(in.val[1], 2), vshrq_n_u8(in.val[2], 6)), six));
        const uint8x16_t c3 = vqtbl4q_u8(table, vandq_u8(in.val[2], six));
        uint16x8x4_t first, second;
        first.val[0] = vmovl_u8(vget_low_u8(c0));
        first.val[1] = vmovl_u8(vget_low_u8(c1));
        first.val[2] = vmovl_u8(vget_low_u8(c2));
        first.val[3] = vmovl_u8(vget_low_u8(c3));
        second.val[0] = vmovl_u8(vget_high_u8(c0));
        second.val[1] = vmovl_u8(vget_high_u8(c1));
        second.val[2] = vmovl_u8(vget_high_u8(c2));
        second.val[3] = vmovl_u8(vget_high_u8(c3));
        vst4q_u16(reinterpret_cast<std::uint16_t*>(o), first);
        vst4q_u16(reinterpret_cast<std::uint16_t*>(o) + 32, second);
    }
    return i;
}

/// Whole groups of 64 base64 digits (either alphabet) as 48 bytes each, up to the first group with any other
/// character; the count of characters taken. `table` gives a digit's value, and a negative one for the others.
std::size_t decodeBase64Blocks(const char16_t* in, std::size_t n, const signed char* table, unsigned char* out)
{
    const uint8x16x4_t low = vld1q_u8_x4(reinterpret_cast<const std::uint8_t*>(table));
    const uint8x16x4_t high = vld1q_u8_x4(reinterpret_cast<const std::uint8_t*>(table) + 64);
    std::size_t i = 0;
    for (; i + 64 <= n; i += 64, out += 48) {
        const uint16x8x4_t a = vld4q_u16(reinterpret_cast<const std::uint16_t*>(in) + i);
        const uint16x8x4_t b = vld4q_u16(reinterpret_cast<const std::uint16_t*>(in) + i + 32);
        uint16x8_t wide = vorrq_u16(vorrq_u16(a.val[0], a.val[1]), vorrq_u16(a.val[2], a.val[3]));
        wide = vorrq_u16(wide, vorrq_u16(vorrq_u16(b.val[0], b.val[1]), vorrq_u16(b.val[2], b.val[3])));
        if (vmaxvq_u16(wide) > 0x7F)
            break;
        uint8x16_t v[4];
        uint8x16_t bad = vdupq_n_u8(0);
        for (int k = 0; k < 4; ++k) {
            const uint8x16_t c = vcombine_u8(vmovn_u16(a.val[k]), vmovn_u16(b.val[k]));
            // An index past a table's 64 entries gives zero, so one of the two lookups is the answer.
            v[k] = vorrq_u8(vqtbl4q_u8(low, c), vqtbl4q_u8(high, veorq_u8(c, vdupq_n_u8(0x40))));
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

    def(ctx, text, "encodeUtf8", [&ctx](CallInfo& ci) -> Value {
        const Value arg = ci.arg(0);
        if (!arg.isString()) {
            const std::string s = utf8Of(arg);
            return bytesValue(ctx, s.data(), s.size());
        }
        // From the string's own UTF-16 units straight into the result: one pass to size it, one to write it.
        const std::u16string_view in = arg.units();
        // ASCII (the common case) narrows unit for unit.
        if (isAsciiUnits(in)) {
            Value u8 = ctx.newUint8Array(in.size());
            if (!in.empty()) {
                auto* o = u8.bytes().data;
                for (std::size_t i = 0; i < in.size(); ++i)
                    o[i] = std::uint8_t(in[i]);
            }
            return u8;
        }
        std::size_t size = 0;
        eachUnitCodePoint(in, [&](std::uint32_t cp) { size += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4; });
        Value u8 = ctx.newUint8Array(size);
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
    }, 1);
    // encodeUtf8Into(string, view, offset) -> [UTF-16 units read, bytes written]: whole characters only.
    // writeUtf8(string, view, at) -> bytes written: the caller leaves room for three bytes a unit (Buffer's pool).
    def(ctx, text, "writeUtf8", [](CallInfo& ci) -> Value {
        const std::u16string_view in = ci.arg(0).units();
        const Value::Bytes b = ci.arg(1).bytes();
        const std::size_t at = std::size_t(ci.arg(2).toDouble());
        if (at > b.size || b.size - at < in.size() * 3)
            ci.fail(script::ErrorCode::RangeError, "writeUtf8: no room");
        std::uint8_t* const start = b.data + at;
        std::uint8_t* o = start;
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
        return Value(double(o - start));
    }, 3);
    def(ctx, text, "encodeUtf8Into", [&ctx](CallInfo& ci) -> Value {
        const std::string s = utf8Of(ci.arg(0));
        const Value::Bytes b = ci.arg(1).bytes();
        std::size_t at = ci.arg(2).isUndefined() ? 0 : std::size_t(ci.arg(2).toDouble());
        if (at > b.size)
            at = b.size;
        std::size_t read = 0, written = 0;
        const std::size_t room = b.size - at;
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
    }, 3);
    def(ctx, text, "byteLengthUtf8", [](CallInfo& ci) -> Value { return Value(double(utf8Of(ci.arg(0)).size())); }, 1);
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
        // Each byte is one character: written straight into the string.
        return ctx.strFill(in.size(), [&](char16_t* units) {
            for (std::size_t i = 0; i < in.size(); ++i)
                units[i] = char16_t(static_cast<unsigned char>(in[i]) & mask);
        });
    }, 4);
    def(ctx, text, "encodeLatin1", [&ctx](CallInfo& ci) -> Value {
        const std::string s = ci.arg(0).toString();
        std::string out;
        out.reserve(s.size());
        eachCodePoint(s, [&](std::uint32_t cp, std::size_t) {
            if (cp >= 0x10000) {
                // A surrogate pair is two units: each keeps its low byte.
                const std::uint32_t v = cp - 0x10000;
                out.push_back(char((0xD800 + (v >> 10)) & 0xFF));
                out.push_back(char((0xDC00 + (v & 0x3FF)) & 0xFF));
            } else {
                out.push_back(char(cp & 0xFF));
            }
        });
        return bytesValue(ctx, out.data(), out.size());
    }, 1);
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
            return bytesValue(ctx, in.data(), in.size() * 2);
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
        return bytesValue(ctx, out.data(), out.size());
    }, 1);
    // encodeBase64(view, start, end, url)
    def(ctx, text, "encodeBase64", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        const bool url = ci.arg(3).toBool();
        // base64url has no padding: a last group of one byte is 2 characters, of two bytes 3.
        const std::size_t length = url ? in.size() / 3 * 4 + (in.size() % 3 ? in.size() % 3 + 1 : 0) : base::base64Size(in.size());
        // Encoded straight into the string's UTF-16 units: three bytes to four characters.
        return ctx.strFill(length, [&](char16_t* units) {
            const char* alphabet = url ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
                                       : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            const auto* p = reinterpret_cast<const unsigned char*>(in.data());
            const std::size_t whole = in.size() / 3 * 3;
            char16_t* o = units;
            std::size_t i = 0;
#if defined(__aarch64__)
            i = encodeBase64Blocks(p, whole, alphabet, o);
            o += i / 3 * 4;
#endif
            for (; i < whole; i += 3) {
                const std::uint32_t v = (std::uint32_t(p[i]) << 16) | (std::uint32_t(p[i + 1]) << 8) | p[i + 2];
                o[0] = char16_t(alphabet[v >> 18]);
                o[1] = char16_t(alphabet[(v >> 12) & 63]);
                o[2] = char16_t(alphabet[(v >> 6) & 63]);
                o[3] = char16_t(alphabet[v & 63]);
                o += 4;
            }
            const std::size_t rest = in.size() - whole;
            if (rest) {
                const std::uint32_t v = (std::uint32_t(p[whole]) << 16) | (rest == 2 ? std::uint32_t(p[whole + 1]) << 8 : 0);
                *o++ = char16_t(alphabet[v >> 18]);
                *o++ = char16_t(alphabet[(v >> 12) & 63]);
                if (rest == 2)
                    *o++ = char16_t(alphabet[(v >> 6) & 63]);
                if (!url) {
                    if (rest == 1)
                        *o++ = u'=';
                    *o++ = u'=';
                }
            }
        });
    }, 4);
    // decodeBase64(string): both alphabets, padding optional, white space and other characters skipped (Node's rule).
    def(ctx, text, "decodeBase64", [&ctx](CallInfo& ci) -> Value {
        // Read from the string's own characters; the bytes go straight into the result.
        const Value arg = ci.arg(0);
        std::u16string owned;
        std::u16string_view in = arg.units();
        if (!arg.isString()) {
            const std::string utf8 = arg.toString();
            owned.assign(utf8.begin(), utf8.end());
            in = owned;
        }
        // A table of the 128 ASCII characters: the digit's value, -2 for '=', -1 for the characters skipped.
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
        auto sextet = [](char16_t c) -> int { return c < 128 ? table[c] : -1; };
        // One pass, into room for the clean case (a skipped character only leaves room unused): four characters at a
        // time while they are all digits, one at a time around anything else.
        const std::size_t n = in.size();
        const std::size_t room = n / 4 * 3 + 3;
        Value buffer = ctx.newArrayBuffer(room);
        auto* out = reinterpret_cast<unsigned char*>(buffer.bytes().data);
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
        return ctx.newUint8Array(buffer, 0, o);
    }, 1);
    def(ctx, text, "encodeHex", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        return ctx.strFill(in.size() * 2, [&](char16_t* units) { encodeHexUnits(in, units); });
    }, 3);
    // decodeHex(string): pairs of hex digits up to the first that is not one (Node's rule).
    def(ctx, text, "decodeHex", [&ctx](CallInfo& ci) -> Value {
        const Value arg = ci.arg(0);
        std::u16string owned;
        std::u16string_view in = arg.units();
        if (!arg.isString()) {
            const std::string utf8 = arg.toString();
            owned.assign(utf8.begin(), utf8.end());
            in = owned;
        }
        // One pass into room for the clean case. Text that stops early (rare) is copied to its own size.
        const std::size_t room = in.size() / 2;
        Value u8 = ctx.newUint8Array(room);
        if (!room)
            return u8;
        const std::size_t pairs = decodeHexUnits(in, reinterpret_cast<unsigned char*>(u8.bytes().data));
        if (pairs == room)
            return u8;
        return bytesValue(ctx, u8.bytes().data, pairs);
    }, 1);
}

}  // namespace pechka
