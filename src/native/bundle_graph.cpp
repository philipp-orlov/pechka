// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "pechka/native/bundle_graph.hpp"
#include "pechka/rt/os.hpp"

#if defined(_WIN32)
#include <windows.h>
#else
#include <dirent.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>
#endif

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>
#include <unordered_map>
#include <unordered_set>

#include "json/json.hpp"
#include "jsonc.hpp"
#include "sys/fs.hpp"

namespace pechka {

namespace {

using json::Json;

/// What makes the walk give up; caught where a file is worked on.
struct Decline
{
    std::string why;
};

bool startsWith(std::string_view s, std::string_view p) { return s.size() >= p.size() && s.compare(0, p.size(), p) == 0; }
bool endsWith(std::string_view s, std::string_view p)
{
    return s.size() >= p.size() && s.compare(s.size() - p.size(), p.size(), p) == 0;
}

// ---- paths, as node:path does them for absolute paths ----

/// path.resolve(base, rel) for an absolute `base`: joined and normalized, no trailing slash.
std::string resolvePath(std::string_view base, std::string_view rel)
{
    std::string joined = !rel.empty() && rel[0] == '/' ? std::string(rel) : std::string(base) + "/" + std::string(rel);
    std::vector<std::string_view> parts;
    std::string_view rest = joined;
    while (!rest.empty()) {
        const std::size_t slash = rest.find('/');
        const std::string_view part = rest.substr(0, slash);
        rest = slash == std::string_view::npos ? std::string_view() : rest.substr(slash + 1);
        if (part.empty() || part == ".")
            continue;
        if (part == "..") {
            if (!parts.empty())
                parts.pop_back();
            continue;
        }
        parts.push_back(part);
    }
    std::string out;
    for (const std::string_view p : parts) {
        out += '/';
        out += p;
    }
    return out.empty() ? "/" : out;
}

/// path.relative(from, to) for absolute paths.
std::string relativePath(const std::string& from, const std::string& to)
{
    const auto segments = [](const std::string& p) {
        std::vector<std::string> out;
        const std::string normal = resolvePath("/", p);
        for (std::size_t at = 1; at < normal.size();) {
            const std::size_t slash = normal.find('/', at);
            out.push_back(normal.substr(at, slash == std::string::npos ? std::string::npos : slash - at));
            at = slash == std::string::npos ? normal.size() : slash + 1;
        }
        return out;
    };
    const std::vector<std::string> a = segments(from), b = segments(to);
    std::size_t common = 0;
    while (common < a.size() && common < b.size() && a[common] == b[common])
        ++common;
    std::string out;
    for (std::size_t i = common; i < a.size(); ++i)
        out += out.empty() ? ".." : "/..";
    for (std::size_t i = common; i < b.size(); ++i) {
        if (!out.empty())
            out += '/';
        out += b[i];
    }
    return out;
}

std::string dirname(const std::string& p)
{
    const std::size_t slash = p.rfind('/');
    return slash == std::string::npos || slash == 0 ? "/" : p.substr(0, slash);
}

std::string_view basename(std::string_view p)
{
    const std::size_t slash = p.rfind('/');
    return slash == std::string_view::npos ? p : p.substr(slash + 1);
}

/// path.extname, in lower case.
std::string extname(const std::string& p)
{
    const std::string_view base = basename(p);
    const std::size_t dot = base.rfind('.');
    if (dot == std::string_view::npos || dot == 0)
        return std::string();
    std::string ext(base.substr(dot));
    for (char& c : ext)
        if (c >= 'A' && c <= 'Z')
            c = char(c - 'A' + 'a');
    return ext;
}

bool readText(const std::string& file, std::string& out)
{
#if defined(_WIN32)
    return sys::fs::readFile(file.c_str(), out) == 0;
#else
    const int fd = ::open(file.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0)
        return false;
    // Read into the text itself, at the file's size: one read for a file that does not change meanwhile.
    struct stat st;
    const std::size_t size = ::fstat(fd, &st) == 0 && st.st_size > 0 ? std::size_t(st.st_size) : 0;
    const std::size_t start = out.size();
    std::size_t filled = 0;
    bool ok = true;
    for (;;) {
        if (size && filled == size)
            break;
        out.resize(start + filled + (size > filled ? size - filled : std::size_t(1) << 16));
        const ssize_t n = ::read(fd, &out[start + filled], out.size() - start - filled);
        if (n < 0 && errno == EINTR)
            continue;
        if (n <= 0) {
            ok = n == 0;
            break;
        }
        filled += std::size_t(n);
    }
    out.resize(start + filled);
    ::close(fd);
    return ok;
#endif
}

// ---- JSON values as JavaScript reads them ----

/// `o[key]` of a JSON object (the last of keys given twice, as JSON.parse keeps), or null for none.
const Json* member(const Json* o, std::string_view key)
{
    if (!o || !o->isObject())
        return nullptr;
    const Json* found = nullptr;
    for (const auto& [k, v] : o->asObject())
        if (k == key)
            found = &v;
    return found;
}

bool truthy(const Json* v)
{
    if (!v || v->isNull())
        return false;
    if (v->isBool())
        return v->asBool();
    if (v->isNumber())
        return v->asDouble() != 0 && v->asDouble() == v->asDouble();
    if (v->isString())
        return !v->asString().empty();
    return true;
}

const std::string* stringOf(const Json* v) { return v && v->isString() ? &v->asString() : nullptr; }

constexpr const char* kCode[] = {".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"};
constexpr const char* kTs[] = {".ts", ".mts", ".cts", ".tsx"};
constexpr const char* kExtensions[] = {".tsx", ".jsx", ".ts", ".mjs", ".js", ".cjs", ".json"};

template <std::size_t N>
bool oneOf(const std::string& s, const char* const (&list)[N])
{
    for (const char* e : list)
        if (s == e)
            return true;
    return false;
}

/// A specifier against a `Bun.build` external: the name, a subpath of it, or a pattern with `*`.
bool externalMatches(std::string_view spec, std::string_view pattern)
{
    if (pattern == spec)
        return true;
    if (pattern.find('*') == std::string_view::npos)
        return spec.size() > pattern.size() && startsWith(spec, pattern) && spec[pattern.size()] == '/';
    // `*` is any run of characters, the rest literal; the whole specifier must match.
    std::size_t s = 0, p = 0, starP = std::string_view::npos, starS = 0;
    while (s < spec.size()) {
        if (p < pattern.size() && pattern[p] == '*') {
            starP = p++;
            starS = s;
        } else if (p < pattern.size() && pattern[p] == spec[s]) {
            ++p;
            ++s;
        } else if (starP != std::string_view::npos) {
            p = starP + 1;
            s = ++starS;
        } else {
            return false;
        }
    }
    while (p < pattern.size() && pattern[p] == '*')
        ++p;
    return p == pattern.size();
}

/// The cores this process may run on (taskset, a container's limit): more threads than that only take turns.
std::size_t usableCores() { return os::usableCores(); }

class Graph
{
public:
    Graph(const BundleGraphOptions& o) : o_(o)
    {
        importConds_.insert(o.importConditions.begin(), o.importConditions.end());
        requireConds_.insert(o.requireConditions.begin(), o.requireConditions.end());
        nodeBuiltins_.insert(o.nodeBuiltins.begin(), o.nodeBuiltins.end());
        bunBuiltins_.insert(o.bunBuiltins.begin(), o.bunBuiltins.end());
        leaves_.insert(o.leafExtensions.begin(), o.leafExtensions.end());
    }

    bool run(const std::string& entry, std::vector<BundleModule>& out, std::string& why);

private:
    using Conds = std::unordered_set<std::string>;
    struct Node
    {
        BundleModule m;
        /// Per request, require() and import(): the node of the file it resolves to, or (with `external`) the
        /// specifier.
        struct Edge
        {
            std::string target;
            bool external = false;
            std::size_t node = 0;
        };
        std::vector<Edge> requests, requireCalls, dynamicImports;
        std::size_t bytes = 0;  ///< the file's size, for the order of the queue
    };

