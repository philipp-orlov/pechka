// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The slim manifest of a package (packages.hpp). The text of a packument is walked once and the values that are wanted are
// copied from it, with no tree made: typescript's is 9 MB of 400,000 values, and a project asks for hundreds of packuments.
#include "pechka/native/packages.hpp"

#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <cstdio>
#include <cstring>
#include <iterator>

namespace pechka {

namespace {

bool isSpace(char c) noexcept { return c == ' ' || c == '\n' || c == '\t' || c == '\r'; }

/// A place in a JSON text. `ok` is false after a text that ends too early or has something else than was asked for.
struct JsonWalk
{
    const char* p;
    const char* end;
    bool ok = true;

    explicit JsonWalk(std::string_view text) noexcept : p(text.data()), end(text.data() + text.size()) {}
    /// The next character that is not white space, or 0 at the end.
    char peek() noexcept
    {
        while (p != end && isSpace(*p))
            ++p;
        return p == end ? '\0' : *p;
    }
    bool take(char c) noexcept
    {
        if (peek() != c || !ok)
            return ok = false;
        ++p;
        return true;
    }
    /// The string here, between its quotes and as it is written.
    std::string_view string() noexcept
    {
        if (!take('"'))
            return {};
        const char* const from = p;
        while (const char* q = static_cast<const char*>(std::memchr(p, '"', std::size_t(end - p)))) {
            const char* escape = q;
            while (escape != from && escape[-1] == '\\')
                --escape;
            p = q + 1;
            if ((q - escape) % 2 == 0)
                return {from, std::size_t(q - from)};
        }
        ok = false;
        return {};
    }
    /// The value here, as it is written.
    std::string_view value() noexcept
    {
        peek();
        const char* const from = p;
        std::size_t depth = 0;
        while (ok) {
            const char c = peek();
            if (c == '"') {
                string();
            } else if (c == '{' || c == '[') {
                ++p;
                ++depth;
                continue;
            } else if ((c == '}' || c == ']') && depth) {
                ++p;
                --depth;
            } else if ((c == ',' || c == ':') && depth) {
                ++p;
                continue;
            } else {
                const char* const word = p;
                while (p != end && !isSpace(*p) && !std::strchr(",:{}[]\"", *p))
                    ++p;
                ok = p != word;
            }
            if (!depth)
                return {from, std::size_t(p - from)};
        }
        return {};
    }
    /// `member(name, *this)` for each member of the object here; it takes the value.
    template <class F>
    void object(F&& member)
    {
        if (!take('{'))
            return;
        if (peek() == '}') {
            ++p;
            return;
        }
        do {
            const std::string_view name = string();
            if (take(':'))
                member(name);
        } while (ok && peek() == ',' && take(','));
        take('}');
    }
};

/// Appends a JSON value with no white space around its parts: a line of the manifest is one version.
void appendCompact(std::string& out, std::string_view value)
{
    JsonWalk w(value);
    while (const char c = w.peek()) {
        const char* const from = w.p;
        if (c == '"')
            w.string();
        else
            ++w.p;
        out.append(from, w.p);
    }
}

}  // namespace

void SlimManifest::close() noexcept
{
#if !defined(_WIN32)
    if (file.data())
        ::munmap(const_cast<char*>(file.data()), file.size());
#endif
    file = {};
    std::string().swap(text);
    body = 0;
}

std::unique_ptr<SlimManifest> openManifest(const std::string& path)
{
    auto m = std::make_unique<SlimManifest>();
#if !defined(_WIN32)  // (there a mapped file cannot be replaced)
    const int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0)
        return nullptr;
    struct stat st;
    if (::fstat(fd, &st) == 0 && st.st_size >= 32768) {
        void* const map = ::mmap(nullptr, std::size_t(st.st_size), PROT_READ, MAP_PRIVATE, fd, 0);
        if (map != MAP_FAILED)
            m->file = std::string_view(static_cast<const char*>(map), std::size_t(st.st_size));
    }
    FILE* const f = m->file.data() ? nullptr : ::fdopen(fd, "rb");
    if (!f)
        ::close(fd);
#else
    FILE* const f = std::fopen(path.c_str(), "rb");
#endif
    if (f) {
        char chunk[65536];
        for (std::size_t got; (got = std::fread(chunk, 1, sizeof chunk, f)) > 0;)
            m->text.append(chunk, got);
        std::fclose(f);
    }
    const std::size_t nl = m->view().find('\n');
    if (nl == std::string_view::npos)
        return nullptr;
    m->body = nl + 1;
    return m;
}

std::unique_ptr<SlimManifest> slimManifest(std::string_view json, std::string_view more)
{
    static constexpr std::string_view kFields[] = {"dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta",
                                                   "bin", "os", "cpu"};
    constexpr std::size_t kCount = std::size(kFields);
    auto made = std::make_unique<SlimManifest>();
    std::string_view name, tags;
    std::string& lines = made->text;
    std::vector<std::pair<std::size_t, std::size_t>> spans;
    lines.reserve(json.size() / 8 + 256);
    JsonWalk w(json);
    w.object([&](std::string_view key) {
        if (key == "name") {
            name = w.value();
        } else if (key == "dist-tags") {
            tags = w.value();
        } else if (key == "versions" && w.peek() == '{') {
            w.object([&](std::string_view version) {
                if (w.peek() != '{') {
                    w.value();
                    return;
                }
                std::string_view tarball, integrity, fields[kCount];
                bool script = false;
                w.object([&](std::string_view field) {
                    if (field == "dist" && w.peek() == '{') {
                        w.object([&](std::string_view part) {
                            const std::string_view v = w.value();
                            if (part == "tarball")
                                tarball = v;
                            else if (part == "integrity")
                                integrity = v;
                        });
                        return;
                    }
                    const std::string_view v = w.value();
                    if (field == "hasInstallScript")
                        script = v == "true";
                    for (std::size_t i = 0; i < kCount; ++i)
                        if (field == kFields[i])
                            fields[i] = v;
                });
                const std::size_t from = lines.size();
                lines.append(version).append("\t{\"dist\":{");
                if (!tarball.empty())
                    appendCompact(lines.append("\"tarball\":"), tarball);
                if (!integrity.empty())
                    appendCompact(lines.append(tarball.empty() ? "\"integrity\":" : ",\"integrity\":"), integrity);
                lines += '}';
                for (std::size_t i = 0; i < kCount; ++i)
                    if (!fields[i].empty())
                        appendCompact(lines.append(",\"").append(kFields[i]).append("\":"), fields[i]);
                lines.append(script ? ",\"hasInstallScript\":true}\n" : "}\n");
                spans.emplace_back(from, lines.size() - from);
            });
        } else {
            w.value();
        }
    });
    if (!w.ok || w.peek())
        return nullptr;
    std::string out;
    out.reserve(tags.size() + 256 + lines.size());
    out += '{';
    if (!name.empty())
        appendCompact(out.append("\"name\":"), name);
    if (!tags.empty())
        appendCompact(out.append(name.empty() ? "\"dist-tags\":" : ",\"dist-tags\":"), tags);
    out.append(out.size() == 1 && !more.empty() ? more.substr(1) : more).append("}\n");
    made->body = out.size();
    // Emit versions newest-first so `manifestLine` hits recent / `latest` versions on page 0 of the mmap.
    for (auto it = spans.rbegin(); it != spans.rend(); ++it)
        out.append(lines, it->first, it->second);
    made->text = std::move(out);
    made->text.shrink_to_fit();  // (it stays until all are resolved)
    return made;
}

}  // namespace pechka
