// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Text natives: strings to bytes and back in UTF-8 (with the WHATWG rules for bad input), latin1, UTF-16LE, base64 and
// hex. TextEncoder, TextDecoder, Buffer and atob/btoa stand on these.
#include <algorithm>
#include <array>
#include <cstdlib>
#include <cstring>
#include <string>
#include <type_traits>

#if defined(_WIN32)
#include <windows.h>
#else
#include <iconv.h>
#endif

#if defined(__aarch64__)
#include <arm_neon.h>
#elif defined(__x86_64__)
#include <immintrin.h>
#endif

#include "base/encoding.hpp"
#include "pechka/rt/runtime.hpp"
#include "legacy_text.hpp"
#include "quick_text.hpp"
#include "text_codec.hpp"
#include "text_width.hpp"
#include "url.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// The same with a quick way for compiled code (`script::Context::quick`).
template <script::Context::QuickFunction Q, class F>
void defQuick(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    const Value made = ctx.function(name, std::forward<F>(f), arity);
    ctx.quick<Q>(made);
    target.set(name, made);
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

/// Text in a code page of the system as UTF-8: `page` is its number on Windows, `name` its name for iconv. False when
/// the bytes are not valid in it, or the system does not have it.
bool decodeCodePage(int page, const std::string& name, std::string_view in, std::string& out)
{
    // The tables of TextDecoder, for the code pages where they give what the system gives for each byte.
    if (name.rfind("ISO-8859-", 0) == 0 || name == "CP866" || name == "CP1256" || name == "KOI8-R") {
        const int encoding = legacyEncoding(name == "CP866" ? "ibm866" : name == "CP1256" ? "windows-1256" : name == "KOI8-R" ? "koi8-r" : "iso-8859-" + name.substr(9));
        std::u16string units(in.size(), u'\0');
        if (!isSingleByte(encoding) || !decodeSingleByte(encoding, in, units.data()))
            return false;
        for (const char16_t c : units) {  // (No surrogates.)
            if (c < 0x80) {
                out += char(c);
            } else if (c < 0x800) {
                out += {char(0xC0 | c >> 6), char(0x80 | (c & 0x3F))};
            } else {
                out += {char(0xE0 | c >> 12), char(0x80 | (c >> 6 & 0x3F)), char(0x80 | (c & 0x3F))};
            }
        }
        return true;
    }
#if defined(_WIN32)
    (void)name;
    if (in.empty())
        return true;
    std::wstring wide(in.size(), L'\0');
    const int units = MultiByteToWideChar(UINT(page), MB_ERR_INVALID_CHARS, in.data(), int(in.size()), &wide[0], int(wide.size()));
    if (units <= 0)
        return false;
    out.resize(std::size_t(units) * 3);
    out.resize(std::size_t(WideCharToMultiByte(CP_UTF8, 0, wide.data(), units, &out[0], int(out.size()), nullptr, nullptr)));
    return true;
#else
    (void)page;
    const iconv_t cd = iconv_open("UTF-8", name.c_str());
    if (cd == iconv_t(-1))
        return false;
    out.resize(in.size() * 4 + 16);
    char* from = const_cast<char*>(in.data());
    char* to = &out[0];
    std::size_t fromLeft = in.size(), toLeft = out.size();
    // (The second call writes a character that the first keeps back: it could combine with the next one.)
    const bool ok = iconv(cd, &from, &fromLeft, &to, &toLeft) != std::size_t(-1) && iconv(cd, nullptr, nullptr, &to, &toLeft) != std::size_t(-1);
    iconv_close(cd);
    out.resize(out.size() - toLeft);
    return ok;
#endif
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

}  // namespace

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

namespace {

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

/// A Uint8Array of `size` bytes, not cleared: every caller writes all of them before it hands the array on. Of the
/// prototype `proto` when that is an object (node:buffer gives Buffer's).
Value newBytes(script::Context& ctx, std::size_t size, const Value& proto = Value())
{
    return ctx.newUint8ArrayUncleared(size, proto);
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
#if defined(__clang__)
        // No [[likely]] for clang: with it, clang's loop for the encoder is four times slower (arm64, 19 ms and 4.5 ms
        // for 12 million units). GCC's is 1.6 times faster with it.
        if (c < 0x80) {
#else
        if (c < 0x80) [[likely]] {
#endif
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

}  // namespace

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

namespace {

#if defined(__x86_64__)
/// What this machine has past SSE2 for code that shuffles bytes: 2 with AVX2 and POPCNT, 1 with SSSE3, else 0.
inline int shuffleLevel() noexcept
{
    static const int level = [] {
        __builtin_cpu_init();
        return __builtin_cpu_supports("avx2") && __builtin_cpu_supports("popcnt") ? 2 : __builtin_cpu_supports("ssse3") ? 1 : 0;
    }();
    return level;
}

/// Whether the text kernels may take 64 bytes in a step: AVX-512 with the byte and word instructions and the compress of
/// VBMI2 (Ice Lake and Zen 4 on). PECHKA_NO_AVX512 in the environment keeps them to AVX2.
inline bool wideText() noexcept
{
    static const bool wide = [] {
        __builtin_cpu_init();
        return shuffleLevel() == 2 && __builtin_cpu_supports("avx512f") && __builtin_cpu_supports("avx512bw") &&
               __builtin_cpu_supports("avx512vl") && __builtin_cpu_supports("avx512vbmi2") && !std::getenv("PECHKA_NO_AVX512");
    }();
    return wide;
}

#endif

#if defined(__x86_64__) || defined(__aarch64__)
/// The lookup of Keiser and Lemire ("Validating UTF-8 in less than one instruction per byte"). What two bytes in a row
/// can have wrong, a bit each; three tables give, by the first byte's two nibbles and the second byte's high one, the
/// errors each allows, and an error all three allow is one.
namespace utf8_lookup {
enum : std::uint8_t
{
    kTooShort = 1 << 0,   // a lead byte, then no continuation
    kTooLong = 1 << 1,    // an ASCII byte, then a continuation
    kOverlong3 = 1 << 2,  // E0, then below A0
    kTooLarge = 1 << 3,   // F4, then 90 or more; F5 and above
    kSurrogate = 1 << 4,  // ED, then A0 or more
    kOverlong2 = 1 << 5,  // C0 or C1
    kTooLarge1000 = 1 << 6,
    kOverlong4 = 1 << 6,  // F0, then below 90
    kTwoConts = 1 << 7,   // a continuation, then a continuation: right only as byte three or four
    kCarry = kTooShort | kTooLong | kTwoConts
};
alignas(16) constexpr std::uint8_t kFirstHigh[16] = {kTooLong, kTooLong, kTooLong, kTooLong, kTooLong, kTooLong, kTooLong, kTooLong,
                                                     kTwoConts, kTwoConts, kTwoConts, kTwoConts, kTooShort | kOverlong2, kTooShort,
                                                     kTooShort | kOverlong3 | kSurrogate,
                                                     kTooShort | kTooLarge | kTooLarge1000 | kOverlong4};
alignas(16) constexpr std::uint8_t kFirstLow[16] = {kCarry | kOverlong3 | kOverlong2 | kOverlong4,
                                                    kCarry | kOverlong2,
                                                    kCarry,
                                                    kCarry,
                                                    kCarry | kTooLarge,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000 | kSurrogate,
                                                    kCarry | kTooLarge | kTooLarge1000,
                                                    kCarry | kTooLarge | kTooLarge1000};
alignas(16) constexpr std::uint8_t kSecondHigh[16] = {kTooShort, kTooShort, kTooShort, kTooShort, kTooShort, kTooShort, kTooShort, kTooShort,
                                                      kTooLong | kOverlong2 | kTwoConts | kOverlong3 | kTooLarge1000 | kOverlong4,
                                                      kTooLong | kOverlong2 | kTwoConts | kOverlong3 | kTooLarge,
                                                      kTooLong | kOverlong2 | kTwoConts | kSurrogate | kTooLarge,
                                                      kTooLong | kOverlong2 | kTwoConts | kSurrogate | kTooLarge,
                                                      kTooShort, kTooShort, kTooShort, kTooShort};
}  // namespace utf8_lookup

/// Where the last character that begins before `at` begins, with its units taken off `count`: at most three
/// continuations behind it are its own. False for four continuations in a row, or text that begins with one.
inline bool lastUtf8Start(const unsigned char* p, std::size_t& at, std::size_t& count) noexcept
{
    if (!at)
        return true;
    --at;
    for (int k = 0; k < 3 && at > 0 && (p[at] & 0xC0) == 0x80; ++k)
        --at;
    if ((p[at] & 0xC0) == 0x80)
        return false;
    count -= 1 + (p[at] >= 0xF0);
    return true;
}

#endif

#if defined(__x86_64__)
/// The whole blocks of 32 bytes of `p` checked as UTF-8, 32 bytes in a step: false when they are not valid. Else `done`
/// is where the last character that begins in them begins, which the caller checks again with what follows it, `units`
/// the UTF-16 units of the text before it, and `narrow` whether no byte is above 0xC3 (valid UTF-8 of such bytes has no
/// character from U+0100 on).
__attribute__((target("avx2,popcnt"))) bool validUtf8BlocksAvx2(const unsigned char* p, std::size_t n, std::size_t& done,
                                                                std::size_t& units, bool& narrow)
{
    const __m256i firstHigh = _mm256_broadcastsi128_si256(_mm_load_si128(reinterpret_cast<const __m128i*>(utf8_lookup::kFirstHigh)));
    const __m256i firstLow = _mm256_broadcastsi128_si256(_mm_load_si128(reinterpret_cast<const __m128i*>(utf8_lookup::kFirstLow)));
    const __m256i secondHigh = _mm256_broadcastsi128_si256(_mm_load_si128(reinterpret_cast<const __m128i*>(utf8_lookup::kSecondHigh)));
    const __m256i nibble = _mm256_set1_epi8(15);
    // A block that ends inside a character: its last byte a lead, or one of the two before a lead of a longer one.
    const __m256i mostAtEnd = _mm256_setr_epi8(-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
                                               -1, -1, -1, -1, -1, -1, char(0xEF), char(0xDF), char(0xBF));
    __m256i error = _mm256_setzero_si256(), before = _mm256_setzero_si256(), open = _mm256_setzero_si256(), top = _mm256_setzero_si256();
    std::size_t i = 0, count = 0;
    for (; i + 32 <= n; i += 32) {
        const __m256i in = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(p + i));
        const std::uint32_t high = std::uint32_t(_mm256_movemask_epi8(in));
        if (high == 0) {
            // ASCII: wrong only behind a character the block before left open.
            error = _mm256_or_si256(error, open);
            open = _mm256_setzero_si256();
            before = in;
            count += 32;
            continue;
        }
        // The bytes one, two and three places before each byte.
        const __m256i joined = _mm256_permute2x128_si256(before, in, 0x21);
        const __m256i prev1 = _mm256_alignr_epi8(in, joined, 15), prev2 = _mm256_alignr_epi8(in, joined, 14),
                      prev3 = _mm256_alignr_epi8(in, joined, 13);
        const __m256i special = _mm256_and_si256(
            _mm256_and_si256(_mm256_shuffle_epi8(firstHigh, _mm256_and_si256(_mm256_srli_epi16(prev1, 4), nibble)),
                             _mm256_shuffle_epi8(firstLow, _mm256_and_si256(prev1, nibble))),
            _mm256_shuffle_epi8(secondHigh, _mm256_and_si256(_mm256_srli_epi16(in, 4), nibble)));
        // Two continuations in a row are right exactly where the byte two before leads three or four bytes, or the
        // byte three before leads four.
        const __m256i third = _mm256_subs_epu8(prev2, _mm256_set1_epi8(char(0xE0 - 0x80)));
        const __m256i fourth = _mm256_subs_epu8(prev3, _mm256_set1_epi8(char(0xF0 - 0x80)));
        const __m256i must = _mm256_and_si256(_mm256_or_si256(third, fourth), _mm256_set1_epi8(char(0x80)));
        error = _mm256_or_si256(error, _mm256_xor_si256(must, special));
        open = _mm256_subs_epu8(in, mostAtEnd);
        before = in;
        top = _mm256_max_epu8(top, in);
        // A unit for each byte that begins a character, and one more for a lead of four.
        const std::uint32_t conts = high & ~std::uint32_t(_mm256_movemask_epi8(_mm256_cmpgt_epi8(in, _mm256_set1_epi8(char(0xBF)))));
        const std::uint32_t four =
            std::uint32_t(_mm256_movemask_epi8(_mm256_cmpeq_epi8(_mm256_max_epu8(in, _mm256_set1_epi8(char(0xF0))), in)));
        count += 32 - unsigned(__builtin_popcount(conts)) + unsigned(__builtin_popcount(four));
    }
    if (!_mm256_testz_si256(error, error))
        return false;
    std::size_t at = i;
    if (!lastUtf8Start(p, at, count))
        return false;
    const __m256i over = _mm256_subs_epu8(top, _mm256_set1_epi8(char(0xC3)));
    narrow = _mm256_testz_si256(over, over) != 0;
    done = at;
    units = count;
    return true;
}

/// As `validUtf8BlocksAvx2`, 64 bytes in a step.
__attribute__((target("avx512f,avx512bw,avx512vl,avx512vbmi2,popcnt"))) bool validUtf8BlocksAvx512(const unsigned char* p, std::size_t n,
                                                                                                  std::size_t& done, std::size_t& units,
                                                                                                  bool& narrow)
{
    alignas(64) static constexpr auto kMostAtEnd = [] {
        std::array<std::uint8_t, 64> t{};
        for (auto& b : t)
            b = 0xFF;
        t[61] = 0xEF;
        t[62] = 0xDF;
        t[63] = 0xBF;
        return t;
    }();
    const __m512i firstHigh = _mm512_broadcast_i32x4(_mm_load_si128(reinterpret_cast<const __m128i*>(utf8_lookup::kFirstHigh)));
    const __m512i firstLow = _mm512_broadcast_i32x4(_mm_load_si128(reinterpret_cast<const __m128i*>(utf8_lookup::kFirstLow)));
    const __m512i secondHigh = _mm512_broadcast_i32x4(_mm_load_si128(reinterpret_cast<const __m128i*>(utf8_lookup::kSecondHigh)));
    const __m512i nibble = _mm512_set1_epi8(15);
    const __m512i mostAtEnd = _mm512_load_si512(kMostAtEnd.data());
    // The last 16 bytes of the block before, then the first 48 of this one.
    const __m512i behind = _mm512_setr_epi64(6, 7, 8, 9, 10, 11, 12, 13);
    __m512i error = _mm512_setzero_si512(), before = _mm512_setzero_si512(), open = _mm512_setzero_si512();
    __mmask64 wide = 0;
    std::size_t i = 0, count = 0;
    for (; i + 64 <= n; i += 64) {
        const __m512i in = _mm512_loadu_si512(p + i);
        if (_mm512_movepi8_mask(in) == 0) {
            error = _mm512_or_si512(error, open);
            open = _mm512_setzero_si512();
            before = in;
            count += 64;
            continue;
        }
        const __m512i joined = _mm512_permutex2var_epi64(before, behind, in);
        const __m512i prev1 = _mm512_alignr_epi8(in, joined, 15), prev2 = _mm512_alignr_epi8(in, joined, 14),
                      prev3 = _mm512_alignr_epi8(in, joined, 13);
        const __m512i special = _mm512_and_si512(
            _mm512_and_si512(_mm512_shuffle_epi8(firstHigh, _mm512_and_si512(_mm512_srli_epi16(prev1, 4), nibble)),
                             _mm512_shuffle_epi8(firstLow, _mm512_and_si512(prev1, nibble))),
            _mm512_shuffle_epi8(secondHigh, _mm512_and_si512(_mm512_srli_epi16(in, 4), nibble)));
        const __m512i third = _mm512_subs_epu8(prev2, _mm512_set1_epi8(char(0xE0 - 0x80)));
        const __m512i fourth = _mm512_subs_epu8(prev3, _mm512_set1_epi8(char(0xF0 - 0x80)));
        const __m512i must = _mm512_and_si512(_mm512_or_si512(third, fourth), _mm512_set1_epi8(char(0x80)));
        error = _mm512_or_si512(error, _mm512_xor_si512(must, special));
        open = _mm512_subs_epu8(in, mostAtEnd);
        before = in;
        wide |= _mm512_cmpgt_epu8_mask(in, _mm512_set1_epi8(char(0xC3)));
        const __mmask64 conts = _mm512_cmplt_epi8_mask(in, _mm512_set1_epi8(char(0xC0)));
        const __mmask64 four = _mm512_cmpge_epu8_mask(in, _mm512_set1_epi8(char(0xF0)));
        count += 64 - unsigned(__builtin_popcountll(conts)) + unsigned(__builtin_popcountll(four));
    }
    if (_mm512_test_epi8_mask(error, error))
        return false;
    std::size_t at = i;
    if (!lastUtf8Start(p, at, count))
        return false;
    narrow = wide == 0;
    done = at;
    units = count;
    return true;
}

/// For each choice among eight 16-bit lanes (a bit each), the shuffle that puts the chosen ones first, in order.
struct PackLanes
{
    alignas(16) std::uint8_t at[256][16];
};
const PackLanes& packLanes() noexcept
{
    static const PackLanes table = [] {
        PackLanes t;
        for (unsigned mask = 0; mask < 256; ++mask) {
            unsigned k = 0;
            for (unsigned lane = 0; lane < 8; ++lane) {
                if (mask & (1u << lane)) {
                    t.at[mask][2 * k] = std::uint8_t(2 * lane);
                    t.at[mask][2 * k + 1] = std::uint8_t(2 * lane + 1);
                    ++k;
                }
            }
            for (; k < 8; ++k)
                t.at[mask][2 * k] = t.at[mask][2 * k + 1] = 0x80;
        }
        return t;
    }();
    return table;
}

/// Characters of three bytes of valid UTF-8 from `p + k` on (where one begins) decoded into `o`, eight in a step while
/// 28 bytes are ahead, `o` has room for eight units before `end`, and the next 24 bytes are eight such characters.
/// Where it stopped, at the beginning of a character.
///
/// A character's last two bytes give twelve bits by one multiply-add (b2 + 64 * b1, each less its top two bits), and
/// its lead, put in the upper byte of the lane, the four above them by a shift that drops its 0xE: some twelve
/// instructions for 24 bytes, with no lanes to pack. It takes nothing else, and is entered only well inside a run of
/// such characters (`kThreeByteRun`): in text where they come a few at a time between others, the branches into and
/// out of it would cost more than the steps it saves.
///
/// (Not inlined: its constants would take registers from the step that calls it, which runs far more often.)
__attribute__((target("avx2,popcnt"), noinline)) std::size_t writeThreeByteRunAvx2(const unsigned char* p, std::size_t n, std::size_t k, char16_t*& o,
                                                                               const char16_t* end)
{
    const __m256i leadNibble = _mm256_broadcastsi128_si256(
        _mm_setr_epi8(char(0xF0), 0, 0, char(0xF0), 0, 0, char(0xF0), 0, 0, char(0xF0), 0, 0, 0, 0, 0, 0));
    const __m256i leadIs = _mm256_broadcastsi128_si256(
        _mm_setr_epi8(char(0xE0), 0, 0, char(0xE0), 0, 0, char(0xE0), 0, 0, char(0xE0), 0, 0, 0, 0, 0, 0));
    const __m256i lastTwo = _mm256_broadcastsi128_si256(_mm_setr_epi8(2, 1, 5, 4, 8, 7, 11, 10, -1, -1, -1, -1, -1, -1, -1, -1));
    const __m256i first = _mm256_broadcastsi128_si256(_mm_setr_epi8(-1, 0, -1, 3, -1, 6, -1, 9, -1, -1, -1, -1, -1, -1, -1, -1));
    const __m256i six = _mm256_set1_epi8(0x3F), weights = _mm256_set1_epi16(0x4001);
    while (k + 28 <= n && end - o >= 8) {
        const __m256i v = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_loadu_si128(reinterpret_cast<const __m128i*>(p + k))),
                                                  _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + k + 12)), 1);
        if (_mm256_movemask_epi8(_mm256_cmpeq_epi8(_mm256_and_si256(v, leadNibble), leadIs)) != -1)
            break;
        const __m256i low = _mm256_maddubs_epi16(_mm256_and_si256(_mm256_shuffle_epi8(v, lastTwo), six), weights);
        const __m256i units = _mm256_or_si256(low, _mm256_slli_epi16(_mm256_shuffle_epi8(v, first), 4));
        _mm_storeu_si128(reinterpret_cast<__m128i*>(o), _mm256_castsi256_si128(_mm256_permute4x64_epi64(units, 0x08)));
        o += 8;
        k += 24;
    }
    return k;
}

