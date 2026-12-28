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
#include <optional>
#include <system_error>
#include <thread>
#include <tuple>
#include <type_traits>
#include <vector>
#if defined(__ARM_NEON) && defined(__aarch64__)
#include <arm_neon.h>
#define PECHKA_IMAGE_NEON
#endif

#include "image_codec.hpp"
#include "on_threads.hpp"

namespace pechka::image {

namespace {

constexpr std::uint8_t kZigzag[64] = {0,  1,  8,  16, 9,  2,  3,  10, 17, 24, 32, 25, 18, 11, 4,  5,  12, 19, 26, 33, 40, 48,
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
        const uint16x4_t z0 = vreinterpret_u16_s16(r[0]), z4 = vreinterpret_u16_s16(r[4]);
        t0 = vshll_n_s16(vreinterpret_s16_u16(vadd_u16(z0, z4)), kConstBits), t1 = vshll_n_s16(vreinterpret_s16_u16(vsub_u16(z0, z4)), kConstBits);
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
/// `few` only the first four of each row and column can have a value. It multiplies by `q` itself.
template <bool few>
void inverseDctNeon(const std::int16_t* in, const std::uint16_t* q, std::uint8_t* out, std::size_t stride)
{
    int16x8_t ws[8];
    int16x4_t r[8];
    int32x4_t lo[8], hi[8];
    for (int k = 0; k < (few ? 4 : 8); ++k)
        r[k] = vreinterpret_s16_u16(vmul_u16(vreinterpret_u16_s16(vld1_s16(in + k * 8)), vld1_u16(q + k * 8)));
    inversePass<few>(r, lo);
    if constexpr (!few) {
        for (int k = 0; k < 8; ++k)
            r[k] = vreinterpret_s16_u16(vmul_u16(vreinterpret_u16_s16(vld1_s16(in + k * 8 + 4)), vld1_u16(q + k * 8 + 4)));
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

/// `x` times a constant of the DCTs below.
constexpr int fixed13(double x) { return int(x * (1 << kConstBits) + 0.5); }

/// One direction of libjpeg's inverse DCT of `N` samples, for those sizes that need no other: from the first `N` (at most 8)
/// coefficients `in`, the first of which has the rounding added. `T`: numbers, or vectors of them.
template <int N, class T> inline void inverseOf(const T* in, T* out) noexcept
{
    const T z0 = in[0];  // (with `kConstBits` bits more already)
    if constexpr (N == 3) {
        const T a = in[2] * fixed13(0.707106781), b = z0 + a, odd = in[1] * fixed13(1.224744871);
        out[0] = b + odd, out[2] = b - odd, out[1] = z0 - a - a;
    } else if constexpr (N == 5) {
        const T z1 = (in[2] + in[4]) * fixed13(0.790569415), z2 = (in[2] - in[4]) * fixed13(0.353553391), z3 = z0 + z2;
        const T e0 = z3 + z1, e1 = z3 - z1;
        const T z = (in[1] + in[3]) * fixed13(0.831253876), o0 = z + in[1] * fixed13(0.513743148), o1 = z - in[3] * fixed13(2.176250899);
        out[0] = e0 + o0, out[4] = e0 - o0, out[1] = e1 + o1, out[3] = e1 - o1, out[2] = z0 - z2 * 4;
    } else if constexpr (N == 6) {
        const T a = in[4] * fixed13(0.707106781), b = z0 + a, e1 = z0 - a - a, c = in[2] * fixed13(1.224744871), e0 = b + c, e2 = b - c;
        const T z = (in[1] + in[5]) * fixed13(0.366025404), o0 = z + (in[1] + in[3]) * (1 << kConstBits), o2 = z + (in[5] - in[3]) * (1 << kConstBits);
        const T o1 = (in[1] - in[3] - in[5]) * (1 << kConstBits);
        out[0] = e0 + o0, out[5] = e0 - o0, out[1] = e1 + o1, out[4] = e1 - o1, out[2] = e2 + o2, out[3] = e2 - o2;
    } else if constexpr (N == 7) {
        const T z1 = in[2], z2 = in[4], z3 = in[6], a = (z2 - z3) * fixed13(0.881747734), b = (z1 - z2) * fixed13(0.314692123);
        const T e1 = a + b + z0 - z2 * fixed13(1.841218003), both = z1 + z3, c = both * fixed13(1.274162392) + z0;
        const T e0 = a + c - z3 * fixed13(0.077722536), e2 = b + c - z1 * fixed13(2.470602249), e3 = z0 + (z2 - both) * fixed13(1.414213562);
        const T o = (in[1] + in[3]) * fixed13(0.935414347), p = (in[1] - in[3]) * fixed13(0.170262339);
        const T q = (in[3] + in[5]) * -fixed13(1.378756276), r = (in[1] + in[5]) * fixed13(0.613604268);
        const T o0 = o - p + r, o1 = o + p + q, o2 = q + r + in[5] * fixed13(1.870828693);
        out[0] = e0 + o0, out[6] = e0 - o0, out[1] = e1 + o1, out[5] = e1 - o1, out[2] = e2 + o2, out[4] = e2 - o2, out[3] = e3;
    } else if constexpr (N == 10) {
        const T a = in[4] * fixed13(1.144122806), b = in[4] * fixed13(0.437016024), c = z0 + a, d = z0 - b;
        const T z = (in[2] + in[6]) * fixed13(0.831253876), f = z + in[2] * fixed13(0.513743148), g = z - in[6] * fixed13(2.176250899);
        const T e0 = c + f, e4 = c - f, e1 = d + g, e3 = d - g, e2 = z0 - (a - b) * 2;
        const T sum = in[3] + in[7], less = in[3] - in[7], h = less * fixed13(0.309016994), z5 = in[5] * (1 << kConstBits);
        const T i = sum * fixed13(0.951056516), k = z5 + h, l = sum * fixed13(0.587785252), m = z5 - h - less * (1 << (kConstBits - 1));
        const T o0 = in[1] * fixed13(1.396802247) + i + k, o4 = in[1] * fixed13(0.221231742) - i + k, o2 = (in[1] - less) * (1 << kConstBits) - z5;
        const T o1 = in[1] * fixed13(1.260073511) - l - m, o3 = in[1] * fixed13(0.642039522) - l + m;
        out[0] = e0 + o0, out[9] = e0 - o0, out[1] = e1 + o1, out[8] = e1 - o1, out[2] = e2 + o2, out[7] = e2 - o2, out[3] = e3 + o3, out[6] = e3 - o3;
        out[4] = e4 + o4, out[5] = e4 - o4;
    } else if constexpr (N == 12) {
        const T a = in[4] * fixed13(1.224744871), b = z0 + a, c = z0 - a, d = in[2] * fixed13(1.366025404), z1 = in[2] * (1 << kConstBits), z2 = in[6] * (1 << kConstBits);
        const T e1 = z0 + (z1 - z2), e4 = z0 - (z1 - z2), e0 = b + (d + z2), e5 = b - (d + z2), e2 = c + (d - z1 - z2), e3 = c - (d - z1 - z2);
        const T f = in[3] * fixed13(1.306562965), g = in[3] * -F0541, h = in[1] + in[5], i = (h + in[7]) * fixed13(0.860918669), k = i + h * fixed13(0.261052384);
        const T l = (in[5] + in[7]) * -fixed13(1.045510580);
        const T o0 = k + f + in[1] * fixed13(0.280143716), o2 = k + l + g - in[5] * fixed13(1.478575242), o3 = l + i - f + in[7] * fixed13(1.586706681);
        const T o5 = i + g - in[1] * fixed13(0.676326758) - in[7] * fixed13(1.982889723);
        const T m = in[1] - in[7], n = in[3] - in[5], z = (m + n) * F0541, o1 = z + m * F0765, o4 = z - n * F1847;
        out[0] = e0 + o0, out[11] = e0 - o0, out[1] = e1 + o1, out[10] = e1 - o1, out[2] = e2 + o2, out[9] = e2 - o2, out[3] = e3 + o3, out[8] = e3 - o3;
        out[4] = e4 + o4, out[7] = e4 - o4, out[5] = e5 + o5, out[6] = e5 - o5;
    } else {
        static_assert(N == 14);
        const T a = in[4] * fixed13(1.274162392), b = in[4] * fixed13(0.314692123), c = in[4] * fixed13(0.881747734), d = z0 + a, f = z0 + b, g = z0 - c;
        const T z = (in[2] + in[6]) * fixed13(1.105676686), h = z + in[2] * fixed13(0.273079590), i = z - in[6] * fixed13(1.719280954);
        const T k = in[2] * fixed13(0.613604268) - in[6] * fixed13(1.378756276);
        const T e0 = d + h, e6 = d - h, e1 = f + i, e5 = f - i, e2 = g + k, e4 = g - k, e3 = z0 - (a + b - c) * 2;
        const T z4 = in[7] * (1 << kConstBits), sum = in[1] + in[5], less = in[1] - in[3];
        const T l = (in[1] + in[3]) * fixed13(1.334852607), m = sum * fixed13(1.197448846), n = sum * fixed13(0.752406978);
        const T o0 = l + m + z4 - in[1] * fixed13(1.126980169), p = less * fixed13(0.467085129) - z4, o6 = n - in[1] * fixed13(1.061150426) + p;
        const T q = (in[3] + in[5]) * -fixed13(0.158341681) - z4, o1 = l + q - in[3] * fixed13(0.424103948), o2 = m + q - in[5] * fixed13(2.373959773);
        const T r = (in[5] - in[3]) * fixed13(1.405321284), o4 = n + r + z4 - in[5] * fixed13(1.6906431334), o5 = p + r + in[3] * fixed13(0.674957567);
        const T o3 = (less - in[5]) * (1 << kConstBits) + z4;
        out[0] = e0 + o0, out[13] = e0 - o0, out[1] = e1 + o1, out[12] = e1 - o1, out[2] = e2 + o2, out[11] = e2 - o2, out[3] = e3 + o3, out[10] = e3 - o3;
        out[4] = e4 + o4, out[9] = e4 - o4, out[5] = e5 + o5, out[8] = e5 - o5, out[6] = e6 + o6, out[7] = e6 - o6;
    }
}

/// A block as `N`x`N` samples: for a picture at 3/8, 5/8, 6/8 or 7/8 of its size, and the parts of it that have half the samples.
template <int N> void inverseDctOf(const std::int16_t* block, const std::uint16_t* q, std::uint8_t* out, std::size_t stride) noexcept
{
    constexpr int kIn = std::min(N, 8);
    std::int32_t all[64];
    std::uint32_t most = 0;
    for (int k = 0; k < 64; ++k) {
        all[k] = block[k] * std::int32_t(q[k]);
        most += std::uint32_t(std::min(std::abs(all[k]), 1 << 20));
    }
    // Eight columns or rows at once, in 32 bits as long as they are enough: only the coefficients of a damaged file are so large that they are not.
    const auto in = [&](auto number) {
        using T = decltype(number);
        using Eight [[gnu::vector_size(8 * sizeof(T))]] = T;
        Eight from[8], to[N];
        for (int r = 0; r < kIn; ++r)
            for (int c = 0; c < 8; ++c)
                from[r][c] = all[r * 8 + c];
        from[0] = from[0] * (1 << kConstBits) + (1 << (kConstBits - kPass1Bits - 1));
        inverseOf<N>(from, to);
        for (int part = 0; part < N; part += 8) {
            const int rows = std::min(N - part, 8);
            for (int r = 0; r < 8; ++r)
                for (int c = 0; c < 8; ++c)
                    from[c][r] = r < rows ? std::int32_t(to[part + r][c] >> (kConstBits - kPass1Bits)) : 0;
            from[0] = from[0] * (1 << kConstBits) + (1 << (kConstBits + kPass1Bits + 2));
            Eight made[N];
            inverseOf<N>(from, made);
            for (int c = 0; c < N; ++c)
                for (int r = 0; r < rows; ++r)
                    // (Of the value ten bits count, as in libjpeg's table of the samples.)
                    out[std::size_t(part + r) * stride + std::size_t(c)] = clamp8((int(std::int64_t(made[c][r]) >> (kConstBits + kPass1Bits + 3) & 1023) ^ 512) - 512 + 128);
        }
    };
    if (most < 4096)
        in(std::int32_t());
    else
        in(std::int64_t());
}

struct Huffman
{
    bool set = false;
    std::uint8_t values[256];
    std::uint16_t look[512];  // for the next 9 bits: length << 8 | value, 0 for a longer code
    // Of the first scan of AC coefficients, for the next `kWhole` bits when they hold a code and the bits of its value: the value << 16 | the zeros before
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
    }
    void buildWhole()
    {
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
    int none = 0;  // how many of the bits are none of the file's

    /// The file has ended before the last bit that was taken.
    bool past() const { return n < none; }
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
                    b = 0, none += 8;  // a marker: it stays for the caller
            } else {
                none += 8;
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
        acc = 0, n = none = 0;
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

/// The blocks of a baseline scan, many at once: one loop reads the codes of them all, with no branch at the end of a block. A look at a
/// table takes the next code with the bits of its value, and what is after it as far as the look reaches.
class BaselineReader
{
public:
    static constexpr int kMostBlocks = 64;  ///< at once: as many as an MCU can have
    /// The coefficients in the order of a block, not multiplied yet, the first one as a difference. They have to be zero again before the next `read`.
    alignas(16) std::int16_t blocks[kMostBlocks][64] = {};
    std::uint8_t ends[kMostBlocks];  ///< for each, the place in the order of the file after its last coefficient that is not zero, or a later one

    BaselineReader(const std::uint8_t* from, const std::uint8_t* to) : p(from), end(to) {}

    /// The Huffman tables of each block of an MCU, `count` of them.
    void use(const Huffman* const (*tables)[2], int count)
    {
        const Step* made[kMostBlocks];
        for (int i = 0; i < count; ++i) {
            int k = 0;
            while (tables[k][0] != tables[i][0] || tables[k][1] != tables[i][1])
                ++k;
            if (k != i) {
                made[i] = made[k];
                continue;
            }
            steps.emplace_back(new Step[2 << kLook]);
            made[i] = steps.back().get();
            for (unsigned bits = 0; bits < 1u << kLook; ++bits) {
                steps.back()[bits] = step(bits, *tables[i][0], *tables[i][1], true);
                steps.back()[bits + (1u << kLook)] = step(bits, *tables[i][1], *tables[i][1], false);
            }
        }
        // (More MCUs are read at once, which have the same ones in turn.)
        first = made[0];
        for (int i = 0; i < kMostBlocks; ++i) {
            codes[i][0] = tables[i % count][0], codes[i][1] = tables[i % count][1];
            ways[i * 2] = made[i % count] + (1 << kLook), ways[i * 2 + 1] = made[(i + 1) % count];
        }
    }

    /// `count` blocks. False: the data has ended before the last one had all of its bits, and `back` goes to where it began.
    bool read(int count)
    {
        pull();
        const std::size_t begun = at;
        // The next bits, `left` of them and maybe more.
        const std::uint8_t* from = data + at / 8 + 7;
        std::uint64_t word = load(data + at / 8) << at % 8;
        std::uint64_t left = 56 - at % 8;  // (of which only the lowest 6 bits count, so that a step can be taken off as it is)
        const auto fill = [&] {
            word |= load(from) >> (left & 63);
            from += ~left >> 3 & 7;
            left |= 56;
        };
        std::int16_t* block = blocks[0];
        std::uint8_t* last = ends;
        const Step* const* tables = ways;  // those for the rest of this block and for the next one
        const Step* table = first;
        std::size_t place = 0;             // of the last coefficient of the block
        for (const std::int16_t* const end = blocks[count]; block != end;) {
            // Two looks, and more bits after the first one. Where to look the second time is taken from the bits without those, so that a look waits
            // only for the one before it. (A step takes `kMostOfStep` bits at most: there are 56 or more before the second one, so 33 before the first
            // one, and 10 after it.)
            std::uint64_t seen = word;
            for (int k = 0; k < 2; ++k) {
                const Step s = table[seen >> (64 - kLook)];
                const std::size_t to = place + (s >> 8 & 255);
                if (to > 62) [[unlikely]] {
                    // A long code, or a block that is full, which has no code for its end.
                    const int i = int(last - ends);
                    const bool isDc = table != ways[i * 2];
                    const auto [size, value] = codeAt(word, *codes[i][isDc ? 0 : 1]);
                    const int bits = value & 15;
                    const int v = bits == 0 ? 0 : int(word << size >> (64 - bits)), signedValue = bits != 0 && v < 1 << (bits - 1) ? v - (1 << bits) + 1 : v;
                    word <<= size + bits, left -= std::uint64_t(size + bits);
                    fill();
                    if (isDc) {
                        block[0] = std::int16_t(signedValue);
                        table = tables[0];
                        break;
                    }
                    place += unsigned(value >> 4) + 1;
                    const bool more = (bits != 0 || value == 0xf0) && place <= 63;
                    // (A run past the end puts its value at the last place, as in libjpeg.)
                    if (bits != 0)
                        block[kZigzag[std::min<std::size_t>(place, 63)]] = std::int16_t(signedValue);
                    if (!more || place == 63) {
                        *last++ = 64;
                        place = 0, table = tables[1];
                        block += 64, tables += 2;
                    }
                    break;
                }
                block[kZigzag[place + (s >> 16 & 255)]] = std::int16_t(s >> 32);
                const unsigned mask = unsigned(s >> 48), v = unsigned(word >> (-s & 63)) & mask;
                word <<= s & 63, left -= s;
                seen = word;
                if (k == 0)
                    fill();
                block[kZigzag[to]] = std::int16_t(v - (2 * v < mask ? mask : 0u));
                *last = std::uint8_t(to);
                // (Both tables are read before it is known which one is next: the wait for them would be the longest one here.)
                table = pick(s, tables[1], tables[0]);
                const std::size_t ended = s >> 24 & 1;
                place = to & (ended - 1);
                block += ended * 64, last += ended, tables += ended * 2;
                if (block == end)
                    break;
            }
        }
        at = std::size_t(from - data) * 8 - (left & 63);
        before = begun;
        return !whole || at <= size * 8;
    }
    void back() { at = before; }

    /// Goes on after the marker of a restart: true. If there is none the data goes on as it is.
    bool restart()
    {
        const std::uint8_t* const from = p;
        int m = -1;
        for (; p + 1 < end && m < 0; ++p)
            if (p[0] == 0xff && p[1] != 0 && p[1] != 0xff)
                m = p[1];
        if (m >= 0 && (m < 0xd0 || m > 0xd7)) {
            p = from;
            at = (at + 7) & ~std::size_t(7);
            return false;
        }
        p = m < 0 ? end : p + 1;
        at = size = 0;
        whole = false;
        return m >= 0;
    }
    /// Where the data ends, or a place before the next marker.
    const std::uint8_t* position() const { return p; }

private:
    static constexpr int kLook = 10, kMostOfStep = 23;
    // What a look finds, from the lowest bits on: how many bits it takes; where the last coefficient is then, `to` places on (too far
    // for a code that is longer than the look or a value of more bits than any file needs); how many places on the one is whose value is here (0 where none is); whether the block
    // ends; that value; and the bits of the last one, which are the last of those that are taken.
    using Step = std::uint64_t;
    static Step pack(int bits, int to, int at, bool ends, int value, unsigned mask)
    {
        return Step(bits) | Step(to) << 8 | Step(at) << 16 | Step(ends) << 24 | Step(std::uint16_t(value)) << 32 | Step(mask) << 48;
    }

    /// `a` when the block ends with `s`, or `b`, with no branch, whatever the compiler thinks of it.
    static const Step* pick(Step s, const Step* a, const Step* b)
    {
#if defined(__aarch64__) && defined(__GNUC__)
        __asm__("tst %[s], #0x1000000\n\tcsel %[a], %[a], %[b], ne" : [a] "+r"(a) : [s] "r"(s), [b] "r"(b) : "cc");
        return a;
#else
        return (s >> 24 & 1) != 0 ? a : b;
#endif
    }

    const std::uint8_t *p, *end;
    std::vector<std::unique_ptr<Step[]>> steps;
    const Step* first = nullptr;                  // of the difference of the first block, and what may come after it
    const Step* ways[kMostBlocks * 2 + 2] = {};   // for each block: of its other coefficients, and `first` of the next block
    const Huffman* codes[kMostBlocks][2] = {};
    // The data without the byte 0 after each 0xff. A block takes 64 codes of 31 bits at most.
    static constexpr std::size_t kMostTaken = kMostBlocks * 256, kRoom = 4 * kMostTaken;
    std::size_t size = 0, at = 0;  // in bytes; the next bit
    std::size_t before = 0;        // `at` before the last `read`
    bool whole = false;            // up to a marker or the end of the file: after it are zeros, as for libjpeg
    std::uint8_t data[kRoom + kMostTaken + 16];

    static std::uint64_t load(const std::uint8_t* from)
    {
        std::uint64_t v;
        std::memcpy(&v, from, 8);
        return std::endian::native == std::endian::little ? __builtin_bswap64(v) : v;
    }

    /// Reads on, so that `kMostTaken` bytes are there.
    void pull()
    {
        if (whole)
            at = std::min(at, size * 8);
        if (whole || at / 8 + kMostTaken <= size)
            return;
        std::memmove(data, data + at / 8, size - at / 8);
        size -= at / 8;
        at %= 8;
        while (size + 8 <= kRoom) {
            std::uint64_t v;
            if (end - p >= 8 && (std::memcpy(&v, p, 8), (v & (~v - 0x0101010101010101u) & 0x8080808080808080u) == 0)) {  // no byte 0xff
                std::memcpy(data + size, p, 8);
                p += 8, size += 8;
                continue;
            }
            if (p == end || (*p == 0xff && (p + 1 == end || p[1] != 0))) {
                whole = true;
                std::memset(data + size, 0, kMostTaken + 16);
                return;
            }
            data[size++] = *p;
            p += *p == 0xff ? 2 : 1;
        }
    }

    /// The code at the top of `word`: its length and its value.
    static std::pair<int, int> codeAt(std::uint64_t word, const Huffman& h)
    {
        if (const unsigned l = h.look[word >> 55]; l != 0)
            return {int(l >> 8), int(l & 255)};
        for (int len = 10; len <= 16; ++len) {
            const int code = int(word >> (64 - len));
            if (code <= h.maxCode[len])
                return {len, h.values[(code + h.offset[len]) & 255]};
        }
        return {16, 0};
    }

    /// The step for the next bits, which begin with a code of `h`.
    static Step step(unsigned bits, const Huffman& h, const Huffman& ac, bool isDc)
    {
        const std::uint64_t word = std::uint64_t(bits) << (64 - kLook);
        const auto [length, code] = codeAt(word, h);
        const int size = code & 15, taken = length + size;
        if (length > kLook || taken > kMostOfStep)
            return pack(0, 255, 0, false, 0, 0);
        if (!isDc && size == 0 && code != 0xf0)
            return pack(length, 1, 1, true, 0, 0);
        const int to = isDc ? 0 : (code >> 4) + 1;
        const Step alone = pack(taken, to, to, false, 0, (1u << size) - 1);
        if (taken >= kLook || code == 0xf0)
            return alone;
        const int v = size == 0 ? 0 : int(word << length >> (64 - size));
        const int value = size != 0 && v < 1 << (size - 1) ? v - (1 << size) + 1 : v;
        const auto [length2, code2] = codeAt(word << taken, ac);
        const int size2 = code2 & 15;
        if (taken + length2 > kLook || code2 == 0xf0)
            return alone;
        if (size2 == 0)
            return pack(taken + length2, to + 1, to, true, value, 0);
        if (taken + length2 + size2 > kMostOfStep)
            return alone;
        return pack(taken + length2 + size2, to + (code2 >> 4) + 1, to, false, value, (1u << size2) - 1);
    }
};

// The Huffman tables of the standard: what the encoder writes, and what a file has that brings none.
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

struct Component
{
    int id = 0, h = 1, v = 1, tq = 0, td = 0, ta = 0;
    int blocksW = 0, blocksH = 0;  // of whole MCUs
    int pred = 0;
    Large<std::int16_t> coefficients;  // a progressive file's
    std::vector<std::uint64_t> filled;       // for each block of them which have a value, in the order of the file
    Large<std::uint8_t> plane;
    bool there = false;  // a scan has it
    std::size_t stride = 0;
    std::uint32_t width = 0, height = 0;  // of its samples in the output
    int size = 8;                         // the samples a block gives a side: 8, or others in a smaller picture
    int rowsOfMcu = 1;                    // of its blocks: `v` as the file has it
    // Of the first coefficients of a progressive file's component, after the last of its scans and before it: how many of the lowest bits are not
    // known; -1: nothing is. (As libjpeg counts them.)
    static constexpr int kSmoothed = 10;
    std::array<int, kSmoothed> unknown = nothingKnown(), unknownBefore = nothingKnown();
    static constexpr std::array<int, kSmoothed> nothingKnown() { std::array<int, kSmoothed> t{}; t.fill(-1); return t; }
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
    const std::uint8_t *data = nullptr, *end = nullptr;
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
    bool once = true;   // whether the samples are used while the file is read
    int blockSize = 8;  // of the component with the most samples: less than 8 for a picture at so many eighths of its size
    int scans = 0;
    int lastWhole = 0;  // the last row of MCUs of which the last scan has something
    std::vector<std::uint8_t> completed;   // the last segment of a file that ends in it, with what is read for the rest
    std::vector<ProgressiveScan> waiting;  // a progressive file's, which are read when all are known
    // A scan that has all samples: they are used while it is read, and the planes have room for `kept` rows of MCUs in turn.
    int kept = 0;
    std::function<void()> began{};        // before it
    std::function<void(int)> follow{};    // when as many rows of MCUs are there, if no other thread uses them
    std::atomic<int> rows{0}, used{0};    // for that one: how many are there, and how many it needs no more
    struct Again {};                      // thrown before a scan that writes the samples once more: all of them must be kept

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
        for (Component& c : comps)
            c.rowsOfMcu = c.v;
        if (count == 1)
            comps[0].h = comps[0].v = hmax = vmax = 1;
        mcusX = int((width + 8u * unsigned(hmax) - 1) / (8u * unsigned(hmax)));
        mcusY = int((height + 8u * unsigned(vmax) - 1) / (8u * unsigned(vmax)));
        haveFrame = true;
    }

    /// The planes, and the coefficients of a progressive file: after the size passed the caller's limit on pixels.
    void allocate(int rowsOfMcus)
    {
        kept = std::min(mcusY, rowsOfMcus);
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
            c.plane = large<std::uint8_t>(c.stride * std::size_t(kept * c.v) * std::size_t(c.size) + 16, true);
            if (progressive)
                c.coefficients = large<std::int16_t>(std::size_t(c.blocksW) * std::size_t(c.blocksH) * 64, true), c.filled.assign(std::size_t(c.blocksW) * std::size_t(c.blocksH), 0);
        }
    }

    /// A row of its samples, or the last one.
    const std::uint8_t* row(const Component& c, std::uint32_t y) const { return c.plane.get() + std::size_t(std::min(y, c.height - 1) % unsigned(kept * c.v * c.size)) * c.stride; }
    /// Where the samples of a block go.
    static std::uint8_t* samples(const Component& c, int bx, int by) { return c.plane.get() + (std::size_t(by) * c.stride + std::size_t(bx)) * std::size_t(c.size); }

    /// Makes them, `at` that place. `block`: the coefficients as the file has them, `last`: the place in its order after which every one is zero.
    void store(const Component& c, std::uint8_t* at, const std::int16_t* block, int last) const
    {
        const std::uint16_t* const q = qt[c.tq];
        if (c.size == 8 && last == 0) {
            const std::uint64_t eight = 0x0101010101010101u * clamp8(((std::int16_t(block[0] * q[0]) + 4) >> 3) + 128);
            for (std::size_t r = 0; r < 8; ++r)
                std::memcpy(at + r * c.stride, &eight, 8);
            return;
        }
#if defined(PECHKA_IMAGE_NEON)
        if (c.size == 8)
            return last < 10 ? inverseDctNeon<true>(block, q, at, c.stride) : inverseDctNeon<false>(block, q, at, c.stride);
#endif
        switch (c.size) {
        case 3: return inverseDctOf<3>(block, q, at, c.stride);
        case 5: return inverseDctOf<5>(block, q, at, c.stride);
        case 6: return inverseDctOf<6>(block, q, at, c.stride);
        case 7: return inverseDctOf<7>(block, q, at, c.stride);
        case 10: return inverseDctOf<10>(block, q, at, c.stride);
        case 12: return inverseDctOf<12>(block, q, at, c.stride);
        case 14: return inverseDctOf<14>(block, q, at, c.stride);
        }
        std::int16_t all[64];
        for (int k = 0; k < 64; ++k)
            all[k] = std::int16_t(block[k] * q[k]);
#if !defined(PECHKA_IMAGE_NEON)
        if (c.size == 8)
            return inverseDct(all, at, c.stride);
#endif
        if (c.size == 4)
            inverseDct4(all, at, c.stride);
        else if (c.size == 2)
            inverseDct2(all, at, c.stride);
        else
            *at = clamp8(int(std::clamp<std::int64_t>(descale64(all[0], 3), -1024, 1024)) + 128);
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
            k = std::min(k, 63);  // (a run past the end, as in libjpeg)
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
        int past = 0;
        if (eobRun == 0) {
            const int rs = bits.decode(table);
            if ((rs & 15) == 0 && rs != 0xf0)
                eobRun = blocksToEnd(bits, rs >> 4);
            else
                past = newAc(bits, table, block, filled, ss, se, p1, rs, eobRun, collect);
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
        if (past != 0) {
            const int k = std::min(se + 1, 63);
            block[kZigzag[k]] = std::int16_t(past);
            filled |= std::uint64_t(1) << k;
        }
    }

    /// The new coefficients of a block in such a scan, from the code `rs` on; `collect(n)`: the bits of the first `n` that have a value.
    /// Returns the value of one whose run goes past the end, which libjpeg puts at the place after it.
    template <class Collect>
    static int newAc(Bits& bits, const Huffman& table, std::int16_t* block, std::uint64_t& filled, int ss, int se, int p1, int rs, int& eobRun,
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
                return 0;
            }
            const int value = s == 0 ? 0 : bits.get(1) ? p1 : -p1;
            at += r;
            if (at >= count || none[at] > last)
                return value;
            const int place = none[at];
            collect(place - at);
            if (value != 0) {
                block[kZigzag[ss + place]] = std::int16_t(value);
                filled |= std::uint64_t(1) << (ss + place);
            }
            if (place == last)
                return 0;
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
            if (in[i] == nullptr || std::find(in, in + i, in[i]) != in + i)
                decodeFailed();
            in[i]->td = p[2 + i * 2] >> 4 & 3;
            in[i]->ta = p[2 + i * 2] & 3;
        }
        const int ss = progressive ? p[1 + n * 2] : 0, se = progressive ? p[2 + n * 2] : 63, ah = p[3 + n * 2] >> 4, al = p[3 + n * 2] & 15;
        if (progressive && ((ss == 0 ? se != 0 : ss > se || se > 63 || n != 1) || (ah != 0 && al != ah - 1) || al > 13))
            decodeFailed();
        // (Frames of Motion JPEG leave the usual tables out.)
        const auto usual = [](Huffman& table, const std::uint8_t* counts, const auto& values) {
            if (!table.set)
                table.build(counts, values, int(sizeof values));
        };
        if (!progressive) {
            usual(dc[0], kDcLumaCounts, kDcValues), usual(ac[0], kAcLumaCounts, kAcLumaValues);
            usual(dc[1], kDcChromaCounts, kDcValues), usual(ac[1], kAcChromaCounts, kAcChromaValues);
        }
        for (int i = 0; i < n; ++i) {
            const bool needsDc = !progressive || (ss == 0 && ah == 0), needsAc = !progressive || ss != 0;
            if ((needsDc && !dc[in[i]->td].set) || (needsAc && !ac[in[i]->ta].set))
                decodeFailed();
        }
        if (progressive) {
            ProgressiveScan& s = waiting.emplace_back();
            s.count = n, s.ss = ss, s.se = se, s.ah = ah, s.al = al, s.restartInterval = restartInterval, s.data = p + len, s.end = d + size;
            for (int i = 0; i < n; ++i) {
                s.component[i] = int(in[i] - comps);
                if (ss != 0 || ah == 0)
                    s.tables.push_back(ss != 0 ? ac[in[i]->ta] : dc[in[i]->td]);
            }
            if (ss != 0 && ah == 0)
                s.tables[0].buildWhole();
            for (int i = 0; i < n; ++i) {
                Component& c = *in[i];
                for (int k = std::min(ss, 1); k < Component::kSmoothed; ++k)
                    c.unknownBefore[std::size_t(k)] = scans > 1 ? c.unknown[std::size_t(k)] : 0;
                for (int k = ss; k <= std::min(se, Component::kSmoothed - 1); ++k)
                    c.unknown[std::size_t(k)] = al;
            }
            // (Its data has no marker but those of a restart, which the caller passes over.)
            return p + len;
        }
        if (once && scans > 1)
            throw Again{};
        if (once && n == count && n > 1)
            began();
        else
            once = false;
        // The blocks of an MCU. A scan of one component has no MCUs: its blocks come row by row, without those that only fill the last one.
        struct Place
        {
            Component* c;
            int across, down;
            std::uint8_t* at;    // the samples of the one in the next MCU
            std::size_t step;    // from an MCU to the next one
        } places[BaselineReader::kMostBlocks];
        const Huffman* tables[BaselineReader::kMostBlocks][2];
        const std::unique_ptr<BaselineReader> reader(new BaselineReader(p + len, d + size));
        int blocks = 0, across = mcusX, down = mcusY;
        for (int i = 0; i < n; ++i)
            for (int v = 0; v < (n == 1 ? 1 : in[i]->v); ++v)
                for (int h = 0; h < (n == 1 ? 1 : in[i]->h); ++h) {
                    tables[blocks][0] = &dc[in[i]->td], tables[blocks][1] = &ac[in[i]->ta];
                    places[blocks++] = {in[i], h, v, nullptr, std::size_t((n == 1 ? 1 : in[i]->h) * in[i]->size)};
                }
        if (n == 1)
            std::tie(across, down) = ownBlocks(*in[0]);
        reader->use(tables, blocks);
        const int atOnce = BaselineReader::kMostBlocks / blocks;
        std::uint8_t placeOf[BaselineReader::kMostBlocks], mcuOf[BaselineReader::kMostBlocks];
        for (int k = 0; k < BaselineReader::kMostBlocks; ++k)
            placeOf[k] = std::uint8_t(k % blocks), mcuOf[k] = std::uint8_t(k / blocks);
        for (int c = 0; c < count; ++c)
            comps[c].pred = 0;
        int untilRestart = restartInterval;
        // After the end of the data the MCU that it cuts gets zeros, and those after it have no values at all, up to a restart: they are gray, as libjpeg
        // leaves them. So near the end they are read one by one.
        bool careful = false, ended = false;
        for (int my = 0; my < down; ++my) {
            if (kept < mcusY && !follow)
                for (int free; (free = used.load(std::memory_order_acquire)) <= my - kept;)
                    used.wait(free, std::memory_order_acquire);
            for (int b = 0; b < blocks; ++b)
                places[b].at = samples(*places[b].c, places[b].across, n == 1 ? my : my % kept * places[b].c->v + places[b].down);
            for (int mx = 0; mx < across;) {
                const int some = careful ? 1 : std::min(std::min(atOnce, across - mx), restartInterval == 0 ? atOnce : untilRestart);
                const int total = some * blocks;
                const bool none = ended;
                if (ended) {
                    std::memset(reader->ends, 1, std::size_t(total));
                } else if (!reader->read(total)) {
                    if (some > 1) {
                        reader->back();
                        std::memset(reader->blocks, 0, std::size_t(total) * sizeof *reader->blocks);
                        careful = true;
                        continue;
                    }
                    ended = careful = true;
                }
                for (int b = 0, own; !none && b < blocks; b += own) {
                    // The DC values of a component. (Unsigned: the sum of a damaged file's differences wraps.)
                    Component& c = *places[b].c;
                    own = n == 1 ? 1 : c.h * c.v;
                    unsigned sum = unsigned(c.pred);
                    for (int k = b; k < total; k += blocks - own)
                        for (const int end = k + own; k < end; ++k) {
                            sum += unsigned(reader->blocks[k][0]);
                            reader->blocks[k][0] = std::int16_t(sum);
                        }
                    c.pred = int(sum);
                }
                // The blocks by kinds, so that the ways that `store` takes come in rows: those of one value, of few and of more.
                std::uint8_t order[3][BaselineReader::kMostBlocks];
                int counts[3] = {0, 0, 0};
                for (int k = 0; k < total; ++k) {
                    order[0][counts[0]] = order[1][counts[1]] = order[2][counts[2]] = std::uint8_t(k);
                    const int last = reader->ends[k];
                    counts[0] += last <= 1, counts[1] += last > 1 && last <= 10, counts[2] += last > 10;
                }
                const auto each = [&](int kind, auto used) {
                    for (int i = 0; i < counts[kind]; ++i) {
                        const int k = order[kind][i];
                        const Place& place = places[placeOf[k]];
                        std::int16_t* const block = reader->blocks[k];
                        store(*place.c, place.at + mcuOf[k] * place.step, block, reader->ends[k] - 1);
                        std::memset(block, 0, used * sizeof *block);
                    }
                };
                each(0, std::integral_constant<std::size_t, 8>());
                each(1, std::integral_constant<std::size_t, 32>());
                each(2, std::integral_constant<std::size_t, 64>());
                for (int b = 0; b < blocks; ++b)
                    places[b].at += std::size_t(some) * places[b].step;
                mx += some;
                if (restartInterval != 0 && (untilRestart -= some) == 0) {
                    untilRestart = restartInterval;
                    if (reader->restart())
                        ended = careful = false;
                    for (int c = 0; c < count; ++c)
                        comps[c].pred = 0;
                }
            }
            if (n > 1)
                done(my);
        }
        for (int i = 0; i < n; ++i)
            in[i]->there = true;
        return reader->position();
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
                if (s.ss == 0 ? group == std::size_t(count) : group == std::size_t(s.component[0])) {
                    const int whole = progressiveScan(s);
                    if (&s == &waiting.back())
                        lastWhole = whole;
                }
        });
    }

