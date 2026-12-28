// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// JPEG for Bun.Image. The decoder reads baseline and progressive Huffman files of 8 bits (any sampling, restart
// markers) and gives the pixels libjpeg gives: its integer inverse DCT, its "fancy" chroma upsampling and its color
// tables. The encoder writes what libjpeg writes by default: 4:2:0, the standard tables scaled by the quality, the
// standard Huffman codes.
#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <new>
#include <system_error>
#include <thread>
#include <vector>
#if defined(__ARM_NEON) && defined(__aarch64__)
#include <arm_neon.h>
#define PECHKA_IMAGE_NEON
#endif

#include "image_codec.hpp"
#include "on_threads.hpp"

namespace pechka::image {

namespace {

const std::uint8_t kZigzag[64] = {0,  1,  8,  16, 9,  2,  3,  10, 17, 24, 32, 25, 18, 11, 4,  5,  12, 19, 26, 33, 40, 48,
                                  41, 34, 27, 20, 13, 6,  7,  14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23,
                                  30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63};

// The constants of libjpeg's accurate integer DCT (13 bits).
constexpr int kConstBits = 13, kPass1Bits = 2;
constexpr std::int32_t F0298 = 2446, F0390 = 3196, F0541 = 4433, F0765 = 6270, F0899 = 7373, F1175 = 9633, F1501 = 12299,
                       F1847 = 15137, F1961 = 16069, F2053 = 16819, F2562 = 20995, F3072 = 25172;

inline std::int32_t descale(std::int32_t x, int n) { return (x + (1 << (n - 1))) >> n; }
inline std::uint8_t clamp8(int v) { return std::uint8_t(v < 0 ? 0 : v > 255 ? 255 : v); }

inline std::int64_t descale64(std::int64_t x, int n) { return (x + (std::int64_t(1) << (n - 1))) >> n; }

#if !defined(PECHKA_IMAGE_NEON)
/// The inverse DCT of one block of dequantized coefficients, to 8x8 samples. In 64 bits: the coefficients of a damaged
/// file can be of any size.
void inverseDct(const std::int16_t* in, std::uint8_t* out, std::size_t stride)
{
    std::int64_t ws[64];
    for (int c = 0; c < 8; ++c) {
        const std::int16_t* p = in + c;
        std::int64_t* w = ws + c;
        if ((p[8] | p[16] | p[24] | p[32] | p[40] | p[48] | p[56]) == 0) {
            const std::int64_t dc = std::int64_t(p[0]) * (1 << kPass1Bits);
            for (int r = 0; r < 8; ++r)
                w[r * 8] = dc;
            continue;
        }
        std::int64_t z2 = p[16], z3 = p[48];
        std::int64_t z1 = (z2 + z3) * F0541;
        std::int64_t tmp2 = z1 - z3 * F1847, tmp3 = z1 + z2 * F0765;
        z2 = p[0], z3 = p[32];
        std::int64_t tmp0 = (z2 + z3) * (1 << kConstBits), tmp1 = (z2 - z3) * (1 << kConstBits);
        const std::int64_t tmp10 = tmp0 + tmp3, tmp13 = tmp0 - tmp3, tmp11 = tmp1 + tmp2, tmp12 = tmp1 - tmp2;
        tmp0 = p[56], tmp1 = p[40], tmp2 = p[24], tmp3 = p[8];
        z1 = tmp0 + tmp3, z2 = tmp1 + tmp2, z3 = tmp0 + tmp2;
        std::int64_t z4 = tmp1 + tmp3;
        const std::int64_t z5 = (z3 + z4) * F1175;
        tmp0 *= F0298, tmp1 *= F2053, tmp2 *= F3072, tmp3 *= F1501;
        z1 *= -F0899, z2 *= -F2562, z3 = z3 * -F1961 + z5, z4 = z4 * -F0390 + z5;
        tmp0 += z1 + z3, tmp1 += z2 + z4, tmp2 += z2 + z3, tmp3 += z1 + z4;
        const int n = kConstBits - kPass1Bits;
        w[0] = descale64(tmp10 + tmp3, n), w[56] = descale64(tmp10 - tmp3, n);
        w[8] = descale64(tmp11 + tmp2, n), w[48] = descale64(tmp11 - tmp2, n);
        w[16] = descale64(tmp12 + tmp1, n), w[40] = descale64(tmp12 - tmp1, n);
        w[24] = descale64(tmp13 + tmp0, n), w[32] = descale64(tmp13 - tmp0, n);
    }
    for (int r = 0; r < 8; ++r, out += stride) {
        const std::int64_t* w = ws + r * 8;
        if ((w[1] | w[2] | w[3] | w[4] | w[5] | w[6] | w[7]) == 0) {
            // A row with no AC part is flat: the same value as the whole sum gives.
            std::memset(out, clamp8(int(std::clamp<std::int64_t>(descale64(w[0], kPass1Bits + 3), -1024, 1024)) + 128), 8);
            continue;
        }
        std::int64_t z2 = w[2], z3 = w[6];
        std::int64_t z1 = (z2 + z3) * F0541;
        std::int64_t tmp2 = z1 - z3 * F1847, tmp3 = z1 + z2 * F0765;
        std::int64_t tmp0 = (w[0] + w[4]) * (1 << kConstBits), tmp1 = (w[0] - w[4]) * (1 << kConstBits);
        const std::int64_t tmp10 = tmp0 + tmp3, tmp13 = tmp0 - tmp3, tmp11 = tmp1 + tmp2, tmp12 = tmp1 - tmp2;
        tmp0 = w[7], tmp1 = w[5], tmp2 = w[3], tmp3 = w[1];
        z1 = tmp0 + tmp3, z2 = tmp1 + tmp2, z3 = tmp0 + tmp2;
        std::int64_t z4 = tmp1 + tmp3;
        const std::int64_t z5 = (z3 + z4) * F1175;
        tmp0 *= F0298, tmp1 *= F2053, tmp2 *= F3072, tmp3 *= F1501;
        z1 *= -F0899, z2 *= -F2562, z3 = z3 * -F1961 + z5, z4 = z4 * -F0390 + z5;
        tmp0 += z1 + z3, tmp1 += z2 + z4, tmp2 += z2 + z3, tmp3 += z1 + z4;
        const int n = kConstBits + kPass1Bits + 3;
        out[0] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp10 + tmp3, n), -1024, 1024)) + 128), out[7] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp10 - tmp3, n), -1024, 1024)) + 128);
        out[1] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp11 + tmp2, n), -1024, 1024)) + 128), out[6] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp11 - tmp2, n), -1024, 1024)) + 128);
        out[2] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp12 + tmp1, n), -1024, 1024)) + 128), out[5] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp12 - tmp1, n), -1024, 1024)) + 128);
        out[3] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp13 + tmp0, n), -1024, 1024)) + 128), out[4] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp13 - tmp0, n), -1024, 1024)) + 128);
    }
}
#else
/// The eight sums of a pass of the inverse DCT, and those of the odd inputs of both DCTs: the products of libjpeg's
/// steps multiplied out, which gives the same values.
struct Odd
{
    int32x4_t of7, of5, of3, of1;
};
inline Odd oddPart(int16x4_t a, int16x4_t b, int16x4_t c, int16x4_t d)
{
    const auto sum = [&](std::int16_t ka, std::int16_t kb, std::int16_t kc, std::int16_t kd) {
        return vmlal_n_s16(vmlal_n_s16(vmlal_n_s16(vmull_n_s16(a, ka), b, kb), c, kc), d, kd);
    };
    return {sum(F0298 - F0899 - F1961 + F1175, F1175, F1175 - F1961, F1175 - F0899),
            sum(F1175, F2053 - F2562 - F0390 + F1175, F1175 - F2562, F1175 - F0390),
            sum(F1175 - F1961, F1175 - F2562, F3072 - F2562 - F1961 + F1175, F1175),
            sum(F1175 - F0899, F1175 - F0390, F1175, F1501 - F0899 - F0390 + F1175)};
}

/// One pass over four columns; with `few` the last four of the inputs are zero.
template <bool few>
inline void inversePass(const int16x4_t* r, int32x4_t* w)
{
    int32x4_t t0, t1, t2, t3;
    Odd o;
    if constexpr (few) {
        t0 = t1 = vshll_n_s16(r[0], kConstBits);
        t2 = vmull_n_s16(r[2], F0541), t3 = vmull_n_s16(r[2], F0541 + F0765);
        o.of7 = vmlal_n_s16(vmull_n_s16(r[1], F1175 - F0899), r[3], F1175 - F1961);
        o.of5 = vmlal_n_s16(vmull_n_s16(r[1], F1175 - F0390), r[3], F1175 - F2562);
        o.of3 = vmlal_n_s16(vmull_n_s16(r[1], F1175), r[3], F3072 - F2562 - F1961 + F1175);
        o.of1 = vmlal_n_s16(vmull_n_s16(r[1], F1501 - F0899 - F0390 + F1175), r[3], F1175);
    } else {
        t0 = vshlq_n_s32(vaddl_s16(r[0], r[4]), kConstBits), t1 = vshlq_n_s32(vsubl_s16(r[0], r[4]), kConstBits);
        t2 = vmlal_n_s16(vmull_n_s16(r[2], F0541), r[6], F0541 - F1847), t3 = vmlal_n_s16(vmull_n_s16(r[2], F0541 + F0765), r[6], F0541);
        o = oddPart(r[7], r[5], r[3], r[1]);
    }
    const int32x4_t e0 = vaddq_s32(t0, t3), e3 = vsubq_s32(t0, t3), e1 = vaddq_s32(t1, t2), e2 = vsubq_s32(t1, t2);
    w[0] = vaddq_s32(e0, o.of1), w[7] = vsubq_s32(e0, o.of1), w[1] = vaddq_s32(e1, o.of3), w[6] = vsubq_s32(e1, o.of3);
    w[2] = vaddq_s32(e2, o.of5), w[5] = vsubq_s32(e2, o.of5), w[3] = vaddq_s32(e3, o.of7), w[4] = vsubq_s32(e3, o.of7);
}

inline void transpose(int16x8_t* r)
{
    const int16x8_t a0 = vtrn1q_s16(r[0], r[1]), a1 = vtrn2q_s16(r[0], r[1]), a2 = vtrn1q_s16(r[2], r[3]), a3 = vtrn2q_s16(r[2], r[3]);
    const int16x8_t a4 = vtrn1q_s16(r[4], r[5]), a5 = vtrn2q_s16(r[4], r[5]), a6 = vtrn1q_s16(r[6], r[7]), a7 = vtrn2q_s16(r[6], r[7]);
    const auto t1 = [](int16x8_t a, int16x8_t b) { return vreinterpretq_s64_s32(vtrn1q_s32(vreinterpretq_s32_s16(a), vreinterpretq_s32_s16(b))); };
    const auto t2 = [](int16x8_t a, int16x8_t b) { return vreinterpretq_s64_s32(vtrn2q_s32(vreinterpretq_s32_s16(a), vreinterpretq_s32_s16(b))); };
    const int64x2_t b0 = t1(a0, a2), b1 = t1(a1, a3), b2 = t2(a0, a2), b3 = t2(a1, a3), b4 = t1(a4, a6), b5 = t1(a5, a7), b6 = t2(a4, a6), b7 = t2(a5, a7);
    r[0] = vreinterpretq_s16_s64(vtrn1q_s64(b0, b4)), r[4] = vreinterpretq_s16_s64(vtrn2q_s64(b0, b4));
    r[1] = vreinterpretq_s16_s64(vtrn1q_s64(b1, b5)), r[5] = vreinterpretq_s16_s64(vtrn2q_s64(b1, b5));
    r[2] = vreinterpretq_s16_s64(vtrn1q_s64(b2, b6)), r[6] = vreinterpretq_s16_s64(vtrn2q_s64(b2, b6));
    r[3] = vreinterpretq_s16_s64(vtrn1q_s64(b3, b7)), r[7] = vreinterpretq_s16_s64(vtrn2q_s64(b3, b7));
}

