// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// Wire protocols of the clients of outside services, in C++: Redis's RESP (Bun.redis) and PostgreSQL's frontend/backend
// protocol (Bun.sql). The JavaScript of the clients keeps the state and the API; these encode a turn's commands into one
// buffer and read whole replies, making their values here. What is rare (errors, pushes, dates, binary replies) goes
// back to the JavaScript.
//   respEncode(list): [name, the number of arguments, the arguments, name, ...] to a Uint8Array of RESP arrays of bulk
//     strings.
//   respParse(bytes, at, queue): where it stopped (negated, less one, when the reply there is the JavaScript's to
//     read): the replies from 'at', each settling the promise at queue[head] when that is a promise and the reply is a
//     plain value. queue[0] is the head; see resp.hpp, which natives_net.cpp uses for a socket's reads and writes.
//   respRead(bytes, at, bufferProto, makeError): [the place after the reply at 'at', its value, whether it is a push]; undefined
//     when it is not complete, null when it is none. The bulk strings are bytes with 'bufferProto' for a prototype.
//   pgEncode(list): [op, name, text, params, types, ...] (op 1 parse and run, 2 run a prepared statement, 3 a simple
//     query, 4 parse and describe the statement) to a Uint8Array of the messages.
//   pgParse(bytes, at, queue, head, keys, oids, like, mode, settle, proto, size): [at, status, head, command, count]: the messages
//     of the results from 'at'. The queue holds four values a query from 'head': its promise, its statement, its rows
//     (made here) and its mode. Status 0: more bytes needed; 1: ReadyForQuery read; 2: the message at 'at' is the
//     JavaScript's; 3: call again. settle 1: a complete result gets its count and command and settles its promise
//     here, and 'head' moves on; 2: so do the results after it of the same statement and mode.
#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "pechka/rt/runtime.hpp"
#include "resp.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

/// A string value as UTF-8, a lone surrogate as U+FFFD.
void appendUtf8(std::string& out, const Value& s)
{
    const std::string_view bytes = s.latin1();
    if (bytes.data()) {
        for (const char ch : bytes) {
            const auto c = static_cast<unsigned char>(ch);
            if (c < 0x80) {
                out.push_back(char(c));
            } else {
                out.push_back(char(0xC0 | (c >> 6)));
                out.push_back(char(0x80 | (c & 0x3F)));
            }
        }
        return;
    }
    const std::u16string_view u = s.units();
    for (std::size_t i = 0; i < u.size(); ++i) {
        std::uint32_t c = u[i];
        if (c < 0x80) {
            out.push_back(char(c));
            continue;
        }
        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < u.size() && u[i + 1] >= 0xDC00 && u[i + 1] <= 0xDFFF) {
            c = 0x10000 + ((c - 0xD800) << 10) + (u[i + 1] - 0xDC00);
            ++i;
        } else if (c >= 0xD800 && c <= 0xDFFF) {
            c = 0xFFFD;
        }
        if (c < 0x800) {
            out.push_back(char(0xC0 | (c >> 6)));
        } else if (c < 0x10000) {
            out.push_back(char(0xE0 | (c >> 12)));
            out.push_back(char(0x80 | ((c >> 6) & 0x3F)));
        } else {
            out.push_back(char(0xF0 | (c >> 18)));
            out.push_back(char(0x80 | ((c >> 12) & 0x3F)));
            out.push_back(char(0x80 | ((c >> 6) & 0x3F)));
        }
        out.push_back(char(0x80 | (c & 0x3F)));
    }
}

/// A number, a string, a boolean or a bigint as JavaScript's String() writes it, in UTF-8.
void appendText(std::string& out, const Value& v)
{
    if (v.isString()) {
        appendUtf8(out, v);
    } else if (v.isInt()) {
        char b[16];
        const auto r = std::to_chars(b, b + sizeof b, v.toInt());
        out.append(b, r.ptr);
    } else {
        out += v.toString();
    }
}

