// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// What JavaScript names by a number, in slots used again. An id is a slot and how many times it was taken, so the id of
// something that is gone finds nothing even when its slot holds another. A lookup reads one place of an array.
#pragma once

#include <cstddef>
#include <cstdint>
#include <utility>
#include <vector>

namespace pechka {

template <class T>
class SlotTable
{
public:
    /// As a map's entry: `first` is the id. Good until the next `add`.
    struct Slot
    {
        double first = 0;
        T second{};
        std::uint32_t generation = 0;
        bool used = false;
    };

    double add(T value)
    {
        std::uint32_t slot;
        if (!free_.empty()) {
            slot = free_.back();
            free_.pop_back();
        } else {
            slot = std::uint32_t(slots_.size());
            slots_.emplace_back();
        }
        Slot& s = slots_[slot];
        s.second = std::move(value);
        s.used = true;
        ++live_;
        s.generation = s.generation == kGenerations ? 1 : s.generation + 1;
        return s.first = double((std::uint64_t(s.generation) << kSlotBits) | slot);
    }
    /// Null (`end`) for an id that names nothing.
    Slot* find(double id) noexcept
    {
        if (!(id >= 0))
            return nullptr;
        const std::uint64_t slot = std::uint64_t(id) & ((std::uint64_t(1) << kSlotBits) - 1);
        return slot < slots_.size() && slots_[slot].used && slots_[slot].first == id ? &slots_[slot] : nullptr;
    }
    static constexpr Slot* end() noexcept { return nullptr; }
    void erase(Slot* s)
    {
        const T gone = std::exchange(s->second, T());  // (its end may look here, or add)
        s->used = false;
        free_.push_back(std::uint32_t(s - slots_.data()));
        --live_;
    }
    /// Takes the value out into `out`; its slot is free again. False for an id that names none.
    bool take(double id, T& out)
    {
        Slot* s = find(id);
        if (!s)
            return false;
        out = std::move(s->second);
        erase(s);
        return true;
    }
    /// f(value) of each; it must not add.
    template <class F>
    void each(F&& f)
    {
        for (Slot& s : slots_)
            if (s.used)
                f(s.second);
    }
    template <class F>
    void eraseIf(F&& f)
    {
        for (Slot& s : slots_)
            if (s.used && f(s.second))
                erase(&s);
    }
    void clear()
    {
        std::vector<Slot>().swap(slots_);
        free_.clear();
        live_ = 0;
    }
    std::size_t size() const noexcept { return live_; }

private:
    static constexpr unsigned kSlotBits = 24;  // (and 28 bits of generation: an id is an exact double)
    static constexpr std::uint32_t kGenerations = (std::uint32_t(1) << 28) - 1;

    std::vector<Slot> slots_;
    std::vector<std::uint32_t> free_;
    std::size_t live_ = 0;
};

}  // namespace pechka