/// `inverseDct` for the coefficients that a picture has, of which each sum fits 32 bits (those of a damaged file wrap). With
/// `few` only the first four of each row and column can have a value.
template <bool few>
void inverseDctNeon(const std::int16_t* in, std::uint8_t* out, std::size_t stride)
{
    int16x8_t ws[8];
    int16x4_t r[8];
    int32x4_t lo[8], hi[8];
    for (int k = 0; k < (few ? 4 : 8); ++k)
        r[k] = vld1_s16(in + k * 8);
    inversePass<few>(r, lo);
    if constexpr (!few) {
        for (int k = 0; k < 8; ++k)
            r[k] = vld1_s16(in + k * 8 + 4);
        inversePass<false>(r, hi);
    }
    for (int k = 0; k < 8; ++k)
        ws[k] = vcombine_s16(vrshrn_n_s32(lo[k], kConstBits - kPass1Bits), few ? vdup_n_s16(0) : vrshrn_n_s32(hi[k], kConstBits - kPass1Bits));
    transpose(ws);
    for (int k = 0; k < (few ? 4 : 8); ++k)
        r[k] = vget_low_s16(ws[k]);
    inversePass<few>(r, lo);
    for (int k = 0; k < (few ? 4 : 8); ++k)
        r[k] = vget_high_s16(ws[k]);
    inversePass<few>(r, hi);
    for (int k = 0; k < 8; ++k)
        ws[k] = vcombine_s16(vshrn_n_s32(lo[k], 16), vshrn_n_s32(hi[k], 16));
    transpose(ws);
    for (int k = 0; k < 8; ++k, out += stride)
        vst1_u8(out, veor_u8(vreinterpret_u8_s8(vqrshrn_n_s16(ws[k], kConstBits + kPass1Bits + 3 - 16)), vdup_n_u8(0x80)));
}
#endif

// The constants of libjpeg's reduced inverse DCTs.
constexpr std::int64_t R0211 = 1730, R0509 = 4176, R0601 = 4926, R0720 = 5906, R0850 = 6967, R1061 = 8697, R1272 = 10426, R1451 = 11893,
                       R2172 = 17799, R3624 = 29692;

/// A block as 4x4 samples: libjpeg's reduced inverse DCT, for a picture decoded at half its size.
void inverseDct4(const std::int16_t* in, std::uint8_t* out, std::size_t stride)
{
    std::int64_t ws[32];
    for (int c = 0; c < 8; ++c) {
        if (c == 4)
            continue;
        const std::int16_t* p = in + c;
        std::int64_t tmp0 = std::int64_t(p[0]) * (1 << (kConstBits + 1));
        std::int64_t tmp2 = p[16] * std::int64_t(F1847) - p[48] * std::int64_t(F0765);
        const std::int64_t tmp10 = tmp0 + tmp2, tmp12 = tmp0 - tmp2;
        const std::int64_t z1 = p[56], z2 = p[40], z3 = p[24], z4 = p[8];
        tmp0 = z1 * -R0211 + z2 * R1451 + z3 * -R2172 + z4 * R1061;
        tmp2 = z1 * -R0509 + z2 * -R0601 + z3 * std::int64_t(F0899) + z4 * std::int64_t(F2562);
        const int n = kConstBits - kPass1Bits + 1;
        ws[c] = descale64(tmp10 + tmp2, n), ws[24 + c] = descale64(tmp10 - tmp2, n);
        ws[8 + c] = descale64(tmp12 + tmp0, n), ws[16 + c] = descale64(tmp12 - tmp0, n);
    }
    for (int r = 0; r < 4; ++r, out += stride) {
        const std::int64_t* w = ws + r * 8;
        std::int64_t tmp0 = w[0] * (1 << (kConstBits + 1));
        std::int64_t tmp2 = w[2] * std::int64_t(F1847) - w[6] * std::int64_t(F0765);
        const std::int64_t tmp10 = tmp0 + tmp2, tmp12 = tmp0 - tmp2;
        const std::int64_t z1 = w[7], z2 = w[5], z3 = w[3], z4 = w[1];
        tmp0 = z1 * -R0211 + z2 * R1451 + z3 * -R2172 + z4 * R1061;
        tmp2 = z1 * -R0509 + z2 * -R0601 + z3 * std::int64_t(F0899) + z4 * std::int64_t(F2562);
        const int n = kConstBits + kPass1Bits + 3 + 1;
        const auto sample = [n](std::int64_t v) { return clamp8(int(std::clamp<std::int64_t>(descale64(v, n), -1024, 1024)) + 128); };
        out[0] = sample(tmp10 + tmp2), out[3] = sample(tmp10 - tmp2), out[1] = sample(tmp12 + tmp0), out[2] = sample(tmp12 - tmp0);
    }
}

/// A block as 2x2 samples, for a quarter of the size.
void inverseDct2(const std::int16_t* in, std::uint8_t* out, std::size_t stride)
{
    std::int64_t ws[16] = {};
    for (int c = 0; c < 8; ++c) {
        if (c == 2 || c == 4 || c == 6)
            continue;
        const std::int16_t* p = in + c;
        const std::int64_t tmp10 = std::int64_t(p[0]) * (1 << (kConstBits + 2));
        const std::int64_t tmp0 = p[56] * -R0720 + p[40] * R0850 + p[24] * -R1272 + p[8] * R3624;
        ws[c] = descale64(tmp10 + tmp0, kConstBits - kPass1Bits + 2);
        ws[8 + c] = descale64(tmp10 - tmp0, kConstBits - kPass1Bits + 2);
    }
    for (int r = 0; r < 2; ++r, out += stride) {
        const std::int64_t* w = ws + r * 8;
        const std::int64_t tmp10 = w[0] * (1 << (kConstBits + 2));
        const std::int64_t tmp0 = w[7] * -R0720 + w[5] * R0850 + w[3] * -R1272 + w[1] * R3624;
        const int n = kConstBits + kPass1Bits + 3 + 2;
        out[0] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp10 + tmp0, n), -1024, 1024)) + 128);
        out[1] = clamp8(int(std::clamp<std::int64_t>(descale64(tmp10 - tmp0, n), -1024, 1024)) + 128);
    }
}

struct Huffman
{
    bool set = false;
    std::uint8_t values[256];
    std::uint16_t look[512];  // for the next 9 bits: length << 8 | value, 0 for a longer code
    // Of an AC table, for the next `kWhole` bits when they hold a code and the bits of its value: the value << 16 | the zeros before
    // it << 8 | the length of both. The end of a block counts as zeros past the last place. 0: there is more to read.
    static constexpr int kWhole = 12;
    std::int32_t whole[1 << kWhole];
    std::int32_t maxCode[18];
    std::int32_t offset[17];  // of a code of a length: its place in `values` less the first code of the length

    void build(const std::uint8_t* counts, const std::uint8_t* symbols, int total)
    {
        set = true;
        std::memcpy(values, symbols, std::size_t(total));
        std::memset(look, 0, sizeof look);
        int code = 0, k = 0;
        for (int len = 1; len <= 16; ++len) {
            offset[len] = k - code;
            for (int i = 0; i < counts[len - 1]; ++i, ++k, ++code) {
                if (len <= 9) {
                    const int first = code << (9 - len);
                    for (int f = 0; f < (1 << (9 - len)) && first + f < 512; ++f)
                        look[first + f] = std::uint16_t(len << 8 | symbols[k]);
                }
            }
            maxCode[len] = counts[len - 1] ? code - 1 : -1;
            code <<= 1;
        }
        maxCode[17] = 0x7fffffff;
        for (int i = 0; i < 1 << kWhole; ++i) {
            const int len = look[i >> (kWhole - 9)] >> 8, rs = look[i >> (kWhole - 9)] & 255, s = rs & 15;
            whole[i] = 0;
            if (len == 0 || len + s > kWhole)
                continue;
            const int v = s == 0 ? 0 : i >> (kWhole - len - s) & ((1 << s) - 1);
            const int value = s != 0 && v < (1 << (s - 1)) ? v - (1 << s) + 1 : v;
            whole[i] = std::int32_t(std::uint32_t(value) << 16 | std::uint32_t(s == 0 && rs != 0xf0 ? 63 : rs >> 4) << 8 | std::uint32_t(len + s));
        }
    }
};

/// The bits of a scan. At a marker (or the end of the file) it gives zero bits, as libjpeg does for a damaged file.
struct Bits
{
    const std::uint8_t* p;
    const std::uint8_t* end;
    std::uint64_t acc = 0;
    int n = 0;

    void fill()
    {
        if (n >= 32)
            return;
        if (end - p >= 8) {
            std::uint64_t v;
            std::memcpy(&v, p, 8);
            if ((v & (~v - 0x0101010101010101u) & 0x8080808080808080u) == 0) {  // no byte 0xff
                if constexpr (std::endian::native == std::endian::little)
                    v = __builtin_bswap64(v);
                acc |= v >> n;
                p += (63 - n) >> 3;
                n |= 56;
                return;
            }
        }
        fillSlowly();
    }
    void fillSlowly()
    {
        while (n <= 56) {
            unsigned b = 0;
            if (p < end) {
                b = *p;
                if (b != 0xff)
                    ++p;
                else if (p + 1 < end && p[1] == 0)
                    p += 2;
                else
                    b = 0;  // a marker: it stays for the caller
            }
            acc |= std::uint64_t(b) << (56 - n);
            n += 8;
        }
    }
    unsigned peek(int k) const { return unsigned(acc >> (64 - k)); }
    void skip(int k) { acc <<= k, n -= k; }
    unsigned get(int k)
    {
        const unsigned v = peek(k);
        skip(k);
        return v;
    }
    /// A value of `s` bits as JPEG codes a difference.
    int extend(int s)
    {
        if (s == 0)
            return 0;
        const int v = int(get(s));
        return v < (1 << (s - 1)) ? v - (1 << s) + 1 : v;
    }
    int decode(const Huffman& h)
    {
        fill();
        const unsigned l = h.look[peek(9)];
        if (l != 0) {
            skip(int(l >> 8));
            return int(l & 255);
        }
        for (int len = 10; len <= 16; ++len) {
            const int code = int(peek(len));
            if (code <= h.maxCode[len]) {
                skip(len);
                return h.values[(code + h.offset[len]) & 255];
            }
        }
        skip(16);
        return 0;
    }
    /// To the next marker; its code, or -1 at the end of the file.
    int marker()
    {
        acc = 0, n = 0;
        while (p + 1 < end) {
            if (p[0] == 0xff && p[1] != 0 && p[1] != 0xff) {
                p += 2;
                return p[-1];
            }
            ++p;
        }
        p = end;
        return -1;
    }
};

struct Component
{
    int id = 0, h = 1, v = 1, tq = 0, td = 0, ta = 0;
    int blocksW = 0, blocksH = 0;  // of whole MCUs
    int pred = 0;
    std::vector<std::int16_t> coefficients;  // a progressive file's
    std::vector<std::uint64_t> filled;       // for each block of them which have a value, in the order of the file
    std::unique_ptr<std::uint8_t[], decltype(&std::free)> plane{nullptr, std::free};
    std::size_t stride = 0;
    std::uint32_t width = 0, height = 0;  // of its samples in the output
    int size = 8;                         // the samples a block gives a side: 8, or less in a smaller picture
};

