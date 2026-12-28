// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "pechka/rt/blocking_pool.hpp"

#include <chrono>
#include <string>
#include <system_error>
#include <utility>

#if defined(__linux__)
#include <pthread.h>
#endif

#include "base/platform.hpp"
#include "pechka/rt/os.hpp"

namespace pechka {

namespace {

/// Waits awake for `came`, `most` at the longest.
template <class Came>
bool spin(std::chrono::microseconds most, Came came)
{
    const auto until = std::chrono::steady_clock::now() + most;
    while (!came()) {
        if (std::chrono::steady_clock::now() >= until)
            return false;
        base::cpuRelax();
    }
    return true;
}

}  // namespace

BlockingPool::BlockingPool(net::IoLoop& loop, std::function<void()> land)
    : loop_(loop), land_(std::move(land)), waits_(os::usableCores() > 1)
{
}

BlockingPool::~BlockingPool()
{
    {
        std::lock_guard<std::mutex> g(m_);
        closed_ = true;
    }
    wake_.notify_all();
    for (std::thread& t : threads_)
        t.join();
    while (Op* op = done_.first) {
        done_.first = op->next;
        delete op;
    }
}

void BlockingPool::run(Op* op)
{
    std::unique_lock<std::mutex> g(m_);
    if (threads_.empty())
        threads_.emplace_back([this] { work(0); });  // (it throws when the system gives no thread)
    queue_.add(op);
    ++inFlight_;
    queued_.fetch_add(1, std::memory_order_release);
    if (!short_)
        call(std::move(g));
}

void BlockingPool::help()
{
    if (!queued_.load(std::memory_order_relaxed))
        return;
    while (call(std::unique_lock<std::mutex>(m_))) {
    }
}

bool BlockingPool::call(std::unique_lock<std::mutex> g)
{
    if (queued_.load(std::memory_order_relaxed) <= threads_.size() - busy_ - sleeping_)
        return false;
    if (sleeping_ > 0) {
        --sleeping_;
        ++calls_;
        g.unlock();  // (or the thread wakes to wait for the lock)
        wake_.notify_one();
        return true;
    }
    if (threads_.size() == kThreads)
        return false;
    try {
        threads_.emplace_back([this, index = threads_.size()] { work(index); });
    } catch (const std::system_error&) {
        return false;  // The threads that are there do it.
    }
    return true;
}

void BlockingPool::work(std::size_t index)
{
#if defined(__linux__)
    pthread_setname_np(pthread_self(), ("pechka-" + std::to_string(index)).c_str());
#else
    (void)index;
#endif
    std::unique_lock<std::mutex> g(m_);
    for (;;) {
        if (Op* op = queue_.first) {
            queue_.first = std::exchange(op->next, nullptr);
            queued_.fetch_sub(1, std::memory_order_relaxed);
            ++busy_;
            g.unlock();
            const auto start = std::chrono::steady_clock::now();
            try {
                op->work();
            } catch (...) {
                // Its result says nothing was done.
            }
            const bool quick = std::chrono::steady_clock::now() - start < kShort;
            g.lock();
            --busy_;
            short_ = quick;
            done_.add(op);
            landed_.store(true, std::memory_order_release);
            if (!watched_ && !std::exchange(posted_, true)) {
                g.unlock();
                loop_.postControl(land_);
                g.lock();
            }
            continue;
        }
        if (closed_)
            return;
        if (waits_ && !spinning_ && patience_.tries()) {
            spinning_ = true;
            g.unlock();
            const bool came = spin(kShort, [this] { return queued_.load(std::memory_order_acquire) != 0; });
            g.lock();
            spinning_ = false;
            patience_.tell(came);
            continue;
        }
        ++sleeping_;
        wake_.wait(g, [this] { return calls_ || closed_; });
        if (calls_)
            --calls_;
    }
}

bool BlockingPool::soon()
{
    if (!inFlight_ || !waits_)
        return false;
    if (!landed_.load(std::memory_order_acquire)) {
        if (!loopPatience_.tries())
            return false;
        {
            std::lock_guard<std::mutex> g(m_);
            watched_ = true;
        }
        loopPatience_.tell(spin(kShort, [this] { return landed_.load(std::memory_order_acquire); }));
        std::lock_guard<std::mutex> g(m_);
        watched_ = false;
        return done_.first != nullptr;
    }
    return true;
}

BlockingPool::Op* BlockingPool::finished(bool posted)
{
    std::lock_guard<std::mutex> g(m_);
    if (posted)
        posted_ = false;
    landed_.store(false, std::memory_order_relaxed);
    Op* const all = std::exchange(done_.first, nullptr);
    for (Op* op = all; op; op = op->next)
        --inFlight_;
    return all;
}

}  // namespace pechka