    /// Returns the last row of MCUs of which the data has something.
    int progressiveScan(const ProgressiveScan& s)
    {
        Bits bits{s.data, s.end};
        int eobRun = 0, untilRestart = s.restartInterval;
        bool ended = false;  // the data: what comes after is left as it is, up to a restart
        int whole = 0;       // the last row of MCUs of which something came before that
        const auto restart = [&] {
            if (s.restartInterval == 0 || --untilRestart != 0)
                return;
            untilRestart = s.restartInterval;
            const std::uint8_t* at = bits.p;
            const int m = bits.marker();
            if (m < 0xd0 || m > 0xd7)
                bits.p = m < 0 ? bits.end : at;  // (as in `scan`)
            else
                ended = false;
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
                        if (!ended) {
                            whole = by / comps[s.component[0]].rowsOfMcu;
                            dcOf(0, bx, by);
                            ended = bits.past();
                        }
                        restart();
                    }
                return whole;
            }
            for (int my = 0; my < mcusY; ++my)
                for (int mx = 0; mx < mcusX; ++mx) {
                    if (!ended)
                        whole = my;
                    for (int i = 0; !ended && i < s.count; ++i) {
                        const Component& c = comps[s.component[i]];
                        for (int v = 0; v < c.v; ++v)
                            for (int h = 0; h < c.h; ++h)
                                dcOf(i, mx * c.h + h, my * c.v + v);
                    }
                    ended = ended || bits.past();
                    restart();
                }
            return whole;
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
                if (!ended)
                    whole = by / c.rowsOfMcu;
                for (; bx < to && !ended; ++bx) {
                    if (s.ah != 0)
                        refineAc(row, table, blockAt(c, bx, by), filled[bx], s.ss, s.se, s.al, run);
                    else if (run > 0)
                        --run;
                    else
                        firstAc(row, table, blockAt(c, bx, by), filled[bx], s.ss, s.se, s.al, run);
                    ended = row.past();
                }
                bx = to;
                bits = row, eobRun = run;
                untilRestart -= to - from - 1;
                restart();
            }
        }
        return whole;
    }

    void done(int my)
    {
        if (follow)
            return follow(my + 1);
        rows.store(my + 1, std::memory_order_release);
        rows.notify_one();
    }

    /// Whether the first coefficients of a progressive file are not all known, which is so when its last scans are missing: those that are
    /// zero are then guessed from the blocks around, as libjpeg does.
    bool needsSmoothing() const
    {
        bool some = false;
        for (int i = 0; i < count; ++i) {
            const Component& c = comps[i];
            if (c.unknown[0] < 0)
                return false;
            for (std::size_t k = 0; k < Component::kSmoothed; ++k) {
                if (qt[c.tq][kZigzag[k]] == 0)
                    return false;
                some = some || (k > 0 && c.unknown[k] != 0);
            }
        }
        return some;
    }

    /// The coefficients of a block with such guesses, in `made`: sums of the DC values of 5x5 blocks around it, by the kernels of libjpeg-turbo.
    void smooth(const Component& c, int bx, int by, std::int16_t* made) const
    {
        // By `kZigzag`, in 256ths: with no AC coefficient known at all, and when some are.
        static constexpr std::int8_t kNone[Component::kSmoothed][25] = {
            {-2, -6, -8, -6, -2, -6, 6, 42, 6, -6, -8, 42, 0, 42, -8, -6, 6, 42, 6, -6, -2, -6, -8, -6, -2},  // (and 152 of its own)
            {-1, -1, 0, 1, 1, -3, 13, 0, -13, 3, -3, 38, 0, -38, 3, -3, 13, 0, -13, 3, -1, -1, 0, 1, 1},
            {-1, -3, -3, -3, -1, -1, 13, 38, 13, -1, 0, 0, 0, 0, 0, 1, -13, -38, -13, 1, 1, 3, 3, 3, 1},
            {0, 0, 1, 0, 0, 0, 2, 7, 2, 0, 0, -5, -14, -5, 0, 0, 2, 7, 2, 0, 0, 0, 1, 0, 0},
            {-1, 0, 0, 0, 1, 0, 9, 0, -9, 0, 0, 0, 0, 0, 0, 0, -9, 0, 9, 0, 1, 0, 0, 0, -1},
            {0, 0, 0, 0, 0, 0, 2, -5, 2, 0, 1, 7, -14, 7, 1, 0, 2, -5, 2, 0, 0, 0, 0, 0, 0},
            {0, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0, 2, 0, -2, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0},
            {0, 0, 0, 0, 0, 0, 1, -3, 1, 0, 0, 0, 0, 0, 0, 0, -1, 3, -1, 0, 0, 0, 0, 0, 0},
            {0, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0, -3, 0, 3, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0},
            {0, 0, 0, 0, 0, 0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, -1, -2, -1, 0, 0, 0, 0, 0, 0}};
        static constexpr std::int8_t kSome[6][25] = {
            {},
            {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -7, 50, 0, -50, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
            {0, 0, -7, 0, 0, 0, 0, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, -50, 0, 0, 0, 0, 7, 0, 0},
            {0, 0, -1, 0, 0, 0, 0, 13, 0, 0, 0, 0, -24, 0, 0, 0, 0, 13, 0, 0, 0, 0, -1, 0, 0},
            {0, -1, 0, 1, 0, -1, 10, 0, -10, 1, 0, 0, 0, 0, 0, 1, -10, 0, 10, -1, 0, 1, 0, -1, 0},
            {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 13, -24, 13, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}};
        const auto [bw, bh] = ownBlocks(c);
        const auto blockAt = [&](int x, int y) { return &c.coefficients[(std::size_t(y) * std::size_t(c.blocksW) + std::size_t(x)) * 64]; };
        const int mcuRow = by / c.rowsOfMcu, lastRow = (bh - 1) / c.rowsOfMcu;
        // (Those that only fill the last row of MCUs are used by the one before it.)
        const int lowest = mcuRow == lastRow ? bh - 1 : (lastRow + 1) * c.rowsOfMcu - 1;
        // (libjpeg does not look two rows up from the only row of blocks in the second row of MCUs.)
        const int highest = by == c.rowsOfMcu && by == bh - 1 ? by - 1 : 0;
        std::int64_t around[25];
        for (int k = 0; k < 25; ++k) {
            const int y = std::clamp(by + k / 5 - 2, highest, lowest);
            around[k] = y < c.blocksH ? blockAt(std::clamp(bx + k % 5 - 2, 0, bw - 1), y)[0] : 0;
        }
        std::memcpy(made, blockAt(bx, by), 64 * sizeof *made);
        const auto& unknown = mcuRow > lastWhole ? (scans > 1 ? c.unknownBefore : Component::nothingKnown()) : c.unknown;
        const bool noneKnown = std::all_of(unknown.begin() + 1, unknown.end(), [](int bits) { return bits == -1; });
        const std::uint16_t* const q = qt[c.tq];
        for (std::size_t k = noneKnown ? 0 : 1; k < (noneKnown ? 10 : 6); ++k) {
            const std::size_t at = kZigzag[k];
            if (k > 0 && (unknown[k] == 0 || made[at] != 0))
                continue;
            std::int64_t sum = k == 0 ? 152 * around[12] : 0;
            for (std::size_t i = 0; i < 25; ++i)
                sum += around[i] * (noneKnown ? kNone : kSome)[k][i];
            sum *= q[0];
            std::int64_t guess = (std::int64_t(q[at]) * 128 + std::abs(sum)) / (std::int64_t(q[at]) * 256);
            // (No more than the bits that are not known can say.)
            if (k > 0 && unknown[k] > 0)
                guess = std::min(guess, (std::int64_t(1) << unknown[k]) - 1);
            made[at] = std::int16_t(sum < 0 ? -guess : guess);
        }
    }

    void finishProgressive(unsigned threads)
    {
        const bool smoothed = needsSmoothing();
        for (int i = 0; i < count; ++i) {
            Component& c = comps[i];
            const auto [ownWidth, ownHeight] = ownBlocks(c);
            inParallel(threads, std::size_t(c.blocksH), [&, ownWidth = ownWidth, ownHeight = ownHeight](std::size_t by) {
                for (int bx = 0; bx < c.blocksW; ++bx) {
                    const std::size_t k = by * std::size_t(c.blocksW) + std::size_t(bx);
                    const int last = 63 - std::countl_zero(c.filled[k] | 1);
                    if (smoothed && bx < ownWidth && int(by) < ownHeight) {
                        alignas(16) std::int16_t guessed[64];
                        smooth(c, bx, int(by), guessed);
                        store(c, samples(c, bx, int(by)), guessed, std::max(last, Component::kSmoothed - 1));
                    } else {
                        store(c, samples(c, bx, int(by)), &c.coefficients[k * 64], last);
                    }
                }
            });
            c.coefficients.reset();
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
            if (std::size_t(end - p) < 2 || std::size_t(end - p) < std::size_t(p[0] << 8 | p[1])) {
                // The file ends in this segment: libjpeg reads the marker of the end, again and again, as if it were the rest of it.
                if (!completed.empty())
                    break;
                completed.assign(p, end);
                for (int i = 0; i < 1 << 15; ++i)
                    completed.push_back(0xff), completed.push_back(0xd9);
                d = p = completed.data(), size = completed.size(), end = d + size;
            }
            const std::size_t len = std::size_t(p[0] << 8 | p[1]);
            if (len < 2)
                decodeFailed();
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
                    // (With one thread as few rows as the filter of the chroma needs: they stay in the cache.)
                    allocate(!once || progressive || count == 1 || n == 0 || body[0] != count ? mcusY : threadsFor(width, height, threads) < 2 ? 2 : 16);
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
        } else {
            for (Component& c : comps)
                if (!c.there && c.plane)
                    std::memset(c.plane.get(), 128, c.stride * std::size_t(kept * c.v) * std::size_t(c.size));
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
    const std::uint32_t cw = c.width;
    const auto rowAt = [&](std::uint32_t r) { return j.row(c, r); };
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

#if defined(PECHKA_IMAGE_NEON)
/// A row of pixels whose Cb and Cr have half the samples across: `fullRow` and the colors in one, with 16 bits for each value between them.
/// `cb` and `cr`: the nearest row of samples and the next one; `once`: they have as many rows as Y, and both are the same. All have room for whole vectors.
void colorHalves(const std::uint8_t* luma, const std::uint8_t* const (&cb)[2], const std::uint8_t* const (&cr)[2], bool once, std::uint32_t halves,
                 std::uint32_t width, std::uint8_t* to)
{
    // Three times the nearest sample and once the other one, less 128, and what rounds the first pixel's value: that of the second needs `more`.
    const std::int16_t less = once ? 1 - 128 * 4 : 2 - 128 * 4;
    const int16x8_t start = vdupq_n_s16(less), more = vdupq_n_s16(once ? 4 : -1), three = vdupq_n_s16(3);
    // libjpeg's factors for twice the values.
    static const std::int16_t kFactors[8] = {22970, 29033, -22554 / 2, -46802 / 2};
    const int16x8_t factors = vld1q_s16(kFactors);
    static const std::uint8_t kInTurn[16] = {0, 8, 1, 9, 2, 10, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15};
    const uint8x16_t inTurn = vld1q_u8(kInTurn);
    struct Side
    {
        const std::uint8_t* const (&in)[2];
        int16x8_t before, now;
        std::int16_t end;
    };
    const auto sums = [&](const Side& s, std::uint32_t x) {
        return vreinterpretq_s16_u16(vmlal_u8(vaddw_u8(vreinterpretq_u16_s16(start), vld1_u8(s.in[1] + x)), vld1_u8(s.in[0] + x), vdup_n_u8(3)));
    };
    const auto side = [&](const std::uint8_t* const (&in)[2]) {
        const auto sum = [&](std::uint32_t x) { return std::int16_t(in[0][x] * 3 + in[1][x] + less); };
        Side s{in, vdupq_n_s16(sum(0)), vdupq_n_s16(0), sum(halves - 1)};
        s.now = sums(s, 0);
        return s;
    };
    Side blue = side(cb), red = side(cr);
    for (std::uint32_t x = 0; x < halves; x += 8, to += 64) {
        // Twice the values of the pixels at even places and of those at odd ones.
        const auto values = [&](Side& s) {
            int16x8_t next;
            if (halves - x > 8) {
                next = sums(s, x + 8);
            } else {
                std::int16_t lane[9];
                vst1q_s16(lane, s.now);
                lane[halves - x] = s.end;
                s.now = vld1q_s16(lane);
                next = vdupq_n_s16(s.end);
            }
            const int16x8_t even = vmlaq_s16(vextq_s16(s.before, s.now, 7), s.now, three), odd = vmlaq_s16(vextq_s16(s.now, next, 1), s.now, three);
            s.before = s.now, s.now = next;
            return int16x8x2_t{{vshlq_n_s16(vshrq_n_s16(even, 4), 1), vshlq_n_s16(vshrq_n_s16(vaddq_s16(odd, more), 4), 1)}};
        };
        const int16x8x2_t b = values(blue), r = values(red);
        const uint16x8_t y = vreinterpretq_u16_u8(vld1q_u8(luma + std::size_t(x) * 2));
        const int16x8_t lumas[2] = {vreinterpretq_s16_u16(vandq_u16(y, vdupq_n_u16(255))), vreinterpretq_s16_u16(vshrq_n_u16(y, 8))};
        int16x8_t out[3][2];
        for (int i = 0; i < 2; ++i) {
            // (Each step gives the values of the tables: tried with all 256, and the green sum is the same one.)
            const int32x4_t lo = vmlal_laneq_s16(vmull_laneq_s16(vget_low_s16(b.val[i]), factors, 2), vget_low_s16(r.val[i]), factors, 3);
            const int32x4_t hi = vmlal_high_laneq_s16(vmull_high_laneq_s16(b.val[i], factors, 2), r.val[i], factors, 3);
            out[0][i] = vaddq_s16(lumas[i], vqrdmulhq_laneq_s16(r.val[i], factors, 0));
            out[1][i] = vaddq_s16(lumas[i], vrshrn_high_n_s32(vrshrn_n_s32(lo, 16), hi, 16));
            out[2][i] = vaddq_s16(lumas[i], vqrdmulhq_laneq_s16(b.val[i], factors, 1));
        }
        const auto join = [&](const int16x8_t (&v)[2]) { return vqtbl1q_u8(vqmovun_high_s16(vqmovun_s16(v[0]), v[1]), inTurn); };
        const uint8x16x4_t pixels{{join(out[0]), join(out[1]), join(out[2]), vdupq_n_u8(255)}};
        if (const std::uint32_t left = width - x * 2; left < 16) {
            std::uint8_t last[64];
            vst4q_u8(last, pixels);
            std::memcpy(to, last, left * 4);
        } else {
            vst4q_u8(to, pixels);
        }
    }
}
#endif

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
#if defined(PECHKA_IMAGE_NEON)
    const auto isHalf = [&j](const Component& c) {
        return j.hmax * j.blockSize == c.h * c.size * 2 && (j.vmax * j.blockSize == c.v * c.size * 2 || j.vmax * j.blockSize == c.v * c.size) && j.blockSize > 1 && c.width > 2;
    };
    const bool halves = j.count == 3 && !rgb && j.comps[0].h * j.comps[0].size == j.hmax * j.blockSize && j.comps[0].v * j.comps[0].size == j.vmax * j.blockSize &&
                        isHalf(j.comps[1]) && isHalf(j.comps[2]) && j.comps[1].v * j.comps[1].size == j.comps[2].v * j.comps[2].size;
#endif
    for (std::uint32_t y = from; y < to; ++y) {
#if defined(PECHKA_IMAGE_NEON)
        if (halves) {
            const Component& c = j.comps[1];
            const bool once = j.vmax * j.blockSize == c.v * c.size;
            const std::uint32_t r = once ? y : y / 2, other = once ? y : (y & 1) ? r + 1 : r == 0 ? 0 : r - 1;
            colorHalves(j.row(j.comps[0], y), {j.row(c, r), j.row(c, other)}, {j.row(j.comps[2], r), j.row(j.comps[2], other)}, once, c.width, w, out.row(y));
            continue;
        }
#endif
        const std::uint8_t* rows[4] = {};
        for (int i = 0; i < j.count; ++i)
            rows[i] = fullRow(j, j.comps[i], y, scratch.data() + scratchSize * std::size_t(i), w);
        std::uint8_t* dst = out.row(y);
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

namespace {

/// `decodeJpeg`. With `use` a file that is read from its first row to its last one, on this thread, has memory for some rows only: `use` is called
/// with how many are made, after each row of MCUs, and it returns false. Otherwise all pixels are there.
bool decode(const std::uint8_t* data, std::size_t size, Pixels& out, int eighths, unsigned threads, const std::function<void(std::uint32_t)>& use)
{
    std::unique_ptr<Decoder> owner(new Decoder{data, size});
    Decoder* j = owner.get();
    j->blockSize = eighths;
    bool few = false;
    const auto allocate = [&](bool isBegin) {
        for (int i = 0; i < j->count; ++i) {
            Component& c = j->comps[i];
            const std::uint64_t across = std::uint64_t(j->hmax) * 8, down = std::uint64_t(j->vmax) * 8;
            c.width = std::uint32_t((std::uint64_t(j->width) * unsigned(c.h * c.size) + across - 1) / across);
            c.height = std::uint32_t((std::uint64_t(j->height) * unsigned(c.v * c.size) + down - 1) / down);
        }
        threads = threadsFor(j->width, j->height, threads);
        const std::uint32_t w = (j->width * unsigned(eighths) + 7) / 8, h = (j->height * unsigned(eighths) + 7) / 8;
        few = isBegin && use && threads < 2;
        // (`use` leaves less than 16 rows.)
        out.allocate(w, h, few ? std::min(h, std::uint32_t(j->vmax * j->blockSize) + 16) : h);
    };
    // The colors are made on a thread of their own, behind the one that reads the bits, or by that one after each row of MCUs.
    std::thread behind;
    bool colored = false;
    // (The last row of an MCU needs the chroma of the next.)
    const auto rowsOf = [&](int rows) { return rows == j->mcusY ? out.height : rows == 0 ? 0 : std::uint32_t(rows * j->vmax * j->blockSize) - 1; };
    j->began = [&] {
        allocate(true);
        colored = true;
        if (threads >= 2)
            try {
                behind = std::thread([&]() noexcept {
                    for (int done = 0; done < j->mcusY;) {
                        const int rows = j->rows.load(std::memory_order_acquire);
                        if (rows < 0)
                            return;
                        if (rows == done) {
                            j->rows.wait(rows, std::memory_order_acquire);
                            continue;
                        }
                        colorRows(*j, rowsOf(done), rowsOf(rows), out);
                        done = rows;
                        j->used.store(rows - 1, std::memory_order_release);
                        j->used.notify_one();
                    }
                });
                return;
            } catch (const std::system_error&) {
                // No more threads: this one does it.
            }
        j->follow = [&](int rows) {
            colorRows(*j, rowsOf(rows - 1), rowsOf(rows), out);
            if (few)
                use(rowsOf(rows));
        };
    };
    const auto end = [&] {
        if (behind.joinable()) {
            j->rows.store(-1);
            j->rows.notify_one();
            behind.join();
        }
    };
    try {
        j->parse(threads);
    } catch (const Decoder::Again&) {
        end();
        owner.reset(new Decoder{data, size});
        j = owner.get();
        j->blockSize = eighths;
        j->once = false;
        colored = false;
        j->parse(threads);
    } catch (...) {
        end();
        throw;
    }
    if (behind.joinable())
        behind.join();
    if (colored)
        return !few;
    allocate(false);
    const std::size_t strips = threads < 2 ? 1 : std::min<std::size_t>(out.height, std::size_t(threads) * 2);
    inParallel(threads, strips, [&](std::size_t i) {
        colorRows(*j, std::uint32_t(out.height * i / strips), std::uint32_t(out.height * (i + 1) / strips), out);
    });
    return true;
}

}  // namespace

void decodeJpeg(const std::uint8_t* data, std::size_t size, Pixels& out, int eighths, unsigned threads) { decode(data, size, out, eighths, threads, {}); }

// ---- the encoder ----

namespace {

const std::uint8_t kLumaQuant[64] = {16, 11, 10, 16, 24,  40,  51,  61,  12, 12, 14, 19, 26,  58,  60,  55,  14, 13, 16, 24, 40,  57,
                                     69, 56, 14, 17, 22, 29,  51,  87,  80,  62, 18, 22, 37, 56,  68,  109, 103, 77, 24, 35, 55, 64,
                                     81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99};
const std::uint8_t kChromaQuant[64] = {17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99,
                                       99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
                                       99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99};

#if defined(PECHKA_IMAGE_NEON)
/// The encoder's blocks have the even coefficients of a row first, as its sums make them. For each place in the order of the file
/// the one in such a block.
constexpr auto kPlaces = [] {
    std::array<std::uint8_t, 64> t{};
    for (std::size_t k = 0; k < 64; ++k)
        t[k] = std::uint8_t((kZigzag[k] & 56) | (kZigzag[k] & 7) >> 1 | (kZigzag[k] & 1) << 2);
    return t;
}();

/// The division by a value of a quantization table (times 8, the scale of the DCT) as libjpeg-turbo does it, which can be one off
/// a true division: two products of which the upper half stays, rounded. (Tried with all values: they give the same quotients.)
struct Reciprocals
{
    std::int16_t multiplier[64], shift[64];  // by the places in a block

    explicit Reciprocals(const std::uint8_t* quant)
    {
        for (std::size_t k = 0; k < 64; ++k) {
            const unsigned divisor = quant[kZigzag[k]] * 8u, bits = unsigned(std::bit_width(divisor));
            multiplier[kPlaces[k]] = std::int16_t(std::min((16384u << bits) / divisor + 1, 32767u));
            shift[kPlaces[k]] = std::int16_t(32768u >> bits);
        }
    }
};

/// The quantized coefficients of a block of samples: libjpeg's accurate integer forward DCT, with the products of its steps multiplied out.
void transformBlock(const std::uint8_t* samples, std::size_t stride, const Reciprocals& q, std::int16_t* block)
{
    const uint8x8_t first = vld1_dup_u8(samples);
    uint16x8_t other = vdupq_n_u16(0);
    uint8x8_t rows[8];
    for (std::size_t y = 0; y < 8; ++y) {
        rows[y] = vld1_u8(samples + y * stride);
        other = vabal_u8(other, rows[y], first);
    }
    if (vaddlvq_u16(other) == 0) {
        // Many blocks of a drawing have one value: its difference to 128, times 64, is the sum below.
        const int sum = (samples[0] - 128) * 64;
        std::memset(block, 0, 64 * sizeof *block);
        block[0] = vqrdmulhh_s16(vqrdmulhh_s16(std::int16_t(sum * 2 - (sum < 0)), q.multiplier[0]), q.shift[0]);
        return;
    }
    // The rows: the even coefficients are sums of those of two samples as far from the middle, the odd ones of their differences.
    static const std::int16_t kEven[4][4] = {{8192, F0541 + F0765, 8192, F0541}, {8192, F0541, -8192, F0541 - F1847}, {8192, -F0541, -8192, F1847 - F0541}, {8192, -F0541 - F0765, 8192, -F0541}};
    static const std::int16_t kOdd[4][4] = {{F1501 - F0899 - F0390 + F1175, F1175, F1175 - F0390, F1175 - F0899},
                                            {F1175, F3072 - F2562 - F1961 + F1175, F1175 - F2562, F1175 - F1961},
                                            {F1175 - F0390, F1175 - F2562, F2053 - F2562 - F0390 + F1175, F1175},
                                            {F1175 - F0899, F1175 - F1961, F1175, F0298 - F0899 - F1961 + F1175}};
    const int16x4x4_t even = vld1_s16_x4(kEven[0]), odd = vld1_s16_x4(kOdd[0]);
    int16x8_t d[8];
    for (std::size_t y = 0; y < 8; ++y) {
        const uint8x8_t row = rows[y], back = vrev64_u8(row);
        const int16x4_t sums = vget_low_s16(vreinterpretq_s16_u16(vaddl_u8(row, back))), differences = vget_low_s16(vreinterpretq_s16_u16(vsubl_u8(row, back)));
        const auto four = [](const int16x4x4_t& m, int16x4_t v) {
            return vmlal_lane_s16(vmlal_lane_s16(vmlal_lane_s16(vmull_lane_s16(m.val[0], v, 0), m.val[1], v, 1), m.val[2], v, 2), m.val[3], v, 3);
        };
        d[y] = vrshrn_high_n_s32(vrshrn_n_s32(four(even, sums), kConstBits - kPass1Bits), four(odd, differences), kConstBits - kPass1Bits);
    }
    // The columns. (The 128 to take from each sample is left to the first sum: it wraps to the same value.)
    const int16x8_t t0 = vaddq_s16(d[0], d[7]), t7 = vsubq_s16(d[0], d[7]), t1 = vaddq_s16(d[1], d[6]), t6 = vsubq_s16(d[1], d[6]);
    const int16x8_t t2 = vaddq_s16(d[2], d[5]), t5 = vsubq_s16(d[2], d[5]), t3 = vaddq_s16(d[3], d[4]), t4 = vsubq_s16(d[3], d[4]);
    const int16x8_t t10 = vaddq_s16(t0, t3), t13 = vsubq_s16(t0, t3), t11 = vaddq_s16(t1, t2), t12 = vsubq_s16(t1, t2);
    const auto narrow = [](int32x4_t lo, int32x4_t hi) { return vrshrn_high_n_s32(vrshrn_n_s32(lo, kConstBits + kPass1Bits), hi, kConstBits + kPass1Bits); };
    const auto two = [&](int column) {
        const int16x4_t a = even.val[0], b = even.val[1];
        return column == 1 ? narrow(vmlal_lane_s16(vmull_lane_s16(vget_low_s16(t13), a, 1), vget_low_s16(t12), b, 1), vmlal_high_lane_s16(vmull_high_lane_s16(t13, a, 1), t12, b, 1))
                           : narrow(vmlal_lane_s16(vmull_lane_s16(vget_low_s16(t13), a, 3), vget_low_s16(t12), b, 3), vmlal_high_lane_s16(vmull_high_lane_s16(t13, a, 3), t12, b, 3));
    };
    const auto four = [&](int16x4_t m) {  // (The factors are the same ones across and down.)
        return narrow(vmlal_lane_s16(vmlal_lane_s16(vmlal_lane_s16(vmull_lane_s16(vget_low_s16(t7), m, 0), vget_low_s16(t6), m, 1), vget_low_s16(t5), m, 2), vget_low_s16(t4), m, 3),
                      vmlal_high_lane_s16(vmlal_high_lane_s16(vmlal_high_lane_s16(vmull_high_lane_s16(t7, m, 0), t6, m, 1), t5, m, 2), t4, m, 3));
    };
    const uint16x8_t less = vsetq_lane_u16(32768, vdupq_n_u16(0), 0), all = vaddq_u16(vreinterpretq_u16_s16(t10), vreinterpretq_u16_s16(t11));
    d[0] = vrshrq_n_s16(vreinterpretq_s16_u16(vaddq_u16(all, less)), kPass1Bits), d[4] = vrshrq_n_s16(vsubq_s16(t10, t11), kPass1Bits);
    d[2] = two(1), d[6] = two(3);
    d[1] = four(odd.val[0]), d[3] = four(odd.val[1]), d[5] = four(odd.val[2]), d[7] = four(odd.val[3]);
    for (int y = 0; y < 8; ++y) {
        const int16x8_t twice = vsraq_n_s16(vaddq_s16(d[y], d[y]), d[y], 15);
        vst1q_s16(block + y * 8, vqrdmulhq_s16(vqrdmulhq_s16(twice, vld1q_s16(q.multiplier + y * 8)), vld1q_s16(q.shift + y * 8)));
    }
}
#else
constexpr const auto& kPlaces = kZigzag;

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

/// Two rows of `width` pixels as Y, and as one row of Cb and one of Cr with half the samples: each of those is the mean of four values, which
/// are rounded before, as libjpeg does. The last pixel is repeated up to `stride`, a multiple of 16.
void loadRows(const std::uint8_t* const (&rgba)[2], std::uint32_t width, std::size_t stride, std::uint8_t* const (&luma)[2], std::uint8_t* cb, std::uint8_t* cr)
{
#if defined(PECHKA_IMAGE_NEON)
    // With R - G and B - G the factors of each sum have no G, but one in Y. (All colors were tried: these are the values below.)
    const uint16x8_t bias = vreinterpretq_u16_u32(vdupq_n_u32(0x00020001));
    const uint16x8_t start = vdupq_n_u16((128 << 8) + 127);
    for (std::size_t x = 0; x < stride; x += 16) {
        uint16x8_t blue = bias, red = bias;
        for (int r = 0; r < 2; ++r) {
            const std::uint8_t* from = rgba[r] + x * 4;
            std::uint8_t last[64];
            if (x + 16 > width) {
                std::memcpy(last, from, (width - x) * 4);
                for (std::size_t i = width - x; i < 16; ++i)
                    std::memcpy(last + i * 4, rgba[r] + std::size_t(width - 1) * 4, 4);
                from = last;
            }
            const uint8x16x4_t v = vld4q_u8(from);
            const uint8x16_t R = v.val[0], G = v.val[1], B = v.val[2];
            const auto times128 = [](uint16x8_t d) { return vshlq_n_s16(vreinterpretq_s16_u16(d), 7); };
            const int16x8_t r0 = times128(vsubl_u8(vget_low_u8(R), vget_low_u8(G))), r1 = times128(vsubl_high_u8(R, G));
            const int16x8_t b0 = times128(vsubl_u8(vget_low_u8(B), vget_low_u8(G))), b1 = times128(vsubl_high_u8(B, G));
            const auto more = [](int16x8_t dr, int16x8_t db) {
                const int32x4_t lo = vmlal_n_s16(vmull_n_s16(vget_low_s16(dr), 19595), vget_low_s16(db), 7471), hi = vmlal_high_n_s16(vmull_high_n_s16(dr, 19595), db, 7471);
                return vuzp2q_s16(vreinterpretq_s16_s32(lo), vreinterpretq_s16_s32(hi));
            };
            vst1q_u8(luma[r] + x, vaddq_u8(G, vreinterpretq_u8_s8(vrshrn_high_n_s16(vrshrn_n_s16(more(r0, b0), 7), more(r1, b1), 7))));
            const auto chroma = [&](int16x8_t half0, int16x8_t half1, int16x8_t other0, int16x8_t other1, std::int16_t factor) {
                const auto rest = [&](int16x8_t other) { return vsubq_u16(start, vreinterpretq_u16_s16(vqdmulhq_n_s16(other, factor))); };
                return vaddhn_high_u16(vaddhn_u16(vreinterpretq_u16_s16(half0), rest(other0)), vreinterpretq_u16_s16(half1), rest(other1));
            };
            blue = vpadalq_u8(blue, chroma(b0, b1, r0, r1, 11059));
            red = vpadalq_u8(red, chroma(r0, r1, b0, b1, 5329));
        }
        vst1_u8(cb + x / 2, vshrn_n_u16(blue, 2));
        vst1_u8(cr + x / 2, vshrn_n_u16(red, 2));
    }
#else
    for (std::size_t x = 0; x < stride; x += 2) {
        int blue = 1 + int(x / 2 & 1), red = blue;
        for (std::size_t r = 0; r < 2; ++r)
            for (std::size_t i = x; i < x + 2; ++i) {
                const std::uint8_t* from = rgba[r] + std::min<std::size_t>(i, width - 1) * 4;
                const std::int32_t R = from[0], G = from[1], B = from[2];
                luma[r][i] = std::uint8_t((19595 * R + 38470 * G + 7471 * B + 32768) >> 16);
                blue += (-11059 * R - 21709 * G + 32768 * B + (128 << 16) + 32767) >> 16;
                red += (32768 * R - 27439 * G - 5329 * B + (128 << 16) + 32767) >> 16;
            }
        cb[x / 2] = std::uint8_t(blue >> 2);
        cr[x / 2] = std::uint8_t(red >> 2);
    }
#endif
}

/// The values of a block in the order of the file, as the codes want them.
struct Values
{
    std::uint64_t places = 0;  // of those that are not zero: a bit for each, the highest one for the first
    std::uint8_t size[64];     // how many bits each has
    std::uint16_t bits[64];    // and these

#if defined(PECHKA_IMAGE_NEON)
    /// Of the AC values. False: one has more than 7 bits.
    bool readSmall(const std::int16_t* block, std::uint8_t* small)
    {
        static const std::uint8_t weights[16] = {128, 64, 32, 16, 8, 4, 2, 1, 128, 64, 32, 16, 8, 4, 2, 1};
        const auto row = [&](int y) { return vld1q_s16(block + y * 8); };
        const int8x16_t v0 = vqmovn_high_s16(vqmovn_s16(vsetq_lane_s16(0, row(0), 0)), row(1)), v1 = vqmovn_high_s16(vqmovn_s16(row(2)), row(3));
        const int8x16_t v2 = vqmovn_high_s16(vqmovn_s16(row(4)), row(5)), v3 = vqmovn_high_s16(vqmovn_s16(row(6)), row(7));
        if (vmaxvq_u8(vreinterpretq_u8_s8(vorrq_s8(vorrq_s8(v0, v1), vorrq_s8(v2, v3)))) == 0)
            return true;  // (Often there are none.)
        const int8x16x4_t v{{v0, v1, v2, v3}};
        const uint8x16_t weight = vld1q_u8(weights);
        uint8x16_t set[4], most = vdupq_n_u8(0);
        for (int i = 0; i < 4; ++i) {
            const int8x16_t x = vqtbl4q_s8(v, vld1q_u8(kPlaces.data() + i * 16)), magnitude = vabsq_s8(x), zeros = vclzq_s8(magnitude);
            most = vmaxq_u8(most, vreinterpretq_u8_s8(magnitude));
            vst1q_u8(size + i * 16, vreinterpretq_u8_s8(vsubq_s8(vdupq_n_s8(8), zeros)));
            // (One less when it is negative, and of that as many bits as it has.)
            vst1q_u8(small + i * 16, vandq_u8(vreinterpretq_u8_s8(vsraq_n_s8(x, x, 7)), vshlq_u8(vdupq_n_u8(255), vnegq_s8(zeros))));
            set[i] = vandq_u8(vtstq_s8(x, x), weight);
        }
        const uint8x16_t sum = vpaddq_u8(vpaddq_u8(set[0], set[1]), vpaddq_u8(set[2], set[3]));
        places = __builtin_bswap64(vgetq_lane_u64(vreinterpretq_u64_u8(vpaddq_u8(sum, sum)), 0));
        return vmaxvq_u8(most) < 127;
    }
#endif
    void read(const std::int16_t* block)
    {
        places = 0;
        for (int k = 1; k < 64; ++k) {
            const int v = block[kPlaces[std::size_t(k)]];
            size[k] = std::uint8_t(std::bit_width(unsigned(std::abs(v))));
            bits[k] = std::uint16_t(unsigned(v + (v >> 31)) & ((1u << size[k]) - 1));
            places |= std::uint64_t(v != 0) << (63 - k);
        }
    }
};

/// Bits in a row, as they are before the byte 0 that a file has after each 0xff: the parts of a scan are made apart, and
/// joined.
struct BitString
{
    std::unique_ptr<char[]> room;
    std::size_t size = 0, capacity = 0;
    std::uint64_t acc = 0;  // the last `n` bits, less than 8, and maybe some that are written already above them
    unsigned n = 0;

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
        std::size_t at = 0;
        if (n == 0) {
            // (Whole bytes stay as they are.)
            for (std::uint64_t v; at + 8 <= part.size; at += 8) {
                std::memcpy(&v, p + at, 8);
                if (made + 16 > sizeof some) {
                    out.append(some, made);
                    made = 0;
                }
                if ((v & (~v - 0x0101010101010101u) & 0x8080808080808080u) == 0) {
                    std::memcpy(some + made, &v, 8);
                    made += 8;
                } else {
                    for (int i = 0; i < 8; ++i)
                        byte(p[at + unsigned(i)]);
                }
            }
        }
        for (; at + 4 <= part.size; at += 4)
            add(std::uint32_t(p[at]) << 24 | std::uint32_t(p[at + 1]) << 16 | std::uint32_t(p[at + 2]) << 8 | p[at + 3], 32);
        for (; at < part.size; ++at)
            add(p[at], 8);
        if (part.n != 0)
            add(std::uint32_t(part.acc & ((std::uint64_t(1) << part.n) - 1)), int(part.n));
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

/// The codes of a table, each with room for the bits of a value after it: how many both are together, and from bit 6 on the code.
struct Codes
{
    std::uint64_t code[256] = {};

    Codes(const std::uint8_t* counts, const std::uint8_t* values)
    {
        unsigned c = 0;
        int k = 0;
        for (unsigned len = 1; len <= 16; ++len, c <<= 1)
            for (int i = 0; i < counts[len - 1]; ++i, ++k, ++c)
                code[values[k]] = std::uint64_t(c) << (values[k] & 15) << 6 | (len + (values[k] & 15));
    }
};

/// Writes to the end of a `BitString`, with what it changes in variables of its own: they stay in registers.
struct BitWriter
{
    BitString& to;
    char* at = to.room.get() + to.size;
    std::uint64_t acc = to.acc;
    unsigned n = to.n;

    /// A code and the bits after it: 27 at most. Two may come before a `flush`, and the end of a block.
    void add(std::uint64_t code, unsigned bits)
    {
        acc = acc << (code & 63) | ((code >> 6) + bits);
        n += unsigned(code & 63);
    }
    /// (All bits are written each time, with no branch, and the last ones once more.)
    void flush()
    {
        std::uint64_t all = acc << ((64 - n) & 63);
        if constexpr (std::endian::native == std::endian::little)
            all = __builtin_bswap64(all);
        std::memcpy(at, &all, 8);
        at += n >> 3;
        n &= 7;
    }
    ~BitWriter() { to.size = std::size_t(at - to.room.get()), to.acc = acc, to.n = n; }
};

/// A difference of DC values, with its code.
inline void addDc(BitWriter& w, const Codes& codes, int diff)
{
    const unsigned size = unsigned(std::bit_width(unsigned(std::abs(diff))));
    w.add(codes.code[size], unsigned(diff + (diff >> 31)) & ((1u << size) - 1));
}

/// The AC values of a block, after the code of its DC value, if any, and a `flush`.
template <class Bits>
inline void writeAc(BitWriter& w, const Codes& codes, const Values& values, const Bits* bits)
{
    std::size_t at = 0;
    std::uint64_t places = values.places << 1;
    const auto next = [&] {
        unsigned zeros = unsigned(std::countl_zero(places));
        places = places << zeros << 1;
        at += zeros + 1;
        for (; zeros > 15; zeros -= 16) {
            w.add(codes.code[0xf0], 0);
            w.flush();
        }
        w.add(codes.code[zeros << 4 | values.size[at]], bits[at]);
    };
    while (places != 0) {
        next();
        w.flush();
        if (places == 0)
            break;
        next();
    }
    if ((values.places & 1) == 0)
        w.add(codes.code[0], 0);
    w.flush();
}
inline void writeAc(BitWriter& w, const Codes& codes, const std::int16_t* block)
{
    Values values;
#if defined(PECHKA_IMAGE_NEON)
    if (std::uint8_t small[64]; values.readSmall(block, small))
        return writeAc(w, codes, values, small);
#endif
    values.read(block);
    writeAc(w, codes, values, values.bits);
}

void writeTable(std::string& out, int id, const std::uint8_t* counts, const std::uint8_t* values, std::size_t total)
{
    writeMarker(out, 0xc4, 17 + total);
    out.push_back(char(id));
    out.append(reinterpret_cast<const char*>(counts), 16);
    out.append(reinterpret_cast<const char*>(values), total);
}

/// What a JPEG file is made with, of rows of MCUs that can come one after the other: 4:2:0, an MCU is 16x16 pixels, four luma blocks and
/// one block of each chroma.
struct Encoder
{
    static constexpr std::size_t kBlocks = 6;  // of an MCU
    const Pixels& in;
    const std::uint32_t W = in.width, H = in.height;
    const std::uint32_t mcusX = (W + 15) / 16, mcusY = (H + 15) / 16;
    const std::uint32_t lumaBlocksW = (W + 7) / 8, lumaBlocksH = (H + 7) / 8;
    const std::uint32_t chromaBlocksW = ((W + 1) / 2 + 7) / 8, chromaBlocksH = ((H + 1) / 2 + 7) / 8;
    const std::size_t stride = std::size_t(mcusX) * 16;
    const bool progressive;
    std::uint8_t quant[2][64];  // in the order of the block
    std::optional<Reciprocals> reciprocals[2];
    const Codes dcLuma{kDcLumaCounts, kDcValues}, acLuma{kAcLumaCounts, kAcLumaValues}, dcChroma{kDcChromaCounts, kDcValues}, acChroma{kAcChromaCounts, kAcChromaValues};
    std::unique_ptr<std::int16_t[]> kept;  // a progressive file's coefficients, until its scans are written

    Encoder(const Pixels& pixels, int quality, bool isProgressive) : in(pixels), progressive(isProgressive)
    {
        if (W > 65535 || H > 65535)
            throw Failure{"ERR_IMAGE_ENCODE_FAILED", "Image: encode failed"};
        quality = std::clamp(quality, 1, 100);
        const int scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
        for (int t = 0; t < 2; ++t)
            for (int i = 0; i < 64; ++i)
                quant[t][i] = std::uint8_t(std::clamp(((t ? kChromaQuant : kLumaQuant)[i] * scale + 50) / 100, 1, 255));
        for (int t = 0; t < 2; ++t)
            reciprocals[t].emplace(quant[t]);
        if (progressive)
            kept.reset(new std::int16_t[std::size_t(mcusX) * mcusY * kBlocks * 64]);
    }

    /// Rows of MCUs that follow each other, and what stands in the file for them.
    struct Strip
    {
        std::unique_ptr<std::uint8_t[]> luma;  // of one row of them: 16 rows of Y, 8 of Cb and 8 of Cr, with the edges repeated
        int lastDc[3] = {0, 0, 0};
        BitString made;

        explicit Strip(const Encoder& e) : luma(new std::uint8_t[e.stride * 24]) {}
    };

    void loadRow(std::uint32_t my, std::uint8_t* luma) const
    {
        std::uint8_t* const half = luma + stride * 16;
        for (std::size_t y = 0; y < 8; ++y) {
            std::uint8_t *const lumaRows[2] = {luma + y * 2 * stride, luma + (y * 2 + 1) * stride}, *const cb = half + y * (stride / 2), *const cr = cb + stride / 2 * 8;
            const std::uint32_t top = my * 16 + std::uint32_t(y) * 2;
            if (top >= H) {
                // Below the picture libjpeg repeats the last chroma row, not the chroma of the last pixel row.
                for (std::uint8_t* row : {lumaRows[0], lumaRows[1]})
                    std::memcpy(row, lumaRows[0] - stride, stride);
                for (std::uint8_t* row : {cb, cr})
                    std::memcpy(row, row - stride / 2, stride / 2);
                continue;
            }
            loadRows({in.row(top), in.row(std::min(top + 1, H - 1))}, W, stride, lumaRows, cb, cr);
        }
    }
    void transformMcu(std::uint32_t mx, std::uint32_t my, const std::uint8_t* luma, std::int16_t (*blocks)[64]) const
    {
        const std::uint8_t* const half = luma + stride * 16;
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
                transformBlock(luma + std::size_t(i >> 1) * 8 * stride + std::size_t(bx) * 8, stride, *reciprocals[0], blocks[i]);
            }
        }
        for (int c = 0; c < 2; ++c)
            transformBlock(half + stride / 2 * 8 * std::size_t(c) + std::size_t(mx) * 8, stride / 2, *reciprocals[1], blocks[4 + c]);
    }

    void row(Strip& s, std::uint32_t my)
    {
        loadRow(my, s.luma.get());
        std::int16_t blocks[kBlocks][64];
        for (std::uint32_t mx = 0; mx < mcusX; ++mx) {
            if (progressive) {
                transformMcu(mx, my, s.luma.get(), reinterpret_cast<std::int16_t(*)[64]>(&kept[(std::size_t(my) * mcusX + mx) * kBlocks * 64]));
                continue;
            }
            transformMcu(mx, my, s.luma.get(), blocks);
            for (int i = 0; i < 6; ++i) {
                const int component = i < 4 ? 0 : i - 3;
                s.made.fit();
                BitWriter w{s.made};
                addDc(w, component == 0 ? dcLuma : dcChroma, blocks[i][0] - s.lastDc[component]);
                s.lastDc[component] = blocks[i][0];
                writeAc(w, component == 0 ? acLuma : acChroma, blocks[i]);
            }
        }
    }
    /// The DC values before the row `my`, for a strip that begins there.
    void before(Strip& s, std::uint32_t my) const
    {
        std::int16_t blocks[kBlocks][64];
        loadRow(my - 1, s.luma.get());
        transformMcu(mcusX - 1, my - 1, s.luma.get(), blocks);
        s.lastDc[0] = blocks[3][0], s.lastDc[1] = blocks[4][0], s.lastDc[2] = blocks[5][0];
    }

    /// The file, when all rows are there: `parts` are those of the strips.
    void write(const std::string& profile, const std::vector<BitString>& parts, std::string& out, unsigned threads) const;
};

void Encoder::write(const std::string& profile, const std::vector<BitString>& parts, std::string& out, unsigned threads) const
{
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
    const char frame[15] = {8, char(H >> 8), char(H), char(W >> 8), char(W), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1};
    out.append(frame, 15);
    writeTable(out, 0x00, kDcLumaCounts, kDcValues, 12);
    writeTable(out, 0x10, kAcLumaCounts, kAcLumaValues, 162);
    writeTable(out, 0x01, kDcChromaCounts, kDcValues, 12);
    writeTable(out, 0x11, kAcChromaCounts, kAcChromaValues, 162);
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
        BitString made;
        if (scan == 0) {
            int lastDc[3] = {0, 0, 0};
            for (std::size_t m = 0; m < std::size_t(mcusX) * mcusY; ++m)
                for (int i = 0; i < 6; ++i) {
                    const int component = i < 4 ? 0 : i - 3;
                    const int value = kept[(m * kBlocks + std::size_t(i)) * 64];
                    made.fit();
                    BitWriter w{made};
                    addDc(w, component == 0 ? dcLuma : dcChroma, value - lastDc[component]);
                    w.flush();
                    lastDc[component] = value;
                }
        } else {
            const std::size_t component = scan - 1;
            const std::uint32_t bw = component == 0 ? lumaBlocksW : chromaBlocksW, bh = component == 0 ? lumaBlocksH : chromaBlocksH;
            for (std::uint32_t by = 0; by < bh; ++by)
                for (std::uint32_t bx = 0; bx < bw; ++bx) {
                    const std::size_t m = component == 0 ? std::size_t(by / 2) * mcusX + bx / 2 : std::size_t(by) * mcusX + bx;
                    const std::size_t i = component == 0 ? (by & 1) * 2 + (bx & 1) : 3 + component;
                    made.fit();
                    BitWriter w{made};
                    writeAc(w, component == 0 ? acLuma : acChroma, &kept[(m * kBlocks + i) * 64]);
                }
        }
        scans[scan].push_back(std::move(made));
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

}  // namespace

void encodeJpeg(const Pixels& in, int quality, bool progressive, const std::string& profile, std::string& out, unsigned threads)
{
    Encoder e(in, quality, progressive);
    threads = threadsFor(in.width, in.height, threads);
    // The rows of MCUs in strips, each on a thread. A strip begins with the DC values of the MCU before it.
    const std::size_t strips = threads < 2 ? 1 : std::min<std::size_t>(e.mcusY, std::size_t(threads) * 2);
    std::vector<BitString> parts(strips);
    inParallel(threads, strips, [&](std::size_t strip) {
        const std::uint32_t from = std::uint32_t(e.mcusY * strip / strips), to = std::uint32_t(e.mcusY * (strip + 1) / strips);
        Encoder::Strip s(e);
        if (from != 0 && !progressive)
            e.before(s, from);
        for (std::uint32_t my = from; my < to; ++my)
            e.row(s, my);
        parts[strip] = std::move(s.made);
    });
    e.write(profile, parts, out, threads);
}

void recodeJpeg(const std::uint8_t* data, std::size_t size, int quality, bool progressive, const std::string& profile, std::string& out, unsigned threads)
{
    Pixels pixels;
    std::optional<Encoder> e;
    std::optional<Encoder::Strip> strip;
    std::uint32_t done = 0;  // rows of MCUs
    const bool all = decode(data, size, pixels, 8, threads, [&](std::uint32_t rows) {
        if (!e)
            strip.emplace(e.emplace(pixels, quality, progressive));
        for (; done < e->mcusY && std::min(pixels.height, (done + 1) * 16) <= rows; ++done)
            e->row(*strip, done);
    });
    if (all)
        return encodeJpeg(pixels, quality, progressive, profile, out, threads);
    std::vector<BitString> parts;
    parts.push_back(std::move(strip->made));
    e->write(profile, parts, out, 1);
}

}  // namespace pechka::image