/// The bytes in a row, in whole steps, that held nothing but characters of three bytes before `writeThreeByteRunAvx2`
/// is entered: a clause of CJK text between two other characters is mostly shorter, a paragraph of it far longer.
constexpr unsigned kThreeByteRun = 64;

/// Valid UTF-8 from `p` on decoded into `o`, 16 bytes in a step, while 18 bytes are ahead and `o` has room for 16 units
/// before `end`; where it stopped, at the beginning of a character.
///
/// Each byte gets a 16-bit lane with the unit a character that begins there makes (the bytes behind it are read past
/// the step's own 16), and the lanes of the other bytes are packed away. A character of four bytes makes two units:
/// the first surrogate in the lane of its lead, the second in the lane of the byte behind it, which is kept for that.
/// Every step is 16 bytes whatever they are, so no step waits for what the one before found: a character begun near
/// the end of one has its other bytes dropped by the next, and only a lead of four in the last place hands something
/// over (`carry`: the next step's first lane is its second surrogate).
///
/// The steps themselves are `shortUtf8StepsAvx2`, which goes from `i` and comes back either at the end or, with `run`
/// set, where a run of characters of three bytes is to be taken by `writeThreeByteRunAvx2` (a function of their own
/// that calls nothing: a call inside the loop would have the compiler keep the loop's constants in memory).
__attribute__((target("avx2,popcnt"), noinline)) std::size_t shortUtf8StepsAvx2(const unsigned char* p, std::size_t n, std::size_t i, char16_t*& to,
                                                                             const char16_t* end, std::size_t& run)
{
    const PackLanes& pack = packLanes();
    char16_t* o = to;
    unsigned carry = 0, threes = 0;
    while (i + 18 <= n && end - o >= 16) {
        const __m128i in = _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i));
        const unsigned high = unsigned(_mm_movemask_epi8(in));
        if (high == 0) {
            _mm256_storeu_si256(reinterpret_cast<__m256i*>(o), _mm256_cvtepu8_epi16(in));
            o += 16;
            i += 16;
            threes = 0;
            continue;
        }
        // Each byte with the one behind it (and the one behind that, for a lead of three) as the unit they would make;
        // kept where the byte is no continuation.
        const __m128i lead = _mm_cmpeq_epi8(_mm_max_epu8(in, _mm_set1_epi8(char(0xC0))), in);
        const unsigned leads = unsigned(_mm_movemask_epi8(lead));
        const __m256i cur = _mm256_cvtepu8_epi16(in);
        const __m256i next = _mm256_and_si256(_mm256_cvtepu8_epi16(_mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i + 1))),
                                              _mm256_set1_epi16(0x3F));
        const __m256i two = _mm256_or_si256(_mm256_slli_epi16(_mm256_and_si256(cur, _mm256_set1_epi16(0x1F)), 6), next);
        __m256i units = _mm256_blendv_epi8(cur, two, _mm256_cvtepi8_epi16(lead));
        const __m128i lead3 = _mm_cmpeq_epi8(_mm_max_epu8(in, _mm_set1_epi8(char(0xE0))), in);  // (a lead of four too)
        const unsigned leads3 = unsigned(_mm_movemask_epi8(lead3));
        unsigned keep = ~(high & ~leads) & 0xFFFF;
        if (leads3 | carry) {
            const __m256i next2 = _mm256_and_si256(_mm256_cvtepu8_epi16(_mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i + 2))),
                                                   _mm256_set1_epi16(0x3F));
            const __m256i three = _mm256_or_si256(_mm256_or_si256(_mm256_slli_epi16(cur, 12), _mm256_slli_epi16(next, 6)), next2);
            units = _mm256_blendv_epi8(units, three, _mm256_cvtepi8_epi16(lead3));
            const __m128i lead4 = _mm_cmpeq_epi8(_mm_max_epu8(in, _mm_set1_epi8(char(0xF0))), in);
            const unsigned four = unsigned(_mm_movemask_epi8(lead4));
            if (four | carry) {
                // The code point less 0x10000 has its top ten bits in the lead and the two bytes behind it, and its
                // low ten in the last two bytes: (cp >> 10) + 0xD800 - 0x40 in the lead's lane, and in the next lane,
                // where "the byte behind" and "the one behind that" are the character's last two, the second half.
                const __m256i top = _mm256_add_epi16(
                    _mm256_or_si256(_mm256_or_si256(_mm256_slli_epi16(_mm256_and_si256(cur, _mm256_set1_epi16(7)), 8), _mm256_slli_epi16(next, 2)),
                                    _mm256_srli_epi16(next2, 4)),
                    _mm256_set1_epi16(short(0xD7C0)));
                const __m256i low = _mm256_or_si256(
                    _mm256_or_si256(_mm256_slli_epi16(_mm256_and_si256(next, _mm256_set1_epi16(0xF)), 6), next2), _mm256_set1_epi16(short(0xDC00)));
                const __m128i behind4 = _mm_or_si128(_mm_slli_si128(lead4, 1), _mm_cvtsi32_si128(int(0u - carry) & 0xFF));
                units = _mm256_blendv_epi8(units, top, _mm256_cvtepi8_epi16(lead4));
                units = _mm256_blendv_epi8(units, low, _mm256_cvtepi8_epi16(behind4));
                keep |= ((four << 1) | carry) & 0xFFFF;
                carry = four >> 15;
                threes = 0;
            } else {
                // A step with nothing but characters of three bytes (CJK text) keeps exactly its leads of three: no
                // byte is ASCII, no lead is of two, and none of four is here or left over. After `kThreeByteRun` bytes
                // of such steps in a row the fixed shuffle takes over from where the first character begins (in the
                // first three bytes: what is before it ends one the step before began), for as long as the text goes
                // on so. The count is kept without a branch: where such steps come and go, one would be guessed wrong.
                threes = keep == leads3 ? threes + 1 : 0;
                if (threes >= kThreeByteRun / 16) {
                    run = i + unsigned(__builtin_ctz(leads3));
                    to = o;
                    return i;
                }
            }
        }
        const unsigned first = keep & 0xFF, second = keep >> 8;
        _mm_storeu_si128(reinterpret_cast<__m128i*>(o),
                         _mm_shuffle_epi8(_mm256_castsi256_si128(units), _mm_load_si128(reinterpret_cast<const __m128i*>(pack.at[first]))));
        o += __builtin_popcount(first);
        _mm_storeu_si128(reinterpret_cast<__m128i*>(o), _mm_shuffle_epi8(_mm256_extracti128_si256(units, 1),
                                                                         _mm_load_si128(reinterpret_cast<const __m128i*>(pack.at[second]))));
        o += __builtin_popcount(second);
        i += 16;
    }
    // The second half of a character of four bytes whose lead ended the last step, and the rest of a character begun
    // in it: the caller goes on where the next one begins.
    if (carry) {
        *o++ = char16_t(0xDC00 | ((p[i + 1] & 0xF) << 6) | (p[i + 2] & 0x3F));
        i += 3;
    } else {
        while (i < n && (p[i] & 0xC0) == 0x80)
            ++i;
    }
    to = o;
    return i;
}

__attribute__((target("avx2,popcnt"))) std::size_t writeShortUtf8Avx2(const unsigned char* p, std::size_t n, char16_t*& o, const char16_t* end)
{
    for (std::size_t i = 0;;) {
        std::size_t run = std::size_t(-1);
        i = shortUtf8StepsAvx2(p, n, i, o, end, run);
        if (run == std::size_t(-1))
            return i;
        // (A run it cannot take, near the end, leaves the steps to go on from where they were: they ask again only
        // after as many steps as it took to ask.)
        if (const std::size_t k = writeThreeByteRunAvx2(p, n, run, o, end); k != run)
            i = k;
    }
}

/// As `writeShortUtf8Avx2` with 32 bytes in a step, while 34 bytes are ahead and `o` has room for 32 units: a lane of
/// 16 bits for each byte in one register, and the lanes that stay packed by one instruction.
__attribute__((target("avx512f,avx512bw,avx512vl,avx512vbmi2,popcnt"), noinline)) std::size_t shortUtf8StepsAvx512(
    const unsigned char* p, std::size_t n, std::size_t i, char16_t*& to, const char16_t* end, std::size_t& run)
{
    const __m512i low6 = _mm512_set1_epi16(0x3F);
    char16_t* o = to;
    std::uint32_t carry = 0;
    unsigned threes = 0;
    while (i + 34 <= n && end - o >= 32) {
        const __m256i in = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(p + i));
        const std::uint32_t high = std::uint32_t(_mm256_movemask_epi8(in));
        const __m512i cur = _mm512_cvtepu8_epi16(in);
        if (high == 0) {
            _mm512_storeu_si512(o, cur);
            o += 32;
            i += 32;
            threes = 0;
            continue;
        }
        const __mmask32 leads = _mm256_cmpge_epu8_mask(in, _mm256_set1_epi8(char(0xC0)));
        const __m512i next = _mm512_and_si512(_mm512_cvtepu8_epi16(_mm256_loadu_si256(reinterpret_cast<const __m256i*>(p + i + 1))), low6);
        const __m512i two = _mm512_or_si512(_mm512_slli_epi16(_mm512_and_si512(cur, _mm512_set1_epi16(0x1F)), 6), next);
        __m512i units = _mm512_mask_mov_epi16(cur, leads, two);
        const __mmask32 lead3 = _mm256_cmpge_epu8_mask(in, _mm256_set1_epi8(char(0xE0)));  // (a lead of four too)
        std::uint32_t keep = ~(high & ~std::uint32_t(leads));
        if (std::uint32_t(lead3) | carry) {
            const __m512i next2 = _mm512_and_si512(_mm512_cvtepu8_epi16(_mm256_loadu_si256(reinterpret_cast<const __m256i*>(p + i + 2))), low6);
            const __m512i three = _mm512_or_si512(_mm512_or_si512(_mm512_slli_epi16(cur, 12), _mm512_slli_epi16(next, 6)), next2);
            units = _mm512_mask_mov_epi16(units, lead3, three);
            const std::uint32_t four = std::uint32_t(_mm256_cmpge_epu8_mask(in, _mm256_set1_epi8(char(0xF0))));
            if (four | carry) {
                // (The two halves of a character of four bytes: see writeShortUtf8Avx2.)
                const __m512i top = _mm512_add_epi16(
                    _mm512_or_si512(_mm512_or_si512(_mm512_slli_epi16(_mm512_and_si512(cur, _mm512_set1_epi16(7)), 8), _mm512_slli_epi16(next, 2)),
                                    _mm512_srli_epi16(next2, 4)),
                    _mm512_set1_epi16(short(0xD7C0)));
                const __m512i low = _mm512_or_si512(
                    _mm512_or_si512(_mm512_slli_epi16(_mm512_and_si512(next, _mm512_set1_epi16(0xF)), 6), next2), _mm512_set1_epi16(short(0xDC00)));
                const std::uint32_t behind4 = (four << 1) | carry;
                units = _mm512_mask_mov_epi16(units, __mmask32(four), top);
                units = _mm512_mask_mov_epi16(units, __mmask32(behind4), low);
                keep |= behind4;
                carry = four >> 31;
                threes = 0;
            } else {
                // (Characters of three bytes and nothing else, for some steps in a row: see writeShortUtf8Avx2.)
                threes = keep == std::uint32_t(lead3) ? threes + 1 : 0;
                if (threes >= kThreeByteRun / 32) {
                    run = i + unsigned(__builtin_ctz(std::uint32_t(lead3)));
                    to = o;
                    return i;
                }
            }
        }
        _mm512_storeu_si512(o, _mm512_maskz_compress_epi16(__mmask32(keep), units));
        o += __builtin_popcount(keep);
        i += 32;
    }
    if (carry) {
        *o++ = char16_t(0xDC00 | ((p[i + 1] & 0xF) << 6) | (p[i + 2] & 0x3F));
        i += 3;
    } else {
        while (i < n && (p[i] & 0xC0) == 0x80)
            ++i;
    }
    to = o;
    return i;
}

