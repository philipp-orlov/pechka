// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Which file a path in an import means, asked by the loader and by the threads that read ahead (modules_ahead.hpp).
#pragma once

#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace pechka {

class ModuleFiles
{
public:
    /// The real path of the file that `specifier` (it starts with a dot or a slash) means in the folder `dir`, as the loader's
    /// `resolvePath` finds it: the file itself, the file with an extension of the loader, or the index file of a folder.
    /// Empty: nothing is there, or it is a case for the loader (a link to a file, a folder with a package.json).
    std::string find(const std::string& dir, const std::string& specifier);
    /// Forgets the folders and files that it has seen.
    void clear();

private:
    enum Kind : unsigned char
    {
        None,
        IsFile,
        IsFolder,
        Other,
    };
    struct Folder
    {
        std::string real;  ///< its real path, without the slash at the end
        bool there = false, listed = false;
        int misses = 0;  ///< names asked of the system that were not there
        std::unordered_map<std::string, Kind> names;
    };

    static Kind kindOf(const std::string& path);
    Folder& folder(const std::string& path);
    Kind kind(Folder& in, const std::string& name);
    std::string file(const std::string& path);

    std::mutex mutex_;
    std::unordered_map<std::string, Folder> folders_;
    std::unordered_map<std::string, std::string> files_;  ///< path as written -> the file
};

}  // namespace pechka
