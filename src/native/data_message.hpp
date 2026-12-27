// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// A message of plain data (worker, MessagePort, BroadcastChannel) in the engine's own bytes, which no JavaScript writes or
// reads: a first byte that is no version of js/internal/serialize.js, then script::Context::packData's.
#pragma once

#include <string>

#include "script/context.hpp"

namespace pechka {

inline constexpr char kDataMessage = 3;

/// False: `value` is not plain data.
inline bool messageOf(script::Context& ctx, const script::Value& value, std::string& bytes)
{
    bytes.push_back(kDataMessage);
    return ctx.packData(value, bytes);
}
inline bool isDataMessage(const std::string& bytes) noexcept { return !bytes.empty() && bytes[0] == kDataMessage; }
inline script::Value dataOfMessage(script::Context& ctx, const std::string& bytes)
{
    return ctx.unpackData(std::string_view(bytes).substr(1));
}

}  // namespace pechka