__attribute__((target("avx512f,avx512bw,avx512vl,avx512vbmi2,popcnt"))) std::size_t writeShortUtf8Avx512(const unsigned char* p, std::size_t n,
                                                                                                        char16_t*& o, const char16_t* end)
{
    for (std::size_t i = 0;;) {
        std::size_t run = std::size_t(-1);
        i = shortUtf8StepsAvx512(p, n, i, o, end, run);
        if (run == std::size_t(-1))
            return i;
        if (const std::size_t k = writeThreeByteRunAvx2(p, n, run, o, end); k != run)
            i = k;
    }
}
#endif

/// The character at `p` written to `o`; gives its bytes.
inline std::size_t writeCharacter(const unsigned char* p, char16_t*& o) noexcept
{
    const unsigned c = p[0];
    if (c < 0x80) {
        *o++ = char16_t(c);
        return 1;
    }
    if (c < 0xE0) {
        *o++ = char16_t(((c & 0x1F) << 6) | (p[1] & 0x3F));
        return 2;
    }
    if (c < 0xF0) {
        *o++ = char16_t(((c & 0x0F) << 12) | ((p[1] & 0x3F) << 6) | (p[2] & 0x3F));
        return 3;
    }
    const std::uint32_t cp = ((c & 0x07) << 18) | ((p[1] & 0x3F) << 12) | ((p[2] & 0x3F) << 6) | (p[3] & 0x3F);
    *o++ = char16_t(0xD7C0 + (cp >> 10));
    *o++ = char16_t(0xDC00 + (cp & 0x3FF));
    return 4;
}

#if defined(__aarch64__)
/// For each 8 bits, one set for a byte to keep: where the bytes that stay come from, in order (the rest anything).
constexpr auto kKeepBytes = [] {
    std::array<std::array<std::uint8_t, 8>, 256> t{};
    for (unsigned m = 0; m < 256; ++m)
        for (unsigned b = 0, k = 0; b < 8; ++b)
            if ((m >> b) & 1)
                t[m][k++] = std::uint8_t(b);
    return t;
}();

/// A bit for each lane of `mask` (all ones or all zeros), the first lane lowest.
inline unsigned laneBits(uint8x16_t mask) noexcept
{
    const uint8x16_t bit = {1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128};
    const uint8x16_t b = vandq_u8(mask, bit);
    const uint8x8_t sum = vpadd_u8(vget_low_u8(b), vget_high_u8(b)), sum2 = vpadd_u8(sum, sum), sum3 = vpadd_u8(sum2, sum2);
    return vget_lane_u16(vreinterpret_u16_u8(sum3), 0);
}

/// As `validUtf8BlocksAvx2`: the whole blocks of 64 bytes, 16 bytes in a step.
bool validUtf8BlocksNeon(const unsigned char* p, std::size_t n, std::size_t& done, std::size_t& units, bool& narrow) noexcept
{
    const uint8x16_t firstHigh = vld1q_u8(utf8_lookup::kFirstHigh), firstLow = vld1q_u8(utf8_lookup::kFirstLow),
                     secondHigh = vld1q_u8(utf8_lookup::kSecondHigh);
    const uint8x16_t mostAtEnd = {255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0xEF, 0xDF, 0xBF};
    uint8x16_t error = vdupq_n_u8(0), before = vdupq_n_u8(0), open = vdupq_n_u8(0), top = vdupq_n_u8(0);
    std::size_t i = 0, count = 0;
    while (i + 64 <= n) {
        // Each lane counts up to eight for a block: 31 blocks stay inside 8 bits.
        const std::size_t end = i + std::min<std::size_t>((n - i) / 64, 31) * 64;
        uint8x16_t begun = vdupq_n_u8(0);
        for (; i < end; i += 64) {
            const uint8x16x4_t in = vld1q_u8_x4(p + i);
            const uint8x16_t all = vorrq_u8(vorrq_u8(in.val[0], in.val[1]), vorrq_u8(in.val[2], in.val[3]));
            if (vmaxvq_u8(all) < 0x80) {
                // ASCII: wrong only behind a character the block before left open.
                error = vorrq_u8(error, open);
                open = vdupq_n_u8(0);
                before = in.val[3];
                begun = vaddq_u8(begun, vdupq_n_u8(4));
                continue;
            }
            for (int k = 0; k < 4; ++k) {
                const uint8x16_t v = in.val[k];
                const uint8x16_t prev1 = vextq_u8(before, v, 15), prev2 = vextq_u8(before, v, 14), prev3 = vextq_u8(before, v, 13);
                const uint8x16_t special = vandq_u8(vandq_u8(vqtbl1q_u8(firstHigh, vshrq_n_u8(prev1, 4)),
                                                             vqtbl1q_u8(firstLow, vandq_u8(prev1, vdupq_n_u8(15)))),
                                                    vqtbl1q_u8(secondHigh, vshrq_n_u8(v, 4)));
                const uint8x16_t must = vandq_u8(vorrq_u8(vcgeq_u8(prev2, vdupq_n_u8(0xE0)), vcgeq_u8(prev3, vdupq_n_u8(0xF0))), vdupq_n_u8(0x80));
                error = vorrq_u8(error, veorq_u8(must, special));
                top = vmaxq_u8(top, v);
                // A unit for each byte that begins a character, and one more for a lead of four.
                begun = vsubq_u8(begun, vcgtq_s8(vreinterpretq_s8_u8(v), vdupq_n_s8(char(0xBF))));
                begun = vsubq_u8(begun, vcgeq_u8(v, vdupq_n_u8(0xF0)));
                before = v;
            }
            open = vqsubq_u8(before, mostAtEnd);
        }
        count += vaddlvq_u8(begun);
        if (vmaxvq_u8(error))
            return false;
    }
    std::size_t at = i;
    if (!lastUtf8Start(p, at, count))
        return false;
    narrow = vmaxvq_u8(top) <= 0xC3;
    done = at;
    units = count;
    return true;
}

/// Where the text goes on for steps of one character after steps of 16 bytes that stopped at `i`: a character that the
/// steps have only begun starts again. `units`: how many of its units are written already.
inline std::size_t openUtf8Start(const unsigned char* p, std::size_t i, std::size_t& units) noexcept
{
    std::size_t at = i;
    while (at > 0 && (p[at] & 0xC0) == 0x80)
        --at;
    units = p[at] >= 0xF0 && i - at == 3 ? 1 : 0;
    return at;
}

/// Valid UTF-8 decoded into `o` (which ends at `end`), 16 bytes in a step while there is room for 16 units; gives where
/// it stopped. Each step makes a unit at the last byte of every character (for one of four bytes also at its third),
/// from that byte and the three before it, and then takes these units together: the same work whatever the text is.
std::size_t writeUtf8Neon(const unsigned char* p, std::size_t n, char16_t*& o, const char16_t* end) noexcept
{
    std::size_t i = 0;
    while (i < 3 && i < n)
        i += writeCharacter(p + i, o);  // (a step reads the three bytes before it)
    auto* out = reinterpret_cast<std::uint8_t*>(o);
    const auto* const last = reinterpret_cast<const std::uint8_t*>(end) - 32;
    while (i + 17 <= n && out <= last) {
        const uint8x16_t v = vld1q_u8(p + i), next = vld1q_u8(p + i + 1), prev1 = vld1q_u8(p + i - 1);
        if (vmaxvq_u8(vorrq_u8(v, next)) < 0x80) {
            vst1q_u8(out, vzip1q_u8(v, vdupq_n_u8(0)));
            vst1q_u8(out + 16, vzip2q_u8(v, vdupq_n_u8(0)));
            out += 32;
            i += 16;
            continue;
        }
        const uint8x16_t prev2 = vld1q_u8(p + i - 2);
        const uint8x16_t ascii = vcltq_u8(v, vdupq_n_u8(0x80));
        const uint8x16_t c0 = vdupq_n_u8(0xC0);
        // The last byte of a character is one with no continuation behind it.
        uint8x16_t keep = vcgtq_s8(vreinterpretq_s8_u8(next), vdupq_n_s8(char(0xBF)));
        uint8x16_t low = vbslq_u8(ascii, v, vsliq_n_u8(vandq_u8(v, vdupq_n_u8(0x3F)), prev1, 6));
        const uint8x16_t middle = vcltq_u8(prev1, c0);  // the byte before is a continuation: three bytes or four
        uint8x16_t high = vandq_u8(vshrq_n_u8(prev1, 2), vbslq_u8(middle, vdupq_n_u8(15), vdupq_n_u8(7)));
        high = vorrq_u8(high, vandq_u8(middle, vshlq_n_u8(prev2, 4)));
        high = vbicq_u8(high, ascii);
        const uint8x16_t prev3 = vld1q_u8(p + i - 3);
        const uint8x16_t four4 = vcgeq_u8(prev3, vdupq_n_u8(0xF0)), four3 = vcgeq_u8(prev2, vdupq_n_u8(0xF0));
        if (vmaxvq_u8(vorrq_u8(prev3, prev2)) >= 0xF0) {
            // At the fourth byte the second half of the pair, at the third the first: 0xD7C0 + (the character >> 10).
            high = vbslq_u8(four4, vorrq_u8(vdupq_n_u8(0xDC), vandq_u8(vshrq_n_u8(prev1, 2), vdupq_n_u8(3))), high);
            const uint8x16_t bits = vorrq_u8(vshlq_n_u8(prev1, 2), vandq_u8(vshrq_n_u8(v, 4), vdupq_n_u8(3)));
            const uint8x16_t carry = vcgeq_u8(bits, vdupq_n_u8(0x40));
            low = vbslq_u8(four3, vaddq_u8(bits, c0), low);
            high = vbslq_u8(four3, vsubq_u8(vaddq_u8(vandq_u8(prev2, vdupq_n_u8(7)), vdupq_n_u8(0xD7)), carry), high);
            keep = vorrq_u8(keep, four3);
        }
        const unsigned m = laneBits(keep), a = m & 0xFF, b = m >> 8;
        const uint8x8_t fromA = vld1_u8(kKeepBytes[a].data()), fromB = vadd_u8(vld1_u8(kKeepBytes[b].data()), vdup_n_u8(8));
        vst1q_u8(out, vzip1q_u8(vcombine_u8(vqtbl1_u8(low, fromA), vdup_n_u8(0)), vcombine_u8(vqtbl1_u8(high, fromA), vdup_n_u8(0))));
        out += 2 * unsigned(__builtin_popcount(a));
        vst1q_u8(out, vzip1q_u8(vcombine_u8(vqtbl1_u8(low, fromB), vdup_n_u8(0)), vcombine_u8(vqtbl1_u8(high, fromB), vdup_n_u8(0))));
        out += 2 * unsigned(__builtin_popcount(b));
        i += 16;
    }
    o = reinterpret_cast<char16_t*>(out);
    if (i >= n)
        return i;
    std::size_t made = 0;
    i = openUtf8Start(p, i, made);
    o -= made;
    return i;
}

/// As `writeUtf8Neon` for text with no character from U+0100 on, one byte a character.
std::size_t writeUtf8AsLatin1Neon(const unsigned char* p, std::size_t n, std::uint8_t*& o, const std::uint8_t* end) noexcept
{
    std::size_t i = 0;
    if (n) {  // (a step reads the byte before it)
        *o++ = p[0] < 0x80 ? p[0] : std::uint8_t((p[0] << 6) | (p[1] & 0x3F));
        i = p[0] < 0x80 ? 1 : 2;
    }
    while (i + 17 <= n && o + 16 <= end) {
        const uint8x16_t v = vld1q_u8(p + i), next = vld1q_u8(p + i + 1), prev1 = vld1q_u8(p + i - 1);
        const uint8x16_t low = vbslq_u8(vcltq_u8(v, vdupq_n_u8(0x80)), v, vsliq_n_u8(vandq_u8(v, vdupq_n_u8(0x3F)), prev1, 6));
        const uint8x16_t drop = vcltq_s8(vreinterpretq_s8_u8(next), vdupq_n_s8(char(0xC0)));
        const unsigned m = ~laneBits(drop) & 0xFFFF;
        if (m == 0xFFFF) {
            vst1q_u8(o, low);
            o += 16;
            i += 16;
            continue;
        }
        const unsigned a = m & 0xFF, b = m >> 8;
        vst1_u8(o, vqtbl1_u8(low, vld1_u8(kKeepBytes[a].data())));
        o += __builtin_popcount(a);
        vst1_u8(o, vqtbl1_u8(low, vadd_u8(vld1_u8(kKeepBytes[b].data()), vdup_n_u8(8))));
        o += __builtin_popcount(b);
        i += 16;
    }
    if (i < n && (p[i] & 0xC0) == 0x80)
        --i;
    return i;
}
#endif

/// True when `in` is valid UTF-8 (the WHATWG decoder would change nothing), with its length in UTF-16 units and, in
/// `narrow`, whether it has no character from U+0100 on.
bool validUtf8Units(std::string_view in, std::size_t& unitsOut, bool& narrow)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t n = in.size();
    std::size_t i = 0, units = 0;
    bool below = true;
#if defined(__x86_64__)
    if (n >= 64 && shuffleLevel() == 2 && !(wideText() ? validUtf8BlocksAvx512(p, n, i, units, below) : validUtf8BlocksAvx2(p, n, i, units, below)))
        return false;
#elif defined(__aarch64__)
    if (n >= 64 && !validUtf8BlocksNeon(p, n, i, units, below))
        return false;
#endif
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
            below &= c <= 0xC3;
            i += 2;
            ++units;
        } else if (c >= 0xE0 && c <= 0xEF) {
            if (i + 2 >= n)
                return false;
            const unsigned b1 = p[i + 1];
            if (b1 < (c == 0xE0 ? 0xA0u : 0x80u) || b1 > (c == 0xED ? 0x9Fu : 0xBFu) || (p[i + 2] & 0xC0) != 0x80)
                return false;
            below = false;
            i += 3;
            ++units;
        } else if (c >= 0xF0 && c <= 0xF4) {
            if (i + 3 >= n)
                return false;
            const unsigned b1 = p[i + 1];
            if (b1 < (c == 0xF0 ? 0x90u : 0x80u) || b1 > (c == 0xF4 ? 0x8Fu : 0xBFu) || (p[i + 2] & 0xC0) != 0x80 || (p[i + 3] & 0xC0) != 0x80)
                return false;
            below = false;
            i += 4;
            units += 2;
        } else {
            return false;
        }
    }
    unitsOut = units;
    narrow = below;
    return true;
}

/// The most bytes `decodeShortUtf8` is given: a text this short is checked and decoded in one pass, into the stack.
inline constexpr std::size_t kShortUtf8 = 1024;
inline constexpr std::size_t kNotUtf8 = ~std::size_t(0);

