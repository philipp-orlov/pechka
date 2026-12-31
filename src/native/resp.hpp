// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// RESP (Bun.redis) for a socket of natives_net.cpp: the commands of a turn are encoded into the bytes of a write, and
// the replies are settled from the bytes of a read, with no byte array and no call into JavaScript between.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

#include "script/script.hpp"

namespace pechka {

/// [name, the number of arguments, the arguments, name, ...] as RESP arrays of bulk strings, appended to 'out'.
void respEncodeTo(std::string& out, const script::Value& list);
/// The queries of a turn of Bun.sql (natives_proto.cpp `pgEncode`) as the messages of PostgreSQL's protocol, appended to 'out'.
void pgEncodeTo(std::string& out, const script::Value& list);

/// Settles the replies in data[from..size): each one the promise at queue[head], where queue[0] is the head (the
/// index of the command whose reply comes next), which moves on. The JavaScript empties the places behind it.
/// Returns where it stopped; 'more' is set when the reply there is the JavaScript's to read (an error, a push, a
/// reply no promise waits for). At most 'most' are settled.
std::size_t respSettle(script::Context& ctx, const std::uint8_t* data, std::size_t size, std::size_t from,
                       const script::Value& queue, bool& more, std::uint32_t most);

}  // namespace pechka
