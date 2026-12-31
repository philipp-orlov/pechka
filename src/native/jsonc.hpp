// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#pragma once

#include <algorithm>
#include <string>
#include <string_view>

namespace pechka {

/// JSON with comments and trailing commas (tsconfig.json, bun.lock) as JSON: a string is kept as it is, a comment goes,
/// and a comma goes that only white space and comments separate from a closing bracket.
inline std::string stripJsonc(std::string_view in)
{
    constexpr std::size_t kNone = std::string::npos;
    std::string out;
    out.reserve(in.size());
    std::size_t comma = kNone;  // in `out`: the last character but for white space
    for (std::size_t i = 0; i < in.size(); ++i) {
        const char c = in[i];
        if (c == '"') {
            const std::size_t start = i;
            for (++i; i < in.size() && in[i] != '"'; ++i)
                if (in[i] == '\\')
                    ++i;
            out.append(in.substr(start, i + 1 - start));
            comma = kNone;
        } else if (c == '/' && i + 1 < in.size() && in[i + 1] == '/') {
            i = std::min(in.find('\n', i), in.size());
            out += '\n';
        } else if (c == '/' && i + 1 < in.size() && in[i + 1] == '*') {
            const std::size_t end = in.find("*/", i + 2);
            i = end == kNone ? in.size() : end + 1;
        } else {
            if (c == ',') {
                comma = out.size();
            } else if (c != ' ' && c != '\t' && c != '\n' && c != '\r' && c != '\f' && c != '\v') {
                if ((c == '}' || c == ']') && comma != kNone)
                    out.erase(comma, 1);
                comma = kNone;
            }
            out += c;
        }
    }
    return out;
}

}  // namespace pechka