/// The numbers of the bits that are set in each byte, from the lowest byte of the value on.
constexpr auto kBitsOf = [] {
    std::array<std::uint64_t, 256> t{};
    for (unsigned v = 0; v < 256; ++v)
        for (unsigned bit = 0, n = 0; bit < 8; ++bit)
            if (v >> bit & 1)
                t[v] |= std::uint64_t(bit) << 8 * n++;
    return t;
}();

/// A scan of a progressive file, with the codes as they are where it stands in the file.
struct ProgressiveScan
{
    int count = 0, component[4] = {};
    std::vector<Huffman> tables;  // of each component; none when it only refines the DC coefficients
    int ss = 0, se = 0, ah = 0, al = 0, restartInterval = 0;
    const std::uint8_t* data = nullptr;
};

struct Decoder
{
    const std::uint8_t* d;
    std::size_t size;
    std::uint32_t width = 0, height = 0;
    int count = 0, hmax = 1, vmax = 1, mcusX = 0, mcusY = 0;
    Component comps[4];
    std::uint16_t qt[4][64] = {};
    Huffman dc[4], ac[4];
    int restartInterval = 0;
    bool progressive = false, haveFrame = false;
    int adobe = -1;
    int blockSize = 8;  // of the component with the most samples: 8, or 4, 2, 1 for a picture at 1/2, 1/4, 1/8
    int scans = 0;
    std::vector<ProgressiveScan> waiting;  // a progressive file's, which are read when all are known
    // For who takes the samples while a scan is read that has all of them: called before it, and the rows of MCUs that are done.
    std::function<void()> began{};
    std::atomic<int> rows{0};
    std::function<void()> ended{};  // before a scan that writes the samples once more

    void frame(const std::uint8_t* p, std::size_t len)
    {
        if (len < 6 || p[0] != 8 || haveFrame)
            decodeFailed();
        height = std::uint32_t(p[1] << 8 | p[2]);
        width = std::uint32_t(p[3] << 8 | p[4]);
        count = p[5];
        if (width == 0 || height == 0 || (count != 1 && count != 3 && count != 4) || len < std::size_t(6 + count * 3))
            decodeFailed();
        for (int i = 0; i < count; ++i) {
            Component& c = comps[i];
            c.id = p[6 + i * 3];
            c.h = p[7 + i * 3] >> 4;
            c.v = p[7 + i * 3] & 15;
            c.tq = p[8 + i * 3] & 3;
            if (c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4)
                decodeFailed();
            hmax = std::max(hmax, c.h);
            vmax = std::max(vmax, c.v);
        }
        if (count == 1)
            comps[0].h = comps[0].v = hmax = vmax = 1;
        mcusX = int((width + 8u * unsigned(hmax) - 1) / (8u * unsigned(hmax)));
        mcusY = int((height + 8u * unsigned(vmax) - 1) / (8u * unsigned(vmax)));
        haveFrame = true;
    }

    /// The planes, and the coefficients of a progressive file: after the size passed the caller's limit on pixels.
    void allocate()
    {
        for (int i = 0; i < count; ++i) {
            Component& c = comps[i];
            // As libjpeg: in a smaller picture a component with fewer samples keeps more of each block while that
            // fills its part, so the chroma of a 4:2:0 file at half size needs no upsampling.
            c.size = blockSize;
            while (c.size < 8 && (hmax * blockSize) % (c.h * c.size * 2) == 0 && (vmax * blockSize) % (c.v * c.size * 2) == 0)
                c.size *= 2;
            c.blocksW = mcusX * c.h;
            c.blocksH = mcusY * c.v;
            c.stride = std::size_t(c.blocksW) * std::size_t(c.size);
            c.plane.reset(static_cast<std::uint8_t*>(std::calloc(c.stride * std::size_t(c.blocksH) * std::size_t(c.size) + 16, 1)));
            if (!c.plane)
                throw std::bad_alloc();
            if (progressive)
                c.coefficients.assign(std::size_t(c.blocksW) * std::size_t(c.blocksH) * 64, 0), c.filled.assign(std::size_t(c.blocksW) * std::size_t(c.blocksH), 0);
        }
    }

    /// A block's samples into its plane. `last`: the place in the file's order after which every coefficient is zero.
    void store(Component& c, int bx, int by, const std::int16_t* block, int last = 63)
    {
        std::uint8_t* at = c.plane.get() + (std::size_t(by) * c.stride + std::size_t(bx)) * std::size_t(c.size);
        if (c.size == 8 && last == 0)
            for (int r = 0, v = clamp8(((block[0] + 4) >> 3) + 128); r < 8; ++r)
                std::memset(at + std::size_t(r) * c.stride, v, 8);
#if defined(PECHKA_IMAGE_NEON)
        else if (c.size == 8 && last < 10)
            inverseDctNeon<true>(block, at, c.stride);
        else if (c.size == 8)
            inverseDctNeon<false>(block, at, c.stride);
#else
        else if (c.size == 8)
            inverseDct(block, at, c.stride);
#endif
        else if (c.size == 4)
            inverseDct4(block, at, c.stride);
        else if (c.size == 2)
            inverseDct2(block, at, c.stride);
        else
            *at = clamp8(int(std::clamp<std::int64_t>(descale64(block[0], 3), -1024, 1024)) + 128);
    }

    void baselineBlock(Bits& bits, Component& c, int bx, int by)
    {
        std::int16_t block[64] = {};
        const std::uint16_t* q = qt[c.tq];
        // (Unsigned: the sum of a damaged file's differences wraps.)
        c.pred = int(unsigned(c.pred) + unsigned(bits.extend(bits.decode(dc[c.td]) & 15)));
        block[0] = std::int16_t(unsigned(c.pred) * q[0]);
        const Huffman& table = ac[c.ta];
        int last = 0;
        for (int k = 1; k < 64; ++k) {
            bits.fill();
            int v;
            if (const std::int32_t whole = table.whole[bits.peek(Huffman::kWhole)]; whole != 0) {
                bits.skip(whole & 63);
                k += whole >> 8 & 255;
                v = whole >> 16;
            } else {
                const int rs = bits.decode(table), s = rs & 15;
                if (s == 0 && rs != 0xf0)
                    break;
                k += rs >> 4;
                v = bits.extend(s);
            }
            if (k > 63)
                break;
            block[kZigzag[k]] = std::int16_t(v * q[kZigzag[k]]);
            last = k;
        }
        store(c, bx, by, block, last);
    }

    static void progressiveDc(Bits& bits, const Huffman* table, Component& c, std::int16_t* block, int ah, int al)
    {
        if (ah == 0) {
            c.pred = int(unsigned(c.pred) + unsigned(bits.extend(bits.decode(*table) & 15)));
            block[0] = std::int16_t(unsigned(c.pred) << al);
        } else {
            bits.fill();
            if (bits.get(1))
                block[0] = std::int16_t(block[0] | (1 << al));
        }
    }

    static int blocksToEnd(Bits& bits, int r) { return (1 << r) + (r != 0 ? int(bits.get(r)) : 0); }

    /// The first scan of the AC coefficients from `ss` to `se`.
    static void firstAc(Bits& bits, const Huffman& table, std::int16_t* block, std::uint64_t& filled, int ss, int se, int al, int& eobRun)
    {
        for (int k = ss; k <= se; ++k) {
            bits.fill();
            int v;
            if (const std::int32_t whole = table.whole[bits.peek(Huffman::kWhole)]; whole >> 16 != 0) {
                bits.skip(whole & 63);
                k += whole >> 8 & 255;
                v = whole >> 16;
            } else {
                const int rs = bits.decode(table), r = rs >> 4, s = rs & 15;
                if (s == 0 && r != 15) {
                    eobRun = blocksToEnd(bits, r) - 1;
                    return;
                }
                k += r;
                if (s == 0)
                    continue;
                v = bits.extend(s);
            }
            if (k > 63)
                return;
            block[kZigzag[k]] = std::int16_t(v * (1 << al));
            filled = (filled & ~(std::uint64_t(1) << k)) | std::uint64_t(block[kZigzag[k]] != 0) << k;
        }
    }

    /// A refinement of the AC coefficients: one more bit for those that have a value, and new ones of size 1. Each that has a value
    /// gets its bit in the order of the places, so the bits are only collected while the new ones are read, and used at the end.
    static void refineAc(Bits& bits, const Huffman& table, std::int16_t* block, std::uint64_t& filled, int ss, int se, int al, int& eobRun)
    {
        const std::uint64_t old = filled & ~std::uint64_t(0) << ss & ~std::uint64_t(0) >> (63 - se);
        const int p1 = 1 << al, all = std::popcount(old);
        std::uint64_t more = 0;  // the bits
        int got = 0;             // how many
        const auto collect = [&](int to) {
            int n = to - got;
            got = to;
            for (; n > 32; n -= 32) {
                bits.fill();
                more = more << 32 | bits.get(32);
            }
            if (n > bits.n)
                bits.fill();
            more = more << n | bits.acc >> 1 >> (63 - n);
            bits.skip(n);
        };
        if (eobRun == 0) {
            const int rs = bits.decode(table);
            if ((rs & 15) == 0 && rs != 0xf0)
                eobRun = blocksToEnd(bits, rs >> 4);
            else
                newAc(bits, table, block, filled, ss, se, p1, rs, eobRun, collect);
        }
        if (eobRun > 0)
            --eobRun;
        collect(all);
        std::uint64_t left = old;
        for (int at = all; at-- > 0; left &= left - 1) {
            std::int16_t& coefficient = block[kZigzag[std::countr_zero(left)]];
            const int sign = coefficient >> 15, one = int(more >> at & 1) & int((coefficient & p1) == 0);
            coefficient = std::int16_t(coefficient + (((p1 ^ sign) - sign) & -one));
        }
    }

    /// The new coefficients of a block in such a scan, from the code `rs` on; `collect(n)`: the bits of the first `n` that have a value.
    template <class Collect>
    static void newAc(Bits& bits, const Huffman& table, std::int16_t* block, std::uint64_t& filled, int ss, int se, int p1, int rs, int& eobRun,
                      const Collect& collect)
    {
        // The places with no value, so that a run of them is one step: as many come before each as it is past the first place less
        // its number here. (Past the last one: places that are too far.)
        std::uint8_t none[64 + 16];
        int count = 0;
        const std::uint64_t free = ~filled >> ss;
        for (unsigned i = 0; i < 64; i += 8) {
            const unsigned byte = unsigned(free >> i) & 255;
            const std::uint64_t places = kBitsOf[byte] + i * 0x0101010101010101u;
            for (unsigned k = 0; k < 8; ++k)
                none[count + int(k)] = std::uint8_t(places >> k * 8);
            count += std::popcount(byte);
        }
        std::memset(none + count, 64, 16);
        const int last = se - ss;
        for (int at = 0;; ++at) {
            const int r = rs >> 4, s = rs & 15;
            if (s == 0 && r != 15) {
                eobRun = blocksToEnd(bits, r);
                return;
            }
            const int value = s == 0 ? 0 : bits.get(1) ? p1 : -p1;
            at += r;
            if (at >= count || none[at] > last)
                return;
            const int place = none[at];
            collect(place - at);
            if (value != 0) {
                block[kZigzag[ss + place]] = std::int16_t(value);
                filled |= std::uint64_t(1) << (ss + place);
            }
            if (place == last)
                return;
            rs = bits.decode(table);
        }
    }

