// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "modules_ahead.hpp"

#if !defined(_WIN32)
#include <pthread.h>
#include <signal.h>
#include <sys/resource.h>
#endif

#include <algorithm>
#include <chrono>
#include <string_view>
#include <utility>

#include "pechka/rt/os.hpp"
#include "sys/fs.hpp"
#include "text_codec.hpp"

namespace pechka {

namespace {

/// The most source text that waits to be taken: past it the threads wait too.
constexpr std::size_t kMostBytes = std::size_t(16) << 20;
constexpr std::size_t kMostThreads = 3;
constexpr std::int64_t kTickNs = 50000000;

bool isPath(const std::string& specifier)
{
    return specifier.compare(0, 1, "/") == 0 || specifier.compare(0, 2, "./") == 0 || specifier.compare(0, 3, "../") == 0;
}

bool endsWith(const std::string& s, const char* end)
{
    const std::string e = end;
    return s.size() > e.size() && s.compare(s.size() - e.size(), e.size(), e) == 0;
}

/// Whether `text` has `word` with `before` in the `most` bytes before it.
bool hasAfter(const std::string& text, std::string_view before, std::size_t most, std::string_view word)
{
    for (std::size_t at = text.find(word); at != std::string::npos; at = text.find(word, at + 1)) {
        const std::size_t from = at - std::min(at, most);
        if (std::string_view(text).substr(from, at - from).find(before) != std::string_view::npos)
            return true;
    }
    return false;
}

}  // namespace

std::optional<script::ParsedModule> readModule(const std::string& file, const std::vector<std::string>& params, sys::fs::Stat& st)
{
    std::string text, sane;
    if (sys::fs::stat(file.c_str(), st) != 0 || !st.isFile() || sys::fs::readFile(file.c_str(), text) != 0)
        return std::nullopt;
    // (Bytes that are no UTF-8, a byte order mark, `import.meta.glob`, macros: the loader makes another text of it.)
    if (text.compare(0, 3, "\xEF\xBB\xBF") == 0 || (!isAscii(text) && (!sanitizeUtf8(text, sane, false, false, nullptr) || sane != text)) ||
        hasAfter(text, "meta", 250, "glob") || hasAfter(text, "type", 100, "macro"))
        return std::nullopt;
    script::ParsedModule module(std::move(text), file, params);
    if (!module)
        return std::nullopt;
    return module;
}

ModulesAhead::ModulesAhead(ModuleFiles& moduleFiles, std::vector<std::string> params) : moduleFiles_(moduleFiles), params_(std::move(params)) {}

ModulesAhead::~ModulesAhead() { end(); }

void ModulesAhead::end()
{
    {
        std::lock_guard<std::mutex> lock(mutex_);
        ending_ = true;
        needs_.clear();
    }
    wake_.notify_all();
    for (std::thread& t : threads_)
        t.join();
    threads_.clear();
    files_.clear();
    bytes_ = 0;
    ending_ = false;
}

void ModulesAhead::add(const std::string& file, const std::vector<std::string>& needs)
{
    const std::string dir = file.substr(0, file.rfind('/'));
    auto at = needs_.begin();
    for (const std::string& specifier : needs)
        if (isPath(specifier))
            at = needs_.insert(at, Need{dir, specifier}) + 1;
}

void ModulesAhead::follow(const std::string& file, const std::vector<std::string>& needs)
{
    std::size_t waiting;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        add(file, needs);
        waiting = needs_.size();
    }
    // (One alone is what the caller comes to next.)
    if (waiting < 2 && threads_.empty())
        return;
    static const std::size_t most = std::min(os::usableCores() - 1, kMostThreads);
    if (threads_.size() < most && threads_.size() * 4 < waiting) {
        // (The handlers of the program run on its own thread.)
#if !defined(_WIN32)
        sigset_t all, old;
        sigfillset(&all);  // (a macro on macOS)
        ::pthread_sigmask(SIG_BLOCK, &all, &old);
#endif
        threads_.emplace_back([this] { work(); });
#if !defined(_WIN32)
        ::pthread_sigmask(SIG_SETMASK, &old, nullptr);
#endif
    }
    wake_.notify_all();
}

std::optional<script::ParsedModule> ModulesAhead::take(const std::string& path)
{
    std::optional<script::ParsedModule> out;
    File of;
    {
        std::unique_lock<std::mutex> lock(mutex_);
        File& file = files_[path];
        if (file.state == File::New)
            file.state = File::Gone;
        done_.wait(lock, [&] { return file.state != File::Reading; });
        if (file.state == File::Gone)
            return out;
        file.state = File::Gone;
        bytes_ -= file.module->source().size();
        of = std::move(file);
        file.module.reset();
    }
    wake_.notify_all();
    sys::fs::Stat st;
    if (sys::fs::stat(path.c_str(), st) == 0 && st.dev == of.stat.dev && st.ino == of.stat.ino && st.size == of.stat.size &&
        st.mtimeNs == of.stat.mtimeNs && st.ctimeNs == of.stat.ctimeNs)
        out = std::move(of.module);
    return out;
}

void ModulesAhead::work()
{
    // The program's thread goes first where the two are on one core: the scheduler moves this one to a free core then.
#if defined(__linux__)
    ::setpriority(PRIO_PROCESS, 0, 19);
#endif
    std::unique_lock<std::mutex> lock(mutex_);
    for (;;) {
        wake_.wait(lock, [&] { return ending_ || (!needs_.empty() && bytes_ < kMostBytes); });
        if (ending_)
            return;
        const Need need = std::move(needs_.front());
        needs_.pop_front();
        lock.unlock();
        const std::string path = moduleFiles_.find(need.dir, need.specifier);
        lock.lock();
        if (!(endsWith(path, ".js") || endsWith(path, ".cjs") || endsWith(path, ".mjs")) || files_.count(path))
            continue;
        files_[path].state = File::Reading;
        lock.unlock();
        File read;
        std::vector<std::string> needs;
        read.module = readModule(path, params_, read.stat);
        // A file that was written just now may be written once more within the same tick of the clock that its times are of.
        const std::int64_t now = std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
        if (read.module && (read.module->source().size() != read.stat.size || now - read.stat.ctimeNs < kTickNs))
            read.module.reset();
        read.state = read.module ? File::Ready : File::Gone;
        if (read.module)
            needs = read.module->needs();
        lock.lock();
        if (read.state == File::Ready)
            bytes_ += read.module->source().size();
        files_[path] = std::move(read);
        if (!ending_)
            add(path, needs);
        done_.notify_all();
    }
}

}  // namespace pechka
