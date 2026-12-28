// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Bun.Image's pipeline (js/bun/image.js) on the codecs of image_codec.hpp: read, decode, turn, resize, modulate, encode.
//   run(input, options, callback?) -> callback(error, bytes, width, height, format), or that as an array with no callback
//     input: a path (read here, off the loop) or the file's bytes (copied for the pool: the program may change its buffer)
//     options: numbers, in the order of the Job's fields below
//     error: null; an errno of the read; or Bun's error code, with the message in place of the bytes
//     bytes: the encoded picture over memory the engine frees (no copy); null for mode 0
// With a callback the work runs on the pool.
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>

#include "image_codec.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;
using namespace image;

const char* nameOf(Format f)
{
    static const char* const names[] = {"", "jpeg", "png", "webp", "gif", "bmp", "tiff", "heic", "avif"};
    return names[int(f)];
}

[[noreturn]] void noCodec(Format f)
{
    static const char* const names[] = {"", "JPEG", "PNG", "WebP", "GIF", "BMP", "TIFF", "HEIC", "AVIF"};
    throw Failure{"ERR_IMAGE_FORMAT_UNSUPPORTED", std::string("Image: pechka has no codec for ") + names[int(f)]};
}

struct Job
{
    std::string path, input;
    Large<std::uint8_t> copy;
    const std::uint8_t* data = nullptr;  // the file: `input`'s, `copy`, or the caller's when the work runs at once
    std::size_t size = 0;
    // The options.
    int mode = 0;  // 0 metadata, 1 encode, 2 placeholder
    double maxPixels = 0;
    bool autoOrient = true;
    int turns = 0;  // quarter turns clockwise
    bool flip = false, flop = false;
    double resizeWidth = 0, resizeHeight = 0;  // 0 width: no resize; 0 height: by the picture's proportions
    bool inside = false, withoutEnlargement = false;
    Filter filter = Filter::Lanczos3;
    bool modulated = false;
    double brightness = 1, saturation = 1;
    int format = 0;  // 0 the source's, 1 jpeg, 2 png, 3 webp, 4 heic, 5 avif
    int quality = 80;
    PngOptions png;
    bool progressive = false;
    // The result.
    int readError = 0;
    const char* code = nullptr;
    std::string message;
    std::unique_ptr<std::string> out;
    std::uint32_t width = 0, height = 0;
    Format source = Format::Unknown, target = Format::Unknown;

    void run()
    {
        try {
            work();
        } catch (const Failure& f) {
            code = f.code;
            message = f.message;
        } catch (const std::bad_alloc&) {
            code = "ERR_IMAGE_TOO_MANY_PIXELS";
            message = "Image: input exceeds maxPixels limit";
        }
    }

    bool read()
    {
        std::FILE* f = std::fopen(path.c_str(), "rb");
        if (f == nullptr) {
            readError = errno;
            return false;
        }
        char chunk[65536];
        for (;;) {
            const std::size_t n = std::fread(chunk, 1, sizeof chunk, f);
            input.append(chunk, n);
            if (n < sizeof chunk)
                break;
        }
        if (std::ferror(f))
            readError = errno ? errno : EIO;
        std::fclose(f);
        return readError == 0;
    }

    void tooMany() { throw Failure{"ERR_IMAGE_TOO_MANY_PIXELS", "Image: input exceeds maxPixels limit"}; }