    /// A scan: its header at `p`, the entropy-coded data after it. Returns where the data ends.
    const std::uint8_t* scan(const std::uint8_t* p, std::size_t len)
    {
        if (!haveFrame || len < 1 || ++scans > 100)
            decodeFailed();
        const int n = p[0];
        if (n < 1 || n > count || len < std::size_t(4 + n * 2))
            decodeFailed();
        Component* in[4];
        for (int i = 0; i < n; ++i) {
            in[i] = nullptr;
            for (int c = 0; c < count; ++c)
                if (comps[c].id == p[1 + i * 2])
                    in[i] = &comps[c];
            if (in[i] == nullptr)
                decodeFailed();
            in[i]->td = p[2 + i * 2] >> 4 & 3;
            in[i]->ta = p[2 + i * 2] & 3;
        }
        const int ss = p[1 + n * 2], se = progressive ? p[2 + n * 2] : 63, ah = p[3 + n * 2] >> 4, al = p[3 + n * 2] & 15;
        if (ss > se || se > 63 || (progressive && ss != 0 && n != 1))
            decodeFailed();
        for (int i = 0; i < n; ++i) {
            const bool needsDc = !progressive || (ss == 0 && ah == 0), needsAc = !progressive || ss != 0;
            if ((needsDc && !dc[in[i]->td].set) || (needsAc && !ac[in[i]->ta].set))
                decodeFailed();
        }
        if (progressive) {
            ProgressiveScan& s = waiting.emplace_back();
            s.count = n, s.ss = ss, s.se = se, s.ah = ah, s.al = al, s.restartInterval = restartInterval, s.data = p + len;
            for (int i = 0; i < n; ++i) {
                s.component[i] = int(in[i] - comps);
                if (ss != 0 || ah == 0)
                    s.tables.push_back(ss != 0 ? ac[in[i]->ta] : dc[in[i]->td]);
            }
            // (Its data has no marker but those of a restart, which the caller passes over.)
            return p + len;
        }
        if (scans == 1 && n == count && n > 1)
            began();
        else if (scans == 2)
            ended();
        Bits bits{p + len, d + size};
        int eobRun = 0, untilRestart = restartInterval;
        const auto restart = [&] {
            if (restartInterval == 0 || --untilRestart != 0)
                return;
            untilRestart = restartInterval;
            const std::uint8_t* at = bits.p;
            const int m = bits.marker();
            if (m < 0xd0 || m > 0xd7)
                bits.p = m < 0 ? bits.end : at;  // no restart marker: the data goes on as it is (zeros at another marker)
            eobRun = 0;
            for (int c = 0; c < count; ++c)
                comps[c].pred = 0;
        };
        for (int c = 0; c < count; ++c)
            comps[c].pred = 0;
        if (n == 1) {
            // One component: its blocks row by row, without those that only fill the last MCU.
            Component& c = *in[0];
            const auto [bw, bh] = ownBlocks(c);
            for (int by = 0; by < bh; ++by)
                for (int bx = 0; bx < bw; ++bx) {
                    baselineBlock(bits, c, bx, by);
                    restart();
                }
        } else if (restartInterval == 0) {
            // (The bits are in a variable of the row's own, so that they stay in registers.)
            for (int my = 0; my < mcusY; ++my) {
                Bits row = bits;
                for (int mx = 0; mx < mcusX; ++mx)
                    for (int i = 0; i < n; ++i)
                        for (int v = 0; v < in[i]->v; ++v)
                            for (int h = 0; h < in[i]->h; ++h)
                                baselineBlock(row, *in[i], mx * in[i]->h + h, my * in[i]->v + v);
                bits = row;
                done(my);
            }
        } else {
            for (int my = 0; my < mcusY; ++my)
                for (int mx = 0; mx < mcusX; ++mx) {
                    for (int i = 0; i < n; ++i)
                        for (int v = 0; v < in[i]->v; ++v)
                            for (int h = 0; h < in[i]->h; ++h)
                                baselineBlock(bits, *in[i], mx * in[i]->h + h, my * in[i]->v + v);
                    restart();
                    if (mx + 1 == mcusX)
                        done(my);
                }
        }
        return bits.p;
    }

    /// The blocks of a component that the picture has, across and down.
    std::pair<int, int> ownBlocks(const Component& c) const
    {
        return {int((std::uint64_t(width) * unsigned(c.h) + unsigned(hmax) * 8 - 1) / (unsigned(hmax) * 8)),
                int((std::uint64_t(height) * unsigned(c.v) + unsigned(vmax) * 8 - 1) / (unsigned(vmax) * 8))};
    }

    /// The scans that wait, on up to `threads` threads: those of the AC coefficients of a component touch nothing that those of
    /// another one or of the DC coefficients do. (The first component is mostly the one with the most to read.)
    void readWaiting(unsigned threads)
    {
        inParallel(threads, std::size_t(count) + 1, [&](std::size_t group) {
            for (const ProgressiveScan& s : waiting)
                if (s.ss == 0 ? group == std::size_t(count) : group == std::size_t(s.component[0]))
                    progressiveScan(s);
        });
    }

    void progressiveScan(const ProgressiveScan& s)
    {
        Bits bits{s.data, d + size};
        int eobRun = 0, untilRestart = s.restartInterval;
        const auto restart = [&] {
            if (s.restartInterval == 0 || --untilRestart != 0)
                return;
            untilRestart = s.restartInterval;
            const std::uint8_t* at = bits.p;
            const int m = bits.marker();
            if (m < 0xd0 || m > 0xd7)
                bits.p = m < 0 ? bits.end : at;  // (as in `scan`)
            eobRun = 0;
            for (int i = 0; s.ss == 0 && i < s.count; ++i)
                comps[s.component[i]].pred = 0;
        };
        const auto blockAt = [&](Component& c, int bx, int by) { return &c.coefficients[(std::size_t(by) * std::size_t(c.blocksW) + std::size_t(bx)) * 64]; };
        const auto dcOf = [&](int i, int bx, int by) {
            Component& c = comps[s.component[i]];
            progressiveDc(bits, s.tables.empty() ? nullptr : &s.tables[std::size_t(i)], c, blockAt(c, bx, by), s.ah, s.al);
        };
        if (s.ss == 0) {
            for (int i = 0; i < s.count; ++i)
                comps[s.component[i]].pred = 0;
            if (s.count == 1) {
                const auto [bw, bh] = ownBlocks(comps[s.component[0]]);
                for (int by = 0; by < bh; ++by)
                    for (int bx = 0; bx < bw; ++bx) {
                        dcOf(0, bx, by);
                        restart();
                    }
                return;
            }
            for (int my = 0; my < mcusY; ++my)
                for (int mx = 0; mx < mcusX; ++mx) {
                    for (int i = 0; i < s.count; ++i) {
                        const Component& c = comps[s.component[i]];
                        for (int v = 0; v < c.v; ++v)
                            for (int h = 0; h < c.h; ++h)
                                dcOf(i, mx * c.h + h, my * c.v + v);
                    }
                    restart();
                }
            return;
        }
        Component& c = comps[s.component[0]];
        const Huffman& table = s.tables[0];
        const auto [bw, bh] = ownBlocks(c);
        for (int by = 0; by < bh; ++by) {
            std::uint64_t* const filled = &c.filled[std::size_t(by) * std::size_t(c.blocksW)];
            for (int bx = 0; bx < bw;) {
                // (In variables of its own, so that they stay in registers.)
                Bits row = bits;
                int run = eobRun;
                const int from = bx, to = s.restartInterval == 0 ? bw : std::min(bw, bx + untilRestart);
                for (; bx < to; ++bx) {
                    if (s.ah != 0)
                        refineAc(row, table, blockAt(c, bx, by), filled[bx], s.ss, s.se, s.al, run);
                    else if (run > 0)
                        --run;
                    else
                        firstAc(row, table, blockAt(c, bx, by), filled[bx], s.ss, s.se, s.al, run);
                }
                bits = row, eobRun = run;
                untilRestart -= to - from - 1;
                restart();
            }
        }
    }

    void done(int my)
    {
        rows.store(my + 1, std::memory_order_release);
        rows.notify_one();
    }

    void finishProgressive(unsigned threads)
    {
        for (int i = 0; i < count; ++i) {
            Component& c = comps[i];
            const std::uint16_t* q = qt[c.tq];
            inParallel(threads, std::size_t(c.blocksH), [&](std::size_t by) {
                std::int16_t block[64];
                for (int bx = 0; bx < c.blocksW; ++bx) {
                    const std::int16_t* from = &c.coefficients[(by * std::size_t(c.blocksW) + std::size_t(bx)) * 64];
                    for (int k = 0; k < 64; ++k)
                        block[k] = std::int16_t(from[k] * q[k]);
                    store(c, bx, int(by), block, 63 - std::countl_zero(c.filled[by * std::size_t(c.blocksW) + std::size_t(bx)] | 1));
                }
            });
            std::vector<std::int16_t>().swap(c.coefficients);
            std::vector<std::uint64_t>().swap(c.filled);
        }
    }

    void parse(unsigned threads)
    {
        if (size < 4 || d[0] != 0xff || d[1] != 0xd8)
            decodeFailed();
        const std::uint8_t* p = d + 2;
        const std::uint8_t* end = d + size;
        bool allocated = false, sawScan = false;
        for (;;) {
            // Bytes that are no marker are passed over, as Bun does for a damaged file.
            while (p + 1 < end && !(p[0] == 0xff && p[1] != 0 && p[1] != 0xff)) {
                p = static_cast<const std::uint8_t*>(std::memchr(p + 1, 0xff, std::size_t(end - p - 1)));
                if (p == nullptr)
                    p = end;
            }
            if (p + 1 >= end)
                break;
            const int m = p[1];
            p += 2;
            if (m == 0xd9)
                break;
            if (m == 0x01 || (m >= 0xd0 && m <= 0xd8))
                continue;
            if (p + 2 > end)
                break;
            const std::size_t len = std::size_t(p[0] << 8 | p[1]);
            if (len < 2 || len > std::size_t(end - p)) {
                if (sawScan)
                    break;
                decodeFailed();
            }
            const std::uint8_t* body = p + 2;
            const std::size_t n = len - 2;
            if (m == 0xc0 || m == 0xc1 || m == 0xc2) {
                progressive = m == 0xc2;
                frame(body, n);
            } else if ((m >= 0xc3 && m <= 0xcf) && m != 0xc4 && m != 0xc8 && m != 0xcc) {
                decodeFailed();  // lossless, differential or arithmetic coding
            } else if (m == 0xc4) {
                std::size_t at = 0;
                while (at + 17 <= n) {
                    const int cls = body[at] >> 4, id = body[at] & 15;
                    int total = 0;
                    for (int i = 0; i < 16; ++i)
                        total += body[at + 1 + std::size_t(i)];
                    if (cls > 1 || id > 3 || total > 256 || at + 17 + std::size_t(total) > n)
                        decodeFailed();
                    (cls ? ac : dc)[id].build(body + at + 1, body + at + 17, total);
                    at += 17 + std::size_t(total);
                }
            } else if (m == 0xdb) {
                std::size_t at = 0;
                while (at < n) {
                    const int wide = body[at] >> 4, id = body[at] & 15;
                    if (id > 3 || at + 1 + std::size_t(wide ? 128 : 64) > n)
                        decodeFailed();
                    for (int i = 0; i < 64; ++i)
                        qt[id][kZigzag[i]] = wide ? std::uint16_t(body[at + 1 + std::size_t(i) * 2] << 8 | body[at + 2 + std::size_t(i) * 2])
                                                  : body[at + 1 + std::size_t(i)];
                    at += 1 + std::size_t(wide ? 128 : 64);
                }
            } else if (m == 0xdd && n >= 2) {
                restartInterval = body[0] << 8 | body[1];
            } else if (m == 0xee && n >= 12 && std::memcmp(body, "Adobe", 5) == 0) {
                adobe = body[11];
            } else if (m == 0xda) {
                if (!allocated) {
                    if (!haveFrame)
                        decodeFailed();
                    allocate();
                    allocated = true;
                }
                sawScan = true;
                p = scan(body, n);
                continue;
            }
            p += len;
        }
        if (!sawScan)
            decodeFailed();
        if (progressive) {
            readWaiting(threadsFor(width, height, threads));
            finishProgressive(threadsFor(width, height, threads));
        }
    }
};

