// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The files that a module is sure to load, read and parsed by other threads while the program's thread is at the ones before.
#pragma once

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "module_files.hpp"
#include "script/parsed_module.hpp"
#include "sys/fs.hpp"

namespace pechka {

/// The JavaScript of `file`, parsed: a CommonJS module takes `params` (`Context::compileModule`). `st`: of the file. None: it is
/// no file, or the loader has to read it (it is no plain JavaScript, or has a syntax error).
std::optional<script::ParsedModule> readModule(const std::string& file, const std::vector<std::string>& params, sys::fs::Stat& st);

class ModulesAhead
{
public:
    /// `params`: as for `readModule`.
    ModulesAhead(ModuleFiles& moduleFiles, std::vector<std::string> params);
    ~ModulesAhead();
    ModulesAhead(const ModulesAhead&) = delete;
    ModulesAhead& operator=(const ModulesAhead&) = delete;

    /// The program is about to load the files among `needs` (`script::ParsedModule::needs`) of the module `file`, in this order:
    /// what starts with a dot or a slash.
    void follow(const std::string& file, const std::vector<std::string>& needs);
    /// The module of the file `path`, if it was read ahead and the file is still what it was. It waits for a thread that is at it.
    /// None: the caller reads the file; no thread will.
    std::optional<script::ParsedModule> take(const std::string& path);
    /// Forgets what was read and not taken, and has the threads end.
    void end();

private:
    /// A specifier that is a path, in the folder `dir`.
    struct Need
    {
        std::string dir, specifier;
    };
    struct File
    {
        enum State
        {
            New,
            Reading,
            Ready,
            Gone,  ///< taken, or nothing to take
        } state = New;
        sys::fs::Stat stat;
        std::optional<script::ParsedModule> module;
    };

    void work();
    /// Before all that waits, for the program comes to these first. The caller holds `mutex_`.
    void add(const std::string& file, const std::vector<std::string>& needs);

    ModuleFiles& moduleFiles_;
    const std::vector<std::string> params_;
    std::mutex mutex_;
    std::condition_variable wake_, done_;
    std::deque<Need> needs_;
    std::unordered_map<std::string, File> files_;
    std::size_t bytes_ = 0;  ///< of the sources that are ready
    bool ending_ = false;
    std::vector<std::thread> threads_;
};

}  // namespace pechka
