// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Compression natives on libcore's libzip (zlib): one-shot and streaming deflate and inflate, CRC-32.
//   deflate(format, data, level, windowBits, memLevel, strategy) -> Uint8Array
//   inflate(format, data, maxOutput) -> Uint8Array | [-1, message] on bad data | [-2, message] past the cap
//   stream(deflate, format, level, windowBits, memLevel, strategy, maxOutput, dictionary) -> s
//   streamWrite(s, data, flush) -> Uint8Array, or [code, message] on an error; flush 0 none, 2 sync, 3 full, 4 finish
//   crc32(data, initial) -> number
// format: 0 zlib, 1 gzip, 2 raw, 3 auto.
#include <cstring>
#include <memory>
#include <string>

#include "rt/runtime.hpp"
#include "zip/zip.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

std::string_view viewOf(const Value& v, std::string& scratch)
{
    if (v.isString()) {
        scratch = v.toString();
        return scratch;
    }
    if (v.isNullish())
        return {};
    const Value::Bytes b = v.bytes();
    return std::string_view(reinterpret_cast<const char*>(b.data), b.size);
}

Value bytes(script::Context& ctx, const std::string& s)
{
    Value u8 = ctx.newUint8Array(s.size());
    if (!s.empty())
        std::memcpy(u8.bytes().data, s.data(), s.size());
    return u8;
}

zip::Options optionsOf(const CallInfo& ci, std::size_t first)
{
    zip::Options o;
    if (ci.arg(first).isNumber())
        o.level = ci.arg(first).toInt();
    if (ci.arg(first + 1).isNumber())
        o.windowBits = ci.arg(first + 1).toInt();
    if (ci.arg(first + 2).isNumber())
        o.memLevel = ci.arg(first + 2).toInt();
    if (ci.arg(first + 3).isNumber())
        o.strategy = ci.arg(first + 3).toInt();
    return o;
}

const int kStreamKey = 0;
void freeStream(void* p) { delete static_cast<zip::Stream*>(p); }

}  // namespace

void installZipNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    native.set("zip", n);

    def(ctx, n, "deflate", [&ctx](CallInfo& ci) -> Value {
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        if (zip::deflate(zip::Format(ci.arg(0).toInt()), data, out, optionsOf(ci, 2)) != zip::Status::Ok)
            ci.fail(script::ErrorCode::Exception, "deflate failed");
        return bytes(ctx, out);
    }, 6);
    def(ctx, n, "inflate", [&ctx](CallInfo& ci) -> Value {
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        zip::Options o;
        if (ci.arg(2).isNumber())
            o.maxOutput = std::size_t(ci.arg(2).toDouble());
        const char* message = "";
        const zip::Status st = zip::inflate(zip::Format(ci.arg(0).toInt()), data, out, o, &message);
        if (st == zip::Status::Ok)
            return bytes(ctx, out);
        return ctx.array({Value(st == zip::Status::TooLarge ? -2 : -1), ctx.str(message ? message : "")});
    }, 3);
    def(ctx, n, "stream", [&ctx](CallInfo& ci) -> Value {
        zip::Options o = optionsOf(ci, 2);
        if (ci.arg(6).isNumber())
            o.maxOutput = std::size_t(ci.arg(6).toDouble());
        std::string scratch;
        o.dictionary = viewOf(ci.arg(7), scratch);  // the stream keeps its own copy
        const zip::Format f = zip::Format(ci.arg(1).toInt());
        std::unique_ptr<zip::Stream> made = ci.arg(0).toBool() ? zip::Stream::deflater(f, o) : zip::Stream::inflater(f, o);
        if (!made)
            ci.fail(script::ErrorCode::Exception, "could not make the stream");
        zip::Stream* s = made.release();
        return ctx.native(&kStreamKey, s, freeStream);
    }, 8);
    def(ctx, n, "streamWrite", [&ctx](CallInfo& ci) -> Value {
        auto* s = static_cast<zip::Stream*>(ci.arg(0).nativeHandle(&kStreamKey));
        if (!s)
            ci.fail(script::ErrorCode::TypeError, "not a zlib stream");
        std::string scratch, out;
        const std::string_view data = viewOf(ci.arg(1), scratch);
        const int f = ci.arg(2).toInt();
        const zip::Flush flush = f == 4 ? zip::Flush::Finish : f == 3 ? zip::Flush::Full : f == 2 ? zip::Flush::Sync : zip::Flush::None;
        const zip::Status st = s->write(data.data(), data.size(), flush, out);
        if (st == zip::Status::Error || st == zip::Status::TooLarge)
            return ctx.array({Value(st == zip::Status::TooLarge ? -2 : -1), ctx.str(s->message())});
        return bytes(ctx, out);
    }, 3);
    def(ctx, n, "crc32", [](CallInfo& ci) -> Value {
        std::string scratch;
        const std::string_view data = viewOf(ci.arg(0), scratch);
        const std::uint32_t initial = ci.arg(1).isNumber() ? std::uint32_t(ci.arg(1).toDouble()) : 0;
        return Value(double(zip::crc32(data, initial)));
    }, 2);
}

}  // namespace pechka