    // ---- the file system, as loader.js sees it while a bundle is made ----
    /// The names in a directory, sorted, their characters in one string.
    struct Listing
    {
        struct Entry
        {
            std::uint32_t at, size;
            int kind;  ///< 1 file, 2 directory, 0 look at it
        };
        std::string text;
        std::vector<Entry> entries;

        std::string_view name(const Entry& e) const { return std::string_view(text).substr(e.at, e.size); }
        void add(std::string_view name, int kind)
        {
            entries.push_back({std::uint32_t(text.size()), std::uint32_t(name.size()), kind});
            text += name;
        }
        void sort()
        {
            std::sort(entries.begin(), entries.end(), [this](const Entry& a, const Entry& b) { return name(a) < name(b); });
        }
        const Entry* find(std::string_view wanted) const
        {
            const auto it = std::lower_bound(entries.begin(), entries.end(), wanted,
                                             [this](const Entry& e, std::string_view w) { return name(e) < w; });
            return it != entries.end() && name(*it) == wanted ? &*it : nullptr;
        }
    };

    std::shared_ptr<const Listing> listingOf(const std::string& dir)
    {
        {
            std::lock_guard<std::mutex> lock(fsMutex_);
            const auto it = listings_.find(dir);
            if (it != listings_.end())
                return it->second;
        }
        std::shared_ptr<Listing> names;
#if defined(_WIN32)
        std::vector<sys::fs::DirEntry> entries;
        if (sys::fs::readDirectory(dir.c_str(), entries) == 0) {
            names = std::make_shared<Listing>();
            for (const sys::fs::DirEntry& e : entries)
                names->add(e.name, e.type == sys::fs::EntryType::File ? 1 : e.type == sys::fs::EntryType::Directory ? 2 : 0);
        }
#else
        if (DIR* d = ::opendir(dir.c_str())) {
            names = std::make_shared<Listing>();
            while (const dirent* e = ::readdir(d)) {
                if (e->d_name[0] == '.' && (e->d_name[1] == 0 || (e->d_name[1] == '.' && e->d_name[2] == 0)))
                    continue;
                names->add(e->d_name, e->d_type == DT_REG ? 1 : e->d_type == DT_DIR ? 2 : 0);
            }
            ::closedir(d);
        }
#endif
        if (names)
            names->sort();
        std::lock_guard<std::mutex> lock(fsMutex_);
        return listings_.emplace(dir, std::move(names)).first->second;
    }

    /// 0 missing, 1 file, 2 directory, 3 other (links followed).
    int kind(const std::string& p)
    {
        const std::size_t slash = p.rfind('/');
        if (slash != std::string::npos && slash > 0) {
            if (const std::shared_ptr<const Listing> names = listingOf(p.substr(0, slash))) {
                const Listing::Entry* const e = names->find(std::string_view(p).substr(slash + 1));
                if (!e)
                    return 0;
                if (e->kind != 0)
                    return e->kind;
            }
        }
#if defined(_WIN32)
        sys::fs::Stat st;
        if (sys::fs::stat(p.c_str(), st) != 0)
            return 0;
        return st.isFile() ? 1 : st.isDirectory() ? 2 : 3;
#else
        struct stat st;
        if (::stat(p.c_str(), &st) != 0)
            return 0;
        return S_ISREG(st.st_mode) ? 1 : S_ISDIR(st.st_mode) ? 2 : 3;
#endif
    }

    /// The package.json in `dir`, parsed (an object; another value counts as one with no keys), or null for none.
    std::shared_ptr<const Json> readPackageJson(const std::string& dir)
    {
        {
            std::lock_guard<std::mutex> lock(fsMutex_);
            const auto it = packages_.find(dir);
            if (it != packages_.end())
                return it->second;
        }
        std::shared_ptr<Json> pj;
        const std::string file = dir + "/package.json";
        if (kind(file) == 1) {
            std::string text, error;
            if (readText(file, text)) {
                pj = std::make_shared<Json>();
                if (!Json::parse(text, *pj, error))
                    throw Decline{file + ": " + error};
                if (!pj->isObject())
                    *pj = Json::object();
            }
        }
        std::lock_guard<std::mutex> lock(fsMutex_);
        return packages_.emplace(dir, std::move(pj)).first->second;
    }

    /// The nearest package.json above `dir` and its directory, or null.
    std::shared_ptr<const Json> packageScope(std::string dir, std::string& at)
    {
        for (;;) {
            if (basename(dir) == "node_modules")
                return nullptr;
            if (std::shared_ptr<const Json> pj = readPackageJson(dir)) {
                at = dir;
                return pj;
            }
            if (dir == "/")
                return nullptr;
            dir = dirname(dir);
        }
    }

    // ---- resolution, as loader.js `resolve` ----

    std::optional<std::string> tryFile(const std::string& p) { return kind(p) == 1 ? std::optional(p) : std::nullopt; }

    std::optional<std::string> tryExtensions(const std::string& p)
    {
        for (const char* ext : kExtensions)
            if (std::optional<std::string> f = tryFile(p + ext))
                return f;
        return std::nullopt;
    }

    std::optional<std::string> tryIndex(const std::string& dir) { return tryExtensions(dir + "/index"); }

    std::optional<std::string> tryDirectory(const std::string& dir, const Conds& conds)
    {
        if (const std::shared_ptr<const Json> pj = readPackageJson(dir)) {
            // As Bun's bundler: an import takes "module" before "main", require() takes "main" alone. (At run time "main" and
            // the index file come first.)
            const bool esm = conds.count("import") != 0;
            for (const char* field : {"module", "main"}) {
                if (!esm && std::string_view(field) == "module")
                    continue;
                const std::string* main = stringOf(member(pj.get(), field));
                if (!main || main->empty())
                    continue;
                const std::string p = resolvePath(dir, *main);
                if (std::optional<std::string> f = tryFile(p))
                    return f;
                if (std::optional<std::string> f = tryExtensions(p))
                    return f;
                if (kind(p) == 2)
                    if (std::optional<std::string> f = tryIndex(p))
                        return f;
            }
        }
        return tryIndex(dir);
    }

    std::optional<std::string> resolveFilePath(const std::string& p, const Conds& conds)
    {
        const int k = kind(p);
        if (k == 1)
            return p;
        if (std::optional<std::string> f = tryExtensions(p))
            return f;
        // `./a.js` written for a file that is `./a.ts`.
        const std::string ext = extOfCase(p);
        if (ext == ".js" || ext == ".jsx" || ext == ".mjs" || ext == ".cjs") {
            const std::string base = p.substr(0, p.size() - ext.size());
            if (ext == ".mjs") {
                if (std::optional<std::string> g = tryFile(base + ".mts"))
                    return g;
            } else if (ext == ".cjs") {
                if (std::optional<std::string> g = tryFile(base + ".cts"))
                    return g;
            } else {
                for (const char* alt : {".ts", ".tsx"})
                    if (std::optional<std::string> g = tryFile(base + alt))
                        return g;
            }
        }
        if (k == 2)
            return tryDirectory(p, conds);
        return std::nullopt;
    }

    /// path.extname without the change of case (loader.js compares it as written).
    static std::string extOfCase(const std::string& p)
    {
        const std::string_view base = basename(p);
        const std::size_t dot = base.rfind('.');
        return dot == std::string_view::npos || dot == 0 ? std::string() : std::string(base.substr(dot));
    }

    /// loader.js matchConditions: a string, null (the JSON value), or nothing (undefined).
    static const Json* matchConditions(const Json* target, const Conds& conds)
    {
        if (target->isString() || target->isNull())
            return target;
        if (target->isArray()) {
            for (const Json& t : target->asArray()) {
                const Json* r = matchConditions(&t, conds);
                if (r && !r->isNull())
                    return r;
            }
            return nullptr;
        }
        if (target->isObject()) {
            for (const auto& [key, value] : target->asObject()) {
                if (key == "default" || conds.count(key)) {
                    const Json* r = matchConditions(&value, conds);
                    if (r)
                        return r;
                }
            }
        }
        return nullptr;
    }

    static std::optional<std::string> asTarget(const Json* t)
    {
        return t && t->isString() ? std::optional(t->asString()) : std::nullopt;
    }

