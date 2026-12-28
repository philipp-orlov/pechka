// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "zip_streams.hpp"

#include <algorithm>

#include "deflate.hpp"

namespace pechka {

void appendHead(zip::Format format, int level, char system, std::string& out)
{
    if (format == zip::Format::Gzip)
        out.append("\x1f\x8b\x08\0\0\0\0\0", 8).append({level == 1 ? '\x04' : level == 9 ? '\x02' : '\0', system});
    else if (format == zip::Format::Zlib)
        out.append(level == -1 || level == 6 ? "\x78\x9c" : level == 1 ? "\x78\x01" : level < 6 ? "\x78\x5e" : "\x78\xda");
}

void appendTail(zip::Format format, std::uint32_t check, std::size_t size, std::string& out)
{
    if (format == zip::Format::Gzip)
        for (const std::uint32_t v : {check, std::uint32_t(size)})
            for (int i = 0; i < 4; ++i)
                out += char(v >> 8 * i);
    else if (format == zip::Format::Zlib)
        for (const int by : {24, 16, 8, 0})
            out += char(check >> by);
}

bool DeflateStream::write(std::string_view data, zip::Flush flush, std::string& out)
{
    constexpr std::size_t kMuch = 128 * 1024, kWindow = 32768;
    if (ended_)
        return true;
    if (!started_)
        appendHead(format_, level_, '\x03', out);
    if (!data.empty())
        check_ = format_ == zip::Format::Gzip ? zip::crc32(data, check_) : format_ == zip::Format::Zlib ? adler32(data, check_) : 0;
    size_ += data.size();
    if (!waiting_.empty() || (flush == zip::Flush::None && data.size() < kMuch)) {
        waiting_.append(data);
        data = waiting_;
    }
    const bool last = flush == zip::Flush::Finish;
    if (flush == zip::Flush::None && data.size() < kMuch) {
        started_ = true;
        return true;
    }
    if (!data.empty()) {
        if (!deflate(data, window_, last, out, looksOf(level_)))
            return false;
        if (data.size() < kWindow)
            window_.erase(0, window_.size() - std::min(window_.size(), kWindow - data.size())).append(data);
        else
            window_.assign(data.substr(data.size() - kWindow));
        waiting_.clear();
        flushed_ = true;
    } else if (last) {
        out.append("\x03\0", 2);
    } else if (!flushed_) {
        out.append("\0\0\0\xff\xff", 5);
        flushed_ = true;
    }
    if (flush == zip::Flush::Full)
        window_.clear();
    if (last) {
        appendTail(format_, check_, size_, out);
        ended_ = true;
    }
    started_ = true;
    return true;
}

void InflateStream::begin()
{
    at_ = format_ == zip::Format::Raw ? At::Body : At::First;
    gzip_ = false;
    flags_ = 0;
    count_ = check_ = size_ = 0;
}

InflateStream::At InflateStream::after(At part) const noexcept
{
    if (part < At::ExtraLow && (flags_ & 4))
        return At::ExtraLow;
    if (part < At::Name && (flags_ & 8))
        return At::Name;
    if (part < At::Comment && (flags_ & 16))
        return At::Comment;
    return part < At::SumLow && (flags_ & 2) ? At::SumLow : At::Body;
}

bool InflateStream::head(std::uint8_t byte)
{
    const auto fault = [&](const char* message) {
        message_ = message;
        return false;
    };
    if (at_ != At::SumLow && at_ != At::SumHigh)
        sum_ = zip::crc32({reinterpret_cast<const char*>(&byte), 1}, at_ == At::First ? 0 : sum_);
    switch (at_) {
    case At::First:
        first_ = byte;
        at_ = At::Second;
        return true;
    case At::Second:
        if (first_ == 0x1f && byte == 0x8b && format_ != zip::Format::Zlib) {
            gzip_ = true;
            at_ = At::Method;
            return true;
        }
        if (format_ == zip::Format::Gzip || (first_ << 8 | byte) % 31)
            return fault("incorrect header check");
        if ((first_ & 15) != 8)
            return fault("unknown compression method");
        if (first_ >> 4 > 7)
            return fault("invalid window size");
        check_ = 1;
        count_ = byte & 32 ? 4 : 0;  // (the name of a dictionary)
        at_ = count_ ? At::Skipped : At::Body;
        return true;
    case At::Method:
        first_ = byte;
        at_ = At::Flags;
        return true;
    case At::Flags:
        if (first_ != 8)
            return fault("unknown compression method");
        if (byte & 0xE0)
            return fault("unknown header flags set");
        flags_ = byte;
        count_ = 6;  // (the time, and two bytes that say little)
        at_ = At::Skipped;
        return true;
    case At::ExtraLow:
        count_ = byte;
        at_ = At::ExtraHigh;
        return true;
    case At::ExtraHigh:
        count_ |= unsigned(byte) << 8;
        at_ = count_ ? At::Extra : after(At::Extra);
        return true;
    case At::Skipped:
    case At::Extra:
        if (--count_ == 0)
            at_ = after(at_);
        return count_ || gzip_ || fault("missing dictionary");
    case At::Name:
    case At::Comment:
        if (!byte)
            at_ = after(at_);
        return true;
    case At::SumLow:
        first_ = byte;
        at_ = At::SumHigh;
        return true;
    default:
        at_ = At::Body;
        return (first_ | unsigned(byte) << 8) == (sum_ & 0xFFFF) || fault("header crc mismatch");
    }
}

zip::Status InflateStream::write(std::string_view data, bool last, std::string& out)
{
    while (!data.empty()) {
        if (at_ < At::Body) {
            if (lenient_ && at_ == At::Second && format_ == zip::Format::Auto && (first_ != 0x1f || data[0] != '\x8b')
                && ((first_ & 15) != 8 || (first_ << 8 | std::uint8_t(data[0])) % 31)) {
                // The byte before may have come with another part.
                format_ = zip::Format::Raw;
                begin();
                const char before = char(first_);
                if (const zip::Status s = write({&before, 1}, false, out); s != zip::Status::Ok)
                    return s;
                continue;
            }
            if (!head(std::uint8_t(data[0])))
                return zip::Status::Error;
            data.remove_prefix(1);
        } else if (at_ == At::Body) {
            std::string_view made;
            const std::size_t before = data.size();
            const Inflater::Status s = inflater_.next(data, made);
            if (s == Inflater::Status::Fault) {
                message_ = inflater_.message();
                return zip::Status::Error;
            }
            made_ += made.size();
            if (most_ && made_ > most_) {
                message_ = "the output would pass the limit";
                return zip::Status::TooLarge;
            }
            if (!made.empty()) {
                check_ = gzip_ ? zip::crc32(made, check_) : format_ == zip::Format::Raw ? 0 : adler32(made, check_);
                size_ += std::uint32_t(made.size());
                // (Room for the rest, if it is as the begin.)
                if (s == Inflater::Status::More && before > data.size() && out.capacity() - out.size() < made.size())
                    out.reserve(out.size() + made.size() + std::size_t(1.1 * double(made.size()) * double(data.size()) / double(before - data.size())));
                out.append(made);
            }
            if (s == Inflater::Status::End) {
                at_ = format_ == zip::Format::Raw ? At::Closed : At::Tail;
                count_ = sum_ = 0;
            }
        } else if (at_ == At::Tail) {
            const std::uint32_t byte = std::uint8_t(data[0]);
            data.remove_prefix(1);
            sum_ |= byte << (gzip_ ? 8 * (count_ % 4) : 24 - 8 * count_);
            if (++count_ % 4)
                continue;
            if (sum_ != (count_ == 4 ? check_ : size_)) {
                message_ = count_ == 4 ? "incorrect data check" : "incorrect length check";
                return zip::Status::Error;
            }
            sum_ = 0;
            if (!gzip_)
                at_ = At::Closed;
            else if (count_ == 8)
                at_ = At::Between;
        } else if (at_ == At::Between && (lenient_ ? data[0] == '\x1f' : data[0] != 0)) {
            format_ = zip::Format::Gzip;
            begin();
        } else {
            at_ = At::Closed;
            trailing_ += data.size();
            break;
        }
    }
    if (at_ >= At::Between)
        return zip::Status::End;
    if (last)
        message_ = "unexpected end of file";
    return last ? zip::Status::Error : zip::Status::Ok;
}

}  // namespace pechka
