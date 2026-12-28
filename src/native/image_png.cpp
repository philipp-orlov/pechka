// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// PNG for Bun.Image: a decoder for every color type, bit depth and the Adam7 interlace, and an encoder of 8-bit RGBA
// or of an indexed picture. The decoder inflates in pieces, straight into the picture; the encoder filters the rows in
// place: neither holds a second copy of the pixels. As Bun, the decoder checks no CRC and no Adler-32.
#include <algorithm>
#include <array>
#include <cstdlib>
#include <cstring>
#include <unordered_map>
#include <vector>
#if defined(__ARM_NEON) && defined(__aarch64__)
#include <arm_neon.h>
#define PECHKA_IMAGE_NEON
#endif

#include "deflate.hpp"
#include "image_codec.hpp"
#include "inflate.hpp"
#include "zip/zip.hpp"

namespace pechka::image {

namespace {

std::uint32_t be32(const std::uint8_t* p) { return std::uint32_t(p[0]) << 24 | std::uint32_t(p[1]) << 16 | std::uint32_t(p[2]) << 8 | p[3]; }

void put32(std::string& out, std::uint32_t v)
{
    const char b[4] = {char(v >> 24), char(v >> 16), char(v >> 8), char(v)};
    out.append(b, 4);
}

struct Header
{
    std::uint32_t width = 0, height = 0;
    int depth = 0, colorType = 0, interlace = 0;
    int channels = 0;
    std::uint8_t palette[256][4];
    bool hasKey = false;        // tRNS of a gray or RGB picture: one color is transparent
    std::uint16_t key[3] = {};
};

int paeth(int a, int b, int c)
{
    const int p = a + b - c, pa = std::abs(p - a), pb = std::abs(p - b), pc = std::abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

void unfilter(int type, std::uint8_t* row, const std::uint8_t* prev, std::size_t n, std::size_t bpp)
{
    switch (type) {
    case 0: break;
    case 1:
        for (std::size_t i = bpp; i < n; ++i)
            row[i] = std::uint8_t(row[i] + row[i - bpp]);
        break;
    case 2:
        for (std::size_t i = 0; i < n; ++i)
            row[i] = std::uint8_t(row[i] + prev[i]);
        break;
    case 3:
        for (std::size_t i = 0; i < bpp && i < n; ++i)
            row[i] = std::uint8_t(row[i] + (prev[i] >> 1));
        for (std::size_t i = bpp; i < n; ++i)
            row[i] = std::uint8_t(row[i] + ((row[i - bpp] + prev[i]) >> 1));
        break;
    case 4:
        for (std::size_t i = 0; i < bpp && i < n; ++i)
            row[i] = std::uint8_t(row[i] + prev[i]);
        for (std::size_t i = bpp; i < n; ++i)
            row[i] = std::uint8_t(row[i] + paeth(row[i - bpp], prev[i], prev[i - bpp]));
        break;
    default: decodeFailed();
    }
}

#if defined(PECHKA_IMAGE_NEON)
[[gnu::always_inline]] inline uint8x8_t loadPixel(const std::uint8_t* p)
{
    std::uint32_t v;
    std::memcpy(&v, p, 4);
    return vreinterpret_u8_u32(vset_lane_u32(v, vdup_n_u32(0), 0));
}

/// A row whose filter reads the pixel before: 3, 4, or 0 for one of these that `paeth` tells.
template <int type>
struct Along
{
    uint8x8_t left, corner;  // the pixels before this one in the row and in the one above
    uint8x8_t paeth;

    /// The next pixel, of its filtered bytes and of the pixel above.
    [[gnu::always_inline]] void pixel(uint8x8_t v, uint8x8_t b)
    {
        uint8x8_t guess = left;
        if constexpr (type != 3) {
            // (The distances as in `filterRow`.)
            const uint8x8_t pa = vabd_u8(b, corner), pb = vabd_u8(left, corner), beside = vceq_u8(vcge_u8(left, corner), vcge_u8(b, corner));
            const uint8x8_t pc = vorr_u8(vabd_u8(pa, pb), beside);
            guess = vbsl_u8(vand_u8(vcle_u8(pa, pb), vcle_u8(pa, pc)), left, vbsl_u8(vcle_u8(pb, pc), b, corner));
        }
        if constexpr (type != 4) {
            const uint8x8_t middle = vhadd_u8(left, b);
            guess = type == 3 ? middle : vbsl_u8(paeth, guess, middle);
        }
        left = vadd_u8(v, guess);
        corner = b;
    }
};

/// `rows` such rows, `stride` bytes each with the number of the filter first, to pixels of four bytes at `out`: each row goes one
/// pixel behind the one above it, whose pixel is still in a register, so that the processor has the others to do while it waits for one.
/// `in` has a byte more than the rows. Of pixels of three bytes the fourth one is made 255.
template <std::size_t bpp, int type, std::size_t rows>
[[gnu::noinline]] void unfilterAlong(const std::uint8_t* in, std::size_t stride, const std::uint8_t* prev, std::uint8_t* out, std::size_t width)
{
    const uint8x8_t opaque = vreinterpret_u8_u32(vdup_n_u32(bpp == 3 ? 0xff000000 : 0));
    Along<type> row[rows];
    for (std::size_t r = 0; r < rows; ++r)
        row[r] = {vdup_n_u8(0), vdup_n_u8(0), vdup_n_u8(in[r * stride] == 4 ? 255 : 0)};
    const auto one = [&](std::size_t r, std::size_t x) __attribute__((always_inline)) {
        row[r].pixel(loadPixel(in + r * stride + 1 + x * bpp), r == 0 ? loadPixel(prev + x * 4) : row[r - 1].left);
        const std::uint32_t whole = vget_lane_u32(vreinterpret_u32_u8(vorr_u8(row[r].left, opaque)), 0);
        std::memcpy(out + (r * width + x) * 4, &whole, 4);
    };
    std::size_t at = 0;
    const auto ends = [&](std::size_t to) {
        for (; at < to; ++at)
            for (std::size_t r = rows; r-- > 0;)
                if (at >= r && at - r < width)
                    one(r, at - r);
    };
    ends(std::min(rows - 1, width));
    for (; at < width; ++at) {
        if constexpr (rows == 4)
            one(3, at - 3), one(2, at - 2), one(1, at - 1);
        one(0, at);
    }
    ends(width + rows - 1);
}

/// The filtered rows of a picture of 8-bit RGBA (`bpp` 4) or RGB at `in`, as RGBA at `out`: the same memory, when no row there ends
/// after the next one of `in` begins.
template <std::size_t bpp>
void unfilterPicture(const std::uint8_t* in, std::uint8_t* out, std::size_t width, std::size_t height)
{
    const std::size_t stride = width * bpp + 1;
    const std::vector<std::uint8_t> zero(width * 4, 0);
    std::vector<std::uint8_t> aside(4 * stride + 1);  // (the rows made can overwrite those that are read)
    const std::uint8_t* prev = zero.data();
    const auto isAlong = [](int type) { return type == 3 || type == 4; };
    for (std::size_t y = 0; y < height;) {
        const std::uint8_t* const p = in + y * stride;
        std::uint8_t* const to = out + y * width * 4;
        const int type = p[0];
        std::size_t rows = 1;
        if (isAlong(type)) {
            if (height - y >= 4 && isAlong(p[stride]) && isAlong(p[2 * stride]) && isAlong(p[3 * stride]))
                rows = 4;
            std::memcpy(aside.data(), p, rows * stride);
            const int sum = rows == 4 ? type + p[stride] + p[2 * stride] + p[3 * stride] : type;
            (rows == 1 ? type == 3 ? unfilterAlong<bpp, 3, 1> : unfilterAlong<bpp, 4, 1>
             : sum == 12 ? unfilterAlong<bpp, 3, 4> : sum == 16 ? unfilterAlong<bpp, 4, 4> : unfilterAlong<bpp, 0, 4>)(aside.data(), stride, prev, to, width);
        } else if (type <= 2) {
            // None, the pixel before, or the one above.
            std::memcpy(aside.data(), p, stride);
            const std::uint8_t* const from = aside.data() + 1;
            const uint8x8_t opaque = vreinterpret_u8_u32(vdup_n_u32(bpp == 3 ? 0xff000000 : 0));
            uint8x8_t left = vdup_n_u8(0);
            for (std::size_t x = 0; x < width; ++x) {
                const uint8x8_t v = loadPixel(from + x * bpp);
                left = type == 0 ? v : vadd_u8(v, type == 1 ? left : loadPixel(prev + x * 4));
                const std::uint32_t whole = vget_lane_u32(vreinterpret_u32_u8(vorr_u8(left, opaque)), 0);
                std::memcpy(to + x * 4, &whole, 4);
            }
        } else {
            decodeFailed();
        }
        y += rows;
        prev = out + (y - 1) * width * 4;
    }
}
#endif

/// One row of the file's samples as RGBA: `count` pixels to `dst`, `step` pixels apart (the interlace).
void expand(const Header& h, const std::uint8_t* row, std::uint32_t count, std::uint8_t* dst, std::uint32_t step)
{
    const std::size_t stride = std::size_t(step) * 4;
    if (h.colorType == 6 && h.depth == 8 && step == 1) {
        std::memcpy(dst, row, std::size_t(count) * 4);
        return;
    }
    const int wide = h.depth == 16 ? 2 : 1;  // bytes of a sample; a 16-bit sample gives its high byte
    switch (h.colorType) {
    case 0:
    case 3:
        if (h.colorType == 3 && h.depth == 8 && step == 1) {
            for (std::uint32_t x = 0; x < count; ++x)
                std::memcpy(dst + std::size_t(x) * 4, h.palette[row[x]], 4);
            break;
        }
        for (std::uint32_t x = 0; x < count; ++x, dst += stride) {
            unsigned v, raw;
            if (h.depth >= 8) {
                v = row[x * wide];
                raw = h.depth == 16 ? unsigned(v << 8 | row[x * 2 + 1]) : v;
            } else {
                const unsigned bit = x * h.depth;
                raw = (row[bit >> 3] >> (8 - h.depth - (bit & 7))) & ((1u << h.depth) - 1);
                v = raw * 255 / ((1u << h.depth) - 1);
            }
            if (h.colorType == 3) {
                std::memcpy(dst, h.palette[raw], 4);
            } else {
                dst[0] = dst[1] = dst[2] = std::uint8_t(v);
                dst[3] = h.hasKey && raw == h.key[0] ? 0 : 255;
            }
        }
        break;
    case 2:
        for (std::uint32_t x = 0; x < count; ++x, dst += stride, row += 3 * wide) {
            dst[0] = row[0];
            dst[1] = row[wide];
            dst[2] = row[2 * wide];
            dst[3] = 255;
            if (h.hasKey) {
                bool same = true;
                for (int c = 0; c < 3; ++c) {
                    const unsigned raw = wide == 2 ? unsigned(row[c * 2] << 8 | row[c * 2 + 1]) : row[c];
                    same = same && raw == h.key[c];
                }
                if (same)
                    dst[3] = 0;
            }
        }
        break;
    case 4:
        for (std::uint32_t x = 0; x < count; ++x, dst += stride, row += 2 * wide) {
            dst[0] = dst[1] = dst[2] = row[0];
            dst[3] = row[wide];
        }
        break;
    default:
        for (std::uint32_t x = 0; x < count; ++x, dst += stride, row += 4 * wide) {
            dst[0] = row[0];
            dst[1] = row[wide];
            dst[2] = row[2 * wide];
            dst[3] = row[3 * wide];
        }
    }
}

/// The header chunk; false when the bytes are no PNG header.
bool readHeader(const std::uint8_t* d, std::size_t n, Header& h)
{
    if (n < 33 || std::memcmp(d + 12, "IHDR", 4) != 0)
        return false;
    h.width = be32(d + 16);
    h.height = be32(d + 20);
    h.depth = d[24];
    h.colorType = d[25];
    h.interlace = d[28];
    static const int channels[7] = {1, 0, 3, 1, 2, 0, 4};
    h.channels = h.colorType <= 6 ? channels[h.colorType] : 0;
    const bool depthOk = h.colorType == 0 ? (h.depth == 1 || h.depth == 2 || h.depth == 4 || h.depth == 8 || h.depth == 16)
                         : h.colorType == 3 ? (h.depth == 1 || h.depth == 2 || h.depth == 4 || h.depth == 8)
                                            : (h.depth == 8 || h.depth == 16);
    return h.channels != 0 && depthOk && h.width != 0 && h.height != 0 && h.width <= 0x7fffffff && h.height <= 0x7fffffff
           && h.interlace <= 1;
}

/// The chunks with colors: the palette, and what is transparent.
void readColors(const std::uint8_t* type, const std::uint8_t* body, std::uint32_t len, Header& h)
{
    if (std::memcmp(type, "PLTE", 4) == 0) {
        for (std::uint32_t i = 0; i < len / 3 && i < 256; ++i)
            std::memcpy(h.palette[i], body + i * 3, 3);
    } else if (std::memcmp(type, "tRNS", 4) == 0) {
        if (h.colorType == 3) {
            for (std::uint32_t i = 0; i < len && i < 256; ++i)
                h.palette[i][3] = body[i];
        } else if (h.colorType == 0 && len >= 2) {
            h.hasKey = true;
            h.key[0] = std::uint16_t(body[0] << 8 | body[1]);
        } else if (h.colorType == 2 && len >= 6) {
            h.hasKey = true;
            for (int c = 0; c < 3; ++c)
                h.key[c] = std::uint16_t(body[c * 2] << 8 | body[c * 2 + 1]);
        }
        if (h.hasKey && h.depth < 16)
            for (std::uint16_t& k : h.key)
                k &= std::uint16_t((1u << h.depth) - 1);
    }
}

/// The usual kind of file, of whole bytes and no interlace: inflated at once into the memory of the picture, at its end, and the
/// rows made from the first on. False: another kind, or a damaged one, of which nothing is known yet.
bool decodeAtOnce(const std::uint8_t* d, std::size_t n, Header& h, Pixels& out)
{
#if defined(PECHKA_IMAGE_NEON)
    if (h.depth != 8 || h.interlace != 0)
        return false;
    const std::size_t rowBytes = std::size_t(h.width) * std::size_t(h.channels), size = (rowBytes + 1) * h.height, room = std::size_t(h.width) * h.height * 4 + h.height;
    std::vector<std::string_view> pieces;
    std::size_t packed = 0;
    for (std::size_t at = 8; at + 8 <= n;) {
        const std::uint32_t len = be32(d + at);
        if (len > n - at - 8)
            return false;
        const std::uint8_t *type = d + at + 4, *body = d + at + 8;
        if (std::memcmp(type, "IDAT", 4) == 0) {
            pieces.emplace_back(reinterpret_cast<const char*>(body), len);
            packed += len;
        } else if (std::memcmp(type, "IEND", 4) == 0) {
            break;
        } else if (pieces.empty()) {
            readColors(type, body, len, h);
        }
        at += std::size_t(len) + 12;
    }
    if (packed < 3)
        return false;
    std::unique_ptr<std::uint8_t[]> joined;
    const std::uint8_t* data = reinterpret_cast<const std::uint8_t*>(pieces[0].data());
    if (pieces.size() > 1) {
        joined.reset(new std::uint8_t[packed]);
        std::size_t at = 0;
        for (const std::string_view piece : pieces) {
            std::memcpy(&joined[at], piece.data(), piece.size());
            at += piece.size();
        }
        data = joined.get();
    }
    // (No Adler-32 is looked at: the two bytes of the head are passed over.)
    std::uint8_t* const pixels = out.rgba.get();
    const std::uint8_t* const raw = pixels + (room - size);
    if (const Inflated r = inflateWhole(data + 2, packed - 2, pixels + (room - size), size); !r.good || r.made != size)
        return false;
    if (h.colorType == 6 || (h.colorType == 2 && !h.hasKey)) {
        (h.colorType == 6 ? unfilterPicture<4> : unfilterPicture<3>)(raw, pixels, h.width, h.height);
        return true;
    }
    std::vector<std::uint8_t> prev(rowBytes, 0), row(rowBytes);
    for (std::uint32_t y = 0; y < h.height; ++y) {
        const std::uint8_t* const from = raw + y * (rowBytes + 1);
        std::memcpy(row.data(), from + 1, rowBytes);
        unfilter(from[0], row.data(), prev.data(), rowBytes, std::size_t(h.channels));
        expand(h, row.data(), h.width, pixels + std::size_t(y) * h.width * 4, 1);
        prev.swap(row);
    }
    return true;
#else
    (void)d, (void)n, (void)h, (void)out;
    return false;
#endif
}

}  // namespace

bool pngSize(const std::uint8_t* d, std::size_t n, std::uint32_t& w, std::uint32_t& h)
{
    Header header;
    if (!readHeader(d, n, header))
        return false;
    w = header.width;
    h = header.height;
    return true;
}

/// What the chunk iCCP holds: a name of at most 79 bytes, a zero, the method (0), and the profile as zlib packs it.
std::string pngProfile(const std::uint8_t* d, std::size_t n)
{
    for (std::size_t at = 8; at + 8 <= n;) {
        const std::uint32_t len = be32(d + at);
        const std::string_view type(reinterpret_cast<const char*>(d) + at + 4, 4), body(reinterpret_cast<const char*>(d) + at + 8, std::min<std::size_t>(len, n - at - 8));
        if (body.size() < len || type == "IDAT" || type == "IEND")
            break;
        if (type == "iCCP") {
            const std::size_t name = body.find('\0');
            std::string profile;
            zip::Options options;
            options.maxOutput = 255 * (65533 - 14);  // (as much as a JPEG can hold)
            if (name == 0 || name > 79 || name + 2 > len || body[name + 1] != 0
                || zip::inflate(zip::Format::Zlib, body.substr(name + 2), profile, options) != zip::Status::Ok)
                profile.clear();
            return profile;
        }
        at += std::size_t(len) + 12;
    }
    return std::string();
}

void decodePng(const std::uint8_t* d, std::size_t n, Pixels& out)
{
    Header h;
    if (!readHeader(d, n, h))
        decodeFailed();
    for (int i = 0; i < 256; ++i) {
        h.palette[i][0] = h.palette[i][1] = h.palette[i][2] = 0;
        h.palette[i][3] = 255;
    }
    out.allocate(h.width, h.height);
    if (decodeAtOnce(d, n, h, out))
        return;

    // The rows to come: of the picture, or of the seven passes of the interlace.
    static const std::uint8_t passes[7][4] = {{0, 0, 8, 8}, {4, 0, 8, 8}, {0, 4, 4, 8}, {2, 0, 4, 4}, {0, 2, 2, 4}, {1, 0, 2, 2}, {0, 1, 1, 2}};
    const int bits = h.channels * h.depth;
    const std::size_t bpp = std::size_t(std::max(1, bits / 8));
    int pass = -1;
    std::uint32_t x0 = 0, y0 = 0, dx = 1, dy = 1, passW = 0, passH = 0, y = 0;
    std::size_t rowBytes = 0;
    bool finished = false;
    std::vector<std::uint8_t> prev;
    const auto nextPass = [&] {
        for (;;) {
            ++pass;
            if (pass >= (h.interlace ? 7 : 1)) {
                finished = true;
                return;
            }
            if (h.interlace) {
                x0 = passes[pass][0], y0 = passes[pass][1], dx = passes[pass][2], dy = passes[pass][3];
            }
            passW = h.width > x0 ? (h.width - x0 + dx - 1) / dx : 0;
            passH = h.height > y0 ? (h.height - y0 + dy - 1) / dy : 0;
            if (passW != 0 && passH != 0)
                break;
        }
        rowBytes = (std::size_t(passW) * bits + 7) / 8;
        prev.assign(rowBytes, 0);
        y = 0;
    };
    nextPass();

    auto inflater = zip::Stream::inflater(zip::Format::Raw);
    std::string buf;
    int headerLeft = 2;  // the zlib header, skipped: a raw stream has no Adler-32 to fail on
    bool ended = false;
    const auto drain = [&] {
        std::size_t pos = 0;
        while (!finished && buf.size() - pos >= rowBytes + 1) {
            std::uint8_t* row = reinterpret_cast<std::uint8_t*>(&buf[pos]);
            unfilter(row[0], row + 1, prev.data(), rowBytes, bpp);
            expand(h, row + 1, passW, out.rgba.get() + (std::size_t(y0 + y * dy) * h.width + x0) * 4, dx);
            std::memcpy(prev.data(), row + 1, rowBytes);
            pos += rowBytes + 1;
            if (++y == passH)
                nextPass();
        }
        buf.erase(0, pos);
    };

    std::size_t at = 8;
    while (!finished && at + 8 <= n) {
        const std::uint32_t len = be32(d + at);
        const std::uint8_t* type = d + at + 4;
        const std::uint8_t* body = d + at + 8;
        if (len > n - at - 8)
            decodeFailed();
        readColors(type, body, len, h);
        if (std::memcmp(type, "IDAT", 4) == 0) {
            std::size_t off = 0;
            for (; headerLeft > 0 && off < len; --headerLeft)
                ++off;
            // In pieces: what one piece inflates to stays small beside the picture.
            while (off < len && !finished && !ended) {
                const std::size_t piece = std::min<std::size_t>(len - off, 32768);
                const zip::Status st = inflater->write(body + off, piece, zip::Flush::None, buf);
                off += piece;
                if (st == zip::Status::Error || st == zip::Status::TooLarge)
                    decodeFailed();
                ended = st == zip::Status::End;
                drain();
            }
        } else if (std::memcmp(type, "IEND", 4) == 0) {
            break;
        }
        at += std::size_t(len) + 12;
    }
    if (!finished)
        decodeFailed();
}

// ---- the encoder ----

namespace {

/// A chunk's length and type; the data follows, and `endChunk` sets the length and adds the CRC.
std::size_t beginChunk(std::string& out, const char* type)
{
    put32(out, 0);
    out.append(type, 4);
    return out.size();
}

void endChunk(std::string& out, std::size_t dataAt)
{
    const std::uint32_t len = std::uint32_t(out.size() - dataAt);
    out[dataAt - 8] = char(len >> 24), out[dataAt - 7] = char(len >> 16), out[dataAt - 6] = char(len >> 8), out[dataAt - 5] = char(len);
    put32(out, zip::crc32(std::string_view(out.data() + dataAt - 4, len + 4)));
}

/// A row with a filter: its number, and the `n` bytes of `row` less what the filter makes of the row above it, `prev`, and
/// of the pixel before (`bpp` bytes). The filter is the one whose output has the least sum of absolute values, the usual
/// choice. `lines` has room for five rows and 16 bytes each.
void filterRow(const std::uint8_t* row, const std::uint8_t* prev, std::size_t n, std::size_t bpp, std::uint8_t* lines, std::uint8_t* to)
{
    const std::size_t room = n + 16;
    std::uint8_t *f0 = lines, *f1 = f0 + room, *f2 = f1 + room, *f3 = f2 + room, *f4 = f3 + room;
    std::uint32_t sum[5] = {};
    const auto add = [&](std::size_t i) {
        for (int f = 0; f < 5; ++f)
            sum[f] += std::uint32_t(std::abs(std::int8_t(lines[std::size_t(f) * room + i])));
    };
    std::size_t i = 0;
    for (; i < bpp; ++i) {
        const int b = prev[i], v = row[i];
        f0[i] = f1[i] = std::uint8_t(v);
        f2[i] = f4[i] = std::uint8_t(v - b);
        f3[i] = std::uint8_t(v - (b >> 1));
        add(i);
    }
#if defined(PECHKA_IMAGE_NEON)
    while (i + 16 <= n) {
        uint16x8_t sums[5] = {vdupq_n_u16(0), vdupq_n_u16(0), vdupq_n_u16(0), vdupq_n_u16(0), vdupq_n_u16(0)};
        // (No sum of 16 bits overflows in 255 steps.)
        for (const std::size_t end = std::min(n, i + 16 * 255); i + 16 <= end; i += 16) {
            const uint8x16_t v = vld1q_u8(row + i), a = vld1q_u8(row + i - bpp), b = vld1q_u8(prev + i), c = vld1q_u8(prev + i - bpp);
            // The distances of Paeth's a + b - c to each of them. That to c is their sum, which is no less than any, when c is not between
            // them, and else their difference.
            const uint8x16_t pa = vabdq_u8(b, c), pb = vabdq_u8(a, c), beside = vceqq_u8(vcgeq_u8(a, c), vcgeq_u8(b, c));
            const uint8x16_t pc = vorrq_u8(vabdq_u8(pa, pb), beside);
            const uint8x16_t takesA = vandq_u8(vcleq_u8(pa, pb), vcleq_u8(pa, pc)), takesB = vcleq_u8(pb, pc);
            const uint8x16_t line[5] = {v, vsubq_u8(v, a), vsubq_u8(v, b), vsubq_u8(v, vhaddq_u8(a, b)), vsubq_u8(v, vbslq_u8(takesA, a, vbslq_u8(takesB, b, c)))};
            for (int f = 0; f < 5; ++f) {
                vst1q_u8(lines + std::size_t(f) * room + i, line[f]);
                sums[f] = vpadalq_u8(sums[f], vreinterpretq_u8_s8(vabsq_s8(vreinterpretq_s8_u8(line[f]))));
            }
        }
        for (int f = 0; f < 5; ++f)
            sum[f] += vaddlvq_u16(sums[f]);
    }
#endif
    for (; i < n; ++i) {
        const int a = row[i - bpp], b = prev[i], c = prev[i - bpp], v = row[i];
        f0[i] = std::uint8_t(v);
        f1[i] = std::uint8_t(v - a);
        f2[i] = std::uint8_t(v - b);
        f3[i] = std::uint8_t(v - ((a + b) >> 1));
        f4[i] = std::uint8_t(v - paeth(a, b, c));
        add(i);
    }
    int best = 0;
    for (int f = 1; f < 5; ++f)
        if (sum[f] < sum[best])
            best = f;
    to[0] = std::uint8_t(best);
    std::memcpy(to + 1, lines + std::size_t(best) * room, n);
}

/// The checksum of two pieces of data after each other, of those of each and the size of the second.
std::uint32_t joinAdler(std::uint32_t first, std::uint32_t second, std::size_t size)
{
    constexpr std::uint32_t kPrime = 65521;
    const std::uint32_t a = (first & 0xffff) + (second & 0xffff) + kPrime - 1;
    const std::uint32_t b = (first >> 16) + (second >> 16) + std::uint32_t(std::uint64_t(size % kPrime) * ((first & 0xffff) + kPrime - 1) % kPrime);
    return b % kPrime << 16 | a % kPrime;
}

/// The rows at `pixels` (`bpp` bytes a pixel) as a zlib stream, by the encoder of our own: in parts, each made and packed on a
/// thread, with the rows before it that a match can reach.
void packRows(std::string& out, const std::uint8_t* pixels, std::uint32_t width, std::uint32_t height, std::size_t bpp, int level, unsigned threads)
{
    constexpr std::size_t kPart = 256 * 1024, kReach = 32768;
    const std::size_t n = std::size_t(width) * bpp, rows = std::max<std::size_t>(1, kPart / (n + 1)), count = (height + rows - 1) / rows;
    const std::vector<std::uint8_t> zero(n, 0);
    struct Piece
    {
        std::string bytes;
        std::uint32_t check;
        std::size_t size;
    };
    std::vector<Piece> pieces(count);
    inParallel(threads, count, [&](std::size_t i) {
        const std::size_t from = i * rows, to = std::min<std::size_t>(height, from + rows), before = std::min(from, kReach / (n + 1) + 1);
        std::unique_ptr<std::uint8_t[]> filtered(new std::uint8_t[(to - from + before) * (n + 1)]), lines(new std::uint8_t[(n + 16) * 5]);
        for (std::size_t y = from - before; y < to; ++y) {
            const std::uint8_t* row = pixels + y * n;
            filterRow(row, y == 0 ? zero.data() : row - n, n, bpp, lines.get(), &filtered[(y - from + before) * (n + 1)]);
        }
        const char* const data = reinterpret_cast<const char*>(filtered.get()) + before * (n + 1);
        Piece& piece = pieces[i];
        piece.size = (to - from) * (n + 1);
        piece.check = adler32(std::string_view(data, piece.size));
        // (Below level 7 pictures lose more than text does.)
        if (!deflate(std::string_view(data, piece.size), std::string_view(data - before * (n + 1), before * (n + 1)), i + 1 == count, piece.bytes, std::max(level, 7)))
            throw std::bad_alloc();
    });
    std::uint32_t check = 1;
    std::size_t total = 0;
    for (const Piece& piece : pieces)
        total += piece.bytes.size();
    out.reserve(out.size() + total + 64);
    out.append("\x78\x9c", 2);
    for (const Piece& piece : pieces) {
        out.append(piece.bytes);
        check = joinAdler(check, piece.check, piece.size);
    }
    put32(out, check);
}

/// Writes the rows at `pixels` (`bpp` bytes a pixel) as the IDAT chunk. At the levels that the encoder of our own is not for,
/// the filtered rows, each one byte longer, are made over the pixels themselves, from the last row up: a row's filtered form
/// lands on rows that are done, and the row above it, which its filter reads, is still whole. So `pixels` must have room for
/// `height` more bytes, and is not a picture afterwards. Then the whole goes to deflate at once. An indexed picture takes no
/// filter.
void writeRows(std::string& out, std::uint8_t* pixels, std::uint32_t width, std::uint32_t height, std::size_t bpp, int level, bool adaptive, unsigned threads)
{
    const std::size_t idat = beginChunk(out, "IDAT");
    const std::size_t n = std::size_t(width) * bpp;
    if (kHasDeflate && adaptive && level >= 1 && level <= 9 && (n + 1) * height >= kDeflateLeast) {
        packRows(out, pixels, width, height, bpp, level, threads);
        endChunk(out, idat);
        return;
    }
    const std::vector<std::uint8_t> zero(n, 0);
    std::vector<std::uint8_t> lines(adaptive ? (n + 16) * 5 : 0), filtered(n + 1);
    for (std::uint32_t y = height; y-- > 0;) {
        const std::uint8_t* row = pixels + std::size_t(y) * n;
        std::uint8_t* to = pixels + std::size_t(y) * (n + 1);
        if (!adaptive) {
            std::memmove(to + 1, row, n);
            to[0] = 0;
            continue;
        }
        filterRow(row, y == 0 ? zero.data() : row - n, n, bpp, lines.data(), filtered.data());
        std::memcpy(to, filtered.data(), n + 1);
    }
    zip::Options options;
    options.level = level;
    const std::string_view rows(reinterpret_cast<const char*>(pixels), (n + 1) * height);
    if (zip::deflate(zip::Format::Zlib, rows, out, options) != zip::Status::Ok)
        throw Failure{"ERR_IMAGE_ENCODE_FAILED", "Image: encode failed"};
    endChunk(out, idat);
}

void writeHeader(std::string& out, std::uint32_t width, std::uint32_t height, int colorType, const std::string& profile)
{
    out.append("\x89PNG\r\n\x1a\n", 8);
    const std::size_t at = beginChunk(out, "IHDR");
    put32(out, width);
    put32(out, height);
    const char rest[5] = {8, char(colorType), 0, 0, 0};
    out.append(rest, 5);
    endChunk(out, at);
    if (profile.empty())
        return;
    const std::size_t icc = beginChunk(out, "iCCP");
    out.append("ICC Profile\0\0", 13);
    if (zip::deflate(zip::Format::Zlib, profile, out, zip::Options()) != zip::Status::Ok)
        throw Failure{"ERR_IMAGE_ENCODE_FAILED", "Image: encode failed"};
    endChunk(out, icc);
}

// ---- an indexed picture: median cut over the colors the picture has ----

struct Color
{
    std::uint8_t c[4];
    std::uint32_t count;
};

/// The palette of at most `limit` colors for `colors`: the box with the most pixels is cut at the median of its
/// widest channel, until there are enough boxes; a box gives the mean of its pixels.
std::vector<std::array<std::uint8_t, 4>> medianCut(std::vector<Color>& colors, std::size_t limit)
{
    struct Box
    {
        std::size_t from, to;
        std::uint64_t pixels;
    };
    const auto pixelsOf = [&](std::size_t from, std::size_t to) {
        std::uint64_t sum = 0;
        for (std::size_t i = from; i < to; ++i)
            sum += colors[i].count;
        return sum;
    };
    std::vector<Box> boxes{{0, colors.size(), pixelsOf(0, colors.size())}};
    while (boxes.size() < limit) {
        std::size_t pick = boxes.size();
        for (std::size_t i = 0; i < boxes.size(); ++i)
            if (boxes[i].to - boxes[i].from > 1 && (pick == boxes.size() || boxes[i].pixels > boxes[pick].pixels))
                pick = i;
        if (pick == boxes.size())
            break;
        Box box = boxes[pick];
        int channel = 0, widest = -1;
        for (int c = 0; c < 4; ++c) {
            int lo = 255, hi = 0;
            for (std::size_t i = box.from; i < box.to; ++i) {
                lo = std::min<int>(lo, colors[i].c[c]);
                hi = std::max<int>(hi, colors[i].c[c]);
            }
            if (hi - lo > widest) {
                widest = hi - lo;
                channel = c;
            }
        }
        std::sort(colors.begin() + std::ptrdiff_t(box.from), colors.begin() + std::ptrdiff_t(box.to),
                  [channel](const Color& a, const Color& b) { return a.c[channel] < b.c[channel]; });
        std::size_t mid = box.from;
        std::uint64_t seen = 0;
        while (mid + 1 < box.to && (seen + colors[mid].count) * 2 <= box.pixels)
            seen += colors[mid++].count;
        if (mid == box.from) {
            seen = colors[mid].count;
            ++mid;
        }
        boxes[pick] = {box.from, mid, seen};
        boxes.push_back({mid, box.to, box.pixels - seen});
    }
    std::vector<std::array<std::uint8_t, 4>> palette;
    for (const Box& box : boxes) {
        std::uint64_t sum[4] = {};
        for (std::size_t i = box.from; i < box.to; ++i)
            for (int c = 0; c < 4; ++c)
                sum[c] += std::uint64_t(colors[i].c[c]) * colors[i].count;
        std::array<std::uint8_t, 4> mean;
        for (int c = 0; c < 4; ++c)
            mean[c] = std::uint8_t((sum[c] + box.pixels / 2) / std::max<std::uint64_t>(1, box.pixels));
        palette.push_back(mean);
    }
    return palette;
}

void encodeIndexed(Pixels& in, const PngOptions& options, const std::string& profile, std::string& out, unsigned threads)
{
    const std::size_t count = std::size_t(in.width) * in.height;
    const std::uint8_t* px = in.rgba.get();
    const std::size_t limit = std::size_t(std::clamp(options.colors, 2, 256));
    std::unordered_map<std::uint32_t, std::uint32_t> seen;  // a color -> its place in `colors`, then in the palette
    std::vector<Color> colors;
    for (std::size_t i = 0; i < count; ++i) {
        std::uint32_t key;
        std::memcpy(&key, px + i * 4, 4);
        const auto it = seen.emplace(key, std::uint32_t(colors.size()));
        if (it.second)
            colors.push_back({{px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]}, 1});
        else
            ++colors[it.first->second].count;
    }
    const bool exact = colors.size() <= limit;
    const std::vector<std::array<std::uint8_t, 4>> palette = medianCut(colors, limit);
    const auto nearest = [&](const int* c) {
        std::size_t best = 0;
        long bestDistance = -1;
        for (std::size_t p = 0; p < palette.size(); ++p) {
            long distance = 0;
            for (int k = 0; k < 4; ++k) {
                const long diff = c[k] - palette[p][k];
                distance += diff * diff;
            }
            if (bestDistance < 0 || distance < bestDistance) {
                bestDistance = distance;
                best = p;
            }
        }
        return std::uint8_t(best);
    };
    std::unique_ptr<std::uint8_t[]> indexes(new std::uint8_t[count + in.height]);  // (and room for the rows' filter bytes)
    if (options.dither && !exact) {
        // Floyd-Steinberg: the error of a pixel goes to the right and to the row below.
        const std::size_t w = in.width;
        std::vector<int> now((w + 2) * 4, 0), below((w + 2) * 4, 0);
        for (std::uint32_t y = 0; y < in.height; ++y) {
            std::fill(below.begin(), below.end(), 0);
            for (std::size_t x = 0; x < w; ++x) {
                int c[4];
                const std::uint8_t* p = px + (std::size_t(y) * w + x) * 4;
                for (int k = 0; k < 4; ++k)
                    c[k] = std::clamp(p[k] + (now[(x + 1) * 4 + std::size_t(k)] + 8) / 16, 0, 255);
                const std::uint8_t index = nearest(c);
                indexes[std::size_t(y) * w + x] = index;
                for (int k = 0; k < 4; ++k) {
                    const int e = c[k] - palette[index][std::size_t(k)];
                    now[(x + 2) * 4 + std::size_t(k)] += e * 7;
                    below[x * 4 + std::size_t(k)] += e * 3;
                    below[(x + 1) * 4 + std::size_t(k)] += e * 5;
                    below[(x + 2) * 4 + std::size_t(k)] += e;
                }
            }
            now.swap(below);
        }
    } else {
        // Each color of the picture is looked up once.
        seen.clear();
        for (std::size_t i = 0; i < count; ++i) {
            std::uint32_t key;
            std::memcpy(&key, px + i * 4, 4);
            auto it = seen.find(key);
            if (it == seen.end()) {
                const int c[4] = {px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]};
                it = seen.emplace(key, nearest(c)).first;
            }
            indexes[i] = std::uint8_t(it->second);
        }
    }
    writeHeader(out, in.width, in.height, 3, profile);
    std::size_t at = beginChunk(out, "PLTE");
    bool alpha = false;
    for (const auto& p : palette) {
        out.append(reinterpret_cast<const char*>(p.data()), 3);
        alpha = alpha || p[3] != 255;
    }
    endChunk(out, at);
    if (alpha) {
        at = beginChunk(out, "tRNS");
        for (const auto& p : palette)
            out.push_back(char(p[3]));
        endChunk(out, at);
    }
    writeRows(out, indexes.get(), in.width, in.height, 1, options.level, false, threads);
}

}  // namespace

void encodePng(Pixels& in, const PngOptions& options, const std::string& profile, std::string& out, unsigned threads)
{
    threads = threadsFor(in.width, in.height, threads);
    if (options.palette) {
        encodeIndexed(in, options, profile, out, threads);
    } else {
        writeHeader(out, in.width, in.height, 6, profile);
        writeRows(out, in.rgba.get(), in.width, in.height, 4, options.level, true, threads);
    }
    const std::size_t at = beginChunk(out, "IEND");
    endChunk(out, at);
}

}  // namespace pechka::image