    /// loader.js resolveMap: the string target of `subpath` in an `exports` or `imports` map.
    static std::optional<std::string> resolveMap(const Json* map, const std::string& subpath, const Conds& conds)
    {
        bool sugar = map->isString() || map->isArray();
        if (map->isObject()) {
            sugar = true;
            for (const auto& [key, value] : map->asObject())
                if (!key.empty() && (key[0] == '.' || key[0] == '#'))
                    sugar = false;
        }
        if (sugar)
            return subpath == "." ? asTarget(matchConditions(map, conds)) : std::nullopt;
        if (!map->isObject())
            return std::nullopt;
        if (subpath.find('*') == std::string::npos)
            if (const Json* exact = member(map, subpath))
                return asTarget(matchConditions(exact, conds));
        std::string best, bestKey;
        for (const auto& [key, value] : map->asObject()) {
            const std::size_t star = key.find('*');
            if (star == std::string::npos)
                continue;
            const std::string_view prefix = std::string_view(key).substr(0, star), suffix = std::string_view(key).substr(star + 1);
            const long bestStar = bestKey.empty() ? -1 : long(bestKey.find('*'));
            if (startsWith(subpath, prefix) && subpath.size() >= key.size() && endsWith(subpath, suffix) &&
                (long(prefix.size()) > bestStar || (long(prefix.size()) == bestStar && key.size() > bestKey.size()))) {
                best = subpath.substr(prefix.size(), subpath.size() - prefix.size() - suffix.size());
                bestKey = key;
            }
        }
        if (!bestKey.empty()) {
            std::optional<std::string> target = asTarget(matchConditions(member(map, bestKey), conds));
            if (target) {
                std::string out;
                for (const char c : *target) {
                    if (c == '*')
                        out += best;
                    else
                        out += c;
                }
                return out;
            }
            return std::nullopt;
        }
        // The old folder form: "./dir/".
        for (const auto& [key, value] : map->asObject()) {
            if (endsWith(key, "/") && startsWith(subpath, key)) {
                if (std::optional<std::string> target = asTarget(matchConditions(&value, conds)))
                    return *target + subpath.substr(key.size());
            }
        }
        return std::nullopt;
    }

    std::optional<std::string> resolvePackage(const std::string& dir, const Json* pj, const std::string& subpath, const Conds& conds)
    {
        const Json* exports = member(pj, "exports");
        if (exports && !exports->isNull()) {
            if (std::optional<std::string> target = resolveMap(exports, subpath, conds))
                if (std::optional<std::string> f = resolveFilePath(resolvePath(dir, *target), conds))
                    return f;
            throw Decline{"Package subpath '" + subpath + "' is not defined by \"exports\" in " + dir + "/package.json"};
        }
        if (subpath == ".")
            return tryDirectory(dir, conds);
        return resolveFilePath(resolvePath(dir, subpath), conds);
    }

    // ---- "paths" and "baseUrl" of tsconfig.json, as loader.js readAliases, aliasesFor and resolveAlias ----

    struct Aliases
    {
        struct Path
        {
            std::string before, after;  ///< the name around its `*`
            bool star = false;
            std::vector<std::string> targets;
        };
        std::vector<Path> paths;  ///< the exact names first, then the longest beginning
        std::string base;         ///< what the targets are relative to
        std::string baseUrl;      ///< empty: none
    };
    /// What a config says, with those it extends under it.
    struct AliasConfig
    {
        std::optional<Json> paths;
        std::string pathsBase, baseUrl;
    };

    static bool isPathSpecifier(const std::string& s)
    {
        return startsWith(s, "./") || startsWith(s, "../") || s == "." || s == ".." || startsWith(s, "/");
    }

    bool readAliases(const std::string& file, std::unordered_set<std::string>& seen, AliasConfig& out)
    {
        if (seen.count(file))
            return false;
        const std::optional<Json> config = readConfigJson(file);
        if (!config || !config->isObject())
            return false;
        seen.insert(file);
        const std::string dir = dirname(file);
        const auto extend = [&](const Json& parent) {
            if (!parent.isString())
                throw Decline{file + ": \"extends\" is no text"};
            std::string p = parent.asString();
            if (isPathSpecifier(p)) {
                p = resolvePath(dir, p);
            } else {
                for (std::string d = dir;; d = dirname(d)) {
                    const std::string at = resolvePath(d, "node_modules/" + p);
                    if (kind(at) != 0 || kind(at + ".json") == 1) {
                        p = at;
                        break;
                    }
                    if (d == "/")
                        return;
                }
            }
            const int k = kind(p);
            AliasConfig from;
            if (!readAliases(k == 2 ? p + "/tsconfig.json" : k == 1 ? p : p + ".json", seen, from))
                return;
            if (from.paths) {
                out.paths = std::move(from.paths);
                out.pathsBase = from.pathsBase;
            }
            if (!from.baseUrl.empty())
                out.baseUrl = from.baseUrl;
        };
        if (const Json* parents = member(&*config, "extends")) {
            if (parents->isArray())
                for (const Json& parent : parents->asArray())
                    extend(parent);
            else
                extend(*parents);
        }
        const Json* o = member(&*config, "compilerOptions");
        if (const std::string* url = stringOf(member(o, "baseUrl")))
            out.baseUrl = resolvePath(dir, *url);
        if (const Json* paths = member(o, "paths"); paths && paths->isObject()) {
            out.paths = *paths;
            out.pathsBase = dir;
        }
        return true;
    }

    /// The aliases of the nearest tsconfig.json (or jsconfig.json) above `dir`, or null. A package has none.
    std::shared_ptr<const Aliases> aliasesFor(const std::string& dir)
    {
        {
            std::lock_guard<std::mutex> lock(fsMutex_);
            const auto it = aliases_.find(dir);
            if (it != aliases_.end())
                return it->second;
        }
        std::shared_ptr<const Aliases> found;
        if (basename(dir) != "node_modules") {
            const std::string file = resolvePath(dir, kind(resolvePath(dir, "tsconfig.json")) == 1 ? "tsconfig.json" : "jsconfig.json");
            if (kind(file) == 1) {
                AliasConfig config;
                std::unordered_set<std::string> seen;
                if (readAliases(file, seen, config) && (config.paths || !config.baseUrl.empty()))
                    found = aliasesOf(config);
            } else if (dir != "/") {
                found = aliasesFor(dirname(dir));
            }
        }
        std::lock_guard<std::mutex> lock(fsMutex_);
        return aliases_.emplace(dir, std::move(found)).first->second;
    }

    static std::shared_ptr<const Aliases> aliasesOf(const AliasConfig& config)
    {
        auto out = std::make_shared<Aliases>();
        out->base = config.baseUrl.empty() ? config.pathsBase : config.baseUrl;
        out->baseUrl = config.baseUrl;
        if (config.paths) {
            for (const auto& [name, targets] : config.paths->asObject()) {
                if (!targets.isArray())
                    continue;
                Aliases::Path path;
                const std::size_t star = name.find('*');
                path.star = star != std::string::npos;
                path.before = name.substr(0, star);
                if (path.star)
                    path.after = name.substr(star + 1);
                for (const Json& t : targets.asArray()) {
                    if (!t.isString())
                        throw Decline{"a target of \"paths\" that is no text"};
                    path.targets.push_back(t.asString());
                }
                out->paths.push_back(std::move(path));
            }
        }
        std::stable_sort(out->paths.begin(), out->paths.end(), [](const Aliases::Path& a, const Aliases::Path& b) {
            return a.star != b.star ? b.star : a.before.size() > b.before.size();
        });
        return out;
    }

    std::optional<std::string> resolveAlias(const Aliases& aliases, const std::string& specifier, const Conds& conds)
    {
        for (const Aliases::Path& path : aliases.paths) {
            if (path.star ? !(specifier.size() >= path.before.size() + path.after.size() && startsWith(specifier, path.before) &&
                              endsWith(specifier, path.after))
                          : specifier != path.before)
                continue;
            for (std::string target : path.targets) {
                if (const std::size_t at = target.find('*'); at != std::string::npos)
                    target.replace(at, 1, path.star ? specifier.substr(path.before.size(), specifier.size() - path.before.size() - path.after.size()) : std::string());
                if (std::optional<std::string> f = resolveFilePath(resolvePath(aliases.base, target), conds))
                    return f;
                if (!isPathSpecifier(target))
                    if (std::optional<std::string> f = builtinOf(target))
                        return f;
            }
            break;
        }
        if (aliases.baseUrl.empty())
            return std::nullopt;
        return resolveFilePath(resolvePath(aliases.baseUrl, specifier), conds);
    }

