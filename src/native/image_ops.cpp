// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The rest of Bun.Image's pixel work: naming a file's format, the GIF and BMP decoders, turns and mirrors, the
// resampling kernels, modulate, and the ThumbHash placeholder.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <new>
#include <utility>
#include <vector>

#if defined(__linux__)
#include <sys/mman.h>
#endif
#if defined(__ARM_NEON) && defined(__aarch64__)
#include <arm_neon.h>
#define PECHKA_IMAGE_NEON
#endif

#include "image_codec.hpp"
#include "on_threads.hpp"

namespace pechka::image {

bool pngSize(const std::uint8_t* d, std::size_t n, std::uint32_t& w, std::uint32_t& h);
bool jpegSize(const std::uint8_t* d, std::size_t size, std::uint32_t& w, std::uint32_t& h, int& orientation);

std::string jpegProfile(const std::uint8_t* d, std::size_t size);
std::string pngProfile(const std::uint8_t* d, std::size_t size);

void decodeFailed() { throw Failure{"ERR_IMAGE_DECODE_FAILED", "Image: decode failed"}; }

void inParallel(unsigned threads, std::size_t count, const std::function<void(std::size_t)>& work)
{
    if (threads < 2 || count < 2) {
        for (std::size_t i = 0; i < count; ++i)
            work(i);
        return;
    }
    std::atomic<std::size_t> next{0};
    std::atomic<bool> good{true};
    onThreads(std::min<std::size_t>(threads, count), [&]() noexcept {
        for (std::size_t i; (i = next.fetch_add(1, std::memory_order_relaxed)) < count;) {
            try {
                work(i);
            } catch (const std::bad_alloc&) {
                good = false;
            }
        }
    });
    if (!good)
        throw std::bad_alloc();
}

namespace {

constexpr std::size_t kHugePage = std::size_t(2) << 20, kLeastKept = std::size_t(1) << 20;
#if defined(__SANITIZE_ADDRESS__)
constexpr std::size_t kMostKept = 0;  // so that each access past the end of a part, or after its end, is seen
#else
constexpr std::size_t kMostKept = std::size_t(64) << 20;
#endif

struct KeptMemory
{
    std::mutex mutex;
    std::vector<std::pair<void*, std::size_t>> parts;  // the one given back last is the last one
    std::size_t size = 0;                              // of all of them
    std::size_t uses = 0;                              // how many were given back so far
};
KeptMemory& keptMemory()
{
    static KeptMemory* const kept = new KeptMemory;  // (never destroyed: a job can still run when the process ends)
    return *kept;
}

}  // namespace

void* largeMemory(std::size_t& size, bool zeros)
{
    const std::size_t wanted = size;
    if (kMostKept != 0 && size >= kLeastKept) {
        const std::size_t unit = size >= 2 * kHugePage ? kHugePage : 4096;
        size = (size + unit - 1) / unit * unit;
    }
    if (size >= kLeastKept && size <= kMostKept) {
        KeptMemory& kept = keptMemory();
        std::unique_lock<std::mutex> lock(kept.mutex);
        for (auto part = kept.parts.end(); part != kept.parts.begin();)
            if ((--part)->second >= size && part->second <= size + size / 4) {
                void* const p = part->first;
                size = part->second;
                kept.size -= size;
                kept.parts.erase(part);
                lock.unlock();
                return zeros ? std::memset(p, 0, wanted) : p;
            }
    }
#if defined(_WIN32)
    void* const p = zeros ? std::calloc(size, 1) : std::malloc(size);  // (no aligned_alloc there, and no huge pages)
#else
    void* const p = zeros ? std::calloc(size, 1) : size % kHugePage == 0 ? std::aligned_alloc(kHugePage, size) : std::malloc(size);
#endif
    if (p == nullptr)
        throw std::bad_alloc();
#if defined(__linux__)
    // Of a large part whole huge pages: each of its pages is touched, and there are 500 times fewer to ask for.
    const std::uintptr_t from = (std::uintptr_t(p) + kHugePage - 1) / kHugePage * kHugePage, to = (std::uintptr_t(p) + wanted) / kHugePage * kHugePage;
    if (from < to)
        ::madvise(reinterpret_cast<void*>(from), to - from, MADV_HUGEPAGE);
#endif
    return p;
}

void GiveBack::operator()(void* p) const noexcept
{
    if (size < kLeastKept || size > kMostKept) {
        std::free(p);
        return;
    }
#if defined(MADV_FREE)
    // The system can have the whole pages when it runs out of memory. (Their values are lost then: nobody needs them.)
    const std::uintptr_t from = (std::uintptr_t(p) + 4095) / 4096 * 4096, to = (std::uintptr_t(p) + size) / 4096 * 4096;
    ::madvise(reinterpret_cast<void*>(from), to - from, MADV_FREE);
#endif
    KeptMemory& kept = keptMemory();
    const std::lock_guard<std::mutex> lock(kept.mutex);
    while (kept.size + size > kMostKept) {
        std::free(kept.parts.front().first);
        kept.size -= kept.parts.front().second;
        kept.parts.erase(kept.parts.begin());
    }
    kept.parts.emplace_back(p, size);
    kept.size += size;
    ++kept.uses;
}

std::size_t keptMemoryUses() noexcept
{
    KeptMemory& kept = keptMemory();
    const std::lock_guard<std::mutex> lock(kept.mutex);
    return kept.size != 0 ? kept.uses : 0;
}

void forgetKeptMemory() noexcept
{
    KeptMemory& kept = keptMemory();
    const std::lock_guard<std::mutex> lock(kept.mutex);
    for (const auto& [p, size] : kept.parts) {
#if defined(__linux__)
        // (The allocator can keep a part for itself: its pages are gone all the same.)
        const std::uintptr_t from = (std::uintptr_t(p) + 4095) / 4096 * 4096, to = (std::uintptr_t(p) + size) / 4096 * 4096;
        ::madvise(reinterpret_cast<void*>(from), to - from, MADV_DONTNEED);
#endif
        std::free(p);
    }
    kept.parts.clear();
    kept.size = 0;
}

void Pixels::allocate(std::uint32_t w, std::uint32_t h, std::uint32_t kept)
{
    width = w;
    height = h;
    rows = kept;
    rgba.reset();
    rgba = large<std::uint8_t>(std::size_t(w) * kept * 4 + kept);
}

namespace {

unsigned le16(const std::uint8_t* p) { return unsigned(p[0] | p[1] << 8); }
std::uint32_t le32(const std::uint8_t* p) { return std::uint32_t(p[0]) | std::uint32_t(p[1]) << 8 | std::uint32_t(p[2]) << 16 | std::uint32_t(p[3]) << 24; }

struct GifFrame
{
    const std::uint8_t* descriptor = nullptr;  // after the 0x2c
    const std::uint8_t* palette = nullptr;
    std::size_t paletteSize = 0;
    int transparent = -1;
};

/// The first picture of a GIF: where its descriptor is, its palette and its transparent color.
GifFrame gifFirstFrame(const std::uint8_t* d, std::size_t n)
{
    GifFrame f;
    if (n < 13)
        decodeFailed();
    std::size_t at = 13;
    if (d[10] & 0x80) {
        f.paletteSize = std::size_t(2) << (d[10] & 7);
        f.palette = d + at;
        at += f.paletteSize * 3;
    }
    while (at < n) {
        const int block = d[at++];
        if (block == 0x21) {
            if (at + 1 >= n)
                break;
            const int label = d[at++];
            if (label == 0xf9 && at + 5 <= n && d[at] == 4 && (d[at + 1] & 1))
                f.transparent = d[at + 4];
            while (at < n && d[at] != 0)
                at += std::size_t(d[at]) + 1;
            ++at;
        } else if (block == 0x2c) {
            if (at + 9 > n)
                break;
            f.descriptor = d + at;
            if (d[at + 8] & 0x80) {
                f.paletteSize = std::size_t(2) << (d[at + 8] & 7);
                f.palette = d + at + 9;
            }
            if (f.palette != nullptr && f.palette + f.paletteSize * 3 > d + n)
                break;
            return f;
        } else {
            break;
        }
    }
    decodeFailed();
}

}  // namespace

Info probe(const std::uint8_t* d, std::size_t n)
{
    Info info;
    if (n >= 8 && std::memcmp(d, "\x89PNG\r\n\x1a\n", 8) == 0) {
        info.format = Format::Png;
        if (!pngSize(d, n, info.width, info.height))
            decodeFailed();
    } else if (n >= 3 && d[0] == 0xff && d[1] == 0xd8 && d[2] == 0xff) {
        info.format = Format::Jpeg;
        if (!jpegSize(d, n, info.width, info.height, info.orientation))
            decodeFailed();
    } else if (n >= 6 && (std::memcmp(d, "GIF87a", 6) == 0 || std::memcmp(d, "GIF89a", 6) == 0)) {
        info.format = Format::Gif;
        const GifFrame f = gifFirstFrame(d, n);
        info.width = le16(f.descriptor + 4);
        info.height = le16(f.descriptor + 6);
        if (info.width == 0 || info.height == 0)
            decodeFailed();
    } else if (n >= 2 && d[0] == 'B' && d[1] == 'M') {
        info.format = Format::Bmp;
        if (n < 30)
            decodeFailed();
        const std::int32_t w = std::int32_t(le32(d + 18)), h = std::int32_t(le32(d + 22));
        if (w <= 0 || h == 0 || h == INT32_MIN)
            decodeFailed();
        info.width = std::uint32_t(w);
        info.height = std::uint32_t(h < 0 ? -h : h);
    } else if (n >= 12 && std::memcmp(d, "RIFF", 4) == 0 && std::memcmp(d + 8, "WEBP", 4) == 0) {
        info.format = Format::Webp;
        if (n >= 30 && std::memcmp(d + 12, "VP8 ", 4) == 0) {
            info.width = le16(d + 26) & 0x3fff;
            info.height = le16(d + 28) & 0x3fff;
        } else if (n >= 25 && std::memcmp(d + 12, "VP8L", 4) == 0) {
            const std::uint32_t bits = le32(d + 21);
            info.width = (bits & 0x3fff) + 1;
            info.height = (bits >> 14 & 0x3fff) + 1;
        } else if (n >= 30 && std::memcmp(d + 12, "VP8X", 4) == 0) {
            info.width = (le32(d + 24) & 0xffffff) + 1;
            info.height = (le32(d + 27) & 0xffffff) + 1;
        } else {
            decodeFailed();
        }
    } else if (n >= 4 && (std::memcmp(d, "II*\0", 4) == 0 || std::memcmp(d, "MM\0*", 4) == 0)) {
        info.format = Format::Tiff;
    } else if (n >= 12 && std::memcmp(d + 4, "ftyp", 4) == 0) {
        static const char* const heic[] = {"heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"};
        if (std::memcmp(d + 8, "avif", 4) == 0 || std::memcmp(d + 8, "avis", 4) == 0)
            info.format = Format::Avif;
        for (const char* brand : heic)
            if (std::memcmp(d + 8, brand, 4) == 0)
                info.format = Format::Heic;
    }
    if (info.format == Format::Unknown)
        throw Failure{"ERR_IMAGE_UNKNOWN_FORMAT", "Image: unrecognised format (expected JPEG, PNG, WebP, GIF, BMP, TIFF, HEIC or AVIF)"};
    return info;
}

void decodeGif(const std::uint8_t* d, std::size_t n, Pixels& out)
{
    const GifFrame f = gifFirstFrame(d, n);
    const std::uint32_t w = le16(f.descriptor + 4), h = le16(f.descriptor + 6);
    const bool interlaced = f.descriptor[8] & 0x40;
    const std::uint8_t* p = f.descriptor + 9 + ((f.descriptor[8] & 0x80) ? f.paletteSize * 3 : 0);
    const std::uint8_t* end = d + n;
    if (w == 0 || h == 0 || p >= end)
        decodeFailed();
    const int minBits = *p++;
    if (minBits < 2 || minBits > 8)
        decodeFailed();
    out.allocate(w, h);
    std::uint8_t colors[256][4] = {};
    for (std::size_t i = 0; i < 256; ++i) {
        if (i < f.paletteSize)
            std::memcpy(colors[i], f.palette + i * 3, 3);
        colors[i][3] = 255;
        if (int(i) == f.transparent)
            std::memset(colors[i], 0, 4);  // as Bun: transparent black, whatever the palette says
    }

    // LZW: a code is a color, or an earlier string plus one color; the table starts again at the clear code.
    const int clear = 1 << minBits, stop = clear + 1;
    std::vector<std::uint16_t> prefix(4096);
    std::vector<std::uint8_t> suffix(4096), stack(4097);
    int bits = minBits + 1, next = clear + 2, previous = -1, first = 0;
    std::uint32_t acc = 0;
    int have = 0;
    const std::size_t total = std::size_t(w) * h;
    std::size_t written = 0;
    // The rows of an interlaced picture come in four passes.
    std::uint32_t row = 0, pass = 0, x = 0;
    static const std::uint8_t start[4] = {0, 4, 2, 1}, step[4] = {8, 8, 4, 2};
    const auto put = [&](std::uint8_t index) {
        if (written >= total)
            return;
        std::memcpy(out.rgba.get() + (std::size_t(row) * w + x) * 4, colors[index], 4);
        ++written;
        if (++x == w) {
            x = 0;
            if (!interlaced) {
                ++row;
            } else {
                row += step[pass];
                while (row >= h && pass < 3)
                    row = start[++pass];
            }
        }
    };
    bool done = false;
    while (!done && p < end && *p != 0) {
        const std::size_t len = *p++;
        if (len > std::size_t(end - p))
            decodeFailed();
        for (std::size_t i = 0; i < len && !done; ++i) {
            acc |= std::uint32_t(p[i]) << have;
            have += 8;
            while (have >= bits) {
                const int code = int(acc & ((1u << bits) - 1));
                acc >>= bits;
                have -= bits;
                if (code == clear) {
                    bits = minBits + 1, next = clear + 2, previous = -1;
                    continue;
                }
                if (code == stop) {
                    done = true;
                    break;
                }
                if (previous < 0) {
                    if (code >= clear)
                        decodeFailed();
                    put(std::uint8_t(code));
                    previous = first = code;
                    continue;
                }
                if (code > next)
                    decodeFailed();
                std::size_t top = 0;
                int c = code;
                if (code == next) {
                    stack[top++] = std::uint8_t(first);
                    c = previous;
                }
                while (c >= clear) {
                    stack[top++] = suffix[std::size_t(c)];
                    c = prefix[std::size_t(c)];
                }
                first = c;
                put(std::uint8_t(c));
                while (top > 0)
                    put(stack[--top]);
                if (next < 4096) {
                    prefix[std::size_t(next)] = std::uint16_t(previous);
                    suffix[std::size_t(next)] = std::uint8_t(first);
                    if (++next == (1 << bits) && bits < 12)
                        ++bits;
                }
                previous = code;
            }
        }
        p += len;
    }
    if (written < total)
        decodeFailed();
}

void decodeBmp(const std::uint8_t* d, std::size_t n, Pixels& out)
{
    // As Bun: only pictures of 24 or 32 bits with no compression; the fourth byte of a 32-bit pixel is not alpha.
    if (n < 54 || le32(d + 14) < 40)
        decodeFailed();
    const std::int32_t w = std::int32_t(le32(d + 18)), signedH = std::int32_t(le32(d + 22));
    const unsigned depth = le16(d + 28);
    const std::uint32_t offset = le32(d + 10);
    if (w <= 0 || signedH == 0 || signedH == INT32_MIN || (depth != 24 && depth != 32) || le32(d + 30) != 0)
        decodeFailed();
    const std::uint32_t h = std::uint32_t(signedH < 0 ? -signedH : signedH);
    const std::size_t bytes = depth / 8, stride = (std::size_t(w) * bytes + 3) & ~std::size_t(3);
    if (offset > n || (n - offset) / stride < h)
        decodeFailed();
    out.allocate(std::uint32_t(w), h);
    for (std::uint32_t y = 0; y < h; ++y) {
        const std::uint8_t* src = d + offset + std::size_t(signedH < 0 ? y : h - 1 - y) * stride;
        std::uint8_t* dst = out.rgba.get() + std::size_t(y) * std::size_t(w) * 4;
        std::int32_t x = 0;
#if defined(PECHKA_IMAGE_NEON)
        for (; x + 16 <= w; x += 16, src += 16 * bytes, dst += 64) {
            uint8x16x4_t to;
            if (bytes == 3) {
                const uint8x16x3_t from = vld3q_u8(src);
                to = {{from.val[2], from.val[1], from.val[0], vdupq_n_u8(255)}};
            } else {
                const uint8x16x4_t from = vld4q_u8(src);
                to = {{from.val[2], from.val[1], from.val[0], vdupq_n_u8(255)}};
            }
            vst4q_u8(dst, to);
        }
#endif
        for (; x < w; ++x, src += bytes, dst += 4) {
            dst[0] = src[2], dst[1] = src[1], dst[2] = src[0], dst[3] = 255;
        }
    }
}

// ---- turns and mirrors ----

namespace {

/// Where the pixel (x, y) of the turned picture comes from, in a picture of w by h.
void sourceOf(int orientation, std::uint32_t w, std::uint32_t h, std::uint32_t x, std::uint32_t y, std::uint32_t& sx, std::uint32_t& sy)
{
    switch (orientation) {
    case 2: sx = w - 1 - x, sy = y; break;
    case 3: sx = w - 1 - x, sy = h - 1 - y; break;
    case 4: sx = x, sy = h - 1 - y; break;
    case 5: sx = y, sy = x; break;
    case 6: sx = y, sy = h - 1 - x; break;
    case 7: sx = w - 1 - y, sy = h - 1 - x; break;
    case 8: sx = w - 1 - y, sy = x; break;
    default: sx = x, sy = y;
    }
}

}  // namespace

int composeOrientation(int first, int second)
{
    // On a picture of 2 by 3, each of the eight orientations sends the corner (0, 0) and its neighbor (1, 0) to
    // another pair of places: try which one equals the two steps.
    const std::uint32_t w = 2, h = 3;
    const std::uint32_t w1 = first >= 5 ? h : w, h1 = first >= 5 ? w : h;
    const std::uint32_t w2 = second >= 5 ? h1 : w1, h2 = second >= 5 ? w1 : h1;
    for (int o = 1; o <= 8; ++o) {
        if ((o >= 5 ? h : w) != w2)
            continue;
        bool same = true;
        for (std::uint32_t y = 0; y < h2 && same; ++y)
            for (std::uint32_t x = 0; x < w2 && same; ++x) {
                std::uint32_t mx, my, sx, sy, ox, oy;
                sourceOf(second, w1, h1, x, y, mx, my);
                sourceOf(first, w, h, mx, my, sx, sy);
                sourceOf(o, w, h, x, y, ox, oy);
                same = sx == ox && sy == oy;
            }
        if (same)
            return o;
    }
    return 1;
}

void orient(Pixels& image, int orientation, unsigned threads)
{
    threads = threadsFor(image.width, image.height, threads);
    const std::uint32_t w = image.width, h = image.height;
    std::uint32_t* px = reinterpret_cast<std::uint32_t*>(image.rgba.get());
    if (orientation <= 1 || orientation > 8)
        return;
    // The mirrors and the half turn move the pixels in place.
    if (orientation == 2) {
        for (std::uint32_t y = 0; y < h; ++y)
            std::reverse(px + std::size_t(y) * w, px + std::size_t(y + 1) * w);
        return;
    }
    if (orientation == 3) {
        std::reverse(px, px + std::size_t(w) * h);
        return;
    }
    if (orientation == 4) {
        for (std::uint32_t y = 0; y < h / 2; ++y)
            std::swap_ranges(px + std::size_t(y) * w, px + std::size_t(y + 1) * w, px + std::size_t(h - 1 - y) * w);
        return;
    }
    Pixels turned;
    turned.allocate(h, w);
    std::uint32_t* const to = reinterpret_cast<std::uint32_t*>(turned.rgba.get());
    // By squares, so that the rows and the columns of one are in the cache; in strips of whole squares.
    constexpr std::uint32_t kSide = 16;
#if defined(PECHKA_IMAGE_NEON)
    constexpr std::uint32_t kAcross = kSide;
#else
    const std::uint32_t kAcross = h;  // (with no vectors the squares cost more than they save)
#endif
    inParallel(threads, (w + kSide - 1) / kSide, [&](std::size_t strip) {
        const std::uint32_t top = std::uint32_t(strip) * kSide, bottom = std::min(w, top + kSide);
        for (std::uint32_t left = 0; left < h; left += kAcross) {
            const std::uint32_t right = std::min(h, left + kAcross);
#if defined(PECHKA_IMAGE_NEON)
            if (right - left == kSide && bottom - top == kSide) {
                // Squares of four: four rows of the source, turned, are parts of four rows of the result.
                for (std::uint32_t y = top; y < bottom; y += 4)
                    for (std::uint32_t x = left; x < right; x += 4) {
                        const std::ptrdiff_t stride = orientation == 5 || orientation == 8 ? std::ptrdiff_t(w) : -std::ptrdiff_t(w);
                        const bool mirrored = orientation >= 7;
                        std::uint32_t sx, sy;
                        sourceOf(orientation, w, h, x, mirrored ? y + 3 : y, sx, sy);
                        const std::uint32_t* const from = px + std::size_t(sy) * w + sx;
                        const uint32x4_t r0 = vld1q_u32(from), r1 = vld1q_u32(from + stride), r2 = vld1q_u32(from + 2 * stride), r3 = vld1q_u32(from + 3 * stride);
                        const uint64x2_t a = vreinterpretq_u64_u32(vtrn1q_u32(r0, r1)), b = vreinterpretq_u64_u32(vtrn2q_u32(r0, r1));
                        const uint64x2_t c = vreinterpretq_u64_u32(vtrn1q_u32(r2, r3)), d = vreinterpretq_u64_u32(vtrn2q_u32(r2, r3));
                        const uint64x2_t rows[4] = {vtrn1q_u64(a, c), vtrn1q_u64(b, d), vtrn2q_u64(a, c), vtrn2q_u64(b, d)};
                        for (std::uint32_t k = 0; k < 4; ++k)
                            vst1q_u32(to + std::size_t(mirrored ? y + 3 - k : y + k) * h + x, vreinterpretq_u32_u64(rows[k]));
                    }
                continue;
            }
#endif
            for (std::uint32_t y = top; y < bottom; ++y) {
                // A row of the result is a column of the source, read down or up.
                std::uint32_t sx, sy;
                sourceOf(orientation, w, h, left, y, sx, sy);
                const std::ptrdiff_t stride = orientation == 5 || orientation == 8 ? std::ptrdiff_t(w) : -std::ptrdiff_t(w);
                const std::uint32_t* from = px + std::size_t(sy) * w + sx;
                std::uint32_t* at = to + std::size_t(y) * h + left;
                for (std::uint32_t* const end = at + (right - left); at != end; from += stride)
                    *at++ = *from;
            }
        }
    });
    image = std::move(turned);
}

std::string profileOf(const std::uint8_t* data, std::size_t size, Format format)
{
    std::string profile = format == Format::Jpeg ? jpegProfile(data, size) : format == Format::Png ? pngProfile(data, size) : std::string();
    if (profile.size() >= 40 && profile.compare(36, 4, "acsp") == 0 && profile.compare(16, 4, "RGB ") != 0)
        profile.clear();
    return profile;
}

// ---- resize ----

namespace {

double sinc(double x)
{
    if (x == 0)
        return 1;
    x *= 3.14159265358979323846;
    return std::sin(x) / x;
}

/// The kernel of a filter at a distance `x` from the center, and how far it reaches.
double kernel(Filter f, double x)
{
    if (f == Filter::Box)
        return x > -0.5 && x <= 0.5 ? 1 : 0;  // a sample on the border of two boxes goes to one of them
    x = std::fabs(x);
    switch (f) {
    case Filter::Bilinear: return x < 1 ? 1 - x : 0;
    case Filter::Lanczos3: return x < 3 ? sinc(x) * sinc(x / 3) : 0;
    case Filter::Lanczos2: return x < 2 ? sinc(x) * sinc(x / 2) : 0;
    case Filter::Mitchell:
        if (x < 1)
            return (7 * x * x * x - 12 * x * x + 16.0 / 3) / 6;
        return x < 2 ? (-7.0 / 3 * x * x * x + 12 * x * x - 20 * x + 32.0 / 3) / 6 : 0;
    case Filter::Cubic:  // Catmull-Rom
        if (x < 1)
            return 1.5 * x * x * x - 2.5 * x * x + 1;
        return x < 2 ? -0.5 * x * x * x + 2.5 * x * x - 4 * x + 2 : 0;
    case Filter::Mks2013:
        if (x <= 0.5)
            return 17.0 / 16 - 7.0 / 4 * x * x;
        if (x <= 1.5)
            return (1 - x) * (7.0 / 4 - x);
        return x <= 2.5 ? -1.0 / 8 * (x - 2.5) * (x - 2.5) : 0;
    case Filter::Mks2021:
        if (x <= 0.5)
            return 577.0 / 576 - 239.0 / 144 * x * x;
        if (x <= 1.5)
            return (140 * x * x - 379 * x + 239) / 144;
        if (x <= 2.5)
            return -(24 * x * x - 113 * x + 130) / 144;
        if (x <= 3.5)
            return (4 * x * x - 27 * x + 45) / 144;
        return x <= 4.5 ? -(4 * x * x - 36 * x + 81) / 1152 : 0;
    default: return 0;
    }
}

double supportOf(Filter f)
{
    switch (f) {
    case Filter::Box: return 0.5;
    case Filter::Bilinear: return 1;
    case Filter::Lanczos3: return 3;
    case Filter::Mks2013: return 2.5;
    case Filter::Mks2021: return 4.5;
    default: return 2;
    }
}

/// For each sample of the result along one axis: the first source sample and the weights of it and of those after
/// it, as whole numbers of `bits` bits of fraction that add up to one. A weight that falls outside the picture is
/// left out and the rest scaled up, as Bun does.
struct Taps
{
    std::vector<std::uint32_t> first;
    std::vector<std::int32_t> weights;
    std::size_t count = 0;  // weights for each sample