Value bytesValue(script::Context& ctx, const std::string& s)
{
    Value u8 = ctx.newUint8ArrayUncleared(s.size());
    if (!s.empty())
        std::memcpy(u8.bytes().data, s.data(), s.size());
    return u8;
}

void appendDecimal(std::string& out, std::size_t n)
{
    char b[24];
    const auto r = std::to_chars(b, b + sizeof b, n);
    out.append(b, r.ptr);
}

// ------------------------------------------------------------------------------------------------- RESP ---

/// One RESP argument: a bulk string. Arrays are taken apart (one level, as the JavaScript client does).
void respArg(std::string& out, std::string& scratch, const Value& a, std::size_t& count, bool nested)
{
    if (!nested && a.isArray()) {
        const std::uint32_t n = a.length();
        std::vector<Value> items(n);
        a.elements(items.data(), n);
        for (const Value& x : items)
            respArg(out, scratch, x, count, true);
        return;
    }
    ++count;
    if (a.isArrayBuffer() || a.isTypedArray() || a.isDataView()) {
        const Value::Bytes b = a.bytes();
        out.push_back('$');
        appendDecimal(out, b.size);
        out += "\r\n";
        out.append(reinterpret_cast<const char*>(b.data), b.size);
        out += "\r\n";
        return;
    }
    scratch.clear();
    appendText(scratch, a);
    out.push_back('$');
    appendDecimal(out, scratch.size());
    out += "\r\n";
    out += scratch;
    out += "\r\n";
}

/// The elements of a long array one after another, a stretch at a time: no copy of the whole array is made.
class Walk
{
public:
    explicit Walk(const Value& list) : list_(list), n_(list.length()) {}
    std::uint32_t size() const { return n_; }
    /// (Elements are asked for in their order; the one before stays good until the next stretch is read.)
    const Value& operator[](std::uint32_t i)
    {
        if (i >= from_ + have_) {
            from_ = i;
            have_ = std::min(kStretch, n_ - i);
            list_.elements(part_, have_, from_);
        }
        return part_[i - from_];
    }

private:
    static constexpr std::uint32_t kStretch = 250;  // (of whole queries: `pgEncodeList` has five values for each)
    const Value& list_;
    std::uint32_t n_, from_ = 0, have_ = 0;
    Value part_[kStretch];
};

/// list: [name, the number of arguments, the arguments, name, ...].
void respEncodeList(std::string& out, const Value& list)
{
    // The text of an argument is in a buffer that is kept: a command at a time (Bun.redis one by one) makes no block of
    // memory but the bytes.
    Walk items(list);
    const std::uint32_t n = items.size();
    thread_local std::string scratch, body;
    out.reserve(out.size() + 12 * n);
    for (std::uint32_t i = 0; i + 1 < n;) {
        body.clear();
        std::size_t count = 0;
        respArg(body, scratch, items[i], count, true);
        const std::uint32_t na = std::uint32_t(items[i + 1].toInt());
        i += 2;
        for (std::uint32_t k = 0; k < na && i < n; ++k, ++i)
            respArg(body, scratch, items[i], count, false);
        out.push_back('*');
        appendDecimal(out, count);
        out += "\r\n";
        out += body;
    }
    for (std::string* kept : {&scratch, &body})
        if (kept->capacity() > 65536)
            *kept = std::string();
}

Value respEncode(script::Context& ctx, const Value& list)
{
    std::string out;
    respEncodeList(out, list);
    return bytesValue(ctx, out);
}

/// Reads one reply. 1: a value in 'out'; 0: not all of it is here; -1: an error or a push where only values are meant, or
/// bytes that are no reply.
struct RespReader
{
    script::Context& ctx;
    const std::uint8_t* b;
    std::size_t n;
    std::size_t p;
    // For `respRead`: the bulk strings as arrays of this prototype, and what makes an error reply a value.
    Value bufferProto{}, makeError{};