    // ---- links, as loader.js realOf ----

    /// The folder `dir` leads to over symbolic links.
    std::string realFolder(const std::string& dir)
    {
        {
            std::lock_guard<std::mutex> lock(fsMutex_);
            const auto it = realFolders_.find(dir);
            if (it != realFolders_.end())
                return it->second;
        }
        std::string real;
        if (sys::fs::realPath(dir.c_str(), real) != 0)
            real = dir;
        std::lock_guard<std::mutex> lock(fsMutex_);
        return realFolders_.emplace(dir, std::move(real)).first->second;
    }

    /// The file `file` leads to: a module is known by that name, and finds its own imports from there.
    std::string realOf(std::string file)
    {
        const std::string dir = dirname(file);
        const std::shared_ptr<const Listing> names = listingOf(dir);
        const Listing::Entry* const e = names ? names->find(basename(file)) : nullptr;
        if (e && e->kind == 1) {
            const std::string real = realFolder(dir);
            return real == dir ? file : resolvePath(real, basename(file));
        }
        std::string real;
        return sys::fs::realPath(file.c_str(), real) == 0 ? real : file;
    }

    /// The id of a builtin, or nothing.
    std::optional<std::string> builtinOf(const std::string& specifier) const
    {
        if (startsWith(specifier, "node:"))
            return nodeBuiltins_.count(specifier.substr(5)) ? std::optional(specifier) : std::nullopt;
        if (nodeBuiltins_.count(specifier))
            return "node:" + specifier;
        return bunBuiltins_.count(specifier) ? std::optional(specifier) : std::nullopt;
    }

    /// The file `specifier` names from `fromFile`, or a builtin's id (no slash in front).
    std::string resolve(const std::string& specifier, const std::string& fromFile, bool esm)
    {
        std::string id = resolveName(specifier, fromFile, esm);
        return id[0] == '/' ? realOf(std::move(id)) : id;
    }

    std::string resolveName(const std::string& specifier, const std::string& fromFile, bool esm)
    {
        if (std::optional<std::string> id = builtinOf(specifier))
            return *id;
        const std::string fromDir = dirname(fromFile);
        const Conds& conds = esm ? importConds_ : requireConds_;
        if (startsWith(specifier, "file://"))
            throw Decline{"a file:// specifier"};
        if (isPathSpecifier(specifier)) {
            if (std::optional<std::string> f = resolveFilePath(resolvePath(fromDir, specifier), conds))
                return *f;
            throw Decline{"cannot resolve " + specifier + " from " + fromFile};
        }
        if (const std::shared_ptr<const Aliases> aliases = aliasesFor(fromDir))
            if (std::optional<std::string> f = resolveAlias(*aliases, specifier, conds))
                return *f;
        if (startsWith(specifier, "#")) {
            std::string scopeDir;
            const std::shared_ptr<const Json> scope = packageScope(fromDir, scopeDir);
            const Json* imports = scope ? member(scope.get(), "imports") : nullptr;
            if (truthy(imports)) {
                if (std::optional<std::string> target = resolveMap(imports, specifier, conds)) {
                    if (startsWith(*target, "./")) {
                        if (std::optional<std::string> f = resolveFilePath(resolvePath(scopeDir, *target), conds))
                            return *f;
                    } else {
                        return resolveName(*target, scopeDir + "/package.json", esm);
                    }
                }
            }
            throw Decline{"cannot resolve " + specifier + " from " + fromFile};
        }
        std::string name, subpath;
        const std::size_t firstSlash = specifier.find('/');
        if (specifier[0] == '@') {
            const std::size_t second = firstSlash == std::string::npos ? std::string::npos : specifier.find('/', firstSlash + 1);
            name = second == std::string::npos ? specifier : specifier.substr(0, second);
            subpath = second == std::string::npos ? "." : "." + specifier.substr(second);
        } else {
            name = firstSlash == std::string::npos ? specifier : specifier.substr(0, firstSlash);
            subpath = firstSlash == std::string::npos ? "." : "." + specifier.substr(firstSlash);
        }
        // Itself, by its own name.
        std::string selfDir;
        if (const std::shared_ptr<const Json> self = packageScope(fromDir, selfDir)) {
            const std::string* selfName = stringOf(member(self.get(), "name"));
            if (selfName && *selfName == name && member(self.get(), "exports"))
                if (std::optional<std::string> r = resolvePackage(selfDir, self.get(), subpath, conds))
                    return *r;
        }
        for (std::string d = fromDir;; d = dirname(d)) {
            if (basename(d) != "node_modules") {
                const std::string dir = d + "/node_modules/" + name;  // ("//node_modules/x" at the root, as loader.js)
                if (kind(dir) == 2) {
                    const std::shared_ptr<const Json> pj = readPackageJson(dir);
                    if (std::optional<std::string> r = resolvePackage(dir, pj.get(), subpath, conds))
                        return *r;
                }
            }
            if (d == "/")
                break;
        }
        throw Decline{"cannot resolve " + specifier + " from " + fromFile};
    }

    // ---- JSX settings, as loader.js jsxPragmaFor ----

    /// tsconfig.json or jsconfig.json read as loader.js readConfigJson does (comments and trailing commas out), or
    /// nothing when it is not there or not JSON.
    static std::optional<Json> readConfigJson(const std::string& file)
    {
        std::string text;
        if (!readText(file, text))
            return std::nullopt;
        Json value;
        std::string error;
        if (!Json::parse(stripJsonc(text), value, error))
            return std::nullopt;
        return value;
    }

    std::string jsxPragmaFor(const std::string& dir)
    {
        {
            std::lock_guard<std::mutex> lock(fsMutex_);
            const auto it = pragmas_.find(dir);
            if (it != pragmas_.end())
                return it->second;
        }
        std::string pragma;
        std::optional<Json> config = readConfigJson(dir + "/tsconfig.json");
        if (!config || !truthy(&*config))
            config = readConfigJson(dir + "/jsconfig.json");
        if (config && truthy(&*config)) {
            const Json* given = member(&*config, "compilerOptions");
            const Json* o = given && truthy(given) && given->isObject() ? given : nullptr;
            const auto text = [&](const char* key) -> const std::string* {
                const Json* v = member(o, key);
                if (truthy(v) && !v->isString())
                    throw Decline{dir + ": a JSX setting that is not a string"};
                return truthy(v) ? &v->asString() : nullptr;
            };
            std::vector<std::string> words;
            const std::string* jsx = stringOf(member(o, "jsx"));
            const std::string* importSource = text("jsxImportSource");
            if (jsx && *jsx == "react") {
                words.push_back("@jsxRuntime classic");
                if (const std::string* f = text("jsxFactory"))
                    words.push_back("@jsx " + *f);
                if (const std::string* f = text("jsxFragmentFactory"))
                    words.push_back("@jsxFrag " + *f);
            } else if (importSource) {
                words.push_back("@jsxRuntime automatic");
            }
            if (importSource)
                words.push_back("@jsxImportSource " + *importSource);
            if (!words.empty()) {
                pragma = "/* ";
                for (std::size_t i = 0; i < words.size(); ++i)
                    pragma += (i ? " " : "") + words[i];
                pragma += " */";
            }
        } else {
            const std::string parent = dirname(dir);
            pragma = parent == dir ? std::string() : jsxPragmaFor(parent);
        }
        std::lock_guard<std::mutex> lock(fsMutex_);
        pragmas_.emplace(dir, pragma);
        return pragma;
    }

