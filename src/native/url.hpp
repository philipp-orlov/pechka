// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The parser of the WHATWG URL standard (https://url.spec.whatwg.org/), for the class URL: a URL is its text ("href") and the
// places where its parts begin.
#pragma once

#include <cstdint>
#include <string_view>

namespace pechka::url {

/// Places in the text of a URL. It has a host (which may be empty) when `host` is past `scheme`.
struct Places
{
    std::uint32_t scheme;   ///< the end of "https:"
    std::uint32_t user;     ///< the end of the user name; it begins two after `scheme`
    std::uint32_t host;     ///< a password, and one character, are between `user` and this
    std::uint32_t hostEnd;  ///< ":" and the port follow, when there is one
    std::uint32_t path;
    std::uint32_t query;    ///< "?" or the end of the path
    std::uint32_t hash;     ///< "#" or the end of the text
};

/// Turns a domain with characters past ASCII, in lower case or not, into its ASCII form at `out`: false when it has none.
struct Domains
{
    virtual bool toAscii(std::u16string_view domain, std::u16string& out) = 0;

protected:
    ~Domains() = default;
};

/// The text of the URL that `input` is, `base` (none when its data is null) being what it is relative to. Null data: it is none.
/// Good until the next call of this thread.
std::string_view parse(std::u16string_view input, std::u16string_view base, Domains& domains, Places& places);

enum class Part : std::uint8_t { Protocol, Username, Password, Host, Hostname, Port, Pathname, Search, Hash };

/// The URL `href` (as `parse` made it) with one part set to `value`, as the setters of URL do; a value that they refuse
/// changes nothing. Good until the next call of this thread.
std::string_view set(std::u16string_view href, Part part, std::u16string_view value, Domains& domains, Places& places);

}  // namespace pechka::url