/// UTF-8 decoded into `o` (room for a unit a byte) as it is checked, in one pass: the units written, or kNotUtf8 when
/// the text is not valid.
std::size_t decodeShortUtf8(const unsigned char* p, std::size_t n, char16_t* o) noexcept
{
    const char16_t* const begin = o;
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
        } else if (c >= 0xC2 && c <= 0xDF) {
            if (i + 1 >= n || (p[i + 1] & 0xC0) != 0x80)
                return kNotUtf8;
            *o++ = char16_t(((c & 0x1F) << 6) | (p[i + 1] & 0x3F));
            i += 2;
        } else if (c >= 0xE0 && c <= 0xEF) {
            if (i + 2 >= n)
                return kNotUtf8;
            const unsigned b1 = p[i + 1], b2 = p[i + 2];
            const unsigned unit = ((c & 0x0F) << 12) | ((b1 & 0x3F) << 6) | (b2 & 0x3F);
            // Below U+0800 is a longer form than the character needs; U+D800 to U+DFFF are no characters.
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 || unit < 0x800 || unit - 0xD800 < 0x800)
                return kNotUtf8;
            *o++ = char16_t(unit);
            i += 3;
        } else if (c >= 0xF0 && c <= 0xF4) {
            if (i + 3 >= n)
                return kNotUtf8;
            const unsigned b1 = p[i + 1], b2 = p[i + 2], b3 = p[i + 3];
            const std::uint32_t cp = (((c & 0x07) << 18) | ((b1 & 0x3F) << 12) | ((b2 & 0x3F) << 6) | (b3 & 0x3F)) - 0x10000;
            // (Less 0x10000: below it is a longer form than the character needs, above U+10FFFF there is none.)
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80 || cp >= 0x100000)
                return kNotUtf8;
            *o++ = char16_t(0xD800 + (cp >> 10));
            *o++ = char16_t(0xDC00 + (cp & 0x3FF));
            i += 4;
        } else {
            return kNotUtf8;
        }
    }
    return std::size_t(o - begin);
}

#if defined(__x86_64__)
/// For each 8 bits, one set for a byte to drop: where the bytes that stay come from, in order (the rest zero).
constexpr auto kDropBytes = [] {
    std::array<std::array<std::uint8_t, 8>, 256> t{};
    for (unsigned m = 0; m < 256; ++m) {
        unsigned k = 0;
        for (unsigned b = 0; b < 8; ++b)
            if (!((m >> b) & 1))
                t[m][k++] = std::uint8_t(b);
        while (k < 8)
            t[m][k++] = 0x80;
    }
    return t;
}();

/// Valid UTF-8 of characters below U+0100 written one byte a character: 16 bytes in a step, each
/// second byte of a character joined with its first, and the first bytes taken out. Every step is 16 bytes whatever
/// they are (a first byte at its end is joined in the next step, which reads the byte before its own), so no step waits
/// for what the one before found.
__attribute__((target("avx2,popcnt"))) void writeUtf8AsLatin1Avx2(const unsigned char* p, std::size_t n, std::uint8_t* o)
{
    const __m128i low6 = _mm_set1_epi8(0x3F), high2 = _mm_set1_epi8(char(0xC0)), eight = _mm_set1_epi8(8);
    std::size_t i = 0;
    auto one = [&] {
        const unsigned c = p[i];
        if (c < 0x80) {
            *o++ = std::uint8_t(c);
            ++i;
        } else {
            *o++ = std::uint8_t((c << 6) | (p[i + 1] & 0x3F));
            i += 2;
        }
    };
    if (n)
        one();  // (a step reads the byte before it)
    // 32 bytes ahead are at least 16 characters: room for the two stores of a step, 8 bytes each.
    while (i + 32 <= n) {
        const __m128i v = _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i));
        const __m128i before = _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i - 1));
        const __m128i first = _mm_cmpeq_epi8(_mm_and_si128(v, high2), high2);         // 0xC2 or 0xC3
        const __m128i second = _mm_cmpeq_epi8(_mm_and_si128(before, high2), high2);   // the byte after one
        const unsigned firsts = unsigned(_mm_movemask_epi8(first));
        const __m128i joined = _mm_or_si128(_mm_and_si128(v, low6), _mm_and_si128(_mm_slli_epi16(before, 6), high2));
        const __m128i fixed = _mm_blendv_epi8(v, joined, second);
        const unsigned lo = firsts & 0xFF, hi = (firsts >> 8) & 0xFF;
        const __m128i fromLo = _mm_loadl_epi64(reinterpret_cast<const __m128i*>(kDropBytes[lo].data()));
        const __m128i fromHi = _mm_add_epi8(_mm_loadl_epi64(reinterpret_cast<const __m128i*>(kDropBytes[hi].data())), eight);
        _mm_storel_epi64(reinterpret_cast<__m128i*>(o), _mm_shuffle_epi8(fixed, fromLo));
        o += 8 - unsigned(_mm_popcnt_u32(lo));
        _mm_storel_epi64(reinterpret_cast<__m128i*>(o), _mm_shuffle_epi8(fixed, fromHi));
        o += 8 - unsigned(_mm_popcnt_u32(hi));
        i += 16;
    }
    if (i < n && i && p[i - 1] >= 0xC0) {
        *o++ = std::uint8_t((unsigned(p[i - 1]) << 6) | (p[i] & 0x3F));  // the second byte of a character the last step began
        ++i;
    }
    while (i < n)
        one();
}
#endif

/// Valid UTF-8 of `units` UTF-16 units, decoded straight into `o`.
void writeValidUtf8(std::string_view in, char16_t* o, [[maybe_unused]] std::size_t units)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t n = in.size();
    std::size_t from = 0;
#if defined(__x86_64__)
    // The wide steps take all but the end of the text (the last 18 bytes, or the last 16 units), which is done below.
    if (n >= 64 && shuffleLevel() == 2) {
        const char16_t* const end = o + units;
        if (wideText())
            from = writeShortUtf8Avx512(p, n, o, end);
        from += writeShortUtf8Avx2(p + from, n - from, o, end);
    }
#elif defined(__aarch64__)
    from = writeUtf8Neon(p, n, o, o + units);
#endif
    for (std::size_t i = from; i < n;) {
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
        i += writeCharacter(p + i, o);
    }
}

/// The string of valid UTF-8 of `units` UTF-16 units (`validUtf8Units`). Long text with no character from U+0100 on
/// (`narrow`) is kept one byte a character (arm64, and x86-64 with AVX2): half the memory, and written faster.
Value validUtf8Text(script::Context& ctx, std::string_view in, std::size_t units, [[maybe_unused]] bool narrow)
{
#if defined(__x86_64__)
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    if (narrow && in.size() >= 64 && shuffleLevel() == 2)
        return ctx.strFill8(units, [&](std::uint8_t* o) { writeUtf8AsLatin1Avx2(p, in.size(), o); });
#elif defined(__aarch64__)
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    if (narrow && in.size() >= 64)
        return ctx.strFill8(units, [&](std::uint8_t* o) {
            for (std::size_t i = writeUtf8AsLatin1Neon(p, in.size(), o, o + units); i < in.size();) {
                char16_t unit;
                char16_t* to = &unit;
                i += writeCharacter(p + i, to);
                *o++ = std::uint8_t(unit);
            }
        });
#endif
    return ctx.strFill(units, [&](char16_t* o) { writeValidUtf8(in, o, units); });
}

/// `in` as a string when it is valid UTF-8 (the WHATWG decoder would change nothing): a short text in one pass, checked
/// as it is decoded; a long one checked and counted by the wide steps, then decoded straight into the string.
bool validUtf8Value(script::Context& ctx, std::string_view in, Value& out)
{
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
#if defined(__x86_64__)
    const bool wideSteps = in.size() >= 64 && shuffleLevel() == 2;
#elif defined(__aarch64__)
    const bool wideSteps = in.size() >= 256;
#else
    const bool wideSteps = false;
#endif
    if (!wideSteps && in.size() <= kShortUtf8) {
        char16_t units[kShortUtf8];
        const std::size_t count = decodeShortUtf8(p, in.size(), units);
        if (count == kNotUtf8)
            return false;
        out = ctx.strFill(count, [&](char16_t* o) { std::memcpy(o, units, count * sizeof(char16_t)); });
        return true;
    }
    std::size_t units = 0;
    bool narrow = false;
    if (!validUtf8Units(in, units, narrow))
        return false;
    out = validUtf8Text(ctx, in, units, narrow);
    return true;
}

/// The ASCII characters at the front of `in` as bytes into `out`: the count, which stops at the first other character.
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
#elif defined(__x86_64__)
    if constexpr (sizeof(C) == 2) {
        const __m128i notAscii = _mm_set1_epi16(std::int16_t(0xFF80));
        for (; i + 16 <= n; i += 16) {
            const __m128i a = _mm_loadu_si128(reinterpret_cast<const __m128i*>(in + i));
            const __m128i b = _mm_loadu_si128(reinterpret_cast<const __m128i*>(in + i + 8));
            // Packing saturates, so the units are known to be below 0x80 first.
            if (_mm_movemask_epi8(_mm_cmpeq_epi16(_mm_and_si128(_mm_or_si128(a, b), notAscii), _mm_setzero_si128())) != 0xFFFF)
                break;
            _mm_storeu_si128(reinterpret_cast<__m128i*>(out + i), _mm_packus_epi16(a, b));
        }
    } else {
        for (; i + 16 <= n; i += 16) {
            const __m128i a = _mm_loadu_si128(reinterpret_cast<const __m128i*>(in + i));
            if (_mm_movemask_epi8(a))
                break;
            _mm_storeu_si128(reinterpret_cast<__m128i*>(out + i), a);
        }
    }
