// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The threads that do a runtime's blocking work (files, names, keys, compression), and the way of what they finished back
// to the loop. A thread starts when work waits and none is free. Most work is a few microseconds long and asked for one
// after the other: both sides wait a little for each other before they sleep, for to wake a thread takes longer than that.
#pragma once

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

#include "net/io_loop.hpp"
#include "script/value.hpp"

namespace pechka {

class BlockingPool
{
public:
    struct Op
    {
        net::TaskCallback work;        ///< on a thread of the pool
        net::TaskCallback done;        ///< on the loop's
        Op* next = nullptr;
        script::Value asyncContext{};  ///< what `done` runs in, or undefined; the loop's thread only
    };

    /// `land` is posted to the loop when something has finished and the loop does not wait for it here.
    BlockingPool(net::IoLoop& loop, std::function<void()> land);
    /// Does what is queued, then ends the threads.
    ~BlockingPool();

    void run(Op* op);
    /// Whether something finished, after a short wait for it.
    bool soon();
    /// Calls a thread for all that waits. (`run` leaves work that waits behind short work to the thread that does that.)
    void help();
    /// What has finished, the oldest first; the caller's. `posted`: `land` asks.
    Op* finished(bool posted);

private:
    struct List
    {
        Op *first = nullptr, *last = nullptr;
        void add(Op* op)
        {
            (first ? last->next : first) = op;
            last = op;
        }
    };
    /// Whether waits of `kShort` pay: after one in vain the next ones are left out, up to 63.
    struct Patience
    {
        unsigned misses = 0, skip = 0;
        bool tries() { return !skip || !skip--; }
        void tell(bool came)
        {
            misses = came ? misses - (misses > 0) : std::min(misses + 2, 6u);
            skip = (1u << misses) - 1;
        }
    };
    static constexpr std::size_t kThreads = 4;
    static constexpr std::chrono::microseconds kShort{20};

    void work(std::size_t index);
    /// Calls or starts a thread when more waits than there are threads awake and free. False when it did not.
    bool call(std::unique_lock<std::mutex> g);

    net::IoLoop& loop_;
    const std::function<void()> land_;
    const bool waits_;  ///< each side has a core of its own
    std::size_t inFlight_ = 0;  // (the loop's thread only)
    Patience loopPatience_;

    std::mutex m_;  // what follows
    std::condition_variable wake_;
    List queue_, done_;
    std::atomic<std::size_t> queued_{0};
    std::atomic<bool> landed_{false};  ///< `done_` is not empty
    bool watched_ = false;             ///< the loop's thread waits in `soon`
    bool posted_ = false;
    bool closed_ = false;
    bool spinning_ = false;  ///< one thread at most waits awake
    std::size_t busy_ = 0, sleeping_ = 0;  ///< threads at work, and those that no one has called since they sleep
    std::size_t calls_ = 0;                ///< for sleeping threads, not yet heard
    bool short_ = false;                   ///< what finished last took less than `kShort`
    Patience patience_;
    std::vector<std::thread> threads_;
};

}  // namespace pechka