/// One row of a component at the size of the picture: libjpeg's triangle filters where the chroma has half the
/// samples, plain repeats for the other ratios.
const std::uint8_t* fullRow(const Decoder& j, const Component& c, std::uint32_t y, std::uint8_t* scratch, std::uint32_t outWidth)
{
    // The samples the component has for those of the picture, across and down.
    const int ch_ = c.h * c.size, cv_ = c.v * c.size, mh = j.hmax * j.blockSize, mv = j.vmax * j.blockSize;
    const int hf = mh / ch_, vf = mv / cv_;
    const std::uint32_t cw = c.width, ch = c.height;
    const auto rowAt = [&](std::uint32_t r) { return c.plane.get() + std::size_t(std::min(r, ch - 1)) * c.stride; };
    if (ch_ == mh && cv_ == mv)
        return rowAt(y);
    // (libjpeg has no triangle filter at 1/8: the blocks are one sample.)
    const bool exact = mh % ch_ == 0 && mv % cv_ == 0 && j.blockSize > 1;
#if defined(PECHKA_IMAGE_NEON)
    if (exact && hf == 2 && vf <= 2 && cw > 2) {
        // The same sums: at the ends of the row the sample there stands for the one outside. (The plane and `scratch` have room for whole vectors.)
        const std::uint32_t r = y / unsigned(vf);
        const std::uint8_t* in0 = rowAt(r);
        const std::uint8_t* in1 = vf == 1 ? in0 : (y & 1) ? rowAt(r + 1) : rowAt(r == 0 ? 0 : r - 1);
        const uint8x8_t three = vdup_n_u8(3);
        const auto sums = [&](std::uint32_t x) { return vmlal_u8(vmovl_u8(vld1_u8(in1 + x)), vld1_u8(in0 + x), three); };
        const auto sum = [&](std::uint32_t x) { return std::uint16_t(in0[x] * 3 + in1[x]); };
        uint16x8_t before = vdupq_n_u16(sum(0)), now = sums(0);
        const std::uint16_t end = sum(cw - 1);
        for (std::uint32_t x = 0; x < cw; x += 8) {
            uint16x8_t next;
            if (cw - x > 8) {
                next = sums(x + 8);
            } else {
                std::uint16_t lane[9];
                vst1q_u16(lane, now);
                lane[cw - x] = end;
                now = vld1q_u16(lane);
                next = vdupq_n_u16(end);
            }
            const uint16x8_t left = vextq_u16(before, now, 7), right = vextq_u16(now, next, 1), middle = vmulq_n_u16(now, 3);
            uint8x8x2_t out;
            if (vf == 2) {
                out.val[0] = vrshrn_n_u16(vaddq_u16(middle, left), 4);
                out.val[1] = vshrn_n_u16(vaddq_u16(vaddq_u16(middle, right), vdupq_n_u16(7)), 4);
            } else {
                // (Each sum is four times the sample.)
                out.val[0] = vshrn_n_u16(vaddq_u16(vaddq_u16(middle, left), vdupq_n_u16(4)), 4);
                out.val[1] = vrshrn_n_u16(vaddq_u16(middle, right), 4);
            }
            vst2_u8(scratch + std::size_t(x) * 2, out);
            before = now, now = next;
        }
        return scratch;
    }
#endif
    if (exact && hf == 2 && vf == 1 && cw > 2) {
        const std::uint8_t* in = rowAt(y);
        std::uint8_t* out = scratch;
        *out++ = in[0];
        *out++ = std::uint8_t((in[0] * 3 + in[1] + 2) >> 2);
        for (std::uint32_t x = 1; x + 1 < cw; ++x) {
            const int v = in[x] * 3;
            *out++ = std::uint8_t((v + in[x - 1] + 1) >> 2);
            *out++ = std::uint8_t((v + in[x + 1] + 2) >> 2);
        }
        *out++ = std::uint8_t((in[cw - 1] * 3 + in[cw - 2] + 1) >> 2);
        *out++ = in[cw - 1];
        return scratch;
    }
    if (exact && hf == 2 && vf == 2 && cw > 2) {
        const std::uint32_t r = y / 2;
        const std::uint8_t* in0 = rowAt(r);
        const std::uint8_t* in1 = (y & 1) ? rowAt(r + 1) : rowAt(r == 0 ? 0 : r - 1);
        std::uint8_t* out = scratch;
        int last, now = in0[0] * 3 + in1[0], next = in0[1] * 3 + in1[1];
        *out++ = std::uint8_t((now * 4 + 8) >> 4);
        *out++ = std::uint8_t((now * 3 + next + 7) >> 4);
        last = now, now = next;
        for (std::uint32_t x = 2; x < cw; ++x) {
            next = in0[x] * 3 + in1[x];
            *out++ = std::uint8_t((now * 3 + last + 8) >> 4);
            *out++ = std::uint8_t((now * 3 + next + 7) >> 4);
            last = now, now = next;
        }
        *out++ = std::uint8_t((now * 3 + last + 8) >> 4);
        *out++ = std::uint8_t((now * 4 + 7) >> 4);
        return scratch;
    }
    if (exact && hf == 1 && vf == 2) {
        const std::uint32_t r = y / 2;
        const std::uint8_t* in0 = rowAt(r);
        const std::uint8_t* in1 = (y & 1) ? rowAt(r + 1) : rowAt(r == 0 ? 0 : r - 1);
        const int bias = (y & 1) ? 2 : 1;
        for (std::uint32_t x = 0; x < cw; ++x)
            scratch[x] = std::uint8_t((in0[x] * 3 + in1[x] + bias) >> 2);
        return scratch;
    }
    const std::uint8_t* in = rowAt(std::uint32_t(std::uint64_t(y) * unsigned(cv_) / unsigned(mv)));
    for (std::uint32_t x = 0; x < outWidth; ++x)
        scratch[x] = in[std::min<std::uint32_t>(std::uint32_t(std::uint64_t(x) * unsigned(ch_) / unsigned(mh)), cw - 1)];
    return scratch;
}

}  // namespace

/// The segments before the picture that hold a color profile: each has its number and how many there are.
std::string jpegProfile(const std::uint8_t* d, std::size_t size)
{
    std::string_view parts[256];
    std::size_t total = 0;
    for (std::size_t at = 2; at + 4 <= size;) {
        if (d[at] != 0xff || d[at + 1] == 0 || d[at + 1] == 0xff) {
            ++at;
            continue;
        }
        const int m = d[at + 1];
        if (m == 0x01 || (m >= 0xd0 && m <= 0xd8)) {
            at += 2;
            continue;
        }
        const std::size_t len = std::size_t(d[at + 2] << 8 | d[at + 3]);
        const std::uint8_t* body = d + at + 4;
        if (m == 0xda || m == 0xd9 || len < 2 || at + 2 + len > size)
            break;
        if (m == 0xe2 && len >= 16 && std::memcmp(body, "ICC_PROFILE", 12) == 0) {
            const std::size_t i = body[12];
            if (total == 0)
                total = body[13];
            if (i == 0 || i > total || body[13] != total || parts[i].data() != nullptr)
                return std::string();
            parts[i] = std::string_view(reinterpret_cast<const char*>(body) + 14, len - 16);
        }
        at += 2 + len;
    }
    std::string profile;
    for (std::size_t i = 1; i <= total; ++i) {
        if (parts[i].data() == nullptr)
            return std::string();
        profile.append(parts[i]);
    }
    return profile;
}

bool jpegSize(const std::uint8_t* d, std::size_t size, std::uint32_t& w, std::uint32_t& h, int& orientation)
{
    orientation = 1;
    if (size < 4 || d[0] != 0xff || d[1] != 0xd8)
        return false;
    std::size_t at = 2;
    while (at + 4 <= size) {
        if (d[at] != 0xff || d[at + 1] == 0 || d[at + 1] == 0xff) {
            ++at;
            continue;
        }
        const int m = d[at + 1];
        if (m == 0x01 || (m >= 0xd0 && m <= 0xd8)) {
            at += 2;
            continue;
        }
        const std::size_t len = std::size_t(d[at + 2] << 8 | d[at + 3]);
        const std::uint8_t* body = d + at + 4;
        if (len < 2 || at + 2 + len > size)
            return false;
        if (m >= 0xc0 && m <= 0xcf && m != 0xc4 && m != 0xc8 && m != 0xcc) {
            if (len < 7)
                return false;
            h = std::uint32_t(body[1] << 8 | body[2]);
            w = std::uint32_t(body[3] << 8 | body[4]);
            return w != 0 && h != 0;
        }
        if (m == 0xda || m == 0xd9)
            return false;
        if (m == 0xe1 && len >= 16 && std::memcmp(body, "Exif\0\0", 6) == 0) {
            // The Orientation tag (0x0112) of the first directory of the TIFF block.
            const std::uint8_t* t = body + 6;
            const std::size_t n = len - 8;
            const bool little = t[0] == 'I';
            const auto u16 = [&](std::size_t o) { return o + 2 <= n ? unsigned(little ? t[o] | t[o + 1] << 8 : t[o] << 8 | t[o + 1]) : 0u; };
            const auto u32 = [&](std::size_t o) { return o + 4 <= n ? (little ? u16(o) | u16(o + 2) << 16 : u16(o) << 16 | u16(o + 2)) : 0u; };
            const std::size_t dir = u32(4);
            const unsigned entries = u16(dir);
            for (unsigned i = 0; i < entries && dir + 14 + std::size_t(i) * 12 <= n; ++i) {
                const std::size_t e = dir + 2 + std::size_t(i) * 12;
                if (u16(e) == 0x0112) {
                    const unsigned v = u16(e + 8);
                    if (v >= 1 && v <= 8)
                        orientation = int(v);
                }
            }
        }
        at += 2 + len;
    }
    return false;
}