    /// Whether the nearest tsconfig.json may ask for TypeScript's old decorators ("extends" is not followed here).
    bool mayHaveOldDecorators(const std::string& dir)
    {
        for (std::string d = dir;; d = dirname(d)) {
            std::string text;
            if (readText(d + "/tsconfig.json", text) || readText(d + "/jsconfig.json", text))
                return text.find("\"experimentalDecorators\"") != std::string::npos || text.find("\"extends\"") != std::string::npos;
            if (dirname(d) == d)
                return false;
        }
    }

    // ---- the walk ----

    bool isExternal(const std::string& spec) const
    {
        for (const std::string& e : o_.externals)
            if (externalMatches(spec, e))
                return true;
        return false;
    }

    /// The file's node, made (and queued when it is code) the first time; a file of no known kind gives up.
    std::size_t add(const std::string& file)
    {
        std::lock_guard<std::mutex> lock(queueMutex_);
        if (const auto known = byFile_.find(file); known != byFile_.end())
            return known->second;
        const std::string ext = extname(file);
        const bool leaf = leaves_.count(ext) != 0;
        if (!leaf && !oneOf(ext, kCode))
            throw Decline{"no loader for " + file};
        auto node = std::make_unique<Node>();
        node->m.file = file;
        node->m.leaf = leaf;
        if (!leaf) {
            struct stat st;
            node->bytes = ::stat(file.c_str(), &st) == 0 ? std::size_t(st.st_size) : 0;
        }
        byFile_.emplace(file, nodes_.size());
        nodes_.push_back(std::move(node));
        if (!leaf) {
            // The largest waiting file first: a large one started last would be the walk's tail.
            const std::size_t index = nodes_.size() - 1, bytes = nodes_[index]->bytes;
            auto at = queue_.begin();
            while (at != queue_.end() && nodes_[*at]->bytes >= bytes)
                ++at;
            queue_.insert(at, index);
            // A thread more while files wait that no thread is free for, up to the cores: a small graph starts few.
            if (queue_.size() > idle_ && threads_.size() + 1 < maxThreads_)
                threads_.emplace_back([this] { worker(); });
            else
                ready_.notify_one();
        }
        return nodes_.size() - 1;
    }

    /// `optional`: a `require` only inside `try` or `catch` blocks; one that does not resolve is left for the run (Bun).
    Node::Edge edge(const std::string& spec, const std::string& from, bool esm, bool optional = false)
    {
        if (isExternal(spec))
            return {spec, true};
        std::string file;
        try {
            file = resolve(spec, from, esm);
        } catch (const Decline&) {
            if (!optional)
                throw;
            return {spec, true};
        }
        if (file.empty() || file[0] != '/')
            return {file, true};  // a builtin
        return {std::string(), false, add(file)};
    }

    void work(Node& n)
    {
        const std::string ext = extname(n.m.file);
        std::string prefix;
        if (ext == ".jsx" || ext == ".tsx") {
            prefix = jsxPragmaFor(dirname(n.m.file));
            if (!o_.production)
                prefix += "/* @jsxDev */";
        }
        script::TranspileOptions options = o_.transpile;
        options.typescript = oneOf(ext, kTs);
        std::string text;
        if (options.typescript && mayHaveOldDecorators(dirname(n.m.file)) && readText(n.m.file, text) && text.find('@') != std::string::npos)
            throw Decline{n.m.file + ": may have TypeScript's old decorators"};
        std::string error;
        if (!transpileFile(n.m.file, prefix, options, n.m.result, error))
            throw Decline{error};
        // (Only an ES module is ever left out: `shake`.)
        std::string at;
        std::shared_ptr<const Json> pj = n.m.result.info.isModule ? packageScope(dirname(n.m.file), at) : nullptr;
        // (A package.json inside a package that only gives the folder's "type" does not speak for the package.)
        while (pj && !member(pj.get(), "sideEffects") && !member(pj.get(), "name") && at != "/")
            pj = packageScope(dirname(at), at);
        if (pj) {
            const Json* effects = member(pj.get(), "sideEffects");
            n.m.pure = effects && effects->isBool() && !effects->asBool();
        }
        for (const script::ModuleInfo::Request& r : n.m.result.info.requests) {
            // (The attribute says how to read the file, not its name: the walk in JavaScript knows these.)
            if (r.type == "file" || r.type == "text")
                throw Decline{"an import with { type: \"" + r.type + "\" }"};
            n.requests.push_back(edge(r.specifier, n.m.file, true));
        }
        const std::vector<std::string>& optional = n.m.result.optionalRequires;
        for (const std::string& s : n.m.result.requireCalls)
            n.requireCalls.push_back(edge(s, n.m.file, false, std::find(optional.begin(), optional.end(), s) != optional.end()));
        for (const std::string& s : n.m.result.dynamicImports)
            n.dynamicImports.push_back(edge(s, n.m.file, true));
    }

    void worker()
    {
        for (;;) {
            Node* n;
            {
                std::unique_lock<std::mutex> lock(queueMutex_);
                ++idle_;
                ready_.wait(lock, [&] { return !queue_.empty() || busy_ == 0 || declined_; });
                --idle_;
                if (declined_ || queue_.empty())
                    return;
                n = nodes_[queue_.front()].get();
                queue_.pop_front();
                ++busy_;
            }
            try {
                work(*n);
            } catch (const Decline& d) {
                giveUp(d.why);
            } catch (const std::exception& e) {
                giveUp(e.what());
            }
            std::lock_guard<std::mutex> lock(queueMutex_);
            if (--busy_ == 0 && queue_.empty())
                ready_.notify_all();
        }
    }

    void giveUp(const std::string& why)
    {
        std::lock_guard<std::mutex> lock(queueMutex_);
        if (!declined_)
            why_ = why;
        declined_ = true;
        ready_.notify_all();
    }

    const BundleGraphOptions& o_;
    Conds importConds_, requireConds_;
    std::unordered_set<std::string> nodeBuiltins_, bunBuiltins_, leaves_;

    std::mutex fsMutex_;
    std::unordered_map<std::string, std::shared_ptr<const Listing>> listings_;
    std::unordered_map<std::string, std::shared_ptr<const Json>> packages_;
    std::unordered_map<std::string, std::string> pragmas_, realFolders_;
    std::unordered_map<std::string, std::shared_ptr<const Aliases>> aliases_;

