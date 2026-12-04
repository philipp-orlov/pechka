// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// JPEG for Bun.Image. The decoder reads baseline and progressive Huffman files of 8 bits (any sampling, restart
// markers) and gives the pixels libjpeg gives: its integer inverse DCT, its "fancy" chroma upsampling and its color
// tables. The encoder writes what libjpeg writes by default: 4:2:0, the standard tables scaled by the quality, the
// standard Huffman codes.
#include <algorithm>
#include <cstring>
#include <vector>

#include "image_codec.hpp"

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
    std::vector<std::uint8_t> plane;
    std::size_t stride = 0;
    std::uint32_t width = 0, height = 0;  // of its samples in the output
    int size = 8;                         // the samples a block gives a side: 8, or less in a smaller picture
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
            c.plane.resize(c.stride * std::size_t(c.blocksH) * std::size_t(c.size));
            if (progressive)
                c.coefficients.assign(std::size_t(c.blocksW) * std::size_t(c.blocksH) * 64, 0);
        }
    }

    /// A block's samples into its plane.
    void store(Component& c, int bx, int by, const std::int16_t* block)
    {
        std::uint8_t* at = c.plane.data() + (std::size_t(by) * c.stride + std::size_t(bx)) * std::size_t(c.size);
        if (c.size == 8)
            inverseDct(block, at, c.stride);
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
        for (int k = 1; k < 64; ++k) {
            const int rs = bits.decode(table), s = rs & 15;
            if (s == 0) {
                if (rs != 0xf0)
                    break;
                k += 15;
                continue;
            }
            k += rs >> 4;
            const int v = bits.extend(s);
            if (k > 63)
                break;
            block[kZigzag[k]] = std::int16_t(v * q[kZigzag[k]]);
        }
        store(c, bx, by, block);
    }

    void progressiveBlock(Bits& bits, Component& c, std::int16_t* block, int ss, int se, int ah, int al, int& eobRun)
    {
        if (ss == 0) {
            if (ah == 0) {
                c.pred = int(unsigned(c.pred) + unsigned(bits.extend(bits.decode(dc[c.td]) & 15)));
                block[0] = std::int16_t(unsigned(c.pred) << al);
            } else {
                bits.fill();
                if (bits.get(1))
                    block[0] = std::int16_t(block[0] | (1 << al));
            }
            return;
        }
        const Huffman& table = ac[c.ta];
        if (ah == 0) {
            if (eobRun > 0) {
                --eobRun;
                return;
            }
            for (int k = ss; k <= se; ++k) {
                const int rs = bits.decode(table), r = rs >> 4, s = rs & 15;
                if (s != 0) {
                    k += r;
                    const int v = bits.extend(s);
                    if (k > 63)
                        break;
                    block[kZigzag[k]] = std::int16_t(v * (1 << al));
                } else if (r == 15) {
                    k += 15;
                } else {
                    eobRun = 1 << r;
                    if (r != 0)
                        eobRun += int(bits.get(r));
                    --eobRun;
                    break;
                }
            }
            return;
        }
        // A refinement of the AC coefficients: one more bit for those that have a value, and new ones of size 1.
        const int p1 = 1 << al, m1 = -(1 << al);
        int k = ss;
        const auto refine = [&](std::int16_t& coefficient) {
            bits.fill();
            if (bits.get(1) && (coefficient & p1) == 0)
                coefficient = std::int16_t(coefficient + (coefficient >= 0 ? p1 : m1));
        };
        if (eobRun == 0) {
            for (; k <= se; ++k) {
                const int rs = bits.decode(table);
                int r = rs >> 4, s = rs & 15;
                if (s != 0) {
                    s = bits.get(1) ? p1 : m1;
                } else if (r != 15) {
                    eobRun = 1 << r;
                    if (r != 0)
                        eobRun += int(bits.get(r));
                    break;
                }
                for (; k <= se; ++k) {
                    std::int16_t& coefficient = block[kZigzag[k]];
                    if (coefficient != 0)
                        refine(coefficient);
                    else if (--r < 0)
                        break;
                }
                if (s != 0 && k <= se)
                    block[kZigzag[k]] = std::int16_t(s);
            }
        }
        if (eobRun > 0) {
            for (; k <= se; ++k) {
                std::int16_t& coefficient = block[kZigzag[k]];
                if (coefficient != 0)
                    refine(coefficient);
            }
            --eobRun;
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
        const auto one = [&](Component& c, int bx, int by) {
            if (progressive)
                progressiveBlock(bits, c, &c.coefficients[(std::size_t(by) * std::size_t(c.blocksW) + std::size_t(bx)) * 64], ss, se, ah, al, eobRun);
            else
                baselineBlock(bits, c, bx, by);
        };
        if (n == 1) {
            // One component: its blocks row by row, without those that only fill the last MCU.
            Component& c = *in[0];
            const int bw = int((std::uint64_t(width) * unsigned(c.h) + unsigned(hmax) * 8 - 1) / (unsigned(hmax) * 8));
            const int bh = int((std::uint64_t(height) * unsigned(c.v) + unsigned(vmax) * 8 - 1) / (unsigned(vmax) * 8));
            for (int by = 0; by < bh; ++by)
                for (int bx = 0; bx < bw; ++bx) {
                    one(c, bx, by);
                    restart();
                }
        } else {
            for (int my = 0; my < mcusY; ++my)
                for (int mx = 0; mx < mcusX; ++mx) {
                    for (int i = 0; i < n; ++i)
                        for (int v = 0; v < in[i]->v; ++v)
                            for (int h = 0; h < in[i]->h; ++h)
                                one(*in[i], mx * in[i]->h + h, my * in[i]->v + v);
                    restart();
                }
        }
        return bits.p;
    }

    void finishProgressive()
    {
        for (int i = 0; i < count; ++i) {
            Component& c = comps[i];
            const std::uint16_t* q = qt[c.tq];
            std::int16_t block[64];
            for (int by = 0; by < c.blocksH; ++by)
                for (int bx = 0; bx < c.blocksW; ++bx) {
                    const std::int16_t* from = &c.coefficients[(std::size_t(by) * std::size_t(c.blocksW) + std::size_t(bx)) * 64];
                    for (int k = 0; k < 64; ++k)
                        block[k] = std::int16_t(from[k] * q[k]);
                    store(c, bx, by, block);
                }
            std::vector<std::int16_t>().swap(c.coefficients);
        }
    }

    void parse()
    {
        if (size < 4 || d[0] != 0xff || d[1] != 0xd8)
            decodeFailed();
        const std::uint8_t* p = d + 2;
        const std::uint8_t* end = d + size;
        bool allocated = false, sawScan = false;
        for (;;) {
            // Bytes that are no marker are passed over, as Bun does for a damaged file.
            while (p + 1 < end && !(p[0] == 0xff && p[1] != 0 && p[1] != 0xff))
                ++p;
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
        if (progressive)
            finishProgressive();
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
    const auto rowAt = [&](std::uint32_t r) { return c.plane.data() + std::size_t(std::min(r, ch - 1)) * c.stride; };
    if (ch_ == mh && cv_ == mv)
        return rowAt(y);
    // (libjpeg has no triangle filter at 1/8: the blocks are one sample.)
    const bool exact = mh % ch_ == 0 && mv % cv_ == 0 && j.blockSize > 1;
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

void decodeJpeg(const std::uint8_t* data, std::size_t size, Pixels& out, int shrink)
{
    std::unique_ptr<Decoder> owner(new Decoder{data, size});
    Decoder& j = *owner;
    j.blockSize = 8 / shrink;
    j.parse();
    const std::uint32_t w = (j.width + unsigned(shrink) - 1) / unsigned(shrink), h = (j.height + unsigned(shrink) - 1) / unsigned(shrink);
    for (int i = 0; i < j.count; ++i) {
        Component& c = j.comps[i];
        const std::uint64_t across = std::uint64_t(j.hmax) * 8, down = std::uint64_t(j.vmax) * 8;
        c.width = std::uint32_t((std::uint64_t(j.width) * unsigned(c.h * c.size) + across - 1) / across);
        c.height = std::uint32_t((std::uint64_t(j.height) * unsigned(c.v * c.size) + down - 1) / down);
    }
    out.allocate(w, h);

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
    for (std::uint32_t y = 0; y < h; ++y) {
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
        for (std::uint32_t x = 0; x < w; ++x, dst += 4) {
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

struct Writer
{
    std::string& out;
    std::uint32_t acc = 0;
    int n = 0;

    void bits(unsigned code, int size)
    {
        acc = acc << size | (code & ((1u << size) - 1));
        n += size;
        while (n >= 8) {
            const unsigned byte = acc >> (n - 8) & 255;
            out.push_back(char(byte));
            if (byte == 0xff)
                out.push_back(0);
            n -= 8;
        }
    }
    void flush()
    {
        if (n > 0)
            bits(0x7f, 8 - n);
    }
    void marker(int m, std::size_t length)
    {
        const char b[4] = {char(0xff), char(m), char((length + 2) >> 8), char(length + 2)};
        out.append(b, 4);
    }
};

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

inline int bitSize(int v)
{
    int n = 0;
    for (v = v < 0 ? -v : v; v != 0; v >>= 1)
        ++n;
    return n;
}

void writeTable(Writer& w, int id, const std::uint8_t* counts, const std::uint8_t* values, std::size_t total)
{
    w.marker(0xc4, 17 + total);
    w.out.push_back(char(id));
    w.out.append(reinterpret_cast<const char*>(counts), 16);
    w.out.append(reinterpret_cast<const char*>(values), total);
}

}  // namespace

void encodeJpeg(const Pixels& in, int quality, bool progressive, std::string& out)
{
    if (in.width > 65535 || in.height > 65535)
        throw Failure{"ERR_IMAGE_ENCODE_FAILED", "Image: encode failed"};
    quality = std::clamp(quality, 1, 100);
    const int scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
    std::uint8_t quant[2][64];  // in the order of the block
    for (int t = 0; t < 2; ++t)
        for (int i = 0; i < 64; ++i)
            quant[t][i] = std::uint8_t(std::clamp(((t ? kChromaQuant : kLumaQuant)[i] * scale + 50) / 100, 1, 255));

    // The division by a table's value (times 8, the scale of the DCT) as libjpeg-turbo does it: a multiplication by a
    // 16-bit reciprocal, which can be one off a true division.
    struct Reciprocal
    {
        std::uint32_t multiplier, correction;
        int shift;
    };
    Reciprocal reciprocals[2][64];
    for (int t = 0; t < 2; ++t)
        for (int i = 0; i < 64; ++i) {
            const std::uint32_t divisor = std::uint32_t(quant[t][i]) * 8;
            int high = 0;
            while ((divisor >> high) > 1)
                ++high;
            int r = 16 + high;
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
            reciprocals[t][i] = {fq & 0xffff, c, r};
        }

    Writer w{out};
    out.append("\xff\xd8", 2);
    w.marker(0xe0, 14);
    out.append("JFIF\0\1\1\0\0\1\0\1\0\0", 14);
    for (int t = 0; t < 2; ++t) {
        w.marker(0xdb, 65);
        out.push_back(char(t));
        for (int i = 0; i < 64; ++i)
            out.push_back(char(quant[t][kZigzag[i]]));
    }
    w.marker(progressive ? 0xc2 : 0xc0, 15);
    const char frame[15] = {8, char(in.height >> 8), char(in.height), char(in.width >> 8), char(in.width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1};
    out.append(frame, 15);
    writeTable(w, 0x00, kDcLumaCounts, kDcValues, 12);
    writeTable(w, 0x10, kAcLumaCounts, kAcLumaValues, 162);
    writeTable(w, 0x01, kDcChromaCounts, kDcValues, 12);
    writeTable(w, 0x11, kAcChromaCounts, kAcChromaValues, 162);
    const Codes dcLuma(kDcLumaCounts, kDcValues), acLuma(kAcLumaCounts, kAcLumaValues), dcChroma(kDcChromaCounts, kDcValues),
        acChroma(kAcChromaCounts, kAcChromaValues);

    // The geometry of 4:2:0: an MCU is 16x16 pixels, four luma blocks and one block of each chroma.
    const std::uint32_t W = in.width, H = in.height;
    const std::uint32_t mcusX = (W + 15) / 16, mcusY = (H + 15) / 16;
    const std::uint32_t lumaBlocksW = (W + 7) / 8, lumaBlocksH = (H + 7) / 8;
    const std::uint32_t chromaBlocksW = ((W + 1) / 2 + 7) / 8, chromaBlocksH = ((H + 1) / 2 + 7) / 8;
    // One row of MCUs at a time: 16 rows of Y, Cb and Cr at full size (the edges repeated), then the chroma halved.
    const std::size_t stride = std::size_t(mcusX) * 16;
    std::vector<std::uint8_t> ycc(stride * 16 * 3), half(stride / 2 * 8 * 2);
    // A progressive file keeps every coefficient until its scans are written.
    const std::size_t blocksOfMcu = 6;
    std::vector<std::int16_t> kept;
    if (progressive)
        kept.resize(std::size_t(mcusX) * mcusY * blocksOfMcu * 64);
    int lastDc[3] = {0, 0, 0};

    const auto transform = [&](const std::uint8_t* samples, std::size_t rowStride, const std::uint8_t* q, std::int16_t* block) {
        std::int32_t d[64];
        for (int y = 0; y < 8; ++y)
            for (int x = 0; x < 8; ++x)
                d[y * 8 + x] = samples[std::size_t(y) * rowStride + std::size_t(x)] - 128;
        forwardDct(d);
        for (int i = 0; i < 64; ++i) {
            const Reciprocal& r = reciprocals[q == quant[0] ? 0 : 1][i];
            const std::uint32_t magnitude = std::uint32_t(d[i] < 0 ? -d[i] : d[i]);
            const std::int32_t v = std::int32_t(std::uint32_t((magnitude + r.correction) * r.multiplier) >> r.shift);
            block[i] = std::int16_t(d[i] < 0 ? -v : v);
        }
    };
    const auto writeBlock = [&](const std::int16_t* block, int component) {
        const Codes& dcCodes = component == 0 ? dcLuma : dcChroma;
        const Codes& acCodes = component == 0 ? acLuma : acChroma;
        const int diff = block[0] - lastDc[component];
        lastDc[component] = block[0];
        int size = bitSize(diff);
        w.bits(dcCodes.code[size], dcCodes.size[size]);
        if (size != 0)
            w.bits(unsigned(diff < 0 ? diff - 1 : diff), size);
        int run = 0;
        for (int k = 1; k < 64; ++k) {
            const int v = block[kZigzag[k]];
            if (v == 0) {
                ++run;
                continue;
            }
            for (; run > 15; run -= 16)
                w.bits(acCodes.code[0xf0], acCodes.size[0xf0]);
            size = bitSize(v);
            w.bits(acCodes.code[run << 4 | size], acCodes.size[run << 4 | size]);
            w.bits(unsigned(v < 0 ? v - 1 : v), size);
            run = 0;
        }
        if (run != 0)
            w.bits(acCodes.code[0], acCodes.size[0]);
    };

    if (!progressive) {
        w.marker(0xda, 10);
        out.append("\3\1\0\2\x11\3\x11\0\x3f\0", 10);
    }
    std::int16_t blocks[6][64];
    for (std::uint32_t my = 0; my < mcusY; ++my) {
        for (std::uint32_t r = 0; r < 16; ++r) {
            const std::uint32_t y = std::min(my * 16 + r, H - 1);
            const std::uint8_t* src = in.rgba.get() + std::size_t(y) * W * 4;
            std::uint8_t* yRow = ycc.data() + std::size_t(r) * stride;
            std::uint8_t* cbRow = yRow + stride * 16;
            std::uint8_t* crRow = cbRow + stride * 16;
            for (std::uint32_t x = 0; x < W; ++x, src += 4) {
                const std::int32_t R = src[0], G = src[1], B = src[2];
                yRow[x] = std::uint8_t((19595 * R + 38470 * G + 7471 * B + 32768) >> 16);
                cbRow[x] = std::uint8_t((-11059 * R - 21709 * G + 32768 * B + (128 << 16) + 32767) >> 16);
                crRow[x] = std::uint8_t((32768 * R - 27439 * G - 5329 * B + (128 << 16) + 32767) >> 16);
            }
            for (std::size_t x = W; x < stride; ++x)
                yRow[x] = yRow[W - 1], cbRow[x] = cbRow[W - 1], crRow[x] = crRow[W - 1];
        }
        for (int c = 0; c < 2; ++c) {
            const std::uint8_t* full = ycc.data() + stride * 16 * std::size_t(c + 1);
            std::uint8_t* to = half.data() + stride / 2 * 8 * std::size_t(c);
            for (std::size_t y = 0; y < 8; ++y) {
                if (std::size_t(my) * 8 + y >= (std::size_t(H) + 1) / 2) {
                    // Below the picture libjpeg repeats the last chroma row, not the chroma of the last pixel row.
                    std::memcpy(to + y * (stride / 2), to + (y - 1) * (stride / 2), stride / 2);
                    continue;
                }
                const std::uint8_t* a = full + y * 2 * stride;
                const std::uint8_t* b = a + stride;
                int bias = 1;
                for (std::size_t x = 0; x < stride / 2; ++x, bias ^= 3)
                    to[y * (stride / 2) + x] = std::uint8_t((a[x * 2] + a[x * 2 + 1] + b[x * 2] + b[x * 2 + 1] + bias) >> 2);
            }
        }
        for (std::uint32_t mx = 0; mx < mcusX; ++mx) {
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
                    transform(ycc.data() + std::size_t(i >> 1) * 8 * stride + std::size_t(bx) * 8, stride, quant[0], blocks[i]);
                }
            }
            for (int c = 0; c < 2; ++c)
                transform(half.data() + stride / 2 * 8 * std::size_t(c) + std::size_t(mx) * 8, stride / 2, quant[1], blocks[4 + c]);
            if (progressive) {
                std::memcpy(&kept[(std::size_t(my) * mcusX + mx) * blocksOfMcu * 64], blocks, sizeof blocks);
                continue;
            }
            for (int i = 0; i < 6; ++i)
                writeBlock(blocks[i], i < 4 ? 0 : i - 3);
        }
    }
    (void)chromaBlocksW, (void)chromaBlocksH;
    if (progressive) {
        // Two passes for each component, with the standard codes: the DC values first, then all the AC values. A
        // reader shows the picture coarse after the first scan.
        w.marker(0xda, 10);
        out.append("\3\1\0\2\x10\3\x10\0\0\0", 10);
        for (std::size_t m = 0; m < std::size_t(mcusX) * mcusY; ++m)
            for (int i = 0; i < 6; ++i) {
                const int component = i < 4 ? 0 : i - 3;
                const Codes& codes = component == 0 ? dcLuma : dcChroma;
                const int value = kept[(m * blocksOfMcu + std::size_t(i)) * 64];
                const int diff = value - lastDc[component];
                lastDc[component] = value;
                const int size = bitSize(diff);
                w.bits(codes.code[size], codes.size[size]);
                if (size != 0)
                    w.bits(unsigned(diff < 0 ? diff - 1 : diff), size);
            }
        w.flush();
        for (int component = 0; component < 3; ++component) {
            const Codes& codes = component == 0 ? acLuma : acChroma;
            w.marker(0xda, 6);
            const char header[6] = {1, char(component + 1), char(component == 0 ? 0x00 : 0x01), 1, 63, 0};
            out.append(header, 6);
            const std::uint32_t bw = component == 0 ? lumaBlocksW : chromaBlocksW, bh = component == 0 ? lumaBlocksH : chromaBlocksH;
            for (std::uint32_t by = 0; by < bh; ++by)
                for (std::uint32_t bx = 0; bx < bw; ++bx) {
                    const std::size_t m = component == 0 ? std::size_t(by / 2) * mcusX + bx / 2 : std::size_t(by) * mcusX + bx;
                    const std::size_t i = component == 0 ? (by & 1) * 2 + (bx & 1) : std::size_t(3 + component);
                    const std::int16_t* block = &kept[(m * blocksOfMcu + i) * 64];
                    int run = 0;
                    for (int k = 1; k < 64; ++k) {
                        const int v = block[kZigzag[k]];
                        if (v == 0) {
                            ++run;
                            continue;
                        }
                        for (; run > 15; run -= 16)
                            w.bits(codes.code[0xf0], codes.size[0xf0]);
                        const int size = bitSize(v);
                        w.bits(codes.code[run << 4 | size], codes.size[run << 4 | size]);
                        w.bits(unsigned(v < 0 ? v - 1 : v), size);
                        run = 0;
                    }
                    if (run != 0)
                        w.bits(codes.code[0], codes.size[0]);
                }
            w.flush();
        }
    } else {
        w.flush();
    }
    out.append("\xff\xd9", 2);
}

}  // namespace pechka::image
