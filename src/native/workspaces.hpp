// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The tables of a coder (megabytes) are lent for a call and shared by the threads of the process, instead of kept by
// every thread that ever used them.
#pragma once

#include <cstddef>
#include <memory>
#include <mutex>
#include <new>
#include <utility>
#include <vector>

namespace pechka {

template <class T>
class Workspaces
{
public:
    /// One that was given back, or null: the caller makes it.
    std::unique_ptr<T> take()
    {
        const std::lock_guard<std::mutex> g(m_);
        ++lent_;
        if (idle_.empty())
            return nullptr;
        std::unique_ptr<T> one = std::move(idle_.back());
        idle_.pop_back();
        return one;
    }
    /// After each `take`, with it or with null. While others are lent up to kMost wait for the next; at rest one does.
    void give(std::unique_ptr<T> one)
    {
        std::vector<std::unique_ptr<T>> gone;  // (freed after the lock)
        const std::lock_guard<std::mutex> g(m_);
        --lent_;
        if (one)
            idle_.push_back(std::move(one));
        while (idle_.size() > (lent_ ? kMost : 1)) {
            gone.push_back(std::move(idle_.back()));
            idle_.pop_back();
        }
    }

private:
    static constexpr std::size_t kMost = 4;

    std::mutex m_;
    std::vector<std::unique_ptr<T>> idle_;
    std::size_t lent_ = 0;
};

/// The pool of T, never destroyed: a thread may still use it while the process ends.
template <class T>
Workspaces<T>& workspaces()
{
    static auto* const all = new Workspaces<T>;
    return *all;
}

/// One of the pool for as long as this lives; null when there is no memory for it.
template <class T>
class Workspace
{
public:
    Workspace() : one_(workspaces<T>().take())
    {
        if (!one_)
            one_.reset(new (std::nothrow) T);
    }
    ~Workspace() { workspaces<T>().give(std::move(one_)); }
    Workspace(const Workspace&) = delete;
    Workspace& operator=(const Workspace&) = delete;
    explicit operator bool() const { return bool(one_); }
    T* operator->() const { return one_.get(); }
    T& operator*() const { return *one_; }
    /// It is freed now, not kept for the next.
    void drop() { one_.reset(); }

private:
    std::unique_ptr<T> one_;
};

}  // namespace pechka