    /// The CR that ends the line from 'from', with its LF here too; npos when not.
    std::size_t lineEnd(std::size_t from) const
    {
        const void* cr = from < n ? std::memchr(b + from, '\r', n - from) : nullptr;
        if (!cr)
            return std::string::npos;
        const std::size_t e = std::size_t(static_cast<const std::uint8_t*>(cr) - b);
        return e + 1 < n ? e : std::string::npos;
    }
    bool integer(std::size_t from, std::size_t to, long long& v) const
    {
        const auto r = std::from_chars(reinterpret_cast<const char*>(b + from), reinterpret_cast<const char*>(b + to), v);
        return r.ec == std::errc() && r.ptr == reinterpret_cast<const char*>(b + to);
    }
    std::string_view view(std::size_t from, std::size_t to) const
    {
        return std::string_view(reinterpret_cast<const char*>(b + from), to - from);
    }

    Value latin1(std::size_t from, std::size_t to) const
    {
        const std::string_view t = view(from, to);
        for (const char c : t)
            if (static_cast<unsigned char>(c) >= 0x80)
                return ctx.strFill8(t.size(), [t](std::uint8_t* out) { std::memcpy(out, t.data(), t.size()); });
        return ctx.text(t);
    }

    /// An array, a set or a push.
    int list(Value& out, int depth)
    {
        const std::size_t start = p, end = lineEnd(p + 1);
        if (end == std::string::npos)
            return 0;
        long long len;
        if (!integer(p + 1, end, len))
            return -1;
        if (len > 0 && std::size_t(len) > n)  // (an element has three bytes or more)
            return 0;
        p = end + 2;
        if (len < 0) {
            out = Value::null();
            return 1;
        }
        std::vector<Value> items(static_cast<std::size_t>(len));
        for (Value& item : items)
            if (const int r = read(item, depth + 1); r != 1) {
                p = start;
                return r;
            }
        out = ctx.array(items.data(), items.size());
        return 1;
    }

    int read(Value& out, int depth)
    {
        if (p >= n)
            return 0;
        if (depth > 512)
            return -1;
        const std::uint8_t type = b[p];
        const std::size_t end = lineEnd(p + 1);
        if (end == std::string::npos)
            return 0;
        const std::size_t next = end + 2;
        switch (type) {
            case '+':
                out = latin1(p + 1, end);
                p = next;
                return 1;
            case '-':
                if (!makeError.isFunction())
                    return -1;
                out = makeError.call({latin1(p + 1, end)});
                p = next;
                return 1;
            case '(':
                out = ctx.global().get("BigInt").call({ctx.str(view(p + 1, end))});
                p = next;
                return 1;
            case ':': {
                long long v;
                if (!integer(p + 1, end, v))
                    return -1;
                out = Value(double(v));
                p = next;
                return 1;
            }
            case '_':
                out = Value::null();
                p = next;
                return 1;
            case '#':
                out = Value(end > p + 1 && b[end - 1] == 't');
                p = next;
                return 1;
            case ',': {
                const std::string t(view(p + 1, end));
                double d;
                if (t == "inf")
                    d = INFINITY;
                else if (t == "-inf")
                    d = -INFINITY;
                else if (t == "nan")
                    d = NAN;
                else {
                    char* stop = nullptr;
                    d = std::strtod(t.c_str(), &stop);
                    if (t.empty() || *stop)
                        return -1;
                }
                out = Value(d);
                p = next;
                return 1;
            }
            case '!':
                if (!makeError.isFunction())
                    return -1;
                [[fallthrough]];
            case '$':
            case '=': {
                long long len;
                if (!integer(p + 1, end, len))
                    return -1;
                if (len < 0) {
                    out = Value::null();
                    p = next;
                    return 1;
                }
                if (std::size_t(len) > n || next + std::size_t(len) + 2 > n)
                    return 0;
                std::size_t from = next;
                if (type == '=')
                    from += len >= 4 ? 4 : std::size_t(len);  // "txt:"
                if (type == '$' && bufferProto.isObject()) {
                    out = ctx.newUint8ArrayUncleared(std::size_t(len), bufferProto);
                    if (len)
                        std::memcpy(out.bytes().data, b + from, std::size_t(len));
                } else {
                    out = ctx.text(view(from, next + std::size_t(len)));
                    if (type == '!')
                        out = makeError.call({out});
                }
                p = next + std::size_t(len) + 2;
                return 1;
            }
            case '*':
            case '~': return list(out, depth);
            case '%':
            case '|': {
                long long len;
                if (!integer(p + 1, end, len))
                    return -1;
                const std::size_t start = p;
                p = next;
                const Value proto = std::exchange(bufferProto, Value());
                Value map = ctx.object();
                map.setPrototype(Value::null());  // as Bun's replies
                int r = 1;
                for (long long i = 0; i < len && r == 1; ++i) {
                    Value key, value;
                    bufferProto = Value();
                    r = read(key, depth + 1);
                    bufferProto = proto;
                    if (r == 1)
                        r = read(value, depth + 1);
                    if (r == 1)
                        map.set(key.toString(), value);
                }
                bufferProto = proto;
                if (r == 1 && type == '|')  // it comes before the value that it describes, which is the reply
                    r = read(out, depth + 1);
                else
                    out = map;
                if (r != 1)
                    p = start;
                return r;
            }
            default:
                return -1;  // '>' (a push: `respRead`) and anything unknown
        }
    }
};

