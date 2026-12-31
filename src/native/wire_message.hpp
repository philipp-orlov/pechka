// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A message between threads (worker, MessagePort, BroadcastChannel): its bytes, and the memory of the SharedArrayBuffers in
// it. The bytes name a buffer by its place in that list. The memory lives as long as a copy of the message, or a buffer on it.
#pragma once

#include <algorithm>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "script/context.hpp"

namespace pechka {

struct Carried
{
    std::vector<std::shared_ptr<void>> shared;

    /// On the sender's thread: `buffers` is the list that js/internal/serialize.js made, or undefined for none.
    static std::shared_ptr<const Carried> of(const script::Value& buffers)
    {
        if (buffers.isNullish())
            return nullptr;
        auto out = std::make_shared<Carried>();
        for (std::uint32_t i = 0, n = buffers.length(); i < n; ++i)
            out->shared.push_back(buffers.get(i).shareBytes());
        return out;
    }
    /// On a reader's thread: the list again, of new buffers on the same memory.
    script::Value buffers(script::Context& ctx) const
    {
        script::Value out = ctx.array(shared.size());
        for (const auto& memory : shared)
            out.push(ctx.newSharedArrayBuffer(memory));
        return out;
    }
};

struct WireMessage
{
    std::string bytes;
    std::shared_ptr<const Carried> carried;  ///< null for most

    WireMessage() = default;
    WireMessage(std::string b, std::shared_ptr<const Carried> c = nullptr) : bytes(std::move(b)), carried(std::move(c)) {}
    /// The bytes of a view, the first `length` of them when that is a number, with the buffers that they name.
    WireMessage(const script::Value& view, const script::Value& length, const script::Value& buffers) : carried(Carried::of(buffers))
    {
        const script::Value::Bytes b = view.bytes();
        bytes.assign(reinterpret_cast<const char*>(b.data), length.isNumber() ? std::min(b.size, std::size_t(length.toDouble())) : b.size);
    }

    script::Value buffers(script::Context& ctx) const { return carried ? carried->buffers(ctx) : script::Value::undefined(); }
    /// The bytes for a callback: copied into `inbox`, one buffer for every message that fits (the callback reads it before the
    /// next message comes), or into an array of its own for a large one.
    script::Value forCallback(script::Context& ctx, script::Value& inbox) const
    {
        constexpr std::size_t kInbox = 16384;  // js/internal/serialize.js `kInboxBytes`
        if (bytes.size() >= kInbox)  // (an array of exactly the inbox's size would be taken for it)
            return array(ctx);
        if (inbox.isNullish())  // (a `Value` starts as null)
            inbox = ctx.newUint8Array(kInbox);
        if (!bytes.empty())
            std::memcpy(inbox.bytes().data, bytes.data(), bytes.size());
        return inbox;
    }
    script::Value array(script::Context& ctx) const
    {
        script::Value u8 = ctx.newUint8ArrayUncleared(bytes.size());
        if (!bytes.empty())
            std::memcpy(u8.bytes().data, bytes.data(), bytes.size());
        return u8;
    }
};

}  // namespace pechka