    std::mutex queueMutex_;
    std::condition_variable ready_;
    std::deque<std::size_t> queue_;
    std::size_t busy_ = 0;
    std::size_t idle_ = 0;  ///< threads waiting for a file
    std::size_t maxThreads_ = usableCores();
    std::vector<std::thread> threads_;  ///< besides the calling one; started by `add`, under queueMutex_
    bool declined_ = false;
    std::string why_;
    std::vector<std::unique_ptr<Node>> nodes_;
    std::unordered_map<std::string, std::size_t> byFile_;
};

bool Graph::run(const std::string& entry, std::vector<BundleModule>& out, std::string& why)
{
    try {
        add(entry);
    } catch (const Decline& d) {
        why = d.why;
        return false;
    }
    worker();
    // (No thread is started once the calling one is done: the queue is empty and nothing is busy.)
    for (std::thread& t : threads_)
        t.join();
    if (declined_) {
        why = why_;
        return false;
    }
    // The numbers the JavaScript walk gives: in the order its rounds add the files, which is the order of a walk
    // breadth first over the modules in their number's order, each one's requests, then require()s, then import()s.
    std::vector<std::size_t> order{byFile_.at(entry)};
    std::vector<long> number(nodes_.size(), -1);
    number[order[0]] = 0;
    for (std::size_t i = 0; i < order.size(); ++i) {
        const Node& n = *nodes_[order[i]];
        for (const std::vector<Node::Edge>* edges : {&n.requests, &n.requireCalls, &n.dynamicImports}) {
            for (const Node::Edge& e : *edges) {
                if (!e.external && number[e.node] < 0) {
                    number[e.node] = long(order.size());
                    order.push_back(e.node);
                }
            }
        }
    }
    out.clear();
    out.reserve(order.size());
    for (const std::size_t at : order) {
        Node& n = *nodes_[at];
        // (A file below the working directory, as nearly every one is: its path from there on.)
        if (o_.cwd.size() > 1 && n.m.file.size() > o_.cwd.size() && n.m.file[o_.cwd.size()] == '/' && startsWith(n.m.file, o_.cwd))
            n.m.name = n.m.file.substr(o_.cwd.size() + 1);
        else
            n.m.name = relativePath(o_.cwd, n.m.file);
        if (startsWith(n.m.name, "../"))
            n.m.name = relativePath(o_.root, n.m.file);
        const auto deps = [&](const std::vector<Node::Edge>& edges, std::vector<BundleModule::Dep>& to) {
            for (const Node::Edge& e : edges)
                to.push_back(e.external ? BundleModule::Dep{-1, e.target} : BundleModule::Dep{number[e.node], {}});
        };
        deps(n.requests, n.m.requests);
        deps(n.requireCalls, n.m.requireCalls);
        deps(n.dynamicImports, n.m.dynamicImports);
        out.push_back(std::move(n.m));
    }
    return true;
}

}  // namespace

void ShakeModule::take(const script::TranspileResult& r)
{
    for (std::size_t b = 0; b < r.info.imports.size(); ++b) {
        Import use{r.info.imports[b].request, r.info.imports[b].name, true, {}};
        if (b < r.importUses.size()) {
            use.whole = r.importUses[b].whole;
            use.names.assign(r.importUses[b].names.begin(), r.importUses[b].names.end());
        }
        imports.push_back(std::move(use));
    }
    names = r.topLevelNames;
    parts = r.parts.empty() ? nullptr : &r.parts;
    partNames = r.partNames.data();
}

std::vector<ShakeVerdict> shake(const std::vector<ShakeModule>& mods)
{
    using Part = script::TranspileResult::Part;
    using Kind = Part::Kind;
    static const std::vector<Part> kNoParts;
    const auto partsOf = [](const ShakeModule& m) -> const std::vector<Part>& { return m.parts ? *m.parts : kNoParts; };
    struct State
    {
        bool run = false, all = false;
        bool chain = false;  // not run, but it leads to modules with effects
        // The exports asked for so far: all of the value, or these properties of it.
        struct Asked
        {
            bool whole = false;
            std::unordered_set<std::string_view> props;
        };
        std::unordered_map<std::string_view, Asked> names;
        std::vector<char> exports, stars, leads;     // used: by index, by request; requests that lead to effects
        std::vector<char> parts, needed;             // parts that stay; top-level names that are read
        // Per top-level name, the parts that declare it: those of name n are declared[first[n]] to declared[first[n + 1]].
        std::vector<std::uint32_t> first, declared;
    };
    std::vector<State> state(mods.size());
    for (std::size_t i = 0; i < mods.size(); ++i) {
        state[i].exports.assign(mods[i].exports.size(), 0);
        state[i].stars.assign(mods[i].deps.size(), 0);
    }
    // A module with an effect of its own runs when a module that runs imports it. (An ES module of a package with
    // "sideEffects": false has none, whatever its code.)
    const auto ownEffect = [&](std::size_t i) {
        const ShakeModule& m = mods[i];
        if (!m.esm)
            return true;
        if (m.pure)
            return false;
        if (!m.parts)
            return true;
        for (const Part& p : *m.parts)
            if (p.kind == Kind::Effect)
                return true;
        return false;
    };
    // Whether to import the module has an effect: its own, or that of a module it imports.
    std::vector<char> effect(mods.size(), 0);
    for (std::size_t i = 0; i < mods.size(); ++i)
        effect[i] = ownEffect(i);
    for (bool more = true; more;) {
        more = false;
        for (std::size_t i = 0; i < mods.size(); ++i) {
            if (effect[i] || mods[i].pure)
                continue;
            for (const long dep : mods[i].deps)
                if (dep >= 0 && effect[std::size_t(dep)])
                    effect[i] = more = true;
        }
    }
    const auto exportOf = [&](const ShakeModule& m, std::string_view name) -> long {
        for (std::size_t k = 0; k < m.exports.size(); ++k)
            if (m.exports[k].name == name)
                return long(k);
        return -1;
    };
    // Whether `name` may be an export of module `i`: only an ES module says so before it runs.
    std::vector<std::uint32_t> seen(mods.size(), 0);
    std::uint32_t round = 0;
    const std::function<bool(long, std::string_view)> mayExport = [&](long i, std::string_view name) {
        if (i < 0 || !mods[std::size_t(i)].esm)
            return true;
        if (seen[std::size_t(i)] == round)
            return false;
        seen[std::size_t(i)] = round;
        const ShakeModule& m = mods[std::size_t(i)];
        if (exportOf(m, name) >= 0)
            return true;
        for (const std::uint32_t r : m.stars)
            if (mayExport(m.deps[r], name))
                return true;
        return false;
    };
    // The work: a module and what is used of it. Reach: a module that runs imports it.
    enum class What { Reach, All, Name };
    using Props = std::vector<std::string_view>;
    struct Use
    {
        long module;
        What what;
        std::string_view name;
        const Props* props;  // Name: the properties read of the export's value; null: all of the value
    };
    std::vector<Use> work;
    std::deque<Props> propLists;  // those made here
    static const Props kNoProps;
    const auto use = [&](long dep, What what, std::string_view name = {}, const Props* props = nullptr) {
        if (dep >= 0)
            work.push_back(Use{dep, what, name, props});
    };
    // The namespace of `dep`, of which `props` are read (null: all of it).
    const auto useNamespace = [&](long dep, const Props* props) {
        if (!props)
            use(dep, What::All);
        else
            for (const std::string_view p : *props)
                use(dep, What::Name, p);
    };
    const auto useExport = [&](long dep, std::string_view name, const Props* props) {
        if (name == "*")
            useNamespace(dep, props);
        else
            use(dep, What::Name, name, props);
    };
    const auto read = [&](const ShakeModule& m, std::uint32_t import, bool whole, const Props& names) {
        const ShakeModule::Import& b = m.imports[import];
        if (whole || !names.empty())
            useExport(m.deps[b.request], b.name, whole ? nullptr : &names);
    };
    // Part `first` of module `i` stays, and with it the declarations of what it reads, and theirs.
    std::vector<std::uint32_t> pending;
    const auto keep = [&](std::size_t i, std::uint32_t first) {
        const ShakeModule& m = mods[i];
        State& s = state[i];
        pending.assign(1, first);
        while (!pending.empty()) {
            const std::uint32_t k = pending.back();
            pending.pop_back();
            if (s.parts[k])
                continue;
            s.parts[k] = 1;
            const Part& p = (*m.parts)[k];
            for (const Part::Import& r : p.imports) {
                // (The names as views, for the uses that pass them on.)
                const Props& names = r.whole || r.names.empty() ? kNoProps : propLists.emplace_back(r.names.begin(), r.names.end());
                read(m, r.import, r.whole, names);
            }
            for (std::uint32_t at = p.names + p.declares; at < p.names + p.declares + p.reads; ++at) {
                const std::uint32_t name = m.partNames[at];
                if (s.needed[name])
                    continue;
                s.needed[name] = 1;
                for (std::uint32_t d = s.first[name]; d < s.first[name + 1]; ++d)
                    pending.push_back(s.declared[d]);
            }
        }
    };
    const auto run = [&](std::size_t i) {
        State& s = state[i];
        if (s.run)
            return;
        s.run = true;
        const ShakeModule& m = mods[i];
        for (const long dep : m.deps)
            if (dep >= 0 && effect[std::size_t(dep)])
                use(dep, What::Reach);
        for (const long dep : m.loads)
            use(dep, What::All);
        if (!m.parts) {
            for (std::uint32_t b = 0; b < m.imports.size(); ++b)
                read(m, b, m.imports[b].whole, m.imports[b].names);
            return;
        }
        const std::vector<Part>& parts = *m.parts;
        s.parts.assign(parts.size(), 0);
        s.needed.assign(m.names, 0);
        s.first.assign(m.names + 2, 0);
        for (const Part& p : parts)
            for (std::uint32_t at = p.names; at < p.names + p.declares; ++at)
                ++s.first[m.partNames[at] + 2];
        for (std::uint32_t n = 2; n < s.first.size(); ++n)
            s.first[n] += s.first[n - 1];
        s.declared.resize(s.first.back());
        for (std::uint32_t k = 0; k < parts.size(); ++k)
            for (std::uint32_t at = parts[k].names; at < parts[k].names + parts[k].declares; ++at)
                s.declared[s.first[m.partNames[at] + 1]++] = k;
        for (std::uint32_t k = 0; k < parts.size(); ++k)
            if (parts[k].kind == Kind::Fixed || parts[k].kind == Kind::Effect)
                keep(i, k);
    };
    // The local export `k` of module `i` is used (`props` of its value): the module runs, and the export's entry stays.
    const auto useLocal = [&](std::size_t i, std::size_t k, const Props* props) {
        run(i);
        const ShakeModule& m = mods[i];
        const std::vector<Part>& parts = partsOf(m);
        for (std::uint32_t p = 0; p < parts.size(); ++p) {
            if (parts[p].kind == Kind::Export && parts[p].exported == k)
                keep(i, p);
            // `export default binding`: what is read is the binding's.
            if (parts[p].alias >= 0 && m.exports[k].name == "default") {
                const ShakeModule::Import& b = m.imports[std::size_t(parts[p].alias)];
                useExport(m.deps[b.request], b.name, props);
            }
        }
    };
    if (!mods.empty())
        work.push_back(Use{0, What::All, {}, nullptr});
    while (!work.empty()) {
        const Use u = work.back();
        work.pop_back();
        const std::size_t i = std::size_t(u.module);
        const ShakeModule& m = mods[i];
        State& s = state[i];
        if (u.what == What::All || ownEffect(i)) {
            run(i);
        } else if (effect[i] && !s.chain && !s.run) {
            s.chain = true;
            s.leads.assign(m.deps.size(), 0);
            for (std::size_t r = 0; r < m.deps.size(); ++r) {
                if (m.deps[r] >= 0 && effect[std::size_t(m.deps[r])]) {
                    s.leads[r] = 1;
                    use(m.deps[r], What::Reach);
                }
            }
        }
        if (!m.esm || u.what == What::Reach || s.all)
            continue;
        if (u.what == What::All) {
            s.all = true;
            for (std::size_t k = 0; k < m.exports.size(); ++k) {
                if (m.exports[k].request >= 0)
                    useExport(m.deps[std::size_t(m.exports[k].request)], m.exports[k].importName, nullptr);
                else
                    useLocal(i, k, nullptr);
            }
            for (const std::uint32_t r : m.stars)
                use(m.deps[r], What::All);
            continue;
        }
        // Only what was not asked of this export before.
        const Props* props = u.props;
        {
            const bool first = s.names.find(u.name) == s.names.end();
            State::Asked& asked = s.names[u.name];
            if (asked.whole)
                continue;
            if (!props) {
                asked.whole = true;
            } else {
                Props fresh;
                for (const std::string_view p : *props)
                    if (asked.props.insert(p).second)
                        fresh.push_back(p);
                if (fresh.empty() && !first)
                    continue;
                props = &propLists.emplace_back(std::move(fresh));
            }
        }
        const long k = exportOf(m, u.name);
        if (k >= 0) {
            const ShakeModule::Export& e = m.exports[std::size_t(k)];
            if (e.request < 0) {
                useLocal(i, std::size_t(k), props);
                continue;
            }
            s.exports[std::size_t(k)] = 1;
            useExport(m.deps[std::size_t(e.request)], e.importName, props);
        } else if (u.name != "default") {
            for (const std::uint32_t r : m.stars) {
                ++round;
                seen[i] = round;
                if (!mayExport(m.deps[r], u.name))
                    continue;
                s.stars[r] = 1;
                use(m.deps[r], What::Name, u.name, props);
            }
        }
    }
    std::vector<ShakeVerdict> out(mods.size());
    for (std::size_t i = 0; i < mods.size(); ++i) {
        const State& s = state[i];
        out[i].run = s.run;
        out[i].live = s.run || s.chain || std::find(s.exports.begin(), s.exports.end(), 1) != s.exports.end() ||
                      std::find(s.stars.begin(), s.stars.end(), 1) != s.stars.end();
    }
    for (std::size_t i = 0; i < mods.size(); ++i) {
        const ShakeModule& m = mods[i];
        const State& s = state[i];
        ShakeVerdict& v = out[i];
        if (!v.live)
            continue;
        const auto stays = [&](long dep) { return dep < 0 || out[std::size_t(dep)].live; };
        // A module that does not run loads only what its used exports come from, and what leads to effects.
        v.deps.assign(m.deps.size(), 0);
        for (std::size_t r = 0; r < m.deps.size(); ++r)
            v.deps[r] = (s.run || (s.chain && s.leads[r])) && stays(m.deps[r]);
        for (std::size_t k = 0; k < m.exports.size(); ++k) {
            const long r = m.exports[k].request;
            if (r >= 0) {
                if (!(s.all || s.exports[k]) || !stays(m.deps[std::size_t(r)]))
                    continue;
                v.deps[std::size_t(r)] = 1;
            } else {
                if (!s.run)
                    continue;
                // (Its entry in the code went too.)
                const std::vector<Part>& parts = partsOf(m);
                bool entry = parts.empty();
                for (std::uint32_t p = 0; p < parts.size(); ++p)
                    entry = entry || (parts[p].kind == Kind::Export && parts[p].exported == k && s.parts[p]);
                if (!entry)
                    continue;
            }
            v.exports.push_back(std::uint32_t(k));
        }
        for (const std::uint32_t r : m.stars) {
            if (!(s.all || s.stars[r]) || !stays(m.deps[r]))
                continue;
            v.stars.push_back(r);
            v.deps[r] = 1;
        }
        if (s.run)
            v.parts = s.parts;
    }
    return out;
}

std::vector<ShakeModule> shakeModules(const std::vector<BundleModule>& mods)
{
    std::vector<ShakeModule> out(mods.size());
    for (std::size_t i = 0; i < mods.size(); ++i) {
        const BundleModule& m = mods[i];
        const script::TranspileResult& r = m.result;
        ShakeModule& s = out[i];
        s.esm = !m.leaf && r.info.isModule;
        s.pure = m.pure;
        s.async = r.info.isAsync;
        s.name = m.name;
        for (const BundleModule::Dep& d : m.requests) {
            s.deps.push_back(d.number);
            s.externals.push_back(d.external);
        }
        for (const script::ModuleInfo::Export& e : r.info.exports)
            s.exports.push_back({e.name, e.request == script::ModuleInfo::kLocal ? -1 : long(e.request), e.importName});
        s.stars = r.info.starExports;
        if (!m.leaf) {
            s.take(r);
            s.printed = &r;
        }
        for (std::size_t k = 0; k < m.requireCalls.size(); ++k)
            s.map.push_back({r.requireCalls[k], m.requireCalls[k].number, m.requireCalls[k].external});
        for (std::size_t k = 0; k < m.dynamicImports.size(); ++k)
            s.map.push_back({r.dynamicImports[k], m.dynamicImports[k].number, m.dynamicImports[k].external});
        for (const ShakeModule::Load& l : s.map)
            s.loads.push_back(l.module);
    }
    return out;
}

namespace {

/// `text` as JSON.stringify writes a string.
void quoteInto(std::string& out, std::string_view text)
{
    static const char kDigits[] = "0123456789abcdef";
    out += '"';
    for (const char c : text) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (static_cast<unsigned char>(c) < 0x20) {
                    out += "\\u00";
                    out += kDigits[(c >> 4) & 0xF];
                    out += kDigits[c & 0xF];
                } else {
                    out += c;
                }
        }
    }
    out += '"';
}

}  // namespace