/// The replies from 'at'; see the top of the file.
std::size_t respSettleFrom(script::Context& ctx, const std::uint8_t* data, std::size_t size, std::size_t from, const Value& list,
                           bool& more, std::uint32_t most = UINT32_MAX)
{
    Value queue = list;
    const std::uint32_t first = std::uint32_t(queue.get(0U).toInt());
    std::uint32_t head = first;
    const std::uint32_t queued = queue.length();
    RespReader r{ctx, data, size, from};
    more = false;
    while (r.p < r.n && head - first < most) {
        const std::size_t start = r.p;
        if (head >= queued) {
            more = true;  // a push, or a reply nobody waits for
            break;
        }
        const Value waiting = queue.get(head);
        if (!waiting.isPromise()) {
            more = true;
            break;
        }
        Value v;
        const int got = r.read(v, 0);
        if (got == 0)
            break;
        if (got < 0) {
            r.p = start;
            more = true;
            break;
        }
        ctx.resolvePromise(waiting, v);
        ++head;
    }
    if (head != first) {
        // Nobody waits any more: the array lets go of them all. (Emptying each place in its turn left the heap in pieces: 11 MB
        // more for 100,000 commands. One command at a time uses the same place again.)
        if (head == queued && queued > 2) {
            queue.set("length", Value(1));
            head = 1;
        }
        queue.set(0U, Value(double(head)));
    }
    return r.p;
}

Value respParse(script::Context& ctx, CallInfo& ci)
{
    const Value::Bytes bytes = ci.arg(0).bytes();
    bool more = false;
    const std::size_t p = respSettleFrom(ctx, bytes.data, bytes.size, std::size_t(ci.arg(1).toInt()), ci.arg(2), more);
    return Value(more ? -double(p) - 1 : double(p));
}

/// respRead(bytes, at, bufferProto, makeError) -> [the place after it, value, is a push], undefined when not all of the reply is
/// here, or null for bytes that are no reply.
Value respRead(script::Context& ctx, CallInfo& ci)
{
    const Value::Bytes bytes = ci.arg(0).bytes();
    RespReader r{ctx, bytes.data, bytes.size, std::size_t(ci.arg(1).toInt()), ci.arg(2), ci.arg(3)};
    // (A push is an array that no command waits for. None is inside another reply.)
    const bool push = r.p < r.n && r.b[r.p] == '>';
    Value v;
    const int got = push ? r.list(v, 0) : r.read(v, 0);
    return got > 0 ? ctx.array({Value(double(r.p)), v, Value(push)}) : got == 0 ? Value::undefined() : Value::null();
}

