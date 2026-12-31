// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "module_files.hpp"

#include <algorithm>

#include "sys/fs.hpp"

namespace pechka {

namespace {

/// As `kExtensions` of the loader (js/internal/loader.js).
constexpr const char* kExtensions[] = {".tsx", ".jsx", ".ts", ".mjs", ".js", ".cjs", ".json"};
/// So many names of a folder are asked for and not there before the folder is read as a whole.
constexpr int kMisses = 3;

std::string joined(const std::string& dir, const std::string& specifier)
{
    std::string out = specifier[0] == '/' ? std::string() : dir;
    for (std::size_t at = 0; at < specifier.size();) {
        const std::size_t end = std::min(specifier.find('/', at), specifier.size());
        const std::size_t size = end - at;
        if (size == 2 && specifier.compare(at, 2, "..") == 0)
            out.resize(out.empty() ? 0 : out.rfind('/'));
        else if (size != 0 && !(size == 1 && specifier[at] == '.'))
            out.append(1, '/').append(specifier, at, size);
        at = end + 1;
    }
    return out;
}

}  // namespace

ModuleFiles::Kind ModuleFiles::kindOf(const std::string& path)
{
    sys::fs::Stat st;
    if (sys::fs::stat(path.c_str(), st, /*followLinks=*/false) != 0)
        return None;
    return st.isFile() ? IsFile : st.isDirectory() ? IsFolder : Other;
}

ModuleFiles::Folder& ModuleFiles::folder(const std::string& path)
{
    const auto [it, isNew] = folders_.try_emplace(path);
    Folder& f = it->second;
    if (!isNew)
        return f;
    if (path.empty()) {
        f.there = true;
        return f;
    }
    const std::size_t slash = path.rfind('/');
    const Folder& in = folder(path.substr(0, slash));
    if (!in.there)
        return f;
    f.real = in.real + path.substr(slash);
    const Kind k = kindOf(f.real);
    f.there = k == IsFolder || (k == Other && sys::fs::realPath(path.c_str(), f.real) == 0);
    return f;
}

ModuleFiles::Kind ModuleFiles::kind(Folder& in, const std::string& name)
{
    if (!in.listed) {
        const Kind k = kindOf(in.real + '/' + name);
        if (k != None || ++in.misses < kMisses)
            return k;
        std::vector<sys::fs::DirEntry> entries;
        if (sys::fs::readDirectory((in.real + '/').c_str(), entries) != 0)
            return None;
        in.listed = true;
        for (sys::fs::DirEntry& e : entries)
            in.names.emplace(std::move(e.name), e.type == sys::fs::EntryType::File ? IsFile : e.type == sys::fs::EntryType::Directory ? IsFolder : Other);
        return None;
    }
    const auto it = in.names.find(name);
    return it == in.names.end() ? None : it->second;
}

std::string ModuleFiles::file(const std::string& path)
{
    const std::size_t slash = path.rfind('/');
    if (slash == std::string::npos || slash + 1 == path.size())
        return std::string();
    Folder& in = folder(path.substr(0, slash));
    if (!in.there)
        return std::string();
    const std::string name = path.substr(slash + 1);
    const Kind itself = kind(in, name);
    Kind k = itself;
    std::string found = name;
    if (k == IsFolder)
        k = None;
    for (const char* ext : kExtensions) {
        if (k != None)
            break;
        k = kind(in, found = name + ext);
    }
    if (k == None && itself == IsFolder && name.find('.') == std::string::npos) {
        Folder& below = folder(path);
        return below.there && kind(below, "package.json") == None ? file(path + "/index") : std::string();
    }
    found = in.real + '/' + found;
    // (The list of the folder may be older than what the program did to its files.)
    return k == IsFile && (!in.listed || kindOf(found) == IsFile) ? found : std::string();
}

void ModuleFiles::clear()
{
    std::lock_guard<std::mutex> lock(mutex_);
    folders_ = {};
    files_ = {};
}

std::string ModuleFiles::find(const std::string& dir, const std::string& specifier)
{
#if defined(_WIN32)
    return std::string();
#else
    if (specifier.empty() || (specifier[0] != '/' && dir[0] != '/'))
        return std::string();
    const std::string path = joined(dir, specifier);
    std::lock_guard<std::mutex> lock(mutex_);
    const auto it = files_.find(path);
    if (it != files_.end())
        return it->second;
    std::string found = file(path);
    if (!found.empty())
        files_.emplace(path, found);
    return found;
#endif
}

}  // namespace pechka
