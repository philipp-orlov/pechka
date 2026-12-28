// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A deflate decoder for data that is there at once.
#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <string_view>

namespace pechka {

struct Inflated
{
    bool good = false;                ///< false: a stream with a fault, that ends too soon, or that makes more than there is room for
    std::size_t used = 0, made = 0;
};
/// The raw deflate stream at the begin of `data`, decoded to `out`.
Inflated inflateWhole(const std::uint8_t* data, std::size_t size, std::uint8_t* out, std::size_t room) noexcept;

/// Decodes a raw deflate stream that comes in parts, or one after another.
class Inflater
{
public:
    enum class Status : std::uint8_t
    {
        Input,  ///< all of `data` is read
        More,   ///< there is more to make of it
        End,    ///< the stream ended; `data` is what follows it
        Fault,
    };
    Inflater();
    ~Inflater();

    /// Reads from the begin of `data`, and takes that away. `made`: what came of it, there until the next call.
    Status next(std::string_view& data, std::string_view& made);
    const char* message() const noexcept { return message_; }

private:
    struct Work;
    static thread_local std::unique_ptr<Work> kept_;
    std::unique_ptr<Work> work_;
    std::size_t end_ = 0;   ///< of what was made, in the room
    std::string rest_;      ///< read already, but not enough for one more step
    const char* message_ = "";
};

}  // namespace pechka