#endif
    for (; i < n && std::make_unsigned_t<C>(in[i]) < 0x80; ++i)
        out[i] = std::uint8_t(in[i]);
    return i;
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
#elif defined(__x86_64__)
    if constexpr (sizeof(C) == 2) {
        for (; i + 8 <= n; i += 8) {
            const __m128i c = _mm_loadu_si128(reinterpret_cast<const __m128i*>(in.data() + i));
            // & and ' are 0x26 and 0x27; < and > are 0x3C and 0x3E.
            const __m128i hit = _mm_or_si128(
                _mm_or_si128(_mm_cmpeq_epi16(_mm_or_si128(c, _mm_set1_epi16(1)), _mm_set1_epi16(0x27)), _mm_cmpeq_epi16(c, _mm_set1_epi16('"'))),
                _mm_cmpeq_epi16(_mm_or_si128(c, _mm_set1_epi16(2)), _mm_set1_epi16(0x3E)));
            if (_mm_movemask_epi8(hit))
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
    unsigned top = 0;
    for (std::size_t i = 0; i < n; ++i) {
        units += (p[i] & 0xC0) != 0x80 ? (p[i] >= 0xF0 ? 2 : 1) : 0;
        top |= p[i] > 0xC3;
    }
    return validUtf8Text(ctx, in, units, !top);
}

Value asciiString(script::Context& ctx, std::string_view in)
{
    // A short text is widened straight into its string; a long one is kept as these bytes.
    if (in.size() < 1024)
        return ctx.strFill(in.size(), [&](char16_t* units) {
            for (std::size_t i = 0; i < in.size(); ++i)
                units[i] = char16_t(static_cast<unsigned char>(in[i]));
        });
    return ctx.strFill8(in.size(), [&](std::uint8_t* out) {
        if (!in.empty())
            std::memcpy(out, in.data(), in.size());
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
#elif defined(__x86_64__)
/// The value of each hex digit in `c`, and in `bad` a set bit for each byte that is not one.
inline __m128i hexNibbles(__m128i c, __m128i& bad)
{
    const __m128i digit = _mm_sub_epi8(c, _mm_set1_epi8('0'));
    const __m128i letter = _mm_sub_epi8(_mm_or_si128(c, _mm_set1_epi8(0x20)), _mm_set1_epi8('a'));
    // At most a bound, unsigned: the smaller of the two is the byte itself.
    const __m128i isDigit = _mm_cmpeq_epi8(_mm_min_epu8(digit, _mm_set1_epi8(9)), digit);
    const __m128i isLetter = _mm_cmpeq_epi8(_mm_min_epu8(letter, _mm_set1_epi8(5)), letter);
    bad = _mm_or_si128(bad, _mm_xor_si128(_mm_or_si128(isDigit, isLetter), _mm_set1_epi8(-1)));
    return _mm_or_si128(_mm_and_si128(isDigit, digit), _mm_andnot_si128(isDigit, _mm_add_epi8(letter, _mm_set1_epi8(10))));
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
#elif defined(__x86_64__)
/// The 16 bytes of 32 hex digits as bytes, a digit each: each pair of them as one byte; false when one is not a hex digit.
inline bool hexBytes(__m128i a, __m128i b, __m128i& out)
{
    __m128i bad = _mm_setzero_si128();
    a = hexNibbles(a, bad);
    b = hexNibbles(b, bad);
    // In each pair the first is the high nibble, the low byte of its 16 bits.
    const __m128i nibble = _mm_set1_epi16(15);
    a = _mm_or_si128(_mm_slli_epi16(_mm_and_si128(a, nibble), 4), _mm_srli_epi16(a, 8));
    b = _mm_or_si128(_mm_slli_epi16(_mm_and_si128(b, nibble), 4), _mm_srli_epi16(b, 8));
    out = _mm_packus_epi16(a, b);
    return _mm_movemask_epi8(bad) == 0;
}
/// 32 hex digits at `p` as 16 bytes; false when a character is not a hex digit.
inline bool hexBlock(const char16_t* p, __m128i& out)
{
    const auto* q = reinterpret_cast<const __m128i*>(p);
    const __m128i a = _mm_loadu_si128(q), b = _mm_loadu_si128(q + 1), c = _mm_loadu_si128(q + 2), d = _mm_loadu_si128(q + 3);
    const __m128i wide = _mm_or_si128(_mm_or_si128(a, b), _mm_or_si128(c, d));
    // Packing saturates, so the units are known to be below 0x80 first.
    if (_mm_movemask_epi8(_mm_cmpeq_epi16(_mm_and_si128(wide, _mm_set1_epi16(std::int16_t(0xFF80))), _mm_setzero_si128())) != 0xFFFF)
        return false;
    return hexBytes(_mm_packus_epi16(a, b), _mm_packus_epi16(c, d), out);
}
inline bool hexBlock(const char* p, __m128i& out)
{
    const auto* q = reinterpret_cast<const __m128i*>(p);
    return hexBytes(_mm_loadu_si128(q), _mm_loadu_si128(q + 1), out);
}
#endif

#if defined(__x86_64__)
/// The hex digits of `in` (a byte each) in pairs as bytes into `out`, 64 digits in a step, up to a step that has
/// anything else; the count of bytes made.
__attribute__((target("avx2"))) std::size_t decodeHexBlocksAvx2(const char* in, std::size_t pairs, unsigned char* out)
{
    const __m256i zero = _mm256_set1_epi8('0'), nine = _mm256_set1_epi8(9), lower = _mm256_set1_epi8(0x20), a = _mm256_set1_epi8('a'),
                  five = _mm256_set1_epi8(5), ten = _mm256_set1_epi8(10);
    // In each pair the first digit is sixteen times its value: the two as one 16-bit sum.
    const __m256i weights = _mm256_set1_epi16(0x0110);
    std::size_t i = 0;
    for (; i + 32 <= pairs; i += 32) {
        __m256i half[2];
        __m256i good = _mm256_set1_epi8(-1);
        for (int k = 0; k < 2; ++k) {
            const __m256i c = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(in + 2 * i + 32 * k));
            const __m256i digit = _mm256_sub_epi8(c, zero), letter = _mm256_sub_epi8(_mm256_or_si256(c, lower), a);
            // At most a bound, unsigned: the smaller of the two is the byte itself.
            const __m256i isDigit = _mm256_cmpeq_epi8(_mm256_min_epu8(digit, nine), digit);
            const __m256i isLetter = _mm256_cmpeq_epi8(_mm256_min_epu8(letter, five), letter);
            good = _mm256_and_si256(good, _mm256_or_si256(isDigit, isLetter));
            half[k] = _mm256_maddubs_epi16(_mm256_blendv_epi8(_mm256_add_epi8(letter, ten), digit, isDigit), weights);
        }
        if (_mm256_movemask_epi8(good) != -1)
            break;
        // Packing takes the two halves of each side in turn: the middle quarters change places.
        _mm256_storeu_si256(reinterpret_cast<__m256i*>(out + i), _mm256_permute4x64_epi64(_mm256_packus_epi16(half[0], half[1]), 0xD8));
    }
    return i;
}

/// Whole steps of 32 bytes of `in` as 64 lower case hex digits each into `out`; the count of bytes taken.
__attribute__((target("avx2"))) std::size_t encodeHexBlocksAvx2(const char* in, std::size_t size, std::uint8_t* out)
{
    const __m256i digits = _mm256_broadcastsi128_si256(_mm_setr_epi8('0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'));
    const __m256i nibble = _mm256_set1_epi8(15);
    std::size_t i = 0;
    for (; i + 32 <= size; i += 32) {
        const __m256i b = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(in + i));
        const __m256i hi = _mm256_shuffle_epi8(digits, _mm256_and_si256(_mm256_srli_epi16(b, 4), nibble));
        const __m256i lo = _mm256_shuffle_epi8(digits, _mm256_and_si256(b, nibble));
        // Interleaved within each half of the 32 bytes: the first halves of both, then the second.
        const __m256i x = _mm256_unpacklo_epi8(hi, lo), y = _mm256_unpackhi_epi8(hi, lo);
        _mm256_storeu_si256(reinterpret_cast<__m256i*>(out + 2 * i), _mm256_permute2x128_si256(x, y, 0x20));
        _mm256_storeu_si256(reinterpret_cast<__m256i*>(out + 2 * i + 32), _mm256_permute2x128_si256(x, y, 0x31));
    }
    return i;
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
#elif defined(__x86_64__)
    if constexpr (sizeof(C) == 1) {
        if (shuffleLevel() == 2)
            i = decodeHexBlocksAvx2(reinterpret_cast<const char*>(in.data()), pairs, out);
    }
    // 32 characters to 16 bytes; a block with anything else goes to the loop below, which stops at it.
    for (; i + 16 <= pairs; i += 16) {
        __m128i bytes;
        if (!hexBlock(in.data() + 2 * i, bytes))
            break;
        _mm_storeu_si128(reinterpret_cast<__m128i*>(out + i), bytes);
    }
#endif
    for (; i < pairs; ++i) {
        // (Only the low byte of a unit counts, as in Node and Bun.)
        const int hi = hexDigit(in[2 * i] & 0xFF), lo = hexDigit(in[2 * i + 1] & 0xFF);
        if ((hi | lo) < 0)
            break;
        out[i] = static_cast<unsigned char>(hi * 16 + lo);
    }
    return i;
}

}  // namespace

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
#elif defined(__x86_64__)
    // A nibble's digit is '0' on from it, and 'a' - '0' - 10 more from ten on.
    if (shuffleLevel() == 2)
        i = encodeHexBlocksAvx2(in.data(), in.size(), out);
    const __m128i nibble = _mm_set1_epi8(15), nine = _mm_set1_epi8(9), zero = _mm_set1_epi8('0'), past = _mm_set1_epi8('a' - '0' - 10);
    for (; i + 16 <= in.size(); i += 16) {
        const __m128i b = _mm_loadu_si128(reinterpret_cast<const __m128i*>(in.data() + i));
        const __m128i hi = _mm_and_si128(_mm_srli_epi16(b, 4), nibble), lo = _mm_and_si128(b, nibble);
        const __m128i hiDigit = _mm_add_epi8(_mm_add_epi8(hi, zero), _mm_and_si128(_mm_cmpgt_epi8(hi, nine), past));
        const __m128i loDigit = _mm_add_epi8(_mm_add_epi8(lo, zero), _mm_and_si128(_mm_cmpgt_epi8(lo, nine), past));
        _mm_storeu_si128(reinterpret_cast<__m128i*>(out + 2 * i), _mm_unpacklo_epi8(hiDigit, loDigit));
        _mm_storeu_si128(reinterpret_cast<__m128i*>(out + 2 * i + 16), _mm_unpackhi_epi8(hiDigit, loDigit));
    }
#endif
    for (; i < in.size(); ++i) {
        const unsigned char b = static_cast<unsigned char>(in[i]);
        out[2 * i] = std::uint8_t(kDigits[b >> 4]);
        out[2 * i + 1] = std::uint8_t(kDigits[b & 15]);
    }
}

namespace {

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
#elif defined(__x86_64__)
/// For each sextet, what to add to it for its character, by a code worked out from it: 13 below 26, 0 below 52, then
/// 1 to 12.
__attribute__((target("ssse3"))) inline __m128i base64Offsets(const char* alphabet)
{
    return _mm_setr_epi8('a' - 26, '0' - 52, '0' - 52, '0' - 52, '0' - 52, '0' - 52, '0' - 52, '0' - 52, '0' - 52, '0' - 52,
                         '0' - 52, char(alphabet[62] - 62), char(alphabet[63] - 63), 'A', 0, 0);
}

/// 12 bytes, at the front of `in`, as 16 base64 characters.
__attribute__((target("ssse3"), always_inline)) inline __m128i base64Encode12(__m128i in, __m128i offsets)
{
    // Each three bytes into 32 bits as b1 b0 b2 b1, which puts the four sextets where two multiplies take them out.
    in = _mm_shuffle_epi8(in, _mm_setr_epi8(1, 0, 2, 1, 4, 3, 5, 4, 7, 6, 8, 7, 10, 9, 11, 10));
    const __m128i a = _mm_mulhi_epu16(_mm_and_si128(in, _mm_set1_epi32(0x0FC0FC00)), _mm_set1_epi32(0x04000040));
    const __m128i b = _mm_mullo_epi16(_mm_and_si128(in, _mm_set1_epi32(0x003F03F0)), _mm_set1_epi32(0x01000010));
    const __m128i six = _mm_or_si128(a, b);
    const __m128i code = _mm_or_si128(_mm_subs_epu8(six, _mm_set1_epi8(51)),
                                      _mm_and_si128(_mm_cmpgt_epi8(_mm_set1_epi8(26), six), _mm_set1_epi8(13)));
    return _mm_add_epi8(six, _mm_shuffle_epi8(offsets, code));
}

__attribute__((target("ssse3"))) std::size_t encodeBase64BlocksSsse3(const unsigned char* p, std::size_t size, const char* alphabet,
                                                                    std::uint8_t* o)
{
    const __m128i offsets = base64Offsets(alphabet);
    std::size_t i = 0;
    // 16 bytes are read for the 12 taken.
    for (; i + 16 <= size; i += 12, o += 16)
        _mm_storeu_si128(reinterpret_cast<__m128i*>(o), base64Encode12(_mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i)), offsets));
    return i;
}

__attribute__((target("avx2"))) std::size_t encodeBase64BlocksAvx2(const unsigned char* p, std::size_t size, const char* alphabet,
                                                                  std::uint8_t* o)
{
    const __m128i offsets = base64Offsets(alphabet);
    const __m256i offsets2 = _mm256_broadcastsi128_si256(offsets);
    std::size_t i = 0;
    // 12 bytes in each half, the same steps as base64Encode12 on both.
    for (; i + 28 <= size; i += 24, o += 32) {
        __m256i in = _mm256_inserti128_si256(_mm256_castsi128_si256(_mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i))),
                                             _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i + 12)), 1);
        in = _mm256_shuffle_epi8(in, _mm256_setr_epi8(1, 0, 2, 1, 4, 3, 5, 4, 7, 6, 8, 7, 10, 9, 11, 10, 1, 0, 2, 1, 4, 3, 5, 4, 7, 6, 8,
                                                      7, 10, 9, 11, 10));
        const __m256i a = _mm256_mulhi_epu16(_mm256_and_si256(in, _mm256_set1_epi32(0x0FC0FC00)), _mm256_set1_epi32(0x04000040));
        const __m256i b = _mm256_mullo_epi16(_mm256_and_si256(in, _mm256_set1_epi32(0x003F03F0)), _mm256_set1_epi32(0x01000010));
        const __m256i six = _mm256_or_si256(a, b);
        const __m256i code = _mm256_or_si256(_mm256_subs_epu8(six, _mm256_set1_epi8(51)),
                                             _mm256_and_si256(_mm256_cmpgt_epi8(_mm256_set1_epi8(26), six), _mm256_set1_epi8(13)));
        _mm256_storeu_si256(reinterpret_cast<__m256i*>(o), _mm256_add_epi8(six, _mm256_shuffle_epi8(offsets2, code)));
    }
    for (; i + 16 <= size; i += 12, o += 16)
        _mm_storeu_si128(reinterpret_cast<__m128i*>(o), base64Encode12(_mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i)), offsets));
    return i;
}

/// Whole groups of 12 bytes as 16 base64 characters (a byte each), while 16 bytes are left to read; the count of bytes taken.
std::size_t encodeBase64Blocks(const unsigned char* p, std::size_t size, const char* alphabet, std::uint8_t* o)
{
    const int level = shuffleLevel();
    return level == 2 ? encodeBase64BlocksAvx2(p, size, alphabet, o) : level == 1 ? encodeBase64BlocksSsse3(p, size, alphabet, o) : 0;
}

/// 64 characters at `p` as four vectors of 16 bytes; false when a unit is above 127. (A byte above 127 is not a digit,
/// which the blocks find out.)
inline bool base64Load(const char16_t* p, __m128i c[4])
{
    const auto* q = reinterpret_cast<const __m128i*>(p);
    __m128i u[8], wide = _mm_setzero_si128();
    for (int k = 0; k < 8; ++k) {
        u[k] = _mm_loadu_si128(q + k);
        wide = _mm_or_si128(wide, u[k]);
    }
    // Packing saturates, so the units are known to be below 0x80 first.
    if (_mm_movemask_epi8(_mm_cmpeq_epi16(_mm_and_si128(wide, _mm_set1_epi16(std::int16_t(0xFF80))), _mm_setzero_si128())) != 0xFFFF)
        return false;
    for (int k = 0; k < 4; ++k)
        c[k] = _mm_packus_epi16(u[2 * k], u[2 * k + 1]);
    return true;
}
inline bool base64Load(const char* p, __m128i c[4])
{
    const auto* q = reinterpret_cast<const __m128i*>(p);
    for (int k = 0; k < 4; ++k)
        c[k] = _mm_loadu_si128(q + k);
    return true;
}

// The digits of both alphabets by their high and low nibbles: a character is one when the two tables have no bit in
// common for it. The bits are the rows 0x2_ (+ - /), 0x3_ (0-9), 0x4_ and 0x6_ (all but the first), 0x5_ (P-Z, _)
// and 0x7_ (p-z); a set bit for a low nibble is a row it is not a digit in. A digit's value is the character plus
// what its row adds, with - / and _ put right after.
#define PECHKA_BASE64_LOW 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x03, 0x1A, 0x1B, 0x1A, 0x1B, 0x12
#define PECHKA_BASE64_HIGH -1, -1, 0x01, 0x02, 0x04, 0x08, 0x04, 0x10, -1, -1, -1, -1, -1, -1, -1, -1
#define PECHKA_BASE64_ADD 0, 0, 62 - '+', 52 - '0', -'A', -'A', 26 - 'a', 26 - 'a', 0, 0, 0, 0, 0, 0, 0, 0

/// 64 sextets, 16 to a vector, as 48 bytes into `out`.
__attribute__((target("ssse3"), always_inline)) inline void base64Store(const __m128i v[4], unsigned char* out)
{
    __m128i w[4];
    for (int k = 0; k < 4; ++k) {
        // Two sextets into 12 bits, two of those into 24, and their three bytes high one first.
        const __m128i pairs = _mm_maddubs_epi16(v[k], _mm_set1_epi32(0x01400140));
        w[k] = _mm_shuffle_epi8(_mm_madd_epi16(pairs, _mm_set1_epi32(0x00011000)),
                                _mm_setr_epi8(2, 1, 0, 6, 5, 4, 10, 9, 8, 14, 13, 12, -1, -1, -1, -1));
    }
    auto* o = reinterpret_cast<__m128i*>(out);
    _mm_storeu_si128(o, _mm_or_si128(w[0], _mm_slli_si128(w[1], 12)));
    _mm_storeu_si128(o + 1, _mm_or_si128(_mm_srli_si128(w[1], 4), _mm_slli_si128(w[2], 8)));
    _mm_storeu_si128(o + 2, _mm_or_si128(_mm_srli_si128(w[2], 8), _mm_slli_si128(w[3], 4)));
}

template <class C>
__attribute__((target("ssse3"))) std::size_t decodeBase64BlocksSsse3(const C* in, std::size_t n, unsigned char* out)
{
    const __m128i lowBits = _mm_setr_epi8(PECHKA_BASE64_LOW), highBits = _mm_setr_epi8(PECHKA_BASE64_HIGH),
                  add = _mm_setr_epi8(PECHKA_BASE64_ADD), nibble = _mm_set1_epi8(15);
    std::size_t i = 0;
    for (; i + 64 <= n; i += 64, out += 48) {
        __m128i c[4];
        if (!base64Load(in + i, c))
            break;
        __m128i v[4], bad = _mm_setzero_si128();
        for (int k = 0; k < 4; ++k) {
            const __m128i high = _mm_and_si128(_mm_srli_epi16(c[k], 4), nibble), low = _mm_and_si128(c[k], nibble);
            bad = _mm_or_si128(bad, _mm_and_si128(_mm_shuffle_epi8(lowBits, low), _mm_shuffle_epi8(highBits, high)));
            __m128i plus = _mm_shuffle_epi8(add, high);
            plus = _mm_add_epi8(plus, _mm_and_si128(_mm_cmpeq_epi8(c[k], _mm_set1_epi8('-')), _mm_set1_epi8(-2)));
            plus = _mm_add_epi8(plus, _mm_and_si128(_mm_cmpeq_epi8(c[k], _mm_set1_epi8('/')), _mm_set1_epi8(-3)));
            plus = _mm_add_epi8(plus, _mm_and_si128(_mm_cmpeq_epi8(c[k], _mm_set1_epi8('_')), _mm_set1_epi8(63 - '_' + 'A')));
            v[k] = _mm_add_epi8(c[k], plus);
        }
        if (_mm_movemask_epi8(_mm_cmpeq_epi8(bad, _mm_setzero_si128())) != 0xFFFF)
            break;
        base64Store(v, out);
    }
    return i;
}

/// 64 characters at `p` as two vectors of 32 bytes; false when a unit is above 127.
__attribute__((target("avx2"))) inline bool base64LoadWide(const char16_t* p, __m256i c[2])
{
    const auto* q = reinterpret_cast<const __m256i*>(p);
    const __m256i a = _mm256_loadu_si256(q), b = _mm256_loadu_si256(q + 1), d = _mm256_loadu_si256(q + 2), e = _mm256_loadu_si256(q + 3);
    const __m256i wide = _mm256_or_si256(_mm256_or_si256(a, b), _mm256_or_si256(d, e));
    if (!_mm256_testz_si256(wide, _mm256_set1_epi16(std::int16_t(0xFF80))))
        return false;
    // Packing works in the halves, so the quarters come out of order: the middle two swap back.
    c[0] = _mm256_permute4x64_epi64(_mm256_packus_epi16(a, b), 0xD8);
    c[1] = _mm256_permute4x64_epi64(_mm256_packus_epi16(d, e), 0xD8);
    return true;
}
__attribute__((target("avx2"))) inline bool base64LoadWide(const char* p, __m256i c[2])
{
    const auto* q = reinterpret_cast<const __m256i*>(p);
    c[0] = _mm256_loadu_si256(q);
    c[1] = _mm256_loadu_si256(q + 1);
    return true;
}