namespace {

/// The rows `from` to `to` of the picture, of the samples of the components.
void colorRows(const Decoder& j, std::uint32_t from, std::uint32_t to, Pixels& out)
{
    const std::uint32_t w = out.width;
    // libjpeg's tables for YCbCr to RGB, in 16 bits of fraction.
    std::int32_t crR[256], cbB[256], crG[256], cbG[256];
    for (int i = 0; i < 256; ++i) {
        const std::int32_t x = i - 128;
        crR[i] = (91881 * x + 32768) >> 16;
        cbB[i] = (116130 * x + 32768) >> 16;
        crG[i] = -46802 * x;
        cbG[i] = -22554 * x + 32768;
    }
    const bool rgb = j.count == 3 && (j.adobe == 0 || (j.comps[0].id == 'R' && j.comps[1].id == 'G' && j.comps[2].id == 'B'));
    const std::size_t scratchSize = std::size_t(w) + std::size_t(j.mcusX) * 32 + 16;
    std::vector<std::uint8_t> scratch(scratchSize * 4);
    for (std::uint32_t y = from; y < to; ++y) {
        const std::uint8_t* rows[4] = {};
        for (int i = 0; i < j.count; ++i)
            rows[i] = fullRow(j, j.comps[i], y, scratch.data() + scratchSize * std::size_t(i), w);
        std::uint8_t* dst = out.rgba.get() + std::size_t(y) * w * 4;
        if (j.count == 1) {
            for (std::uint32_t x = 0; x < w; ++x, dst += 4) {
                dst[0] = dst[1] = dst[2] = rows[0][x];
                dst[3] = 255;
            }
            continue;
        }
        std::uint32_t x = 0;
#if defined(PECHKA_IMAGE_NEON)
        if (j.count == 3) {
            // (Each step gives the values of the tables: tried with all 256, and the green sum is the same one.)
            const auto green = [](int16x4_t cb, int16x4_t cr) { return vrshrn_n_s32(vmlal_n_s16(vmull_n_s16(cb, -22554), cr, 65536 - 46802), 16); };
            for (; x + 16 <= w; x += 16, dst += 64) {
                uint8x16x4_t to{{vld1q_u8(rows[0] + x), vld1q_u8(rows[1] + x), vld1q_u8(rows[2] + x), vdupq_n_u8(255)}};
                if (!rgb) {
                    uint8x8_t out[3][2];
                    for (int half = 0; half < 2; ++half) {
                        const auto part = [half](uint8x16_t v) { return vreinterpretq_s16_u16(vmovl_u8(half == 0 ? vget_low_u8(v) : vget_high_u8(v))); };
                        const int16x8_t luma = part(to.val[0]), cb = vsubq_s16(part(to.val[1]), vdupq_n_s16(128)), cr = vsubq_s16(part(to.val[2]), vdupq_n_s16(128));
                        out[0][half] = vqmovun_s16(vaddq_s16(luma, vqrdmulhq_n_s16(vshlq_n_s16(cr, 1), 22970)));
                        out[1][half] = vqmovun_s16(vaddq_s16(vsubq_s16(luma, cr), vcombine_s16(green(vget_low_s16(cb), vget_low_s16(cr)), green(vget_high_s16(cb), vget_high_s16(cr)))));
                        out[2][half] = vqmovun_s16(vaddq_s16(luma, vqrdmulhq_n_s16(vshlq_n_s16(cb, 1), 29033)));
                    }
                    for (int c = 0; c < 3; ++c)
                        to.val[c] = vcombine_u8(out[c][0], out[c][1]);
                }
                vst4q_u8(dst, to);
            }
        }
#endif
        for (; x < w; ++x, dst += 4) {
            int r = rows[0][x], g = rows[1][x], b = rows[2][x];
            if (!rgb && !(j.count == 4 && j.adobe != 2)) {
                const int luma = r, cb = g, cr = b;
                r = clamp8(luma + crR[cr]);
                g = clamp8(luma + ((cbG[cb] + crG[cr]) >> 16));
                b = clamp8(luma + cbB[cb]);
            }
            if (j.count == 4) {
                // Adobe keeps CMYK inverted; a YCCK file holds the complement of that after the color step.
                const int k = rows[3][x];
                if (j.adobe == 2)
                    r = 255 - r, g = 255 - g, b = 255 - b;
                r = (r * k + 127) / 255, g = (g * k + 127) / 255, b = (b * k + 127) / 255;
            }
            dst[0] = std::uint8_t(r), dst[1] = std::uint8_t(g), dst[2] = std::uint8_t(b), dst[3] = 255;
        }
    }
}

}  // namespace

void decodeJpeg(const std::uint8_t* data, std::size_t size, Pixels& out, int shrink, unsigned threads)
{
    std::unique_ptr<Decoder> owner(new Decoder{data, size});
    Decoder& j = *owner;
    j.blockSize = 8 / shrink;
    bool allocated = false;
    const auto allocate = [&] {
        for (int i = 0; i < j.count; ++i) {
            Component& c = j.comps[i];
            const std::uint64_t across = std::uint64_t(j.hmax) * 8, down = std::uint64_t(j.vmax) * 8;
            c.width = std::uint32_t((std::uint64_t(j.width) * unsigned(c.h * c.size) + across - 1) / across);
            c.height = std::uint32_t((std::uint64_t(j.height) * unsigned(c.v * c.size) + down - 1) / down);
        }
        out.allocate((j.width + unsigned(shrink) - 1) / unsigned(shrink), (j.height + unsigned(shrink) - 1) / unsigned(shrink));
        threads = threadsFor(j.width, j.height, threads);
        allocated = true;
    };
    // The colors are made on a thread of their own, behind the one that reads the bits.
    std::thread behind;
    bool colored = false;
    j.began = [&] {
        allocate();
        if (threads < 2)
            return;
        try {
            behind = std::thread([&j, &out]() noexcept {
                const std::uint32_t rowsOfMcu = std::uint32_t(j.vmax * j.blockSize);
                for (std::uint32_t y = 0; y < out.height;) {
                    const int rows = j.rows.load(std::memory_order_acquire);
                    if (rows < 0)
                        return;
                    // (The last row of an MCU needs the chroma of the next.)
                    const std::uint32_t to = rows == j.mcusY ? out.height : rows == 0 ? 0 : std::uint32_t(rows) * rowsOfMcu - 1;
                    if (to <= y) {
                        j.rows.wait(rows, std::memory_order_acquire);
                        continue;
                    }
                    colorRows(j, y, to, out);
                    y = to;
                }
            });
            colored = true;
        } catch (const std::system_error&) {
            // No more threads: this one does it.
        }
    };
    j.ended = [&] {
        if (behind.joinable())
            behind.join();
        colored = false;
    };
    try {
        j.parse(threads);
    } catch (...) {
        if (behind.joinable()) {
            j.rows.store(-1);
            j.rows.notify_one();
            behind.join();
        }
        throw;
    }
    if (behind.joinable())
        behind.join();
    if (!allocated)
        allocate();
    if (colored)
        return;
    const std::size_t strips = threads < 2 ? 1 : std::min<std::size_t>(out.height, std::size_t(threads) * 2);
    inParallel(threads, strips, [&](std::size_t i) {
        colorRows(j, std::uint32_t(out.height * i / strips), std::uint32_t(out.height * (i + 1) / strips), out);
    });
}

// ---- the encoder ----

namespace {

const std::uint8_t kLumaQuant[64] = {16, 11, 10, 16, 24,  40,  51,  61,  12, 12, 14, 19, 26,  58,  60,  55,  14, 13, 16, 24, 40,  57,
                                     69, 56, 14, 17, 22, 29,  51,  87,  80,  62, 18, 22, 37, 56,  68,  109, 103, 77, 24, 35, 55, 64,
                                     81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99};
const std::uint8_t kChromaQuant[64] = {17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99,
                                       99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
                                       99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99};
const std::uint8_t kDcLumaCounts[16] = {0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0};
const std::uint8_t kDcChromaCounts[16] = {0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0};
const std::uint8_t kDcValues[12] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11};
const std::uint8_t kAcLumaCounts[16] = {0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d};
const std::uint8_t kAcLumaValues[162] = {
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1,
    0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56,
    0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85,
    0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa,
    0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6,
    0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9,
    0xfa};
const std::uint8_t kAcChromaCounts[16] = {0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77};
const std::uint8_t kAcChromaValues[162] = {
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42,
    0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19,
    0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
    0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83,
    0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8,
    0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4,
    0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9,
    0xfa};

/// The division by a value of a quantization table (times 8, the scale of the DCT) as libjpeg-turbo does it: a
/// multiplication by a 16-bit reciprocal, which can be one off a true division. By the places of a block.
struct Reciprocals
{
    std::uint16_t multiplier[64], correction[64];
    std::int16_t shift[64];  // after the upper 16 bits of the product are taken

    explicit Reciprocals(const std::uint8_t* quant)
    {
        for (int i = 0; i < 64; ++i) {
            const std::uint32_t divisor = std::uint32_t(quant[i]) * 8;
            int r = 16 + std::bit_width(divisor) - 1;
            std::uint32_t fq = (std::uint32_t(1) << r) / divisor;
            const std::uint32_t fr = (std::uint32_t(1) << r) % divisor;
            std::uint32_t c = divisor / 2;
            if (fr == 0) {
                fq >>= 1;
                --r;
            } else if (fr <= divisor / 2) {
                ++c;
            } else {
                ++fq;
            }
            multiplier[i] = std::uint16_t(fq), correction[i] = std::uint16_t(c), shift[i] = std::int16_t(r - 16);
        }
    }
};

#if defined(PECHKA_IMAGE_NEON)
/// One pass of libjpeg's accurate integer forward DCT.
template <bool second>
inline void forwardPass(int16x8_t* d)
{
    const auto narrow = [](int32x4_t lo, int32x4_t hi) {
        constexpr int n = second ? kConstBits + kPass1Bits : kConstBits - kPass1Bits;
        return vcombine_s16(vrshrn_n_s32(lo, n), vrshrn_n_s32(hi, n));
    };
    const int16x8_t t0 = vaddq_s16(d[0], d[7]), t7 = vsubq_s16(d[0], d[7]), t1 = vaddq_s16(d[1], d[6]), t6 = vsubq_s16(d[1], d[6]);
    const int16x8_t t2 = vaddq_s16(d[2], d[5]), t5 = vsubq_s16(d[2], d[5]), t3 = vaddq_s16(d[3], d[4]), t4 = vsubq_s16(d[3], d[4]);
    const int16x8_t t10 = vaddq_s16(t0, t3), t13 = vsubq_s16(t0, t3), t11 = vaddq_s16(t1, t2), t12 = vsubq_s16(t1, t2);
    if constexpr (second)
        d[0] = vrshrq_n_s16(vaddq_s16(t10, t11), kPass1Bits), d[4] = vrshrq_n_s16(vsubq_s16(t10, t11), kPass1Bits);
    else
        d[0] = vshlq_n_s16(vaddq_s16(t10, t11), kPass1Bits), d[4] = vshlq_n_s16(vsubq_s16(t10, t11), kPass1Bits);
    const auto both = [&](std::int16_t k12, std::int16_t k13) {
        return narrow(vmlal_n_s16(vmull_n_s16(vget_low_s16(t12), k12), vget_low_s16(t13), k13), vmlal_n_s16(vmull_n_s16(vget_high_s16(t12), k12), vget_high_s16(t13), k13));
    };
    d[2] = both(F0541, F0541 + F0765), d[6] = both(F0541 - F1847, F0541);
    const Odd lo = oddPart(vget_low_s16(t4), vget_low_s16(t5), vget_low_s16(t6), vget_low_s16(t7));
    const Odd hi = oddPart(vget_high_s16(t4), vget_high_s16(t5), vget_high_s16(t6), vget_high_s16(t7));
    d[7] = narrow(lo.of7, hi.of7), d[5] = narrow(lo.of5, hi.of5), d[3] = narrow(lo.of3, hi.of3), d[1] = narrow(lo.of1, hi.of1);
}