    Taps(std::uint32_t from, std::uint32_t to, Filter filter, int bits)
    {
        const double scale = double(from) / to, stretch = std::max(scale, 1.0), support = supportOf(filter) * stretch;
        const std::int32_t one = 1 << bits;
        count = filter == Filter::Nearest ? 1 : std::size_t(std::ceil(support) * 2 + 1);
        first.resize(to);
        weights.assign(std::size_t(to) * count, 0);
        std::vector<double> w(count);
        for (std::uint32_t i = 0; i < to; ++i) {
            const double center = (i + 0.5) / (double(to) / from);  // (in this way, as Bun: the ends of a box are often whole numbers)
            if (filter == Filter::Nearest) {
                first[i] = std::min(std::uint32_t(center), from - 1);
                weights[i] = one;
                continue;
            }
            const std::int64_t begin = std::max<std::int64_t>(0, std::int64_t(std::floor(center - support)));
            first[i] = std::uint32_t(std::min<std::int64_t>(begin, from - 1));
            double sum = 0;
            for (std::size_t k = 0; k < count; ++k) {
                const std::int64_t at = std::int64_t(first[i]) + std::int64_t(k);
                sum += w[k] = at < std::int64_t(from) ? kernel(filter, (double(at) + 0.5 - center) / stretch) : 0;
            }
            std::int32_t* out = &weights[std::size_t(i) * count];
            if (sum == 0) {
                out[0] = one;
                continue;
            }
            std::int32_t total = 0;
            std::size_t largest = 0;
            for (std::size_t k = 0; k < count; ++k) {
                out[k] = std::int32_t(std::lround(w[k] / sum * one));
                total += out[k];
                if (out[k] > out[largest])
                    largest = k;
            }
            out[largest] += one - total;
        }
    }
};

constexpr int kWeightBits = 14;  // Bun's: with these the pixels are the same

inline std::uint8_t fromFixed(std::int32_t v)
{
    v = (v + (1 << (kWeightBits - 1))) >> kWeightBits;
    return std::uint8_t(v < 0 ? 0 : v > 255 ? 255 : v);
}

/// One source row at the new width.
void resizeRow(const std::uint8_t* row, std::uint32_t sw, std::uint8_t* out, std::uint32_t dw, const Taps& taps)
{
    const std::size_t n = taps.count;
    for (std::uint32_t x = 0; x < dw; ++x, out += 4) {
        const std::uint8_t* p = row + std::size_t(taps.first[x]) * 4;
        if (n == 1) {
            std::memcpy(out, p, 4);
            continue;
        }
        const std::int32_t* w = &taps.weights[std::size_t(x) * n];
        const std::size_t most = std::min<std::size_t>(n, sw - taps.first[x]);
        std::size_t k = 0;
#if defined(PECHKA_IMAGE_NEON)
        // (A weight is at most one, which is 1 << 14.)
        int32x4_t s0 = vdupq_n_s32(0), s1 = s0, s2 = s0, s3 = s0;
        for (; k + 4 <= most; k += 4, p += 16) {
            const uint8x16_t four = vld1q_u8(p);
            const int16x4_t weights = vmovn_s32(vld1q_s32(w + k));
            const int16x8_t lo = vreinterpretq_s16_u16(vmovl_u8(vget_low_u8(four))), hi = vreinterpretq_s16_u16(vmovl_high_u8(four));
            s0 = vmlal_lane_s16(s0, vget_low_s16(lo), weights, 0), s1 = vmlal_lane_s16(s1, vget_high_s16(lo), weights, 1);
            s2 = vmlal_lane_s16(s2, vget_low_s16(hi), weights, 2), s3 = vmlal_lane_s16(s3, vget_high_s16(hi), weights, 3);
        }
        for (; k < most; ++k, p += 4) {
            std::uint32_t one;
            std::memcpy(&one, p, 4);
            s0 = vmlal_n_s16(s0, vget_low_s16(vreinterpretq_s16_u16(vmovl_u8(vreinterpret_u8_u32(vdup_n_u32(one))))), std::int16_t(w[k]));
        }
        const uint16x4_t sum = vqrshrun_n_s32(vaddq_s32(vaddq_s32(s0, s1), vaddq_s32(s2, s3)), kWeightBits);
        const std::uint32_t pixel = vget_lane_u32(vreinterpret_u32_u8(vqmovn_u16(vcombine_u16(sum, sum))), 0);
        std::memcpy(out, &pixel, 4);
        continue;
#endif
        std::int32_t r = 0, g = 0, b = 0, a = 0;
        for (; k < most; ++k, p += 4) {
            r += p[0] * w[k], g += p[1] * w[k], b += p[2] * w[k], a += p[3] * w[k];
        }
        out[0] = fromFixed(r), out[1] = fromFixed(g), out[2] = fromFixed(b), out[3] = fromFixed(a);
    }
}

}  // namespace

void resize(Pixels& image, std::uint32_t width, std::uint32_t height, Filter filter, unsigned threads)
{
    if (width == image.width && height == image.height)
        return;
    // As Bun: the rows first, to 8 bits, then the columns; and both axes go through the filter, also one that keeps
    // its size (a kernel such as Mitchell's softens it). A row of the result needs a few source rows at the new
    // width: only those are kept, so there is no picture between the two steps.
    const Taps across(image.width, width, filter, kWeightBits), down(image.height, height, filter, kWeightBits);
    Pixels result;
    result.allocate(width, height);
    const std::size_t n = down.count, stride = std::size_t(width) * 4;
    threads = threadsFor(image.width, image.height, threads);
    const std::size_t strips = threads < 2 ? 1 : std::min<std::size_t>(height, threads);
    inParallel(threads, strips, [&](std::size_t strip) {
        std::vector<std::uint8_t> kept(n * stride);
        std::vector<std::int64_t> held(n, -1);  // the source row each kept row holds
        std::vector<const std::uint8_t*> rows(n);
        std::vector<std::int32_t> used(n), sums(stride);
        for (std::uint32_t y = std::uint32_t(height * strip / strips), end = std::uint32_t(height * (strip + 1) / strips); y < end; ++y) {
            const std::int32_t* weights = &down.weights[std::size_t(y) * n];
            const std::size_t most = std::min<std::size_t>(n, image.height - down.first[y]);
            std::uint8_t* out = result.rgba.get() + std::size_t(y) * stride;
            if (n == 1) {
                resizeRow(image.rgba.get() + std::size_t(down.first[y]) * image.width * 4, image.width, out, width, across);
                continue;
            }
            std::size_t count = 0;
            for (std::size_t k = 0; k < most; ++k) {
                if (weights[k] == 0)
                    continue;
                const std::size_t source = down.first[y] + k, slot = source % n;
                std::uint8_t* row = &kept[slot * stride];
                if (held[slot] != std::int64_t(source)) {
                    resizeRow(image.rgba.get() + source * image.width * 4, image.width, row, width, across);
                    held[slot] = std::int64_t(source);
                }
                rows[count] = row;
                used[count++] = weights[k];
            }
            std::size_t i = 0;
#if defined(PECHKA_IMAGE_NEON)
            for (; i + 16 <= stride; i += 16) {
                int32x4_t s0 = vdupq_n_s32(0), s1 = s0, s2 = s0, s3 = s0;
                for (std::size_t k = 0; k < count; ++k) {
                    const uint8x16_t v = vld1q_u8(rows[k] + i);
                    const int16x8_t lo = vreinterpretq_s16_u16(vmovl_u8(vget_low_u8(v))), hi = vreinterpretq_s16_u16(vmovl_high_u8(v)), w = vdupq_n_s16(std::int16_t(used[k]));
                    s0 = vmlal_s16(s0, vget_low_s16(lo), vget_low_s16(w)), s1 = vmlal_high_s16(s1, lo, w);
                    s2 = vmlal_s16(s2, vget_low_s16(hi), vget_low_s16(w)), s3 = vmlal_high_s16(s3, hi, w);
                }
                const uint16x8_t lo = vcombine_u16(vqrshrun_n_s32(s0, kWeightBits), vqrshrun_n_s32(s1, kWeightBits));
                const uint16x8_t hi = vcombine_u16(vqrshrun_n_s32(s2, kWeightBits), vqrshrun_n_s32(s3, kWeightBits));
                vst1q_u8(out + i, vcombine_u8(vqmovn_u16(lo), vqmovn_u16(hi)));
            }
#endif
            std::fill(sums.begin(), sums.end(), 0);
            for (std::size_t k = 0; k < count; ++k) {
                const std::uint8_t* const row = rows[k];
                const std::int32_t weight = used[k];
                for (std::size_t at = i; at < stride; ++at)
                    sums[at] += row[at] * weight;
            }
            for (; i < stride; ++i)
                out[i] = fromFixed(sums[i]);
        }
    });
    image = std::move(result);
}

// modulate's sums must round as they are written: a fused multiply-add gives another last bit, and then another
// value than Bun's where a sum ends in .5.
#if defined(__clang__)
#pragma STDC FP_CONTRACT OFF
#define PECHKA_NO_CONTRACT
#elif defined(__GNUC__)
#define PECHKA_NO_CONTRACT __attribute__((optimize("fp-contract=off")))
#else
#define PECHKA_NO_CONTRACT
#endif

PECHKA_NO_CONTRACT static void modulateRows(std::uint8_t* p, std::size_t n, float b, float s)
{
    std::size_t i = 0;
#if defined(PECHKA_IMAGE_NEON)
    for (; i + 8 <= n; i += 8, p += 32) {
        uint8x8x4_t v = vld4_u8(p);
        const auto half = [&](int side, uint8x8_t from) __attribute__((always_inline)) {
            const uint16x8_t wide = vmovl_u8(from);
            return vmulq_n_f32(vcvtq_f32_u32(vmovl_u16(side == 0 ? vget_low_u16(wide) : vget_high_u16(wide))), b);
        };
        uint16x4_t out[3][2];
        for (int side = 0; side < 2; ++side) {
            const float32x4_t c[3] = {half(side, v.val[0]), half(side, v.val[1]), half(side, v.val[2])};
            const float32x4_t luma = vaddq_f32(vaddq_f32(vmulq_n_f32(c[0], 0.299f), vmulq_n_f32(c[1], 0.587f)), vmulq_n_f32(c[2], 0.114f));
            for (int k = 0; k < 3; ++k)
                out[k][side] = vqmovun_s32(vcvtq_s32_f32(vaddq_f32(vaddq_f32(luma, vmulq_n_f32(vsubq_f32(c[k], luma), s)), vdupq_n_f32(0.5f))));
        }
        for (int k = 0; k < 3; ++k)
            v.val[k] = vqmovn_u16(vcombine_u16(out[k][0], out[k][1]));
        vst4_u8(p, v);
    }
#endif
    for (; i < n; ++i, p += 4) {
        const float r = p[0] * b, g = p[1] * b, bl = p[2] * b;
        const float luma = 0.299f * r + 0.587f * g + 0.114f * bl;
        const float c[3] = {luma + (r - luma) * s, luma + (g - luma) * s, luma + (bl - luma) * s};
        for (int k = 0; k < 3; ++k)
            p[k] = std::uint8_t(c[k] <= 0 ? 0 : c[k] >= 255 ? 255 : int(c[k] + 0.5f));
    }
}

void modulate(Pixels& image, double brightness, double saturation, unsigned threads)
{
    // Bun's: the brightness multiplies, the saturation moves a color from or to its luma (BT.601); alpha stays.
    const float b = float(std::max(0.0, brightness)), s = float(std::max(0.0, saturation));
    threads = threadsFor(image.width, image.height, threads);
    const std::size_t strips = threads < 2 ? 1 : std::min<std::size_t>(image.height, threads);
    inParallel(threads, strips, [&](std::size_t i) {
        const std::size_t from = image.height * i / strips, to = image.height * (i + 1) / strips;
        modulateRows(image.rgba.get() + from * image.width * 4, (to - from) * image.width, b, s);
    });
}

// ---- the placeholder: ThumbHash (Evan Wallace's) there and back ----

void placeholder(const Pixels& in, Pixels& out)
{
    const double pi = 3.14159265358979323846;
    const std::uint32_t w = in.width, h = in.height;
    const std::size_t count = std::size_t(w) * h;
    const std::uint8_t* px = in.rgba.get();
    double avgR = 0, avgG = 0, avgB = 0, avgA = 0;
    for (std::size_t i = 0; i < count; ++i) {
        const double alpha = px[i * 4 + 3] / 255.0;
        avgR += alpha / 255 * px[i * 4];
        avgG += alpha / 255 * px[i * 4 + 1];
        avgB += alpha / 255 * px[i * 4 + 2];
        avgA += alpha;
    }
    if (avgA > 0)
        avgR /= avgA, avgG /= avgA, avgB /= avgA;
    const bool hasAlpha = avgA < double(count);
    const int limit = hasAlpha ? 5 : 7;
    const int lx = std::max(1, int(std::lround(double(limit) * w / std::max(w, h))));
    const int ly = std::max(1, int(std::lround(double(limit) * h / std::max(w, h))));
    std::vector<double> l(count), p(count), q(count), a(count);
    for (std::size_t i = 0; i < count; ++i) {
        const double alpha = px[i * 4 + 3] / 255.0;
        const double r = avgR * (1 - alpha) + alpha / 255 * px[i * 4];
        const double g = avgG * (1 - alpha) + alpha / 255 * px[i * 4 + 1];
        const double b = avgB * (1 - alpha) + alpha / 255 * px[i * 4 + 2];
        l[i] = (r + g + b) / 3;
        p[i] = (r + g) / 2 - b;
        q[i] = r - g;
        a[i] = alpha;
    }
    struct Channel
    {
        double dc = 0, scale = 0;
        std::vector<double> ac;
    };
    const auto encode = [&](const std::vector<double>& channel, int nx, int ny) {
        Channel c;
        constexpr int kMost = 8;
        std::vector<double> fx(std::size_t(w) * kMost);
        for (int cx = 0; cx < kMost; ++cx)
            for (std::uint32_t x = 0; x < w; ++x)
                fx[std::size_t(x) * kMost + std::size_t(cx)] = std::cos(pi / w * cx * (x + 0.5));
        for (int cy = 0; cy < ny; ++cy) {
            // (The sums of all the terms of a row at once.)
            double sums[kMost] = {};
            for (std::uint32_t y = 0; y < h; ++y) {
                const double fy = std::cos(pi / h * cy * (y + 0.5));
                for (std::uint32_t x = 0; x < w; ++x) {
                    const double v = channel[x + std::size_t(y) * w];
                    const double* const at = &fx[std::size_t(x) * kMost];
                    for (int cx = 0; cx < kMost; ++cx)
                        sums[cx] += v * at[cx] * fy;
                }
            }
            for (int cx = 0; cx * ny < nx * (ny - cy); ++cx) {
                const double f = sums[cx] / double(count);
                if (cx || cy) {
                    c.ac.push_back(f);
                    c.scale = std::max(c.scale, std::fabs(f));
                } else {
                    c.dc = f;
                }
            }
        }
        if (c.scale > 0)
            for (double& f : c.ac)
                f = 0.5 + 0.5 / c.scale * f;
        return c;
    };
    Channel L = encode(l, std::max(3, lx), std::max(3, ly)), P = encode(p, 3, 3), Q = encode(q, 3, 3), A;
    if (hasAlpha)
        A = encode(a, 5, 5);
    // The hash keeps the DC values and the scales in a few bits each and the AC values in four bits: the picture is
    // drawn from those, so the same loss is made here.
    const auto quantized = [](double v, double steps) { return std::round(v * steps) / steps; };
    const double lDc = quantized(L.dc, 63), pDc = std::round(31.5 + 31.5 * P.dc) / 31.5 - 1, qDc = std::round(31.5 + 31.5 * Q.dc) / 31.5 - 1;
    const double lScale = quantized(L.scale, 31), pScale = quantized(P.scale, 63), qScale = quantized(Q.scale, 63);
    const double aDc = hasAlpha ? quantized(A.dc, 15) : 1, aScale = quantized(A.scale, 15);
    const auto decode = [](Channel& c, double scale) {
        for (double& f : c.ac)
            f = (std::round(15 * f) / 7.5 - 1) * scale;
    };
    decode(L, lScale);
    decode(P, pScale * 1.25);
    decode(Q, qScale * 1.25);
    decode(A, aScale);

    const int nx = std::max(3, w > h ? limit : lx), ny = std::max(3, w > h ? ly : limit);
    const double ratio = double(nx) / ny;
    const std::uint32_t ow = std::uint32_t(std::lround(ratio > 1 ? 32 : 32 * ratio)), oh = std::uint32_t(std::lround(ratio > 1 ? 32 / ratio : 32));
    out.allocate(ow, oh);
    std::uint8_t* to = out.rgba.get();
    double fx[8], fy[8];
    const int terms = std::max(std::max(nx, ny), hasAlpha ? 5 : 3);
    for (std::uint32_t y = 0; y < oh; ++y)
        for (std::uint32_t x = 0; x < ow; ++x, to += 4) {
            double lv = lDc, pv = pDc, qv = qDc, av = aDc;
            for (int c = 0; c < terms; ++c) {
                fx[c] = std::cos(pi / ow * (x + 0.5) * c);
                fy[c] = std::cos(pi / oh * (y + 0.5) * c);
            }
            std::size_t j = 0;
            for (int cy = 0; cy < ny; ++cy)
                for (int cx = cy ? 0 : 1; cx * ny < nx * (ny - cy); ++cx, ++j)
                    lv += L.ac[j] * fx[cx] * fy[cy] * 2;
            j = 0;
            for (int cy = 0; cy < 3; ++cy)
                for (int cx = cy ? 0 : 1; cx < 3 - cy; ++cx, ++j) {
                    const double f = fx[cx] * fy[cy] * 2;
                    pv += P.ac[j] * f;
                    qv += Q.ac[j] * f;
                }
            if (hasAlpha) {
                j = 0;
                for (int cy = 0; cy < 5; ++cy)
                    for (int cx = cy ? 0 : 1; cx < 5 - cy; ++cx, ++j)
                        av += A.ac[j] * fx[cx] * fy[cy] * 2;
            }
            const double b = lv - 2.0 / 3 * pv, r = (3 * lv - b + qv) / 2, g = r - qv;
            const auto byte = [](double v) { return std::uint8_t(std::max(0.0, 255 * std::min(1.0, v))); };
            to[0] = byte(r), to[1] = byte(g), to[2] = byte(b), to[3] = byte(av);
        }
}

}  // namespace pechka::image