template <class C>
__attribute__((target("avx2"))) std::size_t decodeBase64BlocksAvx2(const C* in, std::size_t n, unsigned char* out)
{
    const __m256i lowBits = _mm256_setr_epi8(PECHKA_BASE64_LOW, PECHKA_BASE64_LOW),
                  highBits = _mm256_setr_epi8(PECHKA_BASE64_HIGH, PECHKA_BASE64_HIGH),
                  add = _mm256_setr_epi8(PECHKA_BASE64_ADD, PECHKA_BASE64_ADD), nibble = _mm256_set1_epi8(15);
    std::size_t i = 0;
    for (; i + 64 <= n; i += 64, out += 48) {
        __m256i c[2];
        if (!base64LoadWide(in + i, c))
            break;
        __m256i v[2], bad = _mm256_setzero_si256();
        for (int k = 0; k < 2; ++k) {
            const __m256i high = _mm256_and_si256(_mm256_srli_epi16(c[k], 4), nibble), low = _mm256_and_si256(c[k], nibble);
            bad = _mm256_or_si256(bad, _mm256_and_si256(_mm256_shuffle_epi8(lowBits, low), _mm256_shuffle_epi8(highBits, high)));
            __m256i plus = _mm256_shuffle_epi8(add, high);
            plus = _mm256_add_epi8(plus, _mm256_and_si256(_mm256_cmpeq_epi8(c[k], _mm256_set1_epi8('-')), _mm256_set1_epi8(-2)));
            plus = _mm256_add_epi8(plus, _mm256_and_si256(_mm256_cmpeq_epi8(c[k], _mm256_set1_epi8('/')), _mm256_set1_epi8(-3)));
            plus = _mm256_add_epi8(plus, _mm256_and_si256(_mm256_cmpeq_epi8(c[k], _mm256_set1_epi8('_')), _mm256_set1_epi8(63 - '_' + 'A')));
            v[k] = _mm256_add_epi8(c[k], plus);
        }
        if (!_mm256_testz_si256(bad, bad))
            break;
        const __m128i halves[4] = {_mm256_castsi256_si128(v[0]), _mm256_extracti128_si256(v[0], 1), _mm256_castsi256_si128(v[1]),
                                   _mm256_extracti128_si256(v[1], 1)};
        base64Store(halves, out);
    }
    return i;
}
#undef PECHKA_BASE64_LOW
#undef PECHKA_BASE64_HIGH
#undef PECHKA_BASE64_ADD