// --------------------------------------------------------------------------------------------- PostgreSQL ---

struct PgOut
{
    std::string s;
    explicit PgOut(std::string&& kept) : s(std::move(kept)) {}
    std::size_t begin(char type)
    {
        s.push_back(type);
        const std::size_t at = s.size();
        s.append(4, '\0');
        return at;
    }
    void end(std::size_t at)
    {
        const std::uint32_t len = std::uint32_t(s.size() - at);
        s[at] = char(len >> 24);
        s[at + 1] = char(len >> 16);
        s[at + 2] = char(len >> 8);
        s[at + 3] = char(len);
    }
    void i16(int v)
    {
        s.push_back(char((v >> 8) & 0xFF));
        s.push_back(char(v & 0xFF));
    }
    void i32(std::int32_t v)
    {
        s.push_back(char((v >> 24) & 0xFF));
        s.push_back(char((v >> 16) & 0xFF));
        s.push_back(char((v >> 8) & 0xFF));
        s.push_back(char(v & 0xFF));
    }
    void cstr(const Value& v)
    {
        if (!v.isNullish())
            appendUtf8(s, v);
        s.push_back('\0');
    }
};

/// 'declared': the number of parameters the message names (the statement's); it holds the values there are.
void pgBind(PgOut& o, std::string& scratch, const Value& name, const std::vector<Value>& params, int declared)
{
    const std::size_t at = o.begin('B');
    o.s.push_back('\0');
    o.cstr(name);
    o.i16(0);
    o.i16(declared);
    for (const Value& v : params) {
        if (v.isNullish()) {
            o.i32(-1);
            continue;
        }
        scratch.clear();
        if (v.isBool())
            scratch.push_back(v.toBool() ? 't' : 'f');
        else
            appendText(scratch, v);
        o.i32(std::int32_t(scratch.size()));
        o.s += scratch;
    }
    o.i16(0);
    o.end(at);
}

void pgExecuteSync(PgOut& o)
{
    std::size_t at = o.begin('E');
    o.s.push_back('\0');
    o.i32(0);
    o.end(at);
    at = o.begin('S');
    o.end(at);
}

/// See `pgEncode` at the top of the file.
void pgEncodeList(std::string& out, const Value& list)
{
    Walk items(list);
    const std::uint32_t n = items.size();
    PgOut o{std::move(out)};
    o.s.reserve(o.s.size() + 64 * (n / 5 + 1));
    std::string scratch;
    std::vector<Value> params, types;
    for (std::uint32_t i = 0; i + 4 < n; i += 5) {
        const int op = items[i].toInt();  // (the five are in one stretch)
        const Value& name = items[i + 1];
        const Value& text = items[i + 2];
        if (op == 3) {
            const std::size_t at = o.begin('Q');
            o.cstr(text);
            o.end(at);
            continue;
        }
        const std::uint32_t np = items[i + 3].length();
        params.assign(np, Value());
        items[i + 3].elements(params.data(), np);
        if (op == 1 || op == 4) {
            std::size_t at = o.begin('P');
            o.cstr(name);
            o.cstr(text);
            o.i16(int(np));
            const Value& t = items[i + 4];
            types.assign(np, Value());
            if (t.isArray())
                t.elements(types.data(), np);
            for (std::uint32_t k = 0; k < np; ++k)
                o.i32(types[k].isNumber() ? std::int32_t(types[k].toInt()) : 0);
            o.end(at);
            if (op == 4) {
                // Describe the statement (the types of its parameters and its columns) and no more.
                at = o.begin('D');
                o.s.push_back('S');
                o.cstr(name);
                o.end(at);
                at = o.begin('S');
                o.end(at);
                continue;
            }
            pgBind(o, scratch, name, params, int(np));
            at = o.begin('D');
            o.s.push_back('P');
            o.s.push_back('\0');
            o.end(at);
        } else {
            pgBind(o, scratch, name, params, items[i + 4].isNumber() ? items[i + 4].toInt() : int(np));
        }
        pgExecuteSync(o);
    }
    out = std::move(o.s);
}