void bundleRows(const std::vector<ShakeModule>& mods, const std::vector<ShakeVerdict>& verdicts, bool minify, BundleRows& out)
{
    // The numbers of the modules that stay.
    std::vector<long> number(mods.size(), -1);
    for (std::size_t i = 0; i < mods.size(); ++i)
        if (verdicts[i].live)
            number[i] = long(out.modules++);
    // A dep as the runtime reads it: a module's number, an external module's specifier, or null for one left out.
    const auto dep = [&](std::string& to, long module, std::string_view external) {
        if (module < 0)
            quoteInto(to, external);
        else if (number[std::size_t(module)] < 0)
            to += "null";
        else
            to += std::to_string(number[std::size_t(module)]);
    };
    const auto external = [&](std::string_view spec) {
        if (std::find(out.externals.begin(), out.externals.end(), spec) == out.externals.end())
            out.externals.emplace_back(spec);
    };
    std::string row;  // the text since the last printed code
    constexpr std::size_t kWritten = std::size_t(-1);
    std::unordered_map<std::string_view, std::size_t> lastOf;  // a specifier of a module: where it is written last
    const auto flush = [&] {
        if (!row.empty())
            out.pieces.push_back(out.texts.emplace_back(std::move(row)));
        row.clear();
    };
    for (std::size_t i = 0; i < mods.size(); ++i) {
        const ShakeModule& m = mods[i];
        const ShakeVerdict& v = verdicts[i];
        if (!v.live)
            continue;
        if (!minify) {
            row += "// ";
            row += m.name;
            row += '\n';
        }
        row += m.esm ? "[0, " : "[1, ";
        if (!v.run) {
            row += "null";  // it only passes exports on
        } else if (!m.printed) {
            row += m.text;
        } else {
            // The parts of the printed code that stay, without its last line feed.
            flush();
            const std::string_view code = m.printed->code;
            const std::size_t first = out.pieces.size();
            if (v.parts.empty())
                out.pieces.push_back(code);
            for (std::size_t k = 0; k < v.parts.size(); ++k)
                if (v.parts[k])
                    out.pieces.push_back(code.substr(m.printed->parts[k].begin, m.printed->parts[k].end - m.printed->parts[k].begin));
            if (out.pieces.size() > first && !out.pieces.back().empty() && out.pieces.back().back() == '\n')
                out.pieces.back().remove_suffix(1);
        }
        // deps, exports, stars, imports, isAsync, map: those that are empty at the end are left out (the runtime fills
        // them in).
        std::string rest[6];
        rest[0] = "[";
        for (std::size_t r = 0; r < m.deps.size(); ++r) {
            if (r)
                rest[0] += ',';
            if (!v.deps[r]) {
                rest[0] += "null";
                continue;
            }
            dep(rest[0], m.deps[r], m.externals[r]);
            if (m.deps[r] < 0)
                external(m.externals[r]);
        }
        rest[0] += ']';
        rest[1] = "[";
        for (const std::uint32_t k : v.exports) {
            if (rest[1].size() > 1)
                rest[1] += ',';
            quoteInto(rest[1], m.exports[k].name);
            rest[1] += ',' + std::to_string(m.exports[k].request) + ',';
            quoteInto(rest[1], m.exports[k].importName);
        }
        rest[1] += ']';
        rest[2] = "[";
        for (const std::uint32_t r : v.stars)
            rest[2] += (rest[2].size() > 1 ? "," : "") + std::to_string(r);
        rest[2] += ']';
        rest[3] = "[";
        if (v.run)
            for (const ShakeModule::Import& b : m.imports)
                rest[3] += (rest[3].size() > 1 ? "," : "") + std::to_string(b.request);
        rest[3] += ']';
        rest[4] = v.run && m.async ? "1" : "0";
        out.async = out.async || (v.run && m.async);
        rest[5] = "{";
        if (v.run) {
            // (A specifier written twice keeps its first place and its last value, as a property of an object does.)
            lastOf.clear();
            for (std::size_t k = 0; k < m.map.size(); ++k)
                lastOf[m.map[k].specifier] = k;
            for (std::size_t k = 0; k < m.map.size(); ++k) {
                std::size_t& place = lastOf[m.map[k].specifier];
                const std::size_t value = place;
                if (value == kWritten)
                    continue;
                place = kWritten;
                if (m.map[value].module < 0)
                    out.requiresExternal = true;
                if (rest[5].size() > 1)
                    rest[5] += ',';
                quoteInto(rest[5], m.map[k].specifier);
                rest[5] += ':';
                dep(rest[5], m.map[value].module, m.map[value].external);
            }
        }
        rest[5] += '}';
        std::size_t count = 6;
        while (count && (rest[count - 1] == "[]" || rest[count - 1] == "0" || rest[count - 1] == "{}"))
            --count;
        row += ", 0";
        for (std::size_t k = 0; k < count; ++k) {
            row += ", ";
            row += rest[k];
        }
        row += minify ? "]," : "],\n";
    }
    flush();
    // The names the entry exports, known before it runs.
    std::vector<char> seen(mods.size(), 0);
    const std::function<void(std::size_t, bool)> names = [&](std::size_t i, bool star) {
        if (seen[i] || !mods[i].esm || !verdicts[i].live)
            return;
        seen[i] = 1;
        for (const std::uint32_t k : verdicts[i].exports) {
            const std::string_view name = mods[i].exports[k].name;
            if ((!star || name != "default") && std::find(out.entryNames.begin(), out.entryNames.end(), name) == out.entryNames.end())
                out.entryNames.emplace_back(name);
        }
        for (const std::uint32_t r : verdicts[i].stars)
            if (mods[i].deps[r] >= 0)
                names(std::size_t(mods[i].deps[r]), true);
    };
    if (!mods.empty())
        names(0, false);
}

