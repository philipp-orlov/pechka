// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#pragma once

#include <algorithm>
#include <condition_variable>
#include <cstddef>
#include <functional>
#include <memory>
#include <mutex>

#include "pechka/rt/os.hpp"
#include "sched/thread_pool.hpp"

namespace pechka {

/// The threads that help with one computation: of the process, started by the first that asks and never ended.
inline sched::ThreadPool& computePool()
{
    static sched::ThreadPool* const pool = [] {
        sched::ThreadPoolOptions o;
        o.threads = unsigned(std::clamp<std::size_t>(os::usableCores(), 2, 16) - 1);  // (the one that asks works too)
        o.namePrefix = "pechka-c";
        return new sched::ThreadPool(o);
    }();
    return *pool;
}

/// `work` on this thread and on up to `threads` - 1 others, until each has ended. It takes its parts from what they share,
/// so a helper that has not begun when this thread is done is not waited for: no call waits for another's work, even when
/// it is made on a thread of the pool. It must not throw.
inline void onThreads(std::size_t threads, const std::function<void()>& work)
{
    struct Job
    {
        std::mutex m;
        std::condition_variable ended;
        const std::function<void()>* work;  ///< null: too late to begin
        std::size_t running = 0;
    };
    if (threads < 2)
        return work();
    const auto job = std::make_shared<Job>();
    job->work = &work;
    sched::ThreadPool& pool = computePool();
    for (std::size_t i = 1, n = std::min<std::size_t>(threads, pool.threads() + 1); i < n; ++i) {
        const bool queued = pool.tryEnqueue([job] {
            {
                const std::lock_guard<std::mutex> g(job->m);
                if (!job->work)
                    return;
                ++job->running;
            }
            (*job->work)();
            const std::lock_guard<std::mutex> g(job->m);
            if (!--job->running)
                job->ended.notify_one();
        });
        if (!queued)
            break;
    }
    work();
    std::unique_lock<std::mutex> g(job->m);
    job->work = nullptr;
    job->ended.wait(g, [&] { return !job->running; });
}

}  // namespace pechka
