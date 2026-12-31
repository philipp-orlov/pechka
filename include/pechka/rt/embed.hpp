// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The JavaScript sources in the binary (js/**.js, made by cmake/embed.cmake), and the image of each one's compiled code
// (made by tools/mkimage.cpp at build time; libscript `Context::loadImage`).
#pragma once

#include <cstddef>
#include <string>
#include <string_view>
#include <vector>

namespace pechka {
namespace embed {

struct Source
{
    const char* name;
    const char* data;
    std::size_t size;
};
extern const Source kSources[];
extern const std::size_t kSourceCount;

/// The image of `kSources[i]` is `kImages[i]`; its size is 0 when the source has none.
struct Image
{
    const unsigned char* data;
    std::size_t size;
};
extern const Image kImages[];
/// The images of the engine's own JavaScript texts, `Intl` and `Temporal` (libscript `script::setBuiltinImage`); the
/// size is 0 when there is none.
extern const Image kIntlImage;
extern const Image kTemporalImage;

/// The name a source is compiled under.
inline std::string moduleName(const char* file) { return std::string("pechka:") + file; }

/// The parameters of the function a source is compiled as: `native` for the bootstrap, a CommonJS module with `native`
/// and `internal` for the rest, and the timers, so that a program that replaces the global ones changes no module.
inline const std::vector<std::string>& moduleParams(const char* file)
{
    static const std::vector<std::string> bootstrap = {"native"};
    static const std::vector<std::string> module = {"exports", "require", "module", "native", "internal", "setTimeout", "clearTimeout",
                                                    "setInterval", "clearInterval", "setImmediate", "clearImmediate", "queueMicrotask"};
    return std::string_view(file) == "internal/bootstrap.js" ? bootstrap : module;
}

}  // namespace embed
}  // namespace pechka
