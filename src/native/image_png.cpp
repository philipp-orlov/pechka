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

#include "image_codec.hpp"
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
        } else if (std::memcmp(type, "IDAT", 4) == 0) {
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

/// Writes the rows at `pixels` (`bpp` bytes a pixel) as the IDAT chunk. The filtered rows, each one byte longer, are
/// made over the pixels themselves, from the last row up: a row's filtered form lands on rows that are done, and the
/// row above it, which its filter reads, is still whole. So `pixels` must have room for `height` more bytes, and
/// is not a picture afterwards. Then the whole goes to deflate at once (libdeflate when libzip has it: two to three
/// times zlib's speed). For each row the filter whose output has the least sum of absolute values is taken, the usual
/// choice; an indexed picture takes no filter.
void writeRows(std::string& out, std::uint8_t* pixels, std::uint32_t width, std::uint32_t height, std::size_t bpp, int level, bool adaptive)
{
    const std::size_t n = std::size_t(width) * bpp;
    std::vector<std::uint8_t> zero(n, 0), lines[5];
    for (auto& l : lines)
        l.resize(adaptive ? n : 0);
    for (std::uint32_t y = height; y-- > 0;) {
        const std::uint8_t* row = pixels + std::size_t(y) * n;
        const std::uint8_t* prev = y == 0 ? zero.data() : row - n;
        std::uint8_t* to = pixels + std::size_t(y) * (n + 1);
        if (!adaptive) {
            std::memmove(to + 1, row, n);
            to[0] = 0;
            continue;
        }
        std::uint8_t *f0 = lines[0].data(), *f1 = lines[1].data(), *f2 = lines[2].data(), *f3 = lines[3].data(), *f4 = lines[4].data();
        std::uint32_t sum[5] = {};
        for (std::size_t i = 0; i < bpp; ++i) {
            const int b = prev[i], v = row[i];
            f0[i] = f1[i] = std::uint8_t(v);
            f2[i] = f4[i] = std::uint8_t(v - b);
            f3[i] = std::uint8_t(v - (b >> 1));
        }
        for (std::size_t i = bpp; i < n; ++i) {
            const int a = row[i - bpp], b = prev[i], c = prev[i - bpp], v = row[i];
            f0[i] = std::uint8_t(v);
            f1[i] = std::uint8_t(v - a);
            f2[i] = std::uint8_t(v - b);
            f3[i] = std::uint8_t(v - ((a + b) >> 1));
            f4[i] = std::uint8_t(v - paeth(a, b, c));
        }
        for (int f = 0; f < 5; ++f) {
            const std::uint8_t* line = lines[f].data();
            std::uint32_t total = 0;
            for (std::size_t i = 0; i < n; ++i)
                total += std::uint32_t(std::abs(std::int8_t(line[i])));
            sum[f] = total;
        }
        int best = 0;
        for (int f = 1; f < 5; ++f)
            if (sum[f] < sum[best])
                best = f;
        std::memcpy(to + 1, lines[best].data(), n);
        to[0] = std::uint8_t(best);
    }
    const std::size_t idat = beginChunk(out, "IDAT");
    zip::Options options;
    options.level = level;
    const std::string_view rows(reinterpret_cast<const char*>(pixels), (n + 1) * height);
    if (zip::deflate(zip::Format::Zlib, rows, out, options) != zip::Status::Ok)
        throw Failure{"ERR_IMAGE_ENCODE_FAILED", "Image: encode failed"};
    endChunk(out, idat);
}

void writeHeader(std::string& out, std::uint32_t width, std::uint32_t height, int colorType)
{
    out.append("\x89PNG\r\n\x1a\n", 8);
    const std::size_t at = beginChunk(out, "IHDR");
    put32(out, width);
    put32(out, height);
    const char rest[5] = {8, char(colorType), 0, 0, 0};
    out.append(rest, 5);
    endChunk(out, at);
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

void encodeIndexed(Pixels& in, const PngOptions& options, std::string& out)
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
    writeHeader(out, in.width, in.height, 3);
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
    writeRows(out, indexes.get(), in.width, in.height, 1, options.level, false);
}

}  // namespace

void encodePng(Pixels& in, const PngOptions& options, std::string& out)
{
    if (options.palette) {
        encodeIndexed(in, options, out);
    } else {
        writeHeader(out, in.width, in.height, 6);
        writeRows(out, in.rgba.get(), in.width, in.height, 4, options.level, true);
    }
    const std::size_t at = beginChunk(out, "IEND");
    endChunk(out, at);
}

}  // namespace pechka::image
