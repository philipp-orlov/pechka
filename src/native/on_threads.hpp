// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#pragma once

#include <cstddef>
#include <functional>
#include <system_error>
#include <thread>
#include <vector>

namespace pechka {

/// `work` on this thread and on up to `threads` - 1 others, until each has ended. It must not throw.
inline void onThreads(std::size_t threads, const std::function<void()>& work)
{
    std::vector<std::thread> helpers;
    try {
        while (helpers.size() + 1 < threads)
            helpers.emplace_back(work);
    } catch (const std::system_error&) {
        // No more threads: those there are do the work.
    }
    work();
    for (std::thread& t : helpers)
        t.join();
}

}  // namespace pechka