std::int32_t be32(const std::uint8_t* p)
{
    return std::int32_t((std::uint32_t(p[0]) << 24) | (std::uint32_t(p[1]) << 16) | (std::uint32_t(p[2]) << 8) | p[3]);
}

/// A column's text as Bun gives it, by type (the types the JavaScript decodes come as oid 0: text).
Value pgValue(script::Context& ctx, std::int32_t oid, std::string_view t, const Value& bufferProto)
{
    switch (oid) {
        case 16: return Value(t == "t");
        case 21:
        case 23:
        case 26: {
            long long v;
            const auto r = std::from_chars(t.data(), t.data() + t.size(), v);
            if (r.ec == std::errc() && r.ptr == t.data() + t.size())
                return v >= INT32_MIN && v <= INT32_MAX ? Value(std::int32_t(v)) : Value(double(v));
            break;
        }
        case 700:
        case 701: {
            if (t == "NaN")
                return Value(double(NAN));
            if (t == "Infinity")
                return Value(double(INFINITY));
            if (t == "-Infinity")
                return Value(-double(INFINITY));
            const std::string s(t);
            char* stop = nullptr;
            const double d = std::strtod(s.c_str(), &stop);
            if (!s.empty() && !*stop)
                return Value(d);
            break;
        }
        case 114:
        case 3802: return ctx.parseJson(t);
        case -20: {  // int8 with the option `bigint`
            std::int64_t v;
            const auto r = std::from_chars(t.data(), t.data() + t.size(), v);
            if (r.ec == std::errc() && r.ptr == t.data() + t.size())
                return ctx.bigInt64(v);
            break;
        }
        case 17: {  // bytea: "\\x" and the digits, or (before PostgreSQL 9) text
            const bool hex = t.size() >= 2 && t[0] == '\\' && t[1] == 'x' && t.size() % 2 == 0;
            const std::size_t size = hex ? t.size() / 2 - 1 : t.size();
            Value out = ctx.newUint8ArrayUncleared(size, bufferProto);
            std::uint8_t* const to = size ? out.bytes().data : nullptr;
            if (!hex) {
                if (size)
                    std::memcpy(to, t.data(), size);
                return out;
            }
            const auto digit = [](char c) { return std::uint8_t(c <= '9' ? c - '0' : (c | 32) - 'a' + 10); };
            for (std::size_t i = 0; i < size; ++i)
                to[i] = std::uint8_t(digit(t[2 * i + 2]) << 4 | digit(t[2 * i + 3]));
            return out;
        }
        default: break;
    }
    return ctx.text(t);
}

/// What pgParse keeps between calls: the names it sets on a result, and the last command's string.
struct PgNames
{
    Value count, command, lastInsertRowid, affectedRows;
    Value lastCommand;
    std::string lastTag;
    Value bufferProto;  ///< of the bytes in a result (pgBuffers)
};

