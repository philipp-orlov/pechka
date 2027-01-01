// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The tables of a coder (megabytes) are lent for a call and shared by the threads of the process, instead of kept by
// every thread that ever used them. Each instance lives in its own page-aligned sys::vmMap region so returning idle
// workspaces releases 100% of their pages back to the OS with zero system-malloc retention.
#pragma once

#include <cstddef>
#include <memory>
#include <mutex>
#include <new>
#include <utility>
#include <vector>

#include "sys/vm.hpp"

namespace pechka {

namespace detail {

struct WorkspaceRegistry
{
    std::mutex mu;
    std::vector<void (*)() noexcept> trimmers;
};

inline WorkspaceRegistry& workspaceRegistry() noexcept
{
    static auto* const reg = new WorkspaceRegistry;
    return *reg;
}

inline void registerWorkspaceTrimmer(void (*fn)() noexcept)
{
    auto& reg = workspaceRegistry();
    const std::lock_guard<std::mutex> g(reg.mu);
    reg.trimmers.push_back(fn);
}

}  // namespace detail

/// Drops all idle coder workspaces back to the OS (called on explicit GC).
inline void trimAllWorkspaces() noexcept
{
    std::vector<void (*)() noexcept> fns;
    {
        auto& reg = detail::workspaceRegistry();
        const std::lock_guard<std::mutex> g(reg.mu);
        fns = reg.trimmers;
    }
    for (auto fn : fns)
        fn();
}

template <class T>
struct VmWorkspaceDeleter
{
    std::size_t mappedBytes = 0;
    void operator()(T* p) const noexcept
    {
        if (p) {
            p->~T();
            sys::vmUnmap(p, mappedBytes);
        }
    }
};

template <class T>
class Workspaces
{
public:
    using Ptr = std::unique_ptr<T, VmWorkspaceDeleter<T>>;

    /// One that was given back, or null: the caller makes it.
    Ptr take()
    {
        const std::lock_guard<std::mutex> g(m_);
        ++lent_;
        if (idle_.empty())
            return nullptr;
        Ptr one = std::move(idle_.back());
        idle_.pop_back();
        return one;
    }
    /// After each `take`, with it or with null. While others are lent up to kMost wait for the next; at rest one does.
    void give(Ptr one)
    {
        std::vector<Ptr> gone;  // (unmapped after the lock)
        const std::lock_guard<std::mutex> g(m_);
        --lent_;
        if (one)
            idle_.push_back(std::move(one));
        while (idle_.size() > (lent_ ? kMost : 1)) {
            gone.push_back(std::move(idle_.back()));
            idle_.pop_back();
        }
    }
    void trimAll() noexcept
    {
        std::vector<Ptr> gone;
        {
            const std::lock_guard<std::mutex> g(m_);
            gone.swap(idle_);
        }
    }

    static Ptr make() noexcept
    {
        const sys::VmRegion r = sys::tryVmMap(sizeof(T));
        if (!r.base)
            return nullptr;
        sys::vmAdviseNoHuge(r.base, r.bytes);
        return Ptr(::new (r.base) T(), VmWorkspaceDeleter<T>{r.bytes});
    }

private:
    static constexpr std::size_t kMost = 4;

    std::mutex m_;
    std::vector<Ptr> idle_;
    std::size_t lent_ = 0;
};

/// The pool of T, never destroyed: a thread may still use it while the process ends.
template <class T>
Workspaces<T>& workspaces()
{
    static auto* const all = [] {
        auto* p = new Workspaces<T>;
        detail::registerWorkspaceTrimmer([]() noexcept { workspaces<T>().trimAll(); });
        return p;
    }();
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
            one_ = Workspaces<T>::make();
    }
    ~Workspace() { workspaces<T>().give(std::move(one_)); }
    Workspace(const Workspace&) = delete;
    Workspace& operator=(const Workspace&) = delete;
    explicit operator bool() const { return bool(one_); }
    T* operator->() const { return one_.get(); }
    T& operator*() const { return *one_; }
    /// It is unmapped now, not kept for the next.
    void drop() { one_.reset(); }

private:
    typename Workspaces<T>::Ptr one_;
};

}  // namespace pechka