    void work()
    {
        if (!path.empty() && !read())
            return;
        if (data == nullptr) {
            data = reinterpret_cast<const std::uint8_t*>(input.data());
            size = input.size();
        }
        const Info info = probe(data, size);
        source = info.format;
        if (source == Format::Tiff || source == Format::Heic || source == Format::Avif)
            noCodec(source);
        const int exif = autoOrient ? info.orientation : 1;
        width = exif >= 5 ? info.height : info.width;
        height = exif >= 5 ? info.width : info.height;
        if (double(width) * height > maxPixels)
            tooMany();
        if (mode == 0)
            return;
        target = format == 1 ? Format::Jpeg : format == 2 ? Format::Png : format == 3 ? Format::Webp : format == 4 ? Format::Heic
                 : format == 5 ? Format::Avif : source == Format::Jpeg ? Format::Jpeg : source == Format::Webp ? Format::Webp : Format::Png;
        if (mode == 2)
            target = Format::Png;
        if (source == Format::Webp)
            noCodec(source);
        if (target != Format::Jpeg && target != Format::Png)
            noCodec(target);

        // The orientation: EXIF's, then the turn, the flip and the flop, in Bun's fixed order.
        int orientation = exif;
        if (mode == 1) {
            static const int turned[4] = {1, 6, 3, 8};
            orientation = composeOrientation(orientation, turned[turns & 3]);
            if (flip)
                orientation = composeOrientation(orientation, 4);
            if (flop)
                orientation = composeOrientation(orientation, 2);
        }
        const std::uint32_t w = orientation >= 5 ? info.height : info.width, h = orientation >= 5 ? info.width : info.height;
        // The size to resize a picture of `w`x`h` to.
        const auto sizeOf = [&](std::uint32_t w, std::uint32_t h) -> std::pair<std::uint32_t, std::uint32_t> {
            if (mode == 2) {
                // ThumbHash takes a picture of at most 100 pixels a side.
                const double scale = std::min(1.0, 100.0 / std::max(w, h));
                return {std::max<std::uint32_t>(1, std::uint32_t(std::lround(w * scale))), std::max<std::uint32_t>(1, std::uint32_t(std::lround(h * scale)))};
            }
            if (!(resizeWidth > 0))
                return {w, h};
            double rw = resizeWidth, rh = resizeHeight > 0 ? resizeHeight : std::max(1.0, std::floor(rw * h / w));
            if (inside) {
                const double scale = std::min(rw / w, rh / h);
                rw = std::max(1.0, std::floor(w * scale + 0.5));
                rh = std::max(1.0, std::floor(h * scale + 0.5));
            }
            if (rw * rh > maxPixels)
                tooMany();
            if (withoutEnlargement && (rw > w || rh > h))
                return {w, h};
            return {std::uint32_t(rw), std::uint32_t(rh)};
        };

        const unsigned threads = unsigned(os::usableCores());
        if (source == Format::Jpeg && target == Format::Jpeg && orientation == 1 && sizeOf(w, h) == std::pair(w, h) && !modulated) {
            out.reset(new std::string());
            recodeJpeg(data, size, quality, progressive, profileOf(data, size, source), *out, threads);
            return;
        }
        Pixels pixels;
        if (source == Format::Png) {
            decodePng(data, size, pixels);
        } else if (source == Format::Gif) {
            decodeGif(data, size, pixels);
        } else if (source == Format::Bmp) {
            decodeBmp(data, size, pixels);
        } else {
            // A JPEG that becomes smaller is decoded at the fewest eighths of its size that have the width and height asked for: the
            // whole picture never takes memory. (As in Bun the width stands for a height that is not given, and a placeholder has 100 of both.)
            int eighths = 8;
            const auto tw = mode == 2 ? 100 : std::uint32_t(resizeWidth), th = mode != 2 && resizeHeight > 0 ? std::uint32_t(resizeHeight) : tw;
            const auto covers = [&](std::uint64_t by) { return (w * by + 7) / 8 >= tw && (h * by + 7) / 8 >= th; };
            while (tw > 0 && eighths > 1 && covers(unsigned(eighths) - 1))
                --eighths;
            decodeJpeg(data, size, pixels, eighths, threads);
        }
        const std::string profile = mode == 1 ? profileOf(data, size, source) : std::string();
        std::string().swap(input);
        copy.reset();
        orient(pixels, orientation, threads);
        const auto [tw, th] = sizeOf(pixels.width, pixels.height);
        resize(pixels, tw, th, mode == 2 ? Filter::Box : filter, threads);
        if (mode == 1 && modulated)
            modulate(pixels, brightness, saturation, threads);
        out.reset(new std::string());
        if (mode == 2) {
            Pixels small;
            placeholder(pixels, small);
            encodePng(small, PngOptions(), std::string(), *out, threads);
            width = small.width;
            height = small.height;
            return;
        }
        width = pixels.width;
        height = pixels.height;
        if (target == Format::Jpeg)
            encodeJpeg(pixels, quality, progressive, profile, *out, threads);
        else
            encodePng(pixels, png, profile, *out, threads);
    }
};