/// The messages of the results from 'at'; see the top of the file.
Value pgParse(script::Context& ctx, CallInfo& ci, PgNames& names)
{
    const Value::Bytes bytes = ci.arg(0).bytes();
    std::size_t at = std::size_t(ci.arg(1).toInt());
    Value queue = ci.arg(2);
    std::uint32_t head = std::uint32_t(ci.arg(3).toInt());
    const Value keysArg = ci.arg(4), oidsArg = ci.arg(5), like = ci.arg(6);
    const int mode = ci.arg(7).toInt();  // 0 objects, 1 arrays of values
    const int settle = ci.arg(8).toInt();
    const Value resultProto = ci.arg(9);  // of the rows arrays made here (the statement's own, for its results)
    std::vector<Value> keys, oidValues, cells;
    std::vector<std::int32_t> oids;
    bool fieldsKnown = keysArg.isArray();
    if (fieldsKnown) {
        const std::uint32_t nk = keysArg.length();
        keys.resize(nk);
        keysArg.elements(keys.data(), nk);
        oidValues.resize(nk);
        oidsArg.elements(oidValues.data(), nk);
        oids.resize(nk);
        for (std::uint32_t k = 0; k < nk; ++k)
            oids[k] = oidValues[k].toInt();
    }
    const std::uint32_t queued = queue.length();
    const Value statement = settle == 2 ? queue.get(head + 1) : Value();
    // The rows of the query at 'head': those of earlier calls, or made here and stored when the result is not complete.
    Value rows = queue.get(head + 2);
    bool stored = true;
    const auto needRows = [&] {
        if (!rows.isArray()) {
            rows = ctx.array();
            if (resultProto.isObject())
                rows.setPrototype(resultProto);
            stored = false;
        }
    };
    Value command = Value::undefined(), count = Value::undefined();
    int status = 0;
    const std::uint8_t* b = bytes.data;
    const std::size_t n = std::min(bytes.size, std::size_t(ci.arg(10).toInt()));  // (a buffer that is used again has old bytes behind)
    while (n - at >= 5) {
        const std::size_t len = std::size_t(be32(b + at + 1));
        if (n - at < len + 1)
            break;
        const std::uint8_t type = b[at];
        const std::size_t s = at + 5, e = at + 1 + len;
        if (type == '1' || type == '2' || type == '3') {  // parse, bind, close complete
            at = e;
            continue;
        }
        if (type == 'D' && fieldsKnown && mode <= 1) {
            const int cols = (b[s] << 8) | b[s + 1];
            if (std::size_t(cols) != keys.size()) {
                status = 2;
                break;
            }
            cells.assign(std::size_t(cols), Value());
            std::size_t i = s + 2;
            for (int k = 0; k < cols; ++k) {
                const std::int32_t cl = be32(b + i);
                i += 4;
                if (cl >= 0) {
                    cells[std::size_t(k)] = pgValue(ctx, oids[std::size_t(k)],
                                                    std::string_view(reinterpret_cast<const char*>(b + i), std::size_t(cl)), names.bufferProto);
                    i += std::size_t(cl);
                }
            }
            needRows();
            if (mode == 0) {
                // In the shape of the statement's model row; by the names when two columns have one name.
                Value row = ctx.objectLike(like, cells.data(), cells.size());
                rows.push(row.isUndefined() ? ctx.object(keys.data(), cells.data(), cells.size()) : row);
            } else {
                rows.push(ctx.array(cells.data(), cells.size()));
            }
            at = e;
            continue;
        }
        if (type == 'C') {
            // "INSERT 0 1", "SELECT 3", "CREATE TABLE": the command (two words for CREATE, DROP, ALTER) and the last number.
            std::string_view tag(reinterpret_cast<const char*>(b + s), e - 1 - s);
            const std::size_t sp = tag.find(' ');
            std::string_view word = tag.substr(0, sp);
            if (sp != std::string_view::npos && (word == "CREATE" || word == "DROP" || word == "ALTER"))
                word = tag.substr(0, tag.find(' ', sp + 1));
            if (names.lastTag != word) {
                names.lastTag = word;
                names.lastCommand = ctx.text(word);
            }
            long long c = 0;
            const std::size_t lastSpace = tag.rfind(' ');
            const std::string_view last = lastSpace == std::string_view::npos ? tag : tag.substr(lastSpace + 1);
            const auto r = std::from_chars(last.data(), last.data() + last.size(), c);
            const Value number(double(r.ec == std::errc() && r.ptr == last.data() + last.size() ? c : 0));
            if (settle) {
                needRows();
                rows.set(names.count, number);
                rows.set(names.command, names.lastCommand);
                rows.set(names.lastInsertRowid, Value::null());
                // The rows a command changed, as Bun has it: the count of these commands, 0 of the others.
                const bool affects = word == "INSERT" || word == "UPDATE" || word == "DELETE" || word == "MERGE" || word == "COPY";
                rows.set(names.affectedRows, affects ? number : Value(double(0)));
                at = e;
                continue;
            }
            // The JavaScript takes each result as it ends: a simple query has one for each statement of its text.
            command = names.lastCommand;
            count = number;
            at = e;
            status = 3;
            break;
        }
        if (type == 'Z') {
            at = e;
            if (!settle || !rows.isArray()) {
                status = 1;
                break;
            }
            ctx.resolvePromise(queue.get(head), rows);
            head += 4;
            rows = Value::undefined();
            stored = true;
            if (settle == 2 && head < queued && queue.get(head + 1).sameReference(statement) && queue.get(head + 3).toInt() == mode)
                continue;
            status = 3;
            break;
        }
        status = 2;  // the JavaScript's: row description, no data, an error, a notice, a row it decodes itself
        break;
    }
    if (!stored)
        queue.set(head + 2, rows);
    const Value out[5] = {Value(double(at)), Value(status), Value(double(head)), command, count};
    return ctx.array(out, 5);
}

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

}  // namespace