/// Whole groups of 64 base64 digits (either alphabet) as 48 bytes each, up to the first group with any other
/// character; the count of characters taken. (The digits are told by the shuffles above, not by `table`.)
template <class C>
std::size_t decodeBase64Blocks(const C* in, std::size_t n, const signed char* table, unsigned char* out)
{
    (void)table;
    const int level = shuffleLevel();
    return level == 2 ? decodeBase64BlocksAvx2(in, n, out) : level == 1 ? decodeBase64BlocksSsse3(in, n, out) : 0;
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
#if defined(__aarch64__) || defined(__x86_64__)
    unsigned slow = 0;  // characters to take one group at a time before the blocks are tried again
#endif
    while (i < n) {
#if defined(__aarch64__) || defined(__x86_64__)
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

}  // namespace

void encodeBase64Into(std::string_view in, bool url, std::uint8_t* out)
{
    const char* alphabet = url ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
                               : "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const auto* p = reinterpret_cast<const unsigned char*>(in.data());
    const std::size_t whole = in.size() / 3 * 3;
    std::uint8_t* o = out;
    std::size_t i = 0;
#if defined(__aarch64__) || defined(__x86_64__)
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

namespace {

/// A string argument as bytes when it is kept so (`Value::latin1`), else as its UTF-16 units; a value that is no
/// string as the units of its text, in `owned`.
/// The last place at or before `from` where `needle` (not empty, no longer than `hay`) begins in `hay`, or npos.
std::size_t findLast(std::string_view hay, std::string_view needle, std::size_t from)
{
    // The places where it may begin are those before `end`; its first byte is looked for backwards among them.
    std::size_t end = std::min(from, hay.size() - needle.size()) + 1;
    const char first = needle[0];
    while (end > 0) {
#if defined(__linux__)
        const void* hit = ::memrchr(hay.data(), static_cast<unsigned char>(first), end);
        if (!hit)
            break;
        const std::size_t i = std::size_t(static_cast<const char*>(hit) - hay.data());
#else
        std::size_t i = end;
        while (i > 0 && hay[i - 1] != first)
            --i;
        if (i == 0)
            break;
        --i;
#endif
        if (needle.size() == 1 || std::memcmp(hay.data() + i + 1, needle.data() + 1, needle.size() - 1) == 0)
            return i;
        end = i;
    }
    return std::string_view::npos;
}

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

/// Whether `s` is an IPv4 address: four numbers up to 255 without zeros before them.
bool isIpv4(std::string_view s) noexcept
{
    std::size_t i = 0;
    for (int part = 0; part < 4; ++part) {
        if (part && (i == s.size() || s[i++] != '.'))
            return false;
        const std::size_t from = i;
        unsigned v = 0;
        for (; i < s.size() && i < from + 3 && s[i] >= '0' && s[i] <= '9'; ++i)
            v = v * 10 + unsigned(s[i] - '0');
        if (i == from || v > 255 || (s[from] == '0' && i > from + 1))
            return false;
    }
    return i == s.size();
}

/// Whether `s` is an IPv6 address: eight groups, "::" for one or more of zeros, an IPv4 address in place of the last two, and
/// a zone ("%eth0") or none.
bool isIpv6(std::string_view s) noexcept
{
    if (const std::size_t zone = s.find('%'); zone != std::string_view::npos) {
        if (zone + 1 == s.size())
            return false;
        for (const char c : s.substr(zone + 1))
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-' || c == '.' || c == ':'))
                return false;
        s = s.substr(0, zone);
    }
    int groups = 0;
    bool gap = false;
    std::size_t i = 0;
    if (s.size() >= 2 && s[0] == ':' && s[1] == ':') {
        gap = true;
        i = 2;
    }
    while (i < s.size()) {
        const std::size_t from = i;
        while (i < s.size() && i < from + 4 && ((s[i] >= '0' && s[i] <= '9') || ((s[i] | 0x20) >= 'a' && (s[i] | 0x20) <= 'f')))
            ++i;
        if (i < s.size() && s[i] == '.') {
            groups += 2;
            return isIpv4(s.substr(from)) && (gap ? groups < 8 : groups == 8);
        }
        if (i == from)
            return false;
        ++groups;
        if (i == s.size())
            break;
        if (s[i++] != ':' || i == s.size())
            return false;
        if (s[i] == ':') {
            if (gap)
                return false;
            gap = true;
            ++i;
        }
    }
    return gap ? groups < 8 : groups == 8;
}

int ipKind(std::string_view s) noexcept { return isIpv4(s) ? 4 : isIpv6(s) ? 6 : 0; }

/// Whether `s` is an HTTP token of one character or more.
template <class C>
bool isToken(const C* s, std::size_t n) noexcept
{
    constexpr std::uint64_t kLow = 0x03FF6CFA00000000, kHigh = 0x57FFFFFFC7FFFFFE;  // (!#$%&'*+-.0-9 and A-Z^_`a-z|~)
    std::uint64_t ok = n != 0;
    std::size_t i = 0;
#if defined(__aarch64__)
    // Eight at a time, the last ones once more: in `kRows` a bit for each half of 16 characters that has this lower digit.
    if (n >= 8) {
        static constexpr std::uint8_t kRows[16] = {0xE8, 0xFC, 0xF8, 0xFC, 0xFC, 0xFC, 0xFC, 0xFC, 0xF8, 0xF8, 0xF4, 0x54, 0xD0, 0x54, 0xF4, 0x70};
        static constexpr std::uint8_t kBits[16] = {1, 2, 4, 8, 16, 32, 64, 128};
        const auto eight = [s](std::size_t at) {
            if constexpr (sizeof(C) == 1)
                return vld1_u8(reinterpret_cast<const std::uint8_t*>(s + at));
            else
                return vqmovn_u16(vld1q_u16(reinterpret_cast<const std::uint16_t*>(s + at)));
        };
        const uint8x16_t rows = vld1q_u8(kRows), bits = vld1q_u8(kBits);
        for (;; i += 8) {
            const uint8x8_t c = eight(std::min(i, n - 8));
            if (vminv_u8(vtst_u8(vqtbl1_u8(rows, vand_u8(c, vdup_n_u8(15))), vqtbl1_u8(bits, vshr_n_u8(c, 4)))) == 0)
                return false;
            if (i + 8 >= n)
                return true;
        }
    }
#endif
    for (; i < n; ++i) {
        const std::uint32_t c = std::make_unsigned_t<C>(s[i]);
        ok &= c < 64 ? kLow >> c : c < 128 ? kHigh >> (c - 64) : 0;
    }
    return ok & 1;
}

/// Text that a native puts together: on the stack as long as it is short.
class UnitText
{
public:
    explicit UnitText(std::size_t most)
    {
        if (most > std::size(near_)) {
            far_.reset(new char16_t[most]);
            data = far_.get();
        }
    }
    void add(std::u16string_view s) noexcept
    {
        std::copy(s.begin(), s.end(), data + size);
        size += s.size();
    }
    std::u16string_view view(std::size_t from = 0) const noexcept { return {data + from, size - from}; }

    char16_t* data = near_;
    std::size_t size = 0;

private:
    char16_t near_[512];
    std::unique_ptr<char16_t[]> far_;
};

/// `s` as a string: `was` when that has the same characters.
Value unitString(script::Context& ctx, std::u16string_view s, const Value& was = Value())
{
    if (const std::u16string_view old = was.units(); old.size() == s.size() && !std::memcmp(old.data(), s.data(), 2 * s.size()) && was.isString())
        return was;
    return ctx.strFill(s.size(), [&](char16_t* out) { std::copy(s.begin(), s.end(), out); });
}

/// Whether an absolute path has no empty segment, none that begins with a dot, and no "/" at its end.
bool isNormal(std::u16string_view path) noexcept
{
    unsigned other = path.back() == u'/';
    for (std::size_t i = 0; i + 1 < path.size(); ++i)
        other |= unsigned(path[i] == u'/') & (unsigned(path[i + 1] == u'/') | unsigned(path[i + 1] == u'.'));
    return !other;
}

/// A POSIX path without empty segments, "." and "..", in its place; a relative one keeps each ".." that nothing is left of to
/// go up from.
void makeNormal(UnitText& path) noexcept
{
    char16_t* const p = path.data;
    const std::size_t size = path.size, root = size && p[0] == u'/';
    std::size_t to = root, fixed = root;  // (what is before `fixed` no ".." takes away)
    for (std::size_t from = root; from < size;) {
        std::size_t end = from;
        while (end < size && p[end] != u'/')
            ++end;
        const std::size_t n = end - from;
        const bool up = n == 2 && p[from] == u'.' && p[from + 1] == u'.';
        if (up && to > fixed) {
            while (to > fixed && p[to - 1] != u'/')
                --to;
            if (to > fixed)
                --to;
        } else if (n && !(n == 1 && p[from] == u'.') && !(up && root)) {
            if (to > root)
                p[to++] = u'/';
            if (to != from)
                std::copy(p + from, p + end, p + to);
            to += n;
            if (up)
                fixed = to;
        }
        from = end + 1;
    }
    path.size = to;
}

/// The strings `args` from `from` on, with a "/" after each that is not empty. False: one is no string.
bool joinPaths(const CallInfo& ci, std::size_t from, UnitText& out)
{
    for (std::size_t i = from; i < ci.size(); ++i) {
        if (!ci.arg(i).isString())
            return false;
        if (const std::u16string_view s = ci.arg(i).units(); !s.empty()) {
            out.add(s);
            out.data[out.size++] = u'/';
        }
    }
    return true;
}

std::size_t pathRoom(const CallInfo& ci)
{
    std::size_t n = 0;
    for (std::size_t i = 0; i < ci.size(); ++i)
        n += ci.arg(i).stringLength() + 1;
    return n;
}

/// The text of bytes that should be UTF-8.
Value utf8Text(script::Context& ctx, std::string_view in)
{
    if (isAscii(in))
        return asciiString(ctx, in);
    if (Value text; validUtf8Value(ctx, in, text))
        return text;
    std::string out, pending;
    sanitizeUtf8(in, out, false, false, &pending);
    return validUtf8String(ctx, out);
}

/// One entry of a multipart/form-data body: views of it.
struct FormPart
{
    std::string_view name, file, type, body;
    bool isFile = false;
};

std::string_view trimmed(std::string_view s, std::string_view what)
{
    const std::size_t from = s.find_first_not_of(what);
    return from == std::string_view::npos ? std::string_view() : s.substr(from, s.find_last_not_of(what) - from + 1);
}

bool sameName(std::string_view s, std::string_view lower)
{
    return s.size() == lower.size() && std::equal(s.begin(), s.end(), lower.begin(), [](char a, char b) { return (a >= 'A' && a <= 'Z' ? char(a + 32) : a) == b; });
}

/// The parameters of a Content-Disposition line: `form-data; name="a"; filename="b"`.
void dispositionOf(std::string_view value, FormPart& part)
{
    constexpr std::string_view kKind = "form-data;";
    value = trimmed(value, " ");
    if (value.substr(0, kKind.size()) == kKind)
        value = trimmed(value.substr(kKind.size()), " ");
    for (std::size_t eq; (eq = value.find('=')) != std::string_view::npos;) {
        const std::string_view key = trimmed(value.substr(0, eq), " ;");
        value.remove_prefix(eq + 1);
        if (!value.empty() && value.front() == '"')
            value.remove_prefix(1);
        // Up to the next quote; \" is no end.
        std::size_t end = 0;
        while (end < value.size() && value[end] != '"')
            end += value[end] == '\\' && end + 1 < value.size() && value[end + 1] == '"' ? 2 : 1;
        end = std::min(end, value.size());
        const std::string_view text = value.substr(0, end);
        value.remove_prefix(std::min(end + 1, value.size()));
        if (sameName(key, "name")) {
            part.name = text;
        } else if (sameName(key, "filename")) {
            part.file = text;
            part.isFile = true;
        }
        if (!part.name.empty() && part.isFile)
            return;
        const std::size_t next = value.find(';');
        if (next == std::string_view::npos)
            return;
        value.remove_prefix(next + 1);
    }
}

/// Takes a multipart/form-data body apart, as Bun does it. Null, or what is wrong with it.
const char* parseMultipart(std::string_view in, const std::string& boundary, std::vector<FormPart>& out)
{
    const std::string separator = "--" + boundary + "\r\n";
    const std::size_t last = in.rfind("--" + boundary + "--");
    if (last == std::string_view::npos)
        return "missing final boundary";
    in = in.substr(0, last);
    std::size_t at = in.find(separator);
    while (at != std::string_view::npos) {
        at += separator.size();
        const std::size_t next = in.find(separator, at);
        std::string_view part = in.substr(at, next == std::string_view::npos ? next : next - at);
        at = next;
        const std::size_t end = part.find("\r\n\r\n");
        if (end == std::string_view::npos)
            return "is missing header end";
        std::string_view head = part.substr(0, end);
        FormPart entry;
        entry.body = part.substr(end + 4);
        if (entry.body.size() >= 2 && entry.body.substr(entry.body.size() - 2) == "\r\n")
            entry.body.remove_suffix(2);
        do {
            const std::size_t lineEnd = std::min(head.find("\r\n"), head.size());
            const std::string_view line = head.substr(0, lineEnd);
            head.remove_prefix(std::min(lineEnd + 2, head.size()));
            const std::size_t colon = line.find(':');
            if (colon == std::string_view::npos)
                return "is missing header colon separator";
            const std::string_view key = line.substr(0, colon), value = line.substr(colon + 1);
            if (sameName(key, "content-disposition"))
                dispositionOf(value, entry);
            else if (entry.type.empty() && sameName(key, "content-type"))
                entry.type = trimmed(value, "; \t");
        } while (!head.empty());
        if (!entry.name.empty())
            out.push_back(entry);
    }
    return nullptr;
}

/// `text` of an application/x-www-form-urlencoded string: "+" is a space, and %XX a byte of UTF-8.
Value formPart(script::Context& ctx, std::u16string_view text)
{
    const auto isPlain = [](char16_t c) { return c != u'%' && (c & 0xF800) != 0xD800; };
    if (std::all_of(text.begin(), text.end(), isPlain))
        return ctx.strFill(text.size(), [&](char16_t* out) {
            for (std::size_t i = 0; i < text.size(); ++i)
                out[i] = text[i] == u'+' ? u' ' : text[i];
        });
    std::string bytes;
    bytes.reserve(text.size() + 16);
    eachUnitCodePoint(text, [&](std::uint32_t cp) {
        if (cp < 0x80) {
            bytes += cp == '+' ? ' ' : char(cp);
        } else if (cp < 0x800) {
            bytes += {char(0xC0 | (cp >> 6)), char(0x80 | (cp & 0x3F))};
        } else if (cp < 0x10000) {
            bytes += {char(0xE0 | (cp >> 12)), char(0x80 | ((cp >> 6) & 0x3F)), char(0x80 | (cp & 0x3F))};
        } else {
            bytes += {char(0xF0 | (cp >> 18)), char(0x80 | ((cp >> 12) & 0x3F)), char(0x80 | ((cp >> 6) & 0x3F)), char(0x80 | (cp & 0x3F))};
        }
    });
    std::size_t to = 0;
    for (std::size_t i = 0; i < bytes.size(); ++i) {
        if (bytes[i] == '%' && i + 2 < bytes.size()) {
            const int hi = hexDigit(static_cast<unsigned char>(bytes[i + 1])), lo = hexDigit(static_cast<unsigned char>(bytes[i + 2]));
            if (hi >= 0 && lo >= 0) {
                bytes[to++] = char(hi << 4 | lo);
                i += 2;
                continue;
            }
        }
        bytes[to++] = bytes[i];
    }
    return utf8String(ctx, std::string_view(bytes.data(), to));
}

/// `text` as application/x-www-form-urlencoded has it, at the end of `out`.
void addFormText(std::u16string_view text, std::string& out)
{
    static constexpr auto kStays = [] {
        std::array<bool, 128> t{};
        for (const char c : std::string_view("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"))
            t[std::size_t(c)] = true;
        return t;
    }();
    char near[1152];  // (a unit gives at most three bytes, and a byte three characters)
    std::unique_ptr<char[]> far;
    if (text.size() > sizeof near / 9)
        far.reset(new char[text.size() * 9]);
    char* const start = far ? far.get() : near;
    char* o = start;
    const auto addByte = [&](std::uint32_t b) {
        *o++ = '%';
        *o++ = "0123456789ABCDEF"[b >> 4];
        *o++ = "0123456789ABCDEF"[b & 15];
    };
    eachUnitCodePoint(text, [&](std::uint32_t cp) {
        if (cp < 0x80) {
            if (kStays[cp] || cp == ' ')
                *o++ = cp == ' ' ? '+' : char(cp);
            else
                addByte(cp);
            return;
        }
        if (cp < 0x800) {
            addByte(0xC0 | (cp >> 6));
        } else {
            if (cp < 0x10000) {
                addByte(0xE0 | (cp >> 12));
            } else {
                addByte(0xF0 | (cp >> 18));
                addByte(0x80 | ((cp >> 12) & 0x3F));
            }
            addByte(0x80 | ((cp >> 6) & 0x3F));
        }
        addByte(0x80 | (cp & 0x3F));
    });
    out.append(start, std::size_t(o - start));
}

}  // namespace

script::Value utf8String(script::Context& ctx, std::string_view bytes)
{
    if (isAscii(bytes))
        return asciiString(ctx, bytes);
    Value text;
    if (validUtf8Value(ctx, bytes, text))
        return text;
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
        // Text kept as Latin-1 is written from its bytes (not widened to UTF-16 first, which would keep twice its length
        // beside the string); a long string of units or a rope is written from its cells as they are (a rope not
        // joined); a short one from its units.
        if (const std::string_view bytes = arg.latin1(); bytes.data()) {
            Value u8 = newBytes(ctx, latin1Utf8Size(bytes), proto);
            if (bytes.size() >= kLatin1Short)
                arg.putUtf8(reinterpret_cast<char*>(u8.bytes().data));
            else if (!bytes.empty())
                latin1ToUtf8(bytes, reinterpret_cast<char*>(u8.bytes().data));
            return u8;
        }
        if (const std::size_t length = arg.stringLength(); length >= 256) {
            if (char room[4096]; length * 3 <= sizeof room) {  // (a copy costs less than to count first)
                const std::size_t size = std::size_t(arg.putUtf8(room) - room);
                if (size != length)
                    wellFormUtf8InPlace(room, size);
                return bytesValue(ctx, room, size, proto);
            }
            const std::size_t size = arg.utf8Length();
            Value u8 = newBytes(ctx, size, proto);
            char* const start = reinterpret_cast<char*>(u8.bytes().data);
            arg.putUtf8(start);
            if (size != arg.stringLength())  // (all ASCII otherwise: no surrogate to look for)
                wellFormUtf8InPlace(start, size);
            return u8;
        }
        const std::u16string_view in = arg.units();
        if (isAsciiUnits(in)) {  // (the common case) narrowed unit for unit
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
        const Value::Bytes b = ci.arg(1).bytes();
        const std::size_t at = std::size_t(ci.arg(2).toDouble());
        if (at > b.size || b.size - at < ci.arg(0).stringLength() * 3)
            ci.fail(script::ErrorCode::RangeError, "writeUtf8: no room");
        std::uint8_t* const start = b.data + at;
        if (const std::string_view bytes = ci.arg(0).latin1(); bytes.data()) {
            // kept as bytes: written from them, not widened to UTF-16 first
            char* const to = reinterpret_cast<char*>(start);
            return Value(double((bytes.size() < kLatin1Short ? latin1ToUtf8(bytes, to) : ci.arg(0).putUtf8(to)) - to));
        }
        const std::u16string_view in = ci.arg(0).units();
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
        return Value(double(s.utf8Length()));  // (a surrogate with no partner: three bytes, as U+FFFD)
    }, 1);
    // escapeHtml(string): the string itself when it has none of & < > " '
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        const char16_t* units;
        const char* bytes;
        std::size_t size;
        if (!call.text(0, units, bytes, size) || (bytes ? hasHtmlSpecial(std::string_view(bytes, size)) : hasHtmlSpecial(std::u16string_view(units, size))))
            return 0;
        return call.argument(0);
    }>(ctx, text, "escapeHtml", [&ctx](CallInfo& ci) -> Value {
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
    // parseUrl(text, base, toAscii, places) -> the text of the URL, its places in the Uint32Array `places`; null: it is none.
    // toAscii(domain) is asked for a domain that is not all ASCII, and answers null for one that has no such form.
    // setUrl(href, part, value, toAscii, places) -> that with one part (`url::Part`) set
    struct AsciiDomains final : url::Domains
    {
        const Value& ask;
        explicit AsciiDomains(const Value& f) : ask(f) {}
        bool toAscii(std::u16string_view domain, std::u16string& out) override
        {
            const Value made = ask.call({ask.context()->strFill(domain.size(), [&](char16_t* to) { std::copy(domain.begin(), domain.end(), to); })});
            out = made.units();
            return made.isString();
        }
    };
    const auto placesOf = [](const Value& v) -> url::Places& { return *reinterpret_cast<url::Places*>(v.bytes().data); };
    def(ctx, text, "parseUrl", [&ctx, placesOf](CallInfo& ci) -> Value {
        AsciiDomains domains(ci.arg(2));
        const std::u16string_view in = ci.arg(0).units();
        const std::string_view href = url::parse(in, ci.arg(1).isString() ? ci.arg(1).units() : std::u16string_view(), domains, placesOf(ci.arg(3)));
        if (!href.data())
            return Value::null();
        if (href.size() == in.size()) {
            unsigned differs = 0;
            for (std::size_t i = 0; i < in.size(); ++i)
                differs |= unsigned(static_cast<unsigned char>(href[i])) ^ in[i];
            if (!differs)
                return ci.arg(0);
        }
        return asciiString(ctx, href);
    }, 4);
    def(ctx, text, "setUrl", [&ctx, placesOf](CallInfo& ci) -> Value {
        AsciiDomains domains(ci.arg(3));
        return asciiString(ctx, url::set(ci.arg(0).units(), url::Part(ci.arg(1).toInt()), ci.arg(2).units(), domains, placesOf(ci.arg(4))));
    }, 5);
    // The functions of path.posix, on any strings; undefined when one is no string.
    // joinPaths(...paths), and normalPath(path): normal, with a "/" at the end when it had one
    def(ctx, text, "joinPaths", [&ctx](CallInfo& ci) -> Value {
        UnitText path(pathRoom(ci));
        if (!joinPaths(ci, 0, path))
            return Value::undefined();
        path.size -= path.size != 0;
        const bool open = path.size && path.data[path.size - 1] == u'/';
        makeNormal(path);
        if (!path.size)
            return ctx.str(open ? "./" : ".");
        if (open && path.view() != u"/")
            path.data[path.size++] = u'/';
        return unitString(ctx, path.view(), ci.arg(0));
    }, 1);
    // windowsTail(path, from, above): what follows the root of a Windows path, normal; "..", when `above`, stays at its begin
    def(ctx, text, "windowsTail", [&ctx](CallInfo& ci) -> Value {
        std::u16string_view s = ci.arg(0).units();
        s.remove_prefix(std::min(std::size_t(ci.arg(1).toInt()), s.size()));
        UnitText path(s.size() + 1);
        const auto isSeparator = [](char16_t c) { return c == u'/' || c == u'\\'; };
        while (!s.empty() && isSeparator(s.front()))
            s.remove_prefix(1);
        const std::size_t root = !ci.arg(2).toBool();
        if (root)
            path.add(u"/");
        for (const char16_t c : s)
            path.data[path.size++] = isSeparator(c) ? u'/' : c;
        makeNormal(path);
        std::replace(path.data, path.data + path.size, u'/', u'\\');
        return unitString(ctx, path.view(root), ci.arg(0));
    }, 3);
    // resolvePaths(...paths): the absolute one that the last absolute path and those after it give; undefined also when none is
    def(ctx, text, "resolvePaths", [&ctx](CallInfo& ci) -> Value {
        std::size_t first = ci.size();
        for (bool found = false; !found;) {
            if (!first || !ci.arg(first - 1).isString())
                return Value::undefined();
            const std::u16string_view s = ci.arg(--first).units();
            found = !s.empty() && s[0] == u'/';
        }
        UnitText path(pathRoom(ci));
        joinPaths(ci, first, path);
        makeNormal(path);
        return unitString(ctx, path.view(), ci.arg(first));
    }, 1);
    // relativePath(from, to): undefined also when one is not absolute
    def(ctx, text, "relativePath", [&ctx](CallInfo& ci) -> Value {
        const Value *const from = ci.args().data(), *const to = from + 1;
        std::u16string_view a = from->units(), b = to->units();
        if (a.empty() || a[0] != u'/' || b.empty() || b[0] != u'/')
            return Value::undefined();
        // (A path that is normal already is read where it is.)
        UnitText ours(a.size()), theirs(b.size());
        for (auto [view, own] : {std::pair(&a, &ours), std::pair(&b, &theirs)}) {
            if (!isNormal(*view)) {
                own->add(*view);
                makeNormal(*own);
                *view = own->view();
            }
            view->remove_prefix(1);
        }
        if (a == b)
            return ctx.str("");
        // The segments both begin with; then up from what is left of `a`, and down into what is left of `b`.
        std::size_t same = 0, i = 0;
        while (i < a.size() && i < b.size() && a[i] == b[i])
            if (a[i++] == u'/')
                same = i;
        if ((i == a.size() || a[i] == u'/') && (i == b.size() || b[i] == u'/') && i)
            same = i;
        UnitText out(2 * a.size() + b.size() + 3);  // (a segment and its "/", two units at least, give three)
        for (std::size_t at = same + (same && same < a.size() && a[same] == u'/'); at < a.size(); ++at) {
            out.add(out.size ? std::u16string_view(u"/..") : std::u16string_view(u".."));
            at = std::min(a.find(u'/', at), a.size());
        }
        if (std::u16string_view down = b.substr(same); !down.empty()) {
            if (down[0] == u'/')
                down.remove_prefix(1);
            if (out.size)
                out.data[out.size++] = u'/';
            out.add(down);
        }
        return unitString(ctx, out.view());
    }, 2);
    // formPairs(text) -> [name, value, name, value, ...]; formText(that) -> text
    def(ctx, text, "formPairs", [&ctx](CallInfo& ci) -> Value {
        std::u16string_view in = ci.arg(0).units();
        std::vector<Value> out;
        out.reserve(8);
        while (!in.empty()) {
            const std::size_t end = std::min(in.find(u'&'), in.size());
            const std::u16string_view part = in.substr(0, end);
            in.remove_prefix(std::min(end + 1, in.size()));
            if (part.empty())
                continue;
            const std::size_t eq = std::min(part.find(u'='), part.size());
            out.push_back(formPart(ctx, part.substr(0, eq)));
            out.push_back(formPart(ctx, part.substr(std::min(eq + 1, part.size()))));
        }
        return ctx.array(out.data(), out.size());
    }, 1);
    def(ctx, text, "formText", [&ctx](CallInfo& ci) -> Value {
        std::string out;
        Value some[16];
        for (std::uint32_t from = 0;; from += 16) {
            const std::uint32_t length = ci.arg(0).elements(some, 16, from);
            for (std::uint32_t i = from; i < std::min(length, from + 16); ++i) {
                if (i)
                    out += i & 1 ? '=' : '&';
                addFormText(some[i - from].units(), out);
            }
            if (length <= from + 16)
                break;
        }
        return asciiString(ctx, out);
    }, 1);
    // parseMultipart(view, boundary) -> [name, value or start, end, file name or null, type, name, ...], or what is wrong
    def(ctx, text, "parseMultipart", [&ctx](CallInfo& ci) -> Value {
        std::vector<FormPart> parts;
        const std::string_view in = viewOf(ci, 0);
        if (const char* fault = parseMultipart(in, ci.arg(1).toString(), parts))
            return ctx.str(fault);
        std::vector<Value> out;
        out.reserve(parts.size() * 5);
        for (const FormPart& part : parts) {
            out.push_back(utf8Text(ctx, part.name));
            if (part.isFile) {
                out.push_back(Value(double(part.body.data() - in.data())));
                out.push_back(Value(double(part.body.data() - in.data() + part.body.size())));
                out.push_back(utf8Text(ctx, part.file));
                out.push_back(utf8Text(ctx, part.type));
            } else {
                out.push_back(utf8Text(ctx, part.body));
                out.insert(out.end(), 3, Value::null());
            }
        }
        return ctx.array(out.data(), out.size());
    }, 2);
    // decodeUtf8(view, start, end, fatal, stream) -> string, or [string, pendingBytes] with stream; null when fatal
    // and the bytes are not UTF-8.
    def(ctx, text, "decodeUtf8", [&ctx](CallInfo& ci) -> Value {
        const std::string_view in = viewOf(ci, 0);
        const bool fatal = ci.arg(3).toBool(), stream = ci.arg(4).toBool();
        if (!stream && isAscii(in))
            return asciiString(ctx, in);  // most text: no checked copy, widened straight into the string
        // Valid text (nearly all of it): decoded with no checked copy between.
        if (Value text; validUtf8Value(ctx, in, text)) {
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
    // decodeCodePage(number, name, view) -> string, or null when the bytes are not valid in the code page
    def(ctx, text, "decodeCodePage", [&ctx](CallInfo& ci) -> Value {
        std::string out;
        if (!decodeCodePage(ci.arg(0).toInt(), ci.arg(1).toString(), viewOf(ci, 2), out))
            return Value::null();
        return validUtf8String(ctx, out);
    }, 3);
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
    // legacyEncoding(name) -> its number, or -1; decodeLegacy(bytes, start, end, number, fatal, last, state) -> string, or null at an error of a
    // fatal decoder. `state`: the bytes of a `LegacyState`.
    def(ctx, text, "legacyEncoding", [](CallInfo& ci) -> Value { return Value(legacyEncoding(ci.arg(0).toString())); }, 1);
    def(ctx, text, "decodeLegacy", [&ctx](CallInfo& ci) -> Value {
        // (One byte for each character: straight into the string.)
        if (const int encoding = ci.arg(3).toInt(); isSingleByte(encoding)) {
            const std::string_view in = viewOf(ci, 0);
            bool good = true;
            const Value made = ctx.strFill(in.size(), [&](char16_t* units) { good = decodeSingleByte(encoding, in, units); });
            return good || !ci.arg(4).toBool() ? made : Value::null();
        }
        LegacyState state;
        if (ci.arg(6).bytes().size < sizeof state)
            return Value::null();
        std::memcpy(&state, ci.arg(6).bytes().data, sizeof state);
        std::u16string out;
        const bool good = decodeLegacy(ci.arg(3).toInt(), viewOf(ci, 0), ci.arg(4).toBool(), ci.arg(5).toBool(), state, out);
        std::memcpy(ci.arg(6).bytes().data, &state, sizeof state);
        if (!good)
            return Value::null();
        return ctx.strFill(out.size(), [&](char16_t* units) { std::memcpy(units, out.data(), out.size() * 2); });
    }, 7);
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
    // width(text, wide, countEscapes) -> the columns the text takes in a terminal (text_width.hpp); undefined: setWidths first.
    // setWidths(list of arrays of numbers, the first and the last code point of each range)
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        const char16_t* units;
        const char* bytes;
        std::size_t size;
        if (!call.text(0, units, bytes, size))
            return 0;
        const bool wide = call.isTrue(1), escapes = call.isTrue(2);
        const int width = bytes ? textWidth(std::string_view(bytes, size), wide, escapes) : textWidth(std::u16string_view(units, size), wide, escapes);
        return width < 0 ? 0 : call.number(width);
    }>(ctx, text, "width", [](CallInfo& ci) -> Value {
        const TextArg s(ci.arg(0));
        const bool wide = ci.arg(1).toBool(), escapes = ci.arg(2).toBool();
        const int width = s.bytes.data() ? textWidth(s.bytes, wide, escapes) : textWidth(s.units, wide, escapes);
        return width < 0 ? Value::undefined() : Value(std::int32_t(width));
    }, 3);
    def(ctx, text, "setWidths", [](CallInfo& ci) -> Value {
        std::vector<Value> lists(16);
        lists.resize(ci.arg(0).elements(lists.data(), 16));
        std::vector<CodeRanges> all(lists.size());
        for (std::size_t i = 0; i < all.size(); ++i) {
            const Value::Bytes b = lists[i].bytes();
            all[i].resize(b.size / 4);
            std::memcpy(all[i].data(), b.data, all[i].size() * 4);
        }
        setTextWidths(all);
        return Value();
    }, 1);
    // stripEscapes(text) -> the text without its escape sequences
    def(ctx, text, "stripEscapes", [&ctx](CallInfo& ci) -> Value {
        const TextArg s(ci.arg(0));
        if (s.bytes.data()) {
            std::string out;
            return !stripEscapes(s.bytes, out) ? ci.arg(0) : ctx.strFill8(out.size(), [&](std::uint8_t* to) { std::memcpy(to, out.data(), out.size()); });
        }
        std::u16string out;
        return !stripEscapes(s.units, out) ? ci.arg(0) : ctx.strFill(out.size(), [&](char16_t* to) { std::memcpy(to, out.data(), out.size() * 2); });
    }, 1);
    def(ctx, text, "btoa", [&ctx](CallInfo& ci) -> Value {
        const Value s = ci.arg(0);
        std::string narrow;
        std::string_view in = s.latin1();
        if (!in.data()) {
            const std::u16string_view units = s.units();
            narrow.resize(units.size());
            char16_t all = 0;
            char* const to = narrow.data();
            for (std::size_t i = 0; i < units.size(); ++i) {
                all = char16_t(all | units[i]);
                to[i] = char(units[i]);
            }
            if (all > 255)
                return Value::null();
            in = narrow;
        }
        return ctx.strFill8(base::base64Size(in.size()), [&](std::uint8_t* out) { encodeBase64Into(in, false, out); });
    }, 1);
    def(ctx, text, "atob", [&ctx](CallInfo& ci) -> Value {
        const TextArg in(ci.arg(0));
        const std::size_t n = in.size();
        // Digits only, with the padding that belongs to them: decoded as they are.
        const auto clean = [&ctx](auto text) -> Value {
            if (text.size() % 4 == 0)
                for (int k = 0; k < 2 && !text.empty() && text.back() == '='; ++k)
                    text.remove_suffix(1);
            const std::size_t digits = text.size(), size = digits / 4 * 3 + (digits % 4 ? digits % 4 - 1 : 0);
            std::uint8_t other = digits % 4 == 1;
            for (const auto c : text)
                other = std::uint8_t(other | (c == '-') | (c == '_'));  // (which the decoder takes too)
            if (other)
                return Value::undefined();
            unsigned char small[1024 + 3];
            const std::unique_ptr<unsigned char[]> large(size > 1024 ? new unsigned char[size + 3] : nullptr);
            unsigned char* const bytes = large ? large.get() : small;
            if (decodeBase64Text(text, bytes) != size)
                return Value::undefined();
            return ctx.strFill8(size, [&](std::uint8_t* out) { std::memcpy(out, bytes, size); });
        };
        if (Value out = in.bytes.data() ? clean(in.bytes) : clean(in.units); !out.isUndefined())
            return out;
        char few[256];  // (most texts are short)
        std::string many;
        if (n > sizeof few)
            many.resize(n);
        char* const digits = n > sizeof few ? many.data() : few;
        std::size_t count = 0;
        for (std::size_t i = 0; i < n; ++i) {
            const unsigned c = in.bytes.data() ? static_cast<unsigned char>(in.bytes[i]) : unsigned(in.units[i]);
            if (c == ' ' || c == '\t' || c == '\n' || c == '\f' || c == '\r')
                continue;
            if (c > 127)
                return Value::null();
            digits[count++] = char(c);
        }
        if (count % 4 == 0)
            for (int k = 0; k < 2 && count && digits[count - 1] == '='; ++k)
                --count;
        if (count % 4 == 1)
            return Value::null();
        for (std::size_t i = 0; i < count; ++i) {
            const char c = digits[i];
            if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/'))
                return Value::null();
        }
        char fewBytes[sizeof few];
        std::string manyBytes;
        if (n > sizeof few)
            manyBytes.resize(count / 4 * 3 + 3);
        char* const bytes = n > sizeof few ? manyBytes.data() : fewBytes;
        const std::size_t size = decodeBase64Text(std::string_view(digits, count), reinterpret_cast<unsigned char*>(bytes));
        return ctx.strFill8(size, [&](std::uint8_t* out) { std::memcpy(out, bytes, size); });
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
    // compareBytes(a, aStart, aEnd, b, bStart, bEnd) -> -1, 0 or 1: the two ranges (clamped to their views) in the
    // order of their bytes, the shorter first when it begins the longer.
    def(ctx, text, "compareBytes", [](CallInfo& ci) -> Value {
        const std::string_view a = viewOf(ci, 0), b = viewOf(ci, 3);
        const std::size_t n = std::min(a.size(), b.size());
        const int c = n ? std::memcmp(a.data(), b.data(), n) : 0;
        return Value(std::int32_t(c < 0 ? -1 : c > 0 ? 1 : a.size() < b.size() ? -1 : a.size() > b.size() ? 1 : 0));
    }, 6);
    // concat(list, count, total, proto) -> a Uint8Array with the prototype `proto` that holds the bytes of the `count`
    // elements of the array `list` one after the other, each a Uint8Array: `total` of them (cut there, or zeros after
    // them), or all when `total` is undefined. A number below zero when an element is no Uint8Array: -(its index) - 1.
    // Undefined for a list that is no plain array of that length, or a result past 2 GB (the caller does those itself).
    // No element is made a value here, and the result's bytes are written once.
    def(ctx, text, "concat", [&ctx](CallInfo& ci) -> Value {
        const Value& list = ci.arg(0);
        const std::uint32_t count = std::uint32_t(ci.arg(1).toDouble());
        const Value& wanted = ci.arg(2);
        constexpr std::uint32_t kRoom = 64;
        alignas(Value::Bytes) unsigned char room[kRoom * sizeof(Value::Bytes)];  // (not cleared: written before it is read)
        auto* const part = reinterpret_cast<Value::Bytes*>(room);
        std::size_t total = 0;
        for (std::uint32_t from = 0; from < count;) {
            const std::uint32_t want = std::min(kRoom, count - from);
            std::uint32_t length = 0;
            const std::uint32_t got = list.elementBytes(part, want, from, &length);
            if (length != count)
                return Value();
            for (std::uint32_t k = 0; k < got; ++k)
                total += part[k].size;
            if (got < want)
                return Value(-double(from + got) - 1);
            from += got;
        }
        const std::size_t size = wanted.isUndefined() ? total : std::size_t(wanted.toDouble());
        if (size > 0x7FFFFFFFu)
            return Value();
        Value out = ctx.newUint8ArrayUncleared(size, ci.arg(3));
        auto* const to = static_cast<unsigned char*>(out.bytes().data);
        std::size_t pos = 0;
        // A short list is still in `part` from the measuring; a longer one is walked again.
        for (std::uint32_t from = 0; from < count && pos < size;) {
            std::uint32_t got = count;
            if (count > kRoom) {
                std::uint32_t length = 0;
                got = list.elementBytes(part, std::min(kRoom, count - from), from, &length);
                if (!got)
                    break;
            }
            for (std::uint32_t k = 0; k < got && pos < size; ++k) {
                const std::size_t n = std::min(part[k].size, size - pos);
                if (n)
                    std::memcpy(to + pos, part[k].data, n);
                pos += n;
            }
            from += got;
        }
        if (pos < size)
            std::memset(to + pos, 0, size - pos);
        return out;
    }, 4);
    // swapBytes(view, size): the bytes of each `size` (2, 4 or 8) turned round
    def(ctx, text, "swapBytes", [](CallInfo& ci) -> Value {
        const Value::Bytes b = ci.arg(0).bytes();
        // (Shifts, which a compiler makes instructions for many at once of.)
        const auto turn = [data = b.data, size = b.size]<class T>(T) {
            for (std::size_t i = 0; i + sizeof(T) <= size; i += sizeof(T)) {
                T v;
                std::memcpy(&v, data + i, sizeof v);
                if constexpr (sizeof(T) == 8)
                    v = v << 56 | (v & 0xFF00) << 40 | (v & 0xFF0000) << 24 | (v & 0xFF000000) << 8 | (v >> 8 & 0xFF000000) | (v >> 24 & 0xFF0000) | (v >> 40 & 0xFF00) | v >> 56;
                else if constexpr (sizeof(T) == 4)
                    v = v << 24 | (v & 0xFF00) << 8 | (v >> 8 & 0xFF00) | v >> 24;
                else
                    v = T(v << 8 | v >> 8);
                std::memcpy(data + i, &v, sizeof v);
            }
        };
        switch (ci.arg(1).toInt()) {
        case 2: turn(std::uint16_t()); break;
        case 4: turn(std::uint32_t()); break;
        case 8: turn(std::uint64_t()); break;
        }
        return Value::undefined();
    }, 2);
    // copyBytes(target, at, source, from, count): places that the caller has looked at
    def(ctx, text, "copyBytes", [](CallInfo& ci) -> Value {
        const Value::Bytes to = ci.arg(0).bytes(), from = ci.arg(2).bytes();
        const std::size_t at = std::size_t(ci.arg(1).toDouble()), start = std::size_t(ci.arg(3).toDouble()), n = std::size_t(ci.arg(4).toDouble());
        if (n && at <= to.size && n <= to.size - at && start <= from.size && n <= from.size - start)
            std::memmove(to.data + at, from.data + start, n);
        return Value::undefined();
    }, 5);
    // indexOfBytes(view, needle, from, last) -> the first place at or after `from` where `needle` (a byte, or a view
    // that is not empty) is in `view`, or with `last` the last place at or before `from`; -1 when there is none.
    // The quick way takes a byte.
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        std::uint8_t* data;
        std::size_t size;
        double what, from;
        if (!call.bytes(0, data, size) || !call.number(1, what) || !call.number(2, from) || !(from >= 0 && from < double(size)))
            return 0;
        const std::string_view hay(reinterpret_cast<const char*>(data), size);
        const char one = char(std::uint8_t(int(what)));
        const std::size_t at = call.isTrue(3) ? findLast(hay, {&one, 1}, std::size_t(from)) : hay.find(one, std::size_t(from));
        return call.number(at == std::string_view::npos ? -1.0 : double(at));
    }>(ctx, text, "indexOfBytes", [](CallInfo& ci) -> Value {
        const Value::Bytes whole = ci.arg(0).bytes();
        const std::string_view hay(reinterpret_cast<const char*>(whole.data), whole.size);
        const Value what = ci.arg(1);
        char one = 0;
        std::string_view needle(&one, 1);
        if (what.isNumber()) {
            one = char(std::uint8_t(what.toInt()));
        } else {
            const Value::Bytes b = what.bytes();
            needle = std::string_view(reinterpret_cast<const char*>(b.data), b.size);
        }
        const double from = ci.arg(2).toDouble();
        std::size_t at = std::string_view::npos;
        if (needle.empty() || needle.size() > hay.size()) {
            // nowhere
        } else if (ci.arg(3).toBool()) {
            if (from >= 0)
                at = findLast(hay, needle, from >= double(hay.size()) ? hay.size() : std::size_t(from));
        } else if (!(from >= double(hay.size()))) {
            at = hay.find(needle, from > 0 ? std::size_t(from) : 0);
        }
        return at == std::string_view::npos ? Value(std::int32_t(-1)) : at <= 0x7FFFFFFFu ? Value(std::int32_t(at)) : Value(double(at));
    }, 4);
    // isToken(text) -> whether it is a name of a header field: an HTTP token of one character or more
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        const char16_t* units;
        const char* bytes;
        std::size_t size;
        if (!call.text(0, units, bytes, size))
            return 0;
        return call.boolean(bytes ? isToken(bytes, size) : isToken(units, size));
    }>(ctx, text, "isToken", [](CallInfo& ci) -> Value {
        const TextArg s(ci.arg(0));
        return Value(s.bytes.data() ? isToken(s.bytes.data(), s.size()) : isToken(s.units.data(), s.size()));
    }, 1);
    // ipKind(text) -> 4 or 6 for the text of an IP address of that version, with a zone or without, else 0
    defQuick<[](const script::Context::QuickCall& call) -> std::uint64_t {
        const QuickAscii s(call, 0);
        return s.ok ? call.number(ipKind(s.view)) : 0;
    }>(ctx, text, "ipKind", [](CallInfo& ci) -> Value {
        const TextArg s(ci.arg(0));
        std::string narrow(s.bytes);
        for (const char16_t c : s.units)
            narrow += c < 0x80 ? char(c) : char(0x80);
        return Value(std::int32_t(ipKind(narrow)));
    }, 1);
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