// The memory that is kept for the next picture goes back when no picture used it for this long, or for twice as long.
constexpr std::chrono::seconds kIdle{1};
std::atomic<bool> waits{false};

void waitForIdle(Runtime& rt, std::shared_ptr<void> end)
{
    rt.loop().addTimer(kIdle, [&rt, end = std::move(end), seen = keptMemoryUses()] {
        if (keptMemoryUses() != seen)
            waitForIdle(rt, end);
    });
}

/// After a picture, on the thread of the loop.
void pictureDone(Runtime& rt)
{
    // (It goes back with the last timer: also when a worker ends before that.)
    if (keptMemoryUses() != 0 && !waits.exchange(true))
        waitForIdle(rt, std::shared_ptr<void>(nullptr, [](void*) { waits = false, forgetKeptMemory(); }));
}

void releaseString(void*, void* owner) { delete static_cast<std::string*>(owner); }

}  // namespace

void installImageNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("image", n);

    n.set("run", ctx.function("run", [&rt](CallInfo& ci) -> Value {
        auto job = std::make_shared<Job>();
        const bool now = !ci.arg(2).isFunction();
        if (ci.arg(0).isString()) {
            job->path = ci.arg(0).toString();
        } else {
            const Value::Bytes b = ci.arg(0).bytes();
            job->data = b.data, job->size = b.size;
            if (!now) {
                job->copy = large<std::uint8_t>(b.size);
                job->data = static_cast<const std::uint8_t*>(std::memcpy(job->copy.get(), b.data, b.size));
            }
        }
        const Value o = ci.arg(1);
        const auto number = [&o](std::uint32_t i) { return o.get(i).toDouble(); };
        Job& j = *job;
        j.mode = int(number(0));
        j.maxPixels = number(1);
        j.autoOrient = number(2) != 0;
        j.turns = int(number(3));
        j.flip = number(4) != 0;
        j.flop = number(5) != 0;
        j.resizeWidth = number(6);
        j.resizeHeight = number(7);
        j.inside = number(8) != 0;
        j.withoutEnlargement = number(9) != 0;
        j.filter = Filter(int(number(10)));
        j.modulated = number(11) != 0;
        j.brightness = number(12);
        j.saturation = number(13);
        j.format = int(number(14));
        j.quality = int(number(15));
        j.png.level = int(number(16));
        j.png.palette = number(17) != 0;
        j.png.colors = int(number(18));
        j.png.dither = number(19) != 0;
        j.progressive = number(20) != 0;

        const auto result = [&rt, job]() -> std::vector<Value> {
            script::Context& c = rt.context();
            pictureDone(rt);
            if (job->readError != 0)
                return {Value(double(job->readError))};
            if (job->code != nullptr)
                return {c.str(job->code), c.str(job->message)};
            Value bytes = Value::null();
            if (job->out) {
                // The engine takes the string's memory and frees it with the buffer.
                std::string* owner = job->out.get();
                const Value buffer = c.newArrayBuffer(&(*owner)[0], owner->size(), releaseString, owner);
                job->out.release();
                bytes = c.newUint8Array(buffer, 0, owner->size());
            }
            return {Value::null(), bytes, Value(double(job->width)), Value(double(job->height)),
                    c.str(nameOf(job->mode == 0 ? job->source : job->target))};
        };
        const Value cb = ci.arg(2);
        if (!cb.isFunction()) {
            job->run();
            return rt.context().array(result());
        }
        rt.runBlocking([job] { job->run(); }, [result, cb] { cb.call(result()); });
        return Value::undefined();
    }, 3));
}

}  // namespace pechka
