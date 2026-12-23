// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The module graph of a bundle, walked in native code (match-bun.md T14-28): each file is read, printed and its
// specifiers resolved on a pool of threads, one work queue for the whole graph. The resolution is that of
// js/internal/loader.js (`resolve`), and the modules are numbered as js/bun/build.js numbers them, so the bundle is the
// same byte for byte. What this does not handle (a specifier that does not resolve, a file that does not print, a
// file of no known kind, `file://` specifiers) makes it give up; the bundler then takes its JavaScript way, which
// reports the error as before.
#pragma once

#include <cstdint>
#include <deque>
#include <string>
#include <string_view>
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
    bool pure = false;   ///< its package.json says `"sideEffects": false`: a bundle may leave it out when nothing of it is used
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

/// A module as tree shaking sees it (`shake`). The names are views of texts the caller keeps.
struct ShakeModule
{
    bool esm = false;   ///< an ES module: its exports are known before it runs
    bool pure = false;  ///< `BundleModule::pure`
    std::vector<long> deps;  ///< per request: a module's number, or -1 for an external module
    struct Export
    {
        std::string_view name;
        long request = -1;  ///< -1: a local binding
        std::string_view importName;  ///< `*` for `export * as name from`
    };
    std::vector<Export> exports;
    std::vector<std::uint32_t> stars;  ///< `export * from`: requests
    struct Import
    {
        std::uint32_t request = 0;
        std::string_view name;  ///< `*` for `import * as ns`
        /// `script::TranspileResult::ImportUse`.
        bool whole = false;
        std::vector<std::string_view> names;
    };
    std::vector<Import> imports;
    std::vector<long> loads;  ///< the modules of its require() and import() calls
    /// `script::TranspileResult::parts`: the code in parts, each with what it declares and reads. None: the code is
    /// one piece with an effect, which reads what `imports` say.
    const std::vector<script::TranspileResult::Part>* parts = nullptr;
    const std::uint32_t* partNames = nullptr;  ///< `script::TranspileResult::partNames`
    std::uint32_t names = 0;                   ///< `topLevelNames`

    /// The parts and the imports of a printed module.
    void take(const script::TranspileResult& printed);

    // ---- for the bundle's list of modules (`bundleRows`) ----
    bool async = false;     ///< the top level awaits
    std::string_view name;  ///< `BundleModule::name`
    const script::TranspileResult* printed = nullptr;  ///< its printed code; null: `text`
    std::string_view text;  ///< the code of a module that the bundler made itself (JSON, a text, a file's path)
    std::vector<std::string_view> externals;  ///< per request: the specifier of an external module (`deps` has -1)
    /// Its require() and import() calls, in order: the specifier as written, and what it loads (`loads` has the same).
    struct Load
    {
        std::string_view specifier;
        long module = -1;
        std::string_view external;
    };
    std::vector<Load> map;
};

/// What tree shaking leaves of a module.
struct ShakeVerdict
{
    bool live = false;  ///< in the bundle
    bool run = false;   ///< with its code; without, it only passes exports on
    std::vector<std::uint32_t> exports;  ///< the exports that stay: indexes in `ShakeModule::exports`
    std::vector<std::uint32_t> stars;    ///< the `export * from` requests that stay
    std::vector<char> deps;              ///< per request: whether the module still loads it
    std::vector<char> parts;             ///< per part of the code: whether it stays (empty: the code is one piece)
};

/// Tree shaking, as Bun does it.
/// By the statement: of an ES module that runs, a statement that only declares names (a function, a class, a variable
/// with a plain value) stays only when a statement that stays reads one of the names, or when it is an export in use.
/// An export is in use when a statement that stays imports it, takes the namespace or requires the module.
/// By the module: an ES module is in the bundle only when one of its exports is used, when it has no statement with an
/// effect or its package.json says `"sideEffects": false`. Of an `import * as ns` only the properties that the code
/// reads count, when it does no more with `ns` than read properties. A module that only passes used exports on
/// (`export ... from`), or only leads to modules with effects, stays without its code.
/// Module 0 is the entry: all of it is used.
std::vector<ShakeVerdict> shake(const std::vector<ShakeModule>& mods);

/// The modules of `bundleGraph` for `shake` and `bundleRows`: views of `mods`, which the caller keeps.
std::vector<ShakeModule> shakeModules(const std::vector<BundleModule>& mods);

/// The list of modules of a bundle: what `shake` leaves, numbered again, as the text of the bundle's runtime reads
/// it (js/bun/build.js). `pieces` together are that text; they are views of the printed codes and of `texts`.
struct BundleRows
{
    std::deque<std::string> texts;
    std::vector<std::string_view> pieces;
    std::size_t modules = 0;             ///< how many stay
    bool async = false;                  ///< one of them awaits at its top level
    std::vector<std::string> externals;  ///< the external modules that are imported, once each, in order
    bool requiresExternal = false;       ///< a require() or an import() names an external module
    std::vector<std::string> entryNames; ///< the names the entry exports (an ES module's, with those of `export *`)
};
void bundleRows(const std::vector<ShakeModule>& mods, const std::vector<ShakeVerdict>& verdicts, bool minify, BundleRows& out);

/// The graph from `entry`, its modules in the bundler's order (the entry first). False, with `why`, when it gives up.
bool bundleGraph(const std::string& entry, const BundleGraphOptions& options, std::vector<BundleModule>& out,
                 std::string& why);

/// Whether a source can have a call of import.meta.glob (the rule of `mayCall` in js/internal/import_glob.js): `import.meta`,
/// and the word `glob` at most 200 bytes after a word `meta`.
bool mayCallGlob(std::string_view source);

/// `source` of the file `path` with `prefix` in front (a pragma; after a `#!` line), printed as `transpile` does. False,
/// with `error`, when the file cannot be read or printed.
/// `text`: the source, when it is not the file's own. A file with calls of import.meta.glob fails with the error
/// "import.meta.glob": the bundler replaces them and gives the source.
bool transpileFile(const std::string& path, const std::string& prefix, const script::TranspileOptions& options,
                   script::TranspileResult& result, std::string& error, const std::string* text = nullptr);

}  // namespace pechka