bool mayCallGlob(std::string_view source)
{
    constexpr std::size_t kNone = std::string_view::npos;
    const auto inWord = [source](std::size_t at) { return at < source.size() && (std::isalnum(static_cast<unsigned char>(source[at])) || source[at] == '_'); };
    // The next `word` that is no part of a longer one.
    const auto find = [&](std::string_view word, std::size_t from) {
        std::size_t at = source.find(word, from);
        while (at != kNone && ((at > 0 && inWord(at - 1)) || inWord(at + word.size())))
            at = source.find(word, at + 1);
        return at;
    };
    const auto skipSpace = [source](std::size_t at) {
        while (at < source.size() && std::isspace(static_cast<unsigned char>(source[at])))
            ++at;
        return at;
    };
    std::size_t glob = find("glob", 0);
    bool follows = false;
    for (std::size_t meta = find("meta", 0); meta != kNone && glob != kNone && !follows; meta = find("meta", meta + 4)) {
        if (glob < meta + 4)
            glob = find("glob", meta + 4);
        follows = glob != kNone && glob - (meta + 4) <= 200;
    }
    if (!follows)
        return false;
    for (std::size_t at = find("import", 0); at != kNone; at = find("import", at + 6)) {
        const std::size_t dot = skipSpace(at + 6);
        if (dot < source.size() && source[dot] == '.') {
            const std::size_t meta = skipSpace(dot + 1);
            if (source.compare(meta, 4, "meta") == 0 && !inWord(meta + 4))
                return true;
        }
    }
    return false;
}

bool transpileFile(const std::string& path, const std::string& prefix, const script::TranspileOptions& options,
                   script::TranspileResult& result, std::string& error, const std::string* text)
{
    std::string source = prefix;
    if (text) {
        source += *text;
    } else if (!readText(path, source)) {
        error = "cannot read " + path;
        return false;
    } else if (mayCallGlob(source)) {
        error = "import.meta.glob";
        return false;
    }
    if (!prefix.empty() && source.compare(prefix.size(), 2, "#!") == 0) {
        // A #! line stays first: the prefix goes after it.
        const std::size_t eol = source.find('\n', prefix.size());
        const std::size_t end = eol == std::string::npos ? source.size() : eol;
        source = source.substr(prefix.size(), end - prefix.size()) + prefix + source.substr(end);
    }
    try {
        result = script::transpileOwned(std::move(source), path, options);
    } catch (const std::exception& e) {
        error = e.what();
        return false;
    }
    return true;
}

bool bundleGraph(const std::string& entry, const BundleGraphOptions& options, std::vector<BundleModule>& out,
                 std::string& why)
{
#if defined(_WIN32)
    // The walk's paths are POSIX paths ("/" the root, "/" between the parts): on Windows the bundler walks the graph
    // itself, through node:path.
    (void)entry, (void)options, (void)out;
    why = "the native walk takes POSIX paths";
    return false;
#endif
    return Graph(options).run(entry, out, why);
}

}  // namespace pechka