/// The quantized coefficients of a block of samples.
void transformBlock(const std::uint8_t* samples, std::size_t stride, const Reciprocals& q, std::int16_t* block)
{
    int16x8_t d[8];
    for (int y = 0; y < 8; ++y)
        d[y] = vreinterpretq_s16_u16(vsubl_u8(vld1_u8(samples + std::size_t(y) * stride), vdup_n_u8(128)));
    transpose(d);
    forwardPass<false>(d);
    transpose(d);
    forwardPass<true>(d);
    for (int y = 0; y < 8; ++y) {
        const uint16x8_t m = vld1q_u16(q.multiplier + y * 8), v = vaddq_u16(vreinterpretq_u16_s16(vabsq_s16(d[y])), vld1q_u16(q.correction + y * 8));
        const uint16x8_t high = vuzp2q_u16(vreinterpretq_u16_u32(vmull_u16(vget_low_u16(v), vget_low_u16(m))), vreinterpretq_u16_u32(vmull_high_u16(v, m)));
        const int16x8_t size = vreinterpretq_s16_u16(vshlq_u16(high, vnegq_s16(vld1q_s16(q.shift + y * 8)))), sign = vshrq_n_s16(d[y], 15);
        vst1q_s16(block + y * 8, vsubq_s16(veorq_s16(size, sign), sign));
    }
}
#else
/// libjpeg's accurate integer forward DCT, in place; the output is 8 times the DCT.
void forwardDct(std::int32_t* d)
{
    for (int pass = 0; pass < 2; ++pass) {
        const int step = pass == 0 ? 1 : 8, next = pass == 0 ? 8 : 1;
        for (int i = 0; i < 8; ++i) {
            std::int32_t* p = d + i * next;
            const std::int32_t tmp0 = p[0] + p[7 * step], tmp7 = p[0] - p[7 * step], tmp1 = p[step] + p[6 * step], tmp6 = p[step] - p[6 * step];
            const std::int32_t tmp2 = p[2 * step] + p[5 * step], tmp5 = p[2 * step] - p[5 * step], tmp3 = p[3 * step] + p[4 * step],
                               tmp4 = p[3 * step] - p[4 * step];
            const std::int32_t tmp10 = tmp0 + tmp3, tmp13 = tmp0 - tmp3, tmp11 = tmp1 + tmp2, tmp12 = tmp1 - tmp2;
            const int n = pass == 0 ? kConstBits - kPass1Bits : kConstBits + kPass1Bits;
            if (pass == 0) {
                p[0] = (tmp10 + tmp11) * (1 << kPass1Bits);
                p[4 * step] = (tmp10 - tmp11) * (1 << kPass1Bits);
            } else {
                p[0] = descale(tmp10 + tmp11, kPass1Bits);
                p[4 * step] = descale(tmp10 - tmp11, kPass1Bits);
            }
            std::int32_t z1 = (tmp12 + tmp13) * F0541;
            p[2 * step] = descale(z1 + tmp13 * F0765, n);
            p[6 * step] = descale(z1 - tmp12 * F1847, n);
            z1 = tmp4 + tmp7;
            std::int32_t z2 = tmp5 + tmp6, z3 = tmp4 + tmp6, z4 = tmp5 + tmp7;
            const std::int32_t z5 = (z3 + z4) * F1175;
            const std::int32_t t4 = tmp4 * F0298, t5 = tmp5 * F2053, t6 = tmp6 * F3072, t7 = tmp7 * F1501;
            z1 *= -F0899, z2 *= -F2562, z3 = z3 * -F1961 + z5, z4 = z4 * -F0390 + z5;
            p[7 * step] = descale(t4 + z1 + z3, n);
            p[5 * step] = descale(t5 + z2 + z4, n);
            p[3 * step] = descale(t6 + z2 + z3, n);
            p[step] = descale(t7 + z1 + z4, n);
        }
    }
}

/// The quantized coefficients of a block of samples.
void transformBlock(const std::uint8_t* samples, std::size_t stride, const Reciprocals& q, std::int16_t* block)
{
    std::int32_t d[64];
    for (int y = 0; y < 8; ++y)
        for (int x = 0; x < 8; ++x)
            d[y * 8 + x] = samples[std::size_t(y) * stride + std::size_t(x)] - 128;
    forwardDct(d);
    for (int i = 0; i < 64; ++i) {
        const std::uint32_t magnitude = std::uint32_t(d[i] < 0 ? -d[i] : d[i]);
        const std::int32_t v = std::int32_t(((magnitude + q.correction[i]) * q.multiplier[i]) >> 16 >> q.shift[i]);
        block[i] = std::int16_t(d[i] < 0 ? -v : v);
    }
}
#endif

/// The places of the values that are not zero, in the file's order: a bit for each.
std::uint64_t valuesOf(const std::int16_t* block)
{
#if defined(PECHKA_IMAGE_NEON)
    static const std::uint8_t weights[16] = {1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128};
    uint8x16x4_t zero;
    uint8x16_t bits[4];
    for (int i = 0; i < 4; ++i)
        zero.val[i] = vuzp1q_u8(vreinterpretq_u8_u16(vceqzq_s16(vld1q_s16(block + i * 16))), vreinterpretq_u8_u16(vceqzq_s16(vld1q_s16(block + i * 16 + 8))));
    for (int i = 0; i < 4; ++i)
        bits[i] = vandq_u8(vqtbl4q_u8(zero, vld1q_u8(kZigzag + i * 16)), vld1q_u8(weights));
    const uint8x16_t sum = vpaddq_u8(vpaddq_u8(bits[0], bits[1]), vpaddq_u8(bits[2], bits[3]));
    return ~vgetq_lane_u64(vreinterpretq_u64_u8(vpaddq_u8(sum, sum)), 0);
#else
    std::uint64_t values = 0;
    for (int k = 0; k < 64; ++k)
        values |= std::uint64_t(block[kZigzag[k]] != 0) << k;
    return values;
#endif
}

/// Bits in a row, as they are before the byte 0 that a file has after each 0xff: the parts of a scan are made apart, and
/// joined.
struct BitString
{
    std::unique_ptr<char[]> room;
    std::size_t size = 0, capacity = 0;
    std::uint64_t acc = 0;  // the last `n` bits, less than 32
    int n = 0;

    /// `code` has no bits above its `length`, which is 27 at most.
    void bits(unsigned code, int length)
    {
        acc = acc << length | code;
        n += length;
        if (n >= 32) {
            n -= 32;
            const std::uint32_t four = std::uint32_t(acc >> n);
            for (int i = 0; i < 4; ++i)
                room[size + unsigned(i)] = char(four >> (24 - i * 8));
            size += 4;
        }
    }
    /// Room for one more block: at most 64 values of 27 bits.
    void fit()
    {
        if (size + 256 <= capacity)
            return;
        capacity = capacity * 2 + 16384;
        std::unique_ptr<char[]> more(new char[capacity]);
        if (size != 0)
            std::memcpy(more.get(), room.get(), size);
        room = std::move(more);
    }
};

/// The data of a scan, made of its parts: with the byte 0 after each 0xff, and with ones to the end of the last byte.
void appendScan(std::string& out, const std::vector<BitString>& parts)
{
    std::uint64_t acc = 0;
    int n = 0;
    char some[8192];
    std::size_t made = 0;
    const auto byte = [&](unsigned b) {
        some[made++] = char(b);
        if (b == 0xff)
            some[made++] = 0;
    };
    const auto add = [&](std::uint32_t v, int length) {
        acc = acc << length | v;
        n += length;
        if (n < 32)
            return;
        n -= 32;
        const std::uint32_t four = std::uint32_t(acc >> n);
        if (made + 8 > sizeof some) {
            out.append(some, made);
            made = 0;
        }
        if ((four & (~four - 0x01010101u) & 0x80808080u) != 0) {  // a byte 0xff
            for (int at = 24; at >= 0; at -= 8)
                byte(four >> at & 255);
            return;
        }
        for (int i = 0; i < 4; ++i)
            some[made + unsigned(i)] = char(four >> (24 - i * 8));
        made += 4;
    };
    for (const BitString& part : parts) {
        const std::uint8_t* p = reinterpret_cast<const std::uint8_t*>(part.room.get());
        for (std::size_t at = 0; at < part.size; at += 4)
            add(std::uint32_t(p[at]) << 24 | std::uint32_t(p[at + 1]) << 16 | std::uint32_t(p[at + 2]) << 8 | p[at + 3], 32);
        if (part.n != 0)
            add(std::uint32_t(part.acc & ((std::uint64_t(1) << part.n) - 1)), part.n);
    }
    out.append(some, made);
    made = 0;
    for (; n > 0; n -= 8)
        byte(unsigned((n >= 8 ? acc >> (n - 8) : acc << (8 - n) | ((1u << (8 - n)) - 1)) & 255));
    out.append(some, made);
}

constexpr std::size_t kProfilePart = 65533 - 14;  // how much of a color profile one segment holds

void writeMarker(std::string& out, int m, std::size_t length)
{
    const char b[4] = {char(0xff), char(m), char((length + 2) >> 8), char(length + 2)};
    out.append(b, 4);
}

struct Codes
{
    std::uint16_t code[256];
    std::uint8_t size[256] = {};

    Codes(const std::uint8_t* counts, const std::uint8_t* values)
    {
        unsigned c = 0;
        int k = 0;
        for (int len = 1; len <= 16; ++len, c <<= 1)
            for (int i = 0; i < counts[len - 1]; ++i, ++k, ++c) {
                code[values[k]] = std::uint16_t(c);
                size[values[k]] = std::uint8_t(len);
            }
    }
};

/// A difference of DC values, with its code.
inline void writeDc(BitString& w, const Codes& codes, int diff)
{
    const int size = std::bit_width(unsigned(std::abs(diff)));
    w.bits(unsigned(codes.code[size]) << size | (unsigned(diff < 0 ? diff - 1 : diff) & ((1u << size) - 1)), codes.size[size] + size);
}

/// The AC values of a block.
inline void writeAc(BitString& w, const Codes& codes, const std::int16_t* block)
{
    std::uint64_t values = valuesOf(block) & ~std::uint64_t(1);
    const bool ends = (values >> 63) == 0;
    for (int k = 0; values != 0; values &= values - 1) {
        const int at = std::countr_zero(values);
        int run = at - k - 1;
        k = at;
        for (; run > 15; run -= 16)
            w.bits(codes.code[0xf0], codes.size[0xf0]);
        const int v = block[kZigzag[at]], size = std::bit_width(unsigned(std::abs(v)));
        w.bits(unsigned(codes.code[run << 4 | size]) << size | (unsigned(v + (v >> 31)) & ((1u << size) - 1)), codes.size[run << 4 | size] + size);
    }
    if (ends)
        w.bits(codes.code[0], codes.size[0]);
}

void writeTable(std::string& out, int id, const std::uint8_t* counts, const std::uint8_t* values, std::size_t total)
{
    writeMarker(out, 0xc4, 17 + total);
    out.push_back(char(id));
    out.append(reinterpret_cast<const char*>(counts), 16);
    out.append(reinterpret_cast<const char*>(values), total);
}

}  // namespace

