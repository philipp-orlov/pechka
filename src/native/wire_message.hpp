// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A message between threads (worker, MessagePort, BroadcastChannel): its bytes, and the memory of the SharedArrayBuffers in
// it and of the ArrayBuffers that move with it. The bytes name a buffer by its place in that list. The memory lives as long as a
// copy of the message, or a buffer on it.
#pragma once

#include <algorithm>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "own_bytes.hpp"
#include "script/context.hpp"

namespace pechka {

struct Carried
{
    /// Shared memory, or the bytes taken from an ArrayBuffer: its one reader gets them, or they go with the message.
    struct Memory
    {
        std::shared_ptr<void> shared;
        void* data = nullptr;
        std::size_t size = 0;
        void (*release)(void* data, void* owner) = nullptr;
        void* owner = nullptr;
    };
    std::vector<Memory> list;

    Carried() = default;
    Carried(const Carried&) = delete;
    Carried& operator=(const Carried&) = delete;
    ~Carried()
    {
        for (const Memory& m : list)
            if (m.data)
                m.release(m.data, m.owner);
    }

    /// On the sender's thread: `buffers` is the list that js/internal/serialize.js made, or undefined for none.
    static std::shared_ptr<Carried> of(const script::Value& buffers)
    {
        if (buffers.isNullish())
            return nullptr;
        auto out = std::make_shared<Carried>();
        const std::uint32_t n = buffers.length();
        out->list.reserve(n);
        for (std::uint32_t i = 0; i < n; ++i) {
            const script::Value b = buffers.get(i);
            Memory& m = out->list.emplace_back();
            try {
                m.shared = b.shareBytes();
            } catch (const script::Error&) {  // an ArrayBuffer: a large one, or it were in the bytes
                b.takeBytes(&m.data, &m.size, &m.release, &m.owner);
            }
        }
        return out;
    }
    /// On a reader's thread: the list again, of new buffers on the same memory.
    script::Value buffers(script::Context& ctx)
    {
        script::Value out = ctx.array(list.size());
        for (Memory& m : list) {
            if (m.shared) {
                out.push(ctx.newSharedArrayBuffer(m.shared));
            } else if (m.data) {
                out.push(ctx.newArrayBuffer(m.data, m.size, m.release, m.owner));
                m.data = nullptr;
            } else {
                out.push(ctx.newArrayBuffer(0));
            }
        }
        return out;
    }
};

struct WireMessage
{
    std::string bytes;
    std::shared_ptr<const std::string> common;  ///< in place of `bytes`: those that a large message has for all its readers
    std::shared_ptr<Carried> carried;  ///< null for most

    WireMessage() = default;
    WireMessage(std::string b) : bytes(std::move(b)) {}
    /// The bytes of a view, the first `length` of them when that is a number, with the buffers that they name.
    WireMessage(const script::Value& view, const script::Value& length, const script::Value& buffers) : carried(Carried::of(buffers))
    {
        const script::Value::Bytes b = view.bytes();
        bytes.assign(reinterpret_cast<const char*>(b.data), length.isNumber() ? std::min(b.size, std::size_t(length.toDouble())) : b.size);
    }

    /// For many readers: a copy of the message does not copy a large text.
    void share()
    {
        if (bytes.size() >= 4096)
            common = std::make_shared<const std::string>(std::move(bytes));
    }
    std::string_view view() const noexcept { return common ? std::string_view(*common) : std::string_view(bytes); }
    script::Value buffers(script::Context& ctx) const { return carried ? carried->buffers(ctx) : script::Value::undefined(); }
    /// The bytes for a callback: copied into `inbox`, one buffer for every message that fits (the callback reads it before the
    /// next message comes), or an array of its own for a large one.
    script::Value forCallback(script::Context& ctx, script::Value& inbox)
    {
        constexpr std::size_t kInbox = 16384;  // js/internal/serialize.js `kInboxBytes`
        const std::string_view all = view();
        if (all.size() >= kInbox)  // (an array of exactly the inbox's size would be taken for it)
            return array(ctx);
        if (inbox.isNullish())  // (a `Value` starts as null)
            inbox = ctx.newUint8Array(kInbox);
        if (!all.empty())
            std::memcpy(inbox.bytes().data, all.data(), all.size());
        return inbox;
    }
    /// The bytes as an array, which are gone from here.
    script::Value array(script::Context& ctx)
    {
        if (!common)
            return ownBytes(ctx, std::move(bytes));
        script::Value u8 = ctx.newUint8ArrayUncleared(common->size());
        std::memcpy(u8.bytes().data, common->data(), common->size());
        return u8;
    }
};

}  // namespace pechka
