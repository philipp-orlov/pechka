// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A standalone executable (`pechka build --compile`): the pechka executable with a program appended to it.
//
// The file is the runner (a copy of pechka), then the payload, then a trailer of 56 bytes: the sizes of the runner and
// of each payload part, as little-endian 64-bit numbers, and the magic "PECHKA02". The payload parts follow each other
// in this order: the name, the bundle's source, the code image of the bundle (may be empty), the bundle's module
// description as JSON (empty when there is no image), the embedded files (for each: the size of its name, the name, the
// size of its bytes, the bytes; sizes as little-endian 64-bit numbers).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace pechka {
namespace standalone {

/// The root of the names a standalone program sees: Bun's `/$bunfs/root/`, so that `process.argv[1]` and
/// `import.meta.url` are the same as Bun's.
constexpr const char* kRoot = "/$bunfs/root/";

struct Payload
{
    std::string name;    ///< the program's name, under `kRoot`
    std::string source;  ///< the bundle, an ES module
    std::string image;   ///< `Assembly::serialize` of the bundle, or empty
    std::string info;    ///< the bundle's ModuleInfo as the loader reads it, JSON; empty when `image` is empty
    std::string files;   ///< the embedded files, packed (see above)
};

/// A payload as an executable holds it: views into the file, mapped read-only. Pages are read when they are touched,
/// and the code image is read in place (`Context::loadImage` with `bytesStay`), so a program costs the memory of what
/// it runs.
struct Program
{
    std::string_view name, source, image, info, files;
    Program() = default;
    Program(const Program&) = delete;
    Program& operator=(const Program&) = delete;
    ~Program();

    void* map = nullptr;
    std::size_t mapBytes = 0;
};

/// Read the payload of the executable at `path`. False when it has none (a plain pechka) or cannot be read.
/// `runnerBytes`, if given, receives the size of the runner (the whole file when there is no payload).
bool read(const char* path, Program& out, std::uint64_t* runnerBytes = nullptr);

/// Write a copy of the running executable's runner with `payload` appended to `outfile`, mode 0755. The error text, or
/// an empty string. `bytes` receives the size of the file.
std::string write(const std::string& outfile, const Payload& payload, std::uint64_t& bytes);

}  // namespace standalone
}  // namespace pechka
