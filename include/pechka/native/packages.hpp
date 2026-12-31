// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// What `pechka install` does with the files of a registry, on any thread.
#pragma once

#include <memory>
#include <string>
#include <string_view>

#include "script/script.hpp"

namespace pechka {

/// An npm packument with only what installing reads: a head line {"name", "dist-tags"}, then one line per version,
/// `version<TAB>{json}`. The package manager parses a version's line when it is chosen: a large packument costs no objects.
struct SlimManifest
{
    std::string text;
    std::string_view file;  ///< or the file with it, mapped
    std::size_t body = 0;   ///< where the version lines start

    SlimManifest() = default;
    SlimManifest(const SlimManifest&) = delete;
    SlimManifest& operator=(const SlimManifest&) = delete;
    ~SlimManifest() { close(); }
    std::string_view view() const noexcept { return file.data() ? file : std::string_view(text); }
    /// Gives its memory back: it is empty then.
    void close() noexcept;
};

/// The manifest that was written to `file`, or null. A large one is not read but mapped: a file of the cache is never written
/// again, another one takes its name.
std::unique_ptr<SlimManifest> openManifest(const std::string& file);

/// The slim manifest of the packument `json`, or null when that is not a JSON object. `more` goes into the head line, after
/// its last member (`,"name":value`).
std::unique_ptr<SlimManifest> slimManifest(std::string_view json, std::string_view more = {});

/// A handle for JavaScript that owns `m` (natives_core.cpp: `manifestHead` and the others read it).
script::Value manifestHandle(script::Context& ctx, std::unique_ptr<SlimManifest> m);

/// Unpacks `bytes` (gzip or plain tar) into `dir`. Files get the archive's mode, readable by all, as npm does. The message of
/// a fault, or empty.
std::string extractTarball(std::string_view bytes, const std::string& dir);

}  // namespace pechka