void encodeJpeg(const Pixels& in, int quality, bool progressive, const std::string& profile, std::string& out, unsigned threads)
{
    if (in.width > 65535 || in.height > 65535)
        throw Failure{"ERR_IMAGE_ENCODE_FAILED", "Image: encode failed"};
    threads = threadsFor(in.width, in.height, threads);
    quality = std::clamp(quality, 1, 100);
    const int scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
    std::uint8_t quant[2][64];  // in the order of the block
    for (int t = 0; t < 2; ++t)
        for (int i = 0; i < 64; ++i)
            quant[t][i] = std::uint8_t(std::clamp(((t ? kChromaQuant : kLumaQuant)[i] * scale + 50) / 100, 1, 255));

    const Reciprocals reciprocals[2] = {Reciprocals(quant[0]), Reciprocals(quant[1])};

    out.append("\xff\xd8", 2);
    writeMarker(out, 0xe0, 14);
    out.append("JFIF\0\1\1\0\0\1\0\1\0\0", 14);
    const std::size_t segments = (profile.size() + kProfilePart - 1) / kProfilePart;
    for (std::size_t i = 0; i < segments; ++i) {
        const std::string_view part = std::string_view(profile).substr(i * kProfilePart, kProfilePart);
        writeMarker(out, 0xe2, 14 + part.size());
        out.append("ICC_PROFILE", 12).append({char(i + 1), char(segments)}).append(part);
    }
    for (int t = 0; t < 2; ++t) {
        writeMarker(out, 0xdb, 65);
        out.push_back(char(t));
        for (int i = 0; i < 64; ++i)
            out.push_back(char(quant[t][kZigzag[i]]));
    }
    writeMarker(out, progressive ? 0xc2 : 0xc0, 15);
    const char frame[15] = {8, char(in.height >> 8), char(in.height), char(in.width >> 8), char(in.width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1};
    out.append(frame, 15);
    writeTable(out, 0x00, kDcLumaCounts, kDcValues, 12);
    writeTable(out, 0x10, kAcLumaCounts, kAcLumaValues, 162);
    writeTable(out, 0x01, kDcChromaCounts, kDcValues, 12);
    writeTable(out, 0x11, kAcChromaCounts, kAcChromaValues, 162);
    const Codes dcLuma(kDcLumaCounts, kDcValues), acLuma(kAcLumaCounts, kAcLumaValues), dcChroma(kDcChromaCounts, kDcValues),
        acChroma(kAcChromaCounts, kAcChromaValues);

    // The geometry of 4:2:0: an MCU is 16x16 pixels, four luma blocks and one block of each chroma.
    const std::uint32_t W = in.width, H = in.height;
    const std::uint32_t mcusX = (W + 15) / 16, mcusY = (H + 15) / 16;
    const std::uint32_t lumaBlocksW = (W + 7) / 8, lumaBlocksH = (H + 7) / 8;
    const std::uint32_t chromaBlocksW = ((W + 1) / 2 + 7) / 8, chromaBlocksH = ((H + 1) / 2 + 7) / 8;
    // One row of MCUs at a time: 16 rows of Y, Cb and Cr at full size (the edges repeated), then the chroma halved.
    const std::size_t stride = std::size_t(mcusX) * 16;
    // A progressive file keeps every coefficient until its scans are written.
    const std::size_t blocksOfMcu = 6;
    std::unique_ptr<std::int16_t[]> kept;
    if (progressive)
        kept.reset(new std::int16_t[std::size_t(mcusX) * mcusY * blocksOfMcu * 64]);

    const auto loadRow = [&](std::uint32_t my, std::uint8_t* ycc, std::uint8_t* half) {
        for (std::uint32_t r = 0; r < 16; ++r) {
            const std::uint32_t y = std::min(my * 16 + r, H - 1);
            const std::uint8_t* src = in.rgba.get() + std::size_t(y) * W * 4;
            std::uint8_t* yRow = ycc + std::size_t(r) * stride;
            std::uint8_t* cbRow = yRow + stride * 16;
            std::uint8_t* crRow = cbRow + stride * 16;
            std::uint32_t x = 0;
#if defined(PECHKA_IMAGE_NEON)
            for (; x + 16 <= W; x += 16, src += 64) {
                const uint8x16x4_t from = vld4q_u8(src);
                const auto sum = [&](std::uint32_t start, std::uint16_t r, std::uint16_t g, std::uint16_t b, bool less, bool half) {
                    uint8x8_t parts[2];
                    for (int side = 0; side < 2; ++side) {
                        const auto part = [side](uint8x16_t v) { return vmovl_u8(side == 0 ? vget_low_u8(v) : vget_high_u8(v)); };
                        const uint16x8_t R = part(from.val[0]), G = part(from.val[1]), B = part(from.val[2]);
                        const auto four = [&](uint16x4_t R4, uint16x4_t G4, uint16x4_t B4) {
                            uint32x4_t s = vdupq_n_u32(start);
                            s = less && !half ? vmlsl_n_u16(s, R4, r) : vmlal_n_u16(s, R4, r);
                            s = less ? vmlsl_n_u16(s, G4, g) : vmlal_n_u16(s, G4, g);
                            s = less && half ? vmlsl_n_u16(s, B4, b) : vmlal_n_u16(s, B4, b);
                            return vshrn_n_u32(s, 16);
                        };
                        parts[side] = vmovn_u16(vcombine_u16(four(vget_low_u16(R), vget_low_u16(G), vget_low_u16(B)), four(vget_high_u16(R), vget_high_u16(G), vget_high_u16(B))));
                    }
                    return vcombine_u8(parts[0], parts[1]);
                };
                vst1q_u8(yRow + x, sum(32768, 19595, 38470, 7471, false, false));
                vst1q_u8(cbRow + x, sum((128 << 16) + 32767, 11059, 21709, 32768, true, false));
                vst1q_u8(crRow + x, sum((128 << 16) + 32767, 32768, 27439, 5329, true, true));
            }
#endif
            for (; x < W; ++x, src += 4) {
                const std::int32_t R = src[0], G = src[1], B = src[2];
                yRow[x] = std::uint8_t((19595 * R + 38470 * G + 7471 * B + 32768) >> 16);
                cbRow[x] = std::uint8_t((-11059 * R - 21709 * G + 32768 * B + (128 << 16) + 32767) >> 16);
                crRow[x] = std::uint8_t((32768 * R - 27439 * G - 5329 * B + (128 << 16) + 32767) >> 16);
            }
            for (std::size_t past = W; past < stride; ++past)
                yRow[past] = yRow[W - 1], cbRow[past] = cbRow[W - 1], crRow[past] = crRow[W - 1];
        }
        for (int c = 0; c < 2; ++c) {
            const std::uint8_t* full = ycc + stride * 16 * std::size_t(c + 1);
            std::uint8_t* to = half + stride / 2 * 8 * std::size_t(c);
            for (std::size_t y = 0; y < 8; ++y) {
                if (std::size_t(my) * 8 + y >= (std::size_t(H) + 1) / 2) {
                    // Below the picture libjpeg repeats the last chroma row, not the chroma of the last pixel row.
                    std::memcpy(to + y * (stride / 2), to + (y - 1) * (stride / 2), stride / 2);
                    continue;
                }
                const std::uint8_t* a = full + y * 2 * stride;
                const std::uint8_t* b = a + stride;
                int bias = 1;
                std::size_t x = 0;
#if defined(PECHKA_IMAGE_NEON)
                for (; x < stride / 2; x += 8)
                    vst1_u8(to + y * (stride / 2) + x, vshrn_n_u16(vaddq_u16(vpadalq_u8(vpaddlq_u8(vld1q_u8(a + x * 2)), vld1q_u8(b + x * 2)), vreinterpretq_u16_u32(vdupq_n_u32(0x00020001))), 2));
#endif
                for (; x < stride / 2; ++x, bias ^= 3)
                    to[y * (stride / 2) + x] = std::uint8_t((a[x * 2] + a[x * 2 + 1] + b[x * 2] + b[x * 2 + 1] + bias) >> 2);
            }
        }
    };
    const auto transformMcu = [&](std::uint32_t mx, std::uint32_t my, const std::uint8_t* ycc, const std::uint8_t* half, std::int16_t (*blocks)[64]) {
        // A luma block past the picture's own blocks is "dummy" in libjpeg: no AC, the DC of the block before it.
        for (std::uint32_t i = 0; i < 4; ++i) {
            const std::uint32_t bx = mx * 2 + (i & 1), by = my * 2 + (i >> 1);
            if (by >= lumaBlocksH) {
                std::memset(blocks[i], 0, sizeof blocks[i]);
                blocks[i][0] = blocks[(i & 2) ? 1 : 0][0];
                if (i == 3)
                    blocks[i][0] = blocks[1][0];
            } else if (bx >= lumaBlocksW) {
                std::memset(blocks[i], 0, sizeof blocks[i]);
                blocks[i][0] = blocks[i - 1][0];
            } else {
                transformBlock(ycc + std::size_t(i >> 1) * 8 * stride + std::size_t(bx) * 8, stride, reciprocals[0], blocks[i]);
            }
        }
        for (int c = 0; c < 2; ++c)
            transformBlock(half + stride / 2 * 8 * std::size_t(c) + std::size_t(mx) * 8, stride / 2, reciprocals[1], blocks[4 + c]);
    };
    // The rows of MCUs in strips, each on a thread. A strip begins with the DC values of the MCU before it.
    const std::size_t strips = threads < 2 ? 1 : std::min<std::size_t>(mcusY, std::size_t(threads) * 2);
    std::vector<BitString> parts(progressive ? 0 : strips);
    inParallel(threads, strips, [&](std::size_t strip) {
        const std::uint32_t from = std::uint32_t(mcusY * strip / strips), to = std::uint32_t(mcusY * (strip + 1) / strips);
        std::unique_ptr<std::uint8_t[]> ycc(new std::uint8_t[stride * 16 * 3 + stride * 8]);
        std::uint8_t* const half = ycc.get() + stride * 16 * 3;
        std::int16_t blocks[blocksOfMcu][64];
        int lastDc[3] = {0, 0, 0};
        BitString w;
        if (from != 0 && !progressive) {
            loadRow(from - 1, ycc.get(), half);
            transformMcu(mcusX - 1, from - 1, ycc.get(), half, blocks);
            lastDc[0] = blocks[3][0], lastDc[1] = blocks[4][0], lastDc[2] = blocks[5][0];
        }
        for (std::uint32_t my = from; my < to; ++my) {
            loadRow(my, ycc.get(), half);
            for (std::uint32_t mx = 0; mx < mcusX; ++mx) {
                if (progressive) {
                    transformMcu(mx, my, ycc.get(), half, reinterpret_cast<std::int16_t(*)[64]>(&kept[(std::size_t(my) * mcusX + mx) * blocksOfMcu * 64]));
                    continue;
                }
                transformMcu(mx, my, ycc.get(), half, blocks);
                for (int i = 0; i < 6; ++i) {
                    const int component = i < 4 ? 0 : i - 3;
                    w.fit();
                    writeDc(w, component == 0 ? dcLuma : dcChroma, blocks[i][0] - lastDc[component]);
                    lastDc[component] = blocks[i][0];
                    writeAc(w, component == 0 ? acLuma : acChroma, blocks[i]);
                }
            }
        }
        if (!progressive)
            parts[strip] = std::move(w);
    });
    if (!progressive) {
        writeMarker(out, 0xda, 10);
        out.append("\3\1\0\2\x11\3\x11\0\x3f\0", 10);
        appendScan(out, parts);
        out.append("\xff\xd9", 2);
        return;
    }
    // Two passes for each component, with the standard codes: the DC values first, then all the AC values. A
    // reader shows the picture coarse after the first scan.
    std::vector<BitString> scans[4];
    inParallel(threads, 4, [&](std::size_t scan) {
        BitString w;
        if (scan == 0) {
            int lastDc[3] = {0, 0, 0};
            for (std::size_t m = 0; m < std::size_t(mcusX) * mcusY; ++m)
                for (int i = 0; i < 6; ++i) {
                    const int component = i < 4 ? 0 : i - 3;
                    const int value = kept[(m * blocksOfMcu + std::size_t(i)) * 64];
                    w.fit();
                    writeDc(w, component == 0 ? dcLuma : dcChroma, value - lastDc[component]);
                    lastDc[component] = value;
                }
        } else {
            const std::size_t component = scan - 1;
            const std::uint32_t bw = component == 0 ? lumaBlocksW : chromaBlocksW, bh = component == 0 ? lumaBlocksH : chromaBlocksH;
            for (std::uint32_t by = 0; by < bh; ++by)
                for (std::uint32_t bx = 0; bx < bw; ++bx) {
                    const std::size_t m = component == 0 ? std::size_t(by / 2) * mcusX + bx / 2 : std::size_t(by) * mcusX + bx;
                    const std::size_t i = component == 0 ? (by & 1) * 2 + (bx & 1) : 3 + component;
                    w.fit();
                    writeAc(w, component == 0 ? acLuma : acChroma, &kept[(m * blocksOfMcu + i) * 64]);
                }
        }
        scans[scan].push_back(std::move(w));
    });
    writeMarker(out, 0xda, 10);
    out.append("\3\1\0\2\x10\3\x10\0\0\0", 10);
    appendScan(out, scans[0]);
    for (int component = 0; component < 3; ++component) {
        writeMarker(out, 0xda, 6);
        const char header[6] = {1, char(component + 1), char(component == 0 ? 0x00 : 0x01), 1, 63, 0};
        out.append(header, 6);
        appendScan(out, scans[component + 1]);
    }
    out.append("\xff\xd9", 2);
}

}  // namespace pechka::image
