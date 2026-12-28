// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// zlib, gzip and raw deflate streams on the encoder and the decoder of our own.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

#include "inflate.hpp"
#include "zip/zip.hpp"

namespace pechka {

/// The begin of a gzip or a zlib stream, which says a little of the level. `system`: a byte of the former.
void appendHead(zip::Format format, int level, char system, std::string& out);
/// The end of a gzip or a zlib stream of so many bytes.
void appendTail(zip::Format format, std::uint32_t check, std::size_t size, std::string& out);

/// Packs by the encoder of our own, whose level is one; `level` is for the head alone. What is written waits until there is much of it.
class DeflateStream
{
public:
    DeflateStream(zip::Format format, int level) : format_(format), level_(level), check_(format == zip::Format::Zlib) {}

    /// False: there is no memory.
    bool write(std::string_view data, zip::Flush flush, std::string& out);

private:
    zip::Format format_;
    int level_;
    std::uint32_t check_;
    std::size_t size_ = 0;
    std::string window_, waiting_;  ///< what the matches can reach, and what is not packed yet
    bool started_ = false, flushed_ = false, ended_ = false;
};

/// Unpacks. The members of a gzip file are one stream; it ends at a zero byte after one of them.
class InflateStream
{
public:
    /// `most`: the bytes it may make; 0: any. `lenient`, as a browser reads the body of a response: what follows a member and is
    /// none is no fault, and data without the head of a zlib stream is a raw one.
    explicit InflateStream(zip::Format format, std::size_t most = 0, bool lenient = false) : format_(format), most_(most), lenient_(lenient) { begin(); }

    /// `last`: no more data comes.
    zip::Status write(std::string_view data, bool last, std::string& out);
    const char* message() const noexcept { return message_; }
    /// The bytes that followed the end.
    std::size_t trailing() const noexcept { return trailing_; }

private:
    enum class At : std::uint8_t { First, Second, Method, Flags, Skipped, ExtraLow, ExtraHigh, Extra, Name, Comment, SumLow, SumHigh, Body, Tail, Between, Closed };

    void begin();
    /// What comes after this part of a gzip head.
    At after(At part) const noexcept;
    /// False: `message_` says what is wrong.
    bool head(std::uint8_t byte);

    Inflater inflater_;
    zip::Format format_;
    std::size_t most_, made_ = 0, trailing_ = 0;
    bool lenient_, gzip_ = false;
    At at_ = At::First;
    std::uint8_t first_ = 0, flags_ = 0;
    unsigned count_ = 0;             ///< of the bytes to skip in the head, or of those read of the tail
    std::uint32_t check_ = 0, size_ = 0, sum_ = 0;
    const char* message_ = "";
};

}  // namespace pechka
