// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The module graph of a bundle, walked in native code (match-bun.md T14-28): each file is read, printed and its
// specifiers resolved on a pool of threads, one work queue for the whole graph. The resolution is that of
// js/internal/loader.js (`resolve`), and the modules are numbered as js/bun/build.js numbers them, so the bundle is the
// same byte for byte. What this does not handle (a specifier that does not resolve, a file that does not print, a
// file of no known kind, `file://` specifiers) makes it give up; the bundler then takes its JavaScript way, which
// reports the error as before.
#pragma once

#include <string>
#include <vector>

#include "script/transpile.hpp"

namespace pechka {

struct BundleGraphOptions
{
    script::TranspileOptions transpile;  ///< form, minify, scriptParams, defines; `typescript` is set per file
    std::vector<std::string> importConditions, requireConditions;
    std::vector<std::string> externals;     ///< as `Bun.build`'s `external`: a name, a name's subpaths, or a `*` pattern
    std::vector<std::string> nodeBuiltins;  ///< names that resolve to `node:<name>`
    std::vector<std::string> bunBuiltins;   ///< names that resolve to themselves (`bun:sqlite`)
    std::vector<std::string> leafExtensions;  ///< files the bundler makes a module of itself (JSON, text, assets)
    bool production = false;  ///< no `@jsxDev` pragma
    std::string cwd, root;    ///< what a module's name is relative to (see BundleModule::name)
};

struct BundleModule
{
    std::string file;
    /// As the bundle names it: relative to `cwd`, or to `root` when that would start with `../`.
    std::string name;
    bool leaf = false;   ///< one of `leafExtensions`: not printed here
    script::TranspileResult result;  ///< of a code file
    /// Per request, require() and import() of the printed code, in its order: a module's number, or (with `number`
    /// negative) the specifier of an external module.
    struct Dep
    {
        long number = -1;
        std::string external;
    };
    std::vector<Dep> requests, requireCalls, dynamicImports;
};

/// The graph from `entry`, its modules in the bundler's order (the entry first). False, with `why`, when it gives up.
bool bundleGraph(const std::string& entry, const BundleGraphOptions& options, std::vector<BundleModule>& out,
                 std::string& why);

/// `source` of the file `path` with `prefix` in front (a pragma; after a `#!` line), printed as `transpile` does. False,
/// with `error`, when the file cannot be read or printed.
bool transpileFile(const std::string& path, const std::string& prefix, const script::TranspileOptions& options,
                   script::TranspileResult& result, std::string& error);

}  // namespace pechka
