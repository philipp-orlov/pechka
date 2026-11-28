// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Text natives: strings to bytes and back in UTF-8 (with the WHATWG rules for bad input), latin1, UTF-16LE, base64 and
// hex. TextEncoder, TextDecoder, Buffer and atob/btoa stand on these.
#include <algorithm>
#include <array>
#include <cstring>
#include <string>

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

/// Valid UTF-8 (as sanitizeUtf8 makes it) as a string, decoded straight into it: one pass to count the UTF-16 units,
/// one to write them.
Value validUtf8String(script::Context& ctx, std::string_view in)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t n = in.size();
    std::size_t units = 0;
    for (std::size_t i = 0; i < n; ++i)
        units += (p[i] & 0xC0) != 0x80 ? (p[i] >= 0xF0 ? 2 : 1) : 0;
    return ctx.strFill(units, [&](char16_t* o) {
        for (std::size_t i = 0; i < n;) {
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
    });
}

Value asciiString(script::Context& ctx, std::string_view in)
{
    return ctx.strFill(in.size(), [&](char16_t* units) {
        for (std::size_t i = 0; i < in.size(); ++i)
            units[i] = char16_t(static_cast<unsigned char>(in[i]));
    });
}

}  // namespace

script::Value utf8String(script::Context& ctx, std::string_view bytes)
{
    if (isAscii(bytes))
        return asciiString(ctx, bytes);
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
        bool ascii = true;
        for (const char16_t u : in)
            if (u >= 0x80) {
                ascii = false;
                break;
            }
        if (ascii) {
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
    def(ctx, text, "decodeUtf16le", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        std::string out;
        for (std::size_t i = 0; i + 1 < in.size(); i += 2) {
            std::uint32_t u = static_cast<unsigned char>(in[i]) | (std::uint32_t(static_cast<unsigned char>(in[i + 1])) << 8);
            if (u >= 0xD800 && u < 0xDC00 && i + 3 < in.size()) {
                const std::uint32_t lo = static_cast<unsigned char>(in[i + 2]) | (std::uint32_t(static_cast<unsigned char>(in[i + 3])) << 8);
                if (lo >= 0xDC00 && lo < 0xE000) {
                    u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00);
                    i += 2;
                } else {
                    u = 0xFFFD;
                }
            } else if (u >= 0xD800 && u < 0xE000) {
                u = 0xFFFD;
            }
            appendUtf8(out, u);
        }
        return ctx.str(out);
    }, 3);
    def(ctx, text, "encodeUtf16le", [&ctx](CallInfo& ci) -> Value {
        const std::string s = utf8Of(ci.arg(0));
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
            for (std::size_t i = 0; i < whole; i += 3) {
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
        while (i < n) {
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
        return ctx.strFill(in.size() * 2, [&](char16_t* units) {
            static constexpr char kDigits[] = "0123456789abcdef";
            for (std::size_t i = 0; i < in.size(); ++i) {
                const unsigned char b = static_cast<unsigned char>(in[i]);
                units[2 * i] = char16_t(kDigits[b >> 4]);
                units[2 * i + 1] = char16_t(kDigits[b & 15]);
            }
        });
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
        static const auto table = [] {
            std::array<signed char, 128> t{};
            t.fill(-1);
            for (int c = '0'; c <= '9'; ++c) t[c] = static_cast<signed char>(c - '0');
            for (int c = 'a'; c <= 'f'; ++c) t[c] = static_cast<signed char>(c - 'a' + 10);
            for (int c = 'A'; c <= 'F'; ++c) t[c] = static_cast<signed char>(c - 'A' + 10);
            return t;
        }();
        auto digit = [](char16_t c) -> int { return c < 128 ? table[c] : -1; };
        std::size_t pairs = 0;
        while (2 * pairs + 1 < in.size() && digit(in[2 * pairs]) >= 0 && digit(in[2 * pairs + 1]) >= 0)
            ++pairs;
        Value u8 = ctx.newUint8Array(pairs);
        if (pairs) {
            auto* out = reinterpret_cast<unsigned char*>(u8.bytes().data);
            for (std::size_t i = 0; i < pairs; ++i)
                out[i] = static_cast<unsigned char>(digit(in[2 * i]) * 16 + digit(in[2 * i + 1]));
        }
        return u8;
    }, 1);
}

}  // namespace pechka