void respEncodeTo(std::string& out, const script::Value& list) { respEncodeList(out, list); }
void pgEncodeTo(std::string& out, const script::Value& list) { pgEncodeList(out, list); }

std::size_t respSettle(script::Context& ctx, const std::uint8_t* data, std::size_t size, std::size_t from,
                       const script::Value& queue, bool& more, std::uint32_t most)
{
    return respSettleFrom(ctx, data, size, from, queue, more, most);
}

void installProtoNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();
    Value p = ctx.object();
    def(ctx, p, "respEncode", [&ctx](CallInfo& ci) -> Value { return respEncode(ctx, ci.arg(0)); }, 1);
    def(ctx, p, "respParse", [&ctx](CallInfo& ci) -> Value { return respParse(ctx, ci); }, 3);
    def(ctx, p, "respRead", [&ctx](CallInfo& ci) -> Value { return respRead(ctx, ci); }, 4);
    def(ctx, p, "pgEncode", [&ctx](CallInfo& ci) -> Value { 
        std::string out;
        pgEncodeList(out, ci.arg(0));
        return bytesValue(ctx, out);
    }, 1);
    auto names = std::make_shared<PgNames>();
    names->count = ctx.str("count");
    names->command = ctx.str("command");
    names->lastInsertRowid = ctx.str("lastInsertRowid");
    names->affectedRows = ctx.str("affectedRows");
    rt.atShutdown([names] { *names = PgNames(); });
    def(ctx, p, "pgParse", [&ctx, names](CallInfo& ci) -> Value { return pgParse(ctx, ci, *names); }, 11);
    def(ctx, p, "pgBuffers", [names](CallInfo& ci) -> Value {
        names->bufferProto = ci.arg(0);
        return Value::undefined();
    }, 1);
    // A statement's model row for Context::objectLike: its columns' names, each undefined.
    def(ctx, p, "pgLike", [&ctx](CallInfo& ci) -> Value {
        const std::uint32_t n = ci.arg(0).length();
        std::vector<Value> keys(n), blank(n, Value::undefined());
        ci.arg(0).elements(keys.data(), n);
        return ctx.object(keys.data(), blank.data(), n);
    }, 1);
    native.set("proto", p);
}

}  // namespace pechka
