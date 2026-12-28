// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The image codecs and pixel operations behind Bun.Image (natives_image.cpp). Plain C++ with no Value: all of it runs
// on the pool. A decoded image is 8-bit RGBA, 4 bytes for a pixel, as Bun holds it.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <memory>
#include <string>

namespace pechka::image {

/// How many threads a picture's work can use of the `threads` there are: a small one is done sooner by one.
inline unsigned threadsFor(std::uint32_t width, std::uint32_t height, unsigned threads)
{
    const std::uint64_t most = std::uint64_t(width) * height / (128 * 1024);
    return most < 2 ? 1 : most < threads ? unsigned(most) : threads;
}
/// `work` of each number below `count`, on up to `threads` threads. Throws std::bad_alloc when one of them did.
void inParallel(unsigned threads, std::size_t count, const std::function<void(std::size_t)>& work);

enum class Format : std::uint8_t { Unknown, Jpeg, Png, Webp, Gif, Bmp, Tiff, Heic, Avif };

/// What a decode or an encode throws: Bun's error code and message.
struct Failure
{
    const char* code;
    std::string message;
};
[[noreturn]] void decodeFailed();

struct Pixels
{
    std::uint32_t width = 0, height = 0;
    std::unique_ptr<std::uint8_t[], decltype(&std::free)> rgba{nullptr, std::free};  ///< width * height * 4 bytes, rows from the top (and `height` more: encodePng)

    /// New pixels with no value yet.
    void allocate(std::uint32_t w, std::uint32_t h);
};

struct Info
{
    Format format = Format::Unknown;
    std::uint32_t width = 0, height = 0;
    int orientation = 1;  ///< EXIF Orientation of a JPEG, 1 to 8
};

/// The format and the size from the first bytes, with no pixel decoded. Throws for a file it cannot name or whose
/// header is damaged.
Info probe(const std::uint8_t* data, std::size_t size);

void decodePng(const std::uint8_t* data, std::size_t size, Pixels& out);
void decodeGif(const std::uint8_t* data, std::size_t size, Pixels& out);
void decodeBmp(const std::uint8_t* data, std::size_t size, Pixels& out);
/// `shrink` is 1, 2, 4 or 8: the decoder gives the picture at 1/shrink of its size (rounded up), as libjpeg does with
/// its reduced inverse DCTs: a thumbnail never takes the memory of the whole picture.
void decodeJpeg(const std::uint8_t* data, std::size_t size, Pixels& out, int shrink, unsigned threads);

/// The color profile (ICC) of the file, for the encoders: empty when it has none, or one that is not of RGB, as the pixels are here.
std::string profileOf(const std::uint8_t* data, std::size_t size, Format format);

struct PngOptions
{
    int level = 6;         ///< zlib's, 0 to 9
    bool palette = false;  ///< an indexed PNG of at most `colors` colors
    int colors = 256;
    bool dither = false;   ///< Floyd-Steinberg
};
/// Both append to `out`, and write `profile` with the picture when it is not empty. The PNG encoder can filter the rows in place: `in` is no picture afterwards.
void encodePng(Pixels& in, const PngOptions& options, const std::string& profile, std::string& out, unsigned threads);
void encodeJpeg(const Pixels& in, int quality, bool progressive, const std::string& profile, std::string& out, unsigned threads);

enum class Filter : std::uint8_t { Box, Bilinear, Lanczos3, Mitchell, Nearest, Cubic, Lanczos2, Mks2013, Mks2021 };
void resize(Pixels& image, std::uint32_t width, std::uint32_t height, Filter filter, unsigned threads);
/// `orientation` as EXIF numbers it: 1 none, 2 mirror, 3 half turn, 4 flip, 5 transpose, 6 quarter turn clockwise,
/// 7 transverse, 8 quarter turn the other way.
void orient(Pixels& image, int orientation, unsigned threads);
/// The orientation that does `first` and then `second`.
int composeOrientation(int first, int second);
void modulate(Pixels& image, double brightness, double saturation, unsigned threads);
/// The ThumbHash of the picture drawn back as a small picture (at most 32 pixels a side).
void placeholder(const Pixels& in, Pixels& out);

}  // namespace pechka::image
