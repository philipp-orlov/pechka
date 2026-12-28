// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// bun:ffi: shared libraries, calls of C functions by their address, memory at an address, and C function pointers that
// call JavaScript. The group is made at its first use: ffi() -> the object of these functions.
//   open(path) -> handle | the system's message (a string); sym(handle, name) -> address | 0; close(handle)
//   bind(name, address, [argument kinds], return kind) -> a function that converts its arguments as Bun does and calls
//   ptr(view, offset?) -> address | an Error (returned, as Bun's does)
//   read.u8(address, offset?) and the others
//   toArrayBuffer(address, offset?, length?, context?, deallocator?) -> an ArrayBuffer over that memory, with no copy
//   cstring(address, offset?, length?) -> string
//   callback(fn, [argument kinds], return kind, threadsafe) -> the address of a C function; closeCallback(address)
// A kind is the number of Bun's FFIType.
//
// No code is generated and no assembly is written. A call goes through a C function pointer whose parameters are all
// the integer registers, then all the vector registers, then words of the stack: the compiler places them as the
// calling rule says, and a function that takes fewer reads only its own. A callback is one of a fixed set of C
// functions with those parameters.
//   arm64 (AAPCS64): 8 integer and 8 vector registers; the rest in 8-byte slots (Apple: each at its own size).
//   x86-64 (System V): 6 integer and 8 vector registers; the rest in 8-byte slots.
//   x86-64 (Windows): 4 places, each the integer or the vector register of its position; the rest in 8-byte slots.
// Not covered: structures by value, long double; variadic functions on Apple arm64 (their variable arguments go on
// the stack) and floating-point variable arguments on Windows (they go in both registers). On Windows a callback that
// takes a floating-point value among its first four arguments is one of 8 for each choice of those four.
#include <array>
#include <atomic>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#if defined(_WIN32)
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#include "pechka/rt/runtime.hpp"

namespace pechka {

namespace {

using script::CallInfo;
using script::ErrorCode;
using script::Value;
using U = std::uint64_t;
using D = double;

template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

// Bun's FFIType numbers.
enum Kind : std::uint8_t
{
    kChar, kI8, kU8, kI16, kU16, kI32, kU32, kI64, kU64, kF64, kF32, kBool, kPtr, kVoid, kCString, kI64Fast, kU64Fast,
    kFunction, kNapiEnv, kNapiValue, kBuffer, kBufferLength,
};
const char* const kKindNames[] = {"char", "i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "f64", "f32", "bool",
                                  "ptr", "void", "cstring", "i64_fast", "u64_fast", "function", "napi_env", "napi_value",
                                  "buffer", "buffer_length"};

// ---- where the arguments go ----

#if defined(_WIN32)
constexpr unsigned kGprs = 4, kFprs = 4;
#elif defined(__aarch64__)
constexpr unsigned kGprs = 8, kFprs = 8;
#elif defined(__x86_64__)
constexpr unsigned kGprs = 6, kFprs = 8;
#else
#error "bun:ffi: no calling rule for this processor"
#endif
constexpr unsigned kCallStackWords = 32;      // the words of stack a call can pass
#if defined(_WIN32)
constexpr unsigned kCallbackStackWords = 24;  // and a callback can read (Windows has 4 places in registers, not 14)
#else
constexpr unsigned kCallbackStackWords = 16;  // and a callback can read
#endif

struct Place
{
    std::uint8_t kind;
    std::uint8_t where;  // 0: integer register `at`; 1: vector register `at`; 2: stack, byte `at`
    std::uint8_t size;   // on the stack
    std::uint16_t at;
};

struct Signature
{
    std::vector<Place> args;
    std::uint8_t ret = kVoid;
    unsigned stackBytes = 0;
    unsigned vectorMask = 0;  // Windows: which of the first four places are vector registers
};

#if defined(__APPLE__)
unsigned stackSize(std::uint8_t kind)
{
    switch (kind) {
        case kChar: case kI8: case kU8: case kBool: return 1;
        case kI16: case kU16: return 2;
        case kI32: case kU32: case kF32: return 4;
        default: return 8;
    }
}
#else
unsigned stackSize(std::uint8_t) { return 8; }
#endif

Signature layout(const Value& kinds, std::uint8_t ret)
{
    Signature s;
    s.ret = ret;
    const std::uint32_t count = kinds.length();
#if !defined(_WIN32)
    unsigned g = 0, f = 0;
#endif
    for (std::uint32_t i = 0; i < count; i++) {
        Place p{std::uint8_t(kinds.get(i).toInt()), 0, 8, 0};
        const bool vector = p.kind == kF64 || p.kind == kF32;
#if defined(_WIN32)
        const bool inRegister = i < 4;
        if (inRegister) {
            p.where = vector ? 1 : 0;
            p.at = std::uint16_t(i);
            if (vector)
                s.vectorMask |= 1u << i;
        }
#else
        const bool inRegister = vector ? f < kFprs : g < kGprs;
        if (inRegister) {
            p.where = vector ? 1 : 0;
            p.at = std::uint16_t(vector ? f++ : g++);
        }
#endif
        if (!inRegister) {
            p.where = 2;
            p.size = std::uint8_t(stackSize(p.kind));
            p.at = std::uint16_t((s.stackBytes + p.size - 1) / p.size * p.size);
            s.stackBytes = p.at + p.size;
        }
        s.args.push_back(p);
    }
    return s;
}

// ---- the call ----

#define PECHKA_U8 U, U, U, U, U, U, U, U
#define PECHKA_W8(a, b) a[b], a[b + 1], a[b + 2], a[b + 3], a[b + 4], a[b + 5], a[b + 6], a[b + 7]

#if defined(_WIN32)

template <class A>
A pick(U g, D f)
{
    if constexpr (std::is_same_v<A, D>)
        return f;
    else
        return g;
}
// One function for each choice of the four registers: `M` has a bit for each place that is a vector register.
template <class R, int M>
R callMasked(void* fn, const U* g, const D* f, const U* s)
{
    using A0 = std::conditional_t<(M & 1) != 0, D, U>;
    using A1 = std::conditional_t<(M & 2) != 0, D, U>;
    using A2 = std::conditional_t<(M & 4) != 0, D, U>;
    using A3 = std::conditional_t<(M & 8) != 0, D, U>;
    return reinterpret_cast<R (*)(A0, A1, A2, A3, PECHKA_U8, PECHKA_U8, PECHKA_U8, PECHKA_U8)>(fn)(
        pick<A0>(g[0], f[0]), pick<A1>(g[1], f[1]), pick<A2>(g[2], f[2]), pick<A3>(g[3], f[3]), PECHKA_W8(s, 0),
        PECHKA_W8(s, 8), PECHKA_W8(s, 16), PECHKA_W8(s, 24));
}
template <class R>
R call(const Signature& sig, void* fn, const U* g, const D* f, const U* s)
{
    using Fn = R (*)(void*, const U*, const D*, const U*);
    static const Fn table[16] = {callMasked<R, 0>,  callMasked<R, 1>,  callMasked<R, 2>,  callMasked<R, 3>,
                                 callMasked<R, 4>,  callMasked<R, 5>,  callMasked<R, 6>,  callMasked<R, 7>,
                                 callMasked<R, 8>,  callMasked<R, 9>,  callMasked<R, 10>, callMasked<R, 11>,
                                 callMasked<R, 12>, callMasked<R, 13>, callMasked<R, 14>, callMasked<R, 15>};
    return table[sig.vectorMask](fn, g, f, s);
}

#else

#if defined(__aarch64__)
#define PECHKA_REG_TYPES PECHKA_U8, D, D, D, D, D, D, D, D
#define PECHKA_REG_VALUES PECHKA_W8(g, 0), PECHKA_W8(f, 0)
// As they are passed: a function that is not variadic and one that is take them the same way (not on Apple, see above).
#define PECHKA_REST
#else
#define PECHKA_REG_TYPES U, U, U, U, U, U, D, D, D, D, D, D, D, D
#define PECHKA_REG_VALUES g[0], g[1], g[2], g[3], g[4], g[5], PECHKA_W8(f, 0)
// The words of the stack as variable arguments: they go where fixed ones would, and the compiler also sets the count
// of vector registers that a variadic function (printf) reads.
#define PECHKA_REST , ...
#endif

template <class R>
R call(const Signature& sig, void* fn, const U* g, const D* f, const U* s)
{
    if (sig.stackBytes == 0)
        return reinterpret_cast<R (*)(PECHKA_REG_TYPES PECHKA_REST)>(fn)(PECHKA_REG_VALUES);
#if defined(__aarch64__)
    return reinterpret_cast<R (*)(PECHKA_REG_TYPES, PECHKA_U8, PECHKA_U8, PECHKA_U8, PECHKA_U8)>(fn)(
        PECHKA_REG_VALUES, PECHKA_W8(s, 0), PECHKA_W8(s, 8), PECHKA_W8(s, 16), PECHKA_W8(s, 24));
#else
    return reinterpret_cast<R (*)(PECHKA_REG_TYPES, ...)>(fn)(PECHKA_REG_VALUES, PECHKA_W8(s, 0), PECHKA_W8(s, 8),
                                                              PECHKA_W8(s, 16), PECHKA_W8(s, 24));
#endif
}

#endif

// ---- values to and from C ----

U bitsOf(D d)
{
    U u;
    std::memcpy(&u, &d, 8);
    return u;
}
D doubleOf(U u)
{
    D d;
    std::memcpy(&d, &u, 8);
    return d;
}

/// A number as a 64-bit integer the way JavaScript wraps one: the fraction dropped, modulo 2^64; 0 for NaN and the
/// infinities.
U wrap64(double d)
{
    if (!std::isfinite(d))
        return 0;
    d = std::trunc(d);
    if (std::fabs(d) < 9.2e18)
        return U(std::int64_t(d));
    d = std::fmod(d, 18446744073709551616.0);
    if (d < 0)
        d += 18446744073709551616.0;
    return d >= 9223372036854775808.0 ? U(d - 9223372036854775808.0) + (U(1) << 63) : U(d);
}

/// A number as an address, the way a C cast makes one: at the ends of the signed range when it is past them.
U address(double d)
{
    if (d != d)
        return 0;
    if (d >= 9223372036854775808.0)
        return U(INT64_MAX);
    if (d <= -9223372036854775808.0)
        return U(INT64_MIN);
    return U(std::int64_t(d));
}

struct Ffi
{
    Runtime& rt;
    script::Context& ctx;
    // The engine's C++ interface does not read a BigInt and makes no negative one: JavaScript's own functions do it.
    Value asIntN, asUintN, toText, toNumber;

    [[noreturn]] void fail(const std::string& message, const char* code = nullptr)
    {
        Value e = ctx.makeException(ErrorCode::TypeError, message);
        if (code)
            e.set("code", ctx.str(code));
        throw script::Exception(ErrorCode::TypeError, message, e, std::string());
    }
    [[noreturn]] void cannotConvert(std::uint8_t kind)
    {
        fail(std::string("bun:ffi cannot convert argument to '") + kKindNames[kind] + "'");
    }

    U bigintBits(const Value& v)
    {
        const Value args[] = {Value(64.0), v};
        const Value low = asUintN.call(args, 2);
        return std::strtoull(toText.call(&low, 1).toString().c_str(), nullptr, 10);
    }
    Value bigint(std::int64_t v)
    {
        if (v >= 0)
            return ctx.bigUint64(U(v));
        const Value args[] = {Value(64.0), ctx.bigUint64(U(v))};
        return asIntN.call(args, 2);
    }

    /// The address a value stands for: a number, a BigInt, the bytes of a buffer or a view, the `ptr` of an object (a
    /// JSCallback, a function of a library). `text` keeps a string given for a cstring until the call is done.
    U pointer(std::uint8_t kind, const Value& v, std::vector<std::string>* text)
    {
        if (v.isNullish()) {
            if (kind == kFunction)
                fail("bun:ffi: expected a callback (a JSCallback or an FFI function) but got undefined/null");
            return 0;
        }
        if (v.isNumber())
            return address(v.toDouble());
        if (v.isBigInt())
            return bigintBits(v);
        if (v.isString()) {
            if (kind != kCString || !text)
                fail("To convert a string to a pointer, encode it as a buffer");
            text->push_back(v.toString());
            return U(reinterpret_cast<std::uintptr_t>(text->back().c_str()));
        }
        if (v.isObject()) {
            if (v.isTypedArray() || v.isDataView() || v.isArrayBuffer())
                return U(reinterpret_cast<std::uintptr_t>(v.bytes().data));
            const Value p = v.get("ptr");
            if (p.isNumber())
                return address(p.toDouble());
            if (p.isBigInt())
                return bigintBits(p);
        }
        cannotConvert(kind);
    }

    /// The 64 bits C takes for `v` as `kind` (a floating-point value: its bits; a float in the low half), converted as
    /// Bun converts.
    U toC(std::uint8_t kind, const Value& v, std::vector<std::string>* text)
    {
        switch (kind) {
            case kChar: case kI8: case kU8: case kI16: case kU16: case kI32: case kU32: {
                if (v.isString() || v.isSymbol())
                    cannotConvert(kind);
                const U bits = v.isBigInt() ? bigintBits(v) : wrap64(v.toDouble());
                // Extended to the whole register: Apple arm64 and the x86-64 compilers expect that of the caller.
                switch (kind) {
                    case kChar: case kI8: return U(std::int64_t(std::int8_t(bits)));
                    case kU8: return std::uint8_t(bits);
                    case kI16: return U(std::int64_t(std::int16_t(bits)));
                    case kU16: return std::uint16_t(bits);
                    case kI32: return U(std::int64_t(std::int32_t(bits)));
                    default: return std::uint32_t(bits);
                }
            }
            case kI64: case kU64: case kI64Fast: case kU64Fast:
                if (v.isNumber())
                    return wrap64(v.toDouble());
                if (v.isBigInt())
                    return bigintBits(v);
                cannotConvert(kind);
            case kF64: case kF32: {
                if (v.isString() || v.isSymbol())
                    cannotConvert(kind);
                const double d = v.isBigInt() ? toNumber.call(&v, 1).toDouble() : v.toDouble();
                if (kind == kF64)
                    return bitsOf(d);
                const float f = float(d);
                std::uint32_t bits;
                std::memcpy(&bits, &f, 4);
                return bits;
            }
            case kBool: return v.toBool() ? 1 : 0;
            case kBuffer: case kBufferLength: {
                if (!v.isObject() || !(v.isTypedArray() || v.isDataView()))
                    fail(std::string("bun:ffi '") + kKindNames[kind] + "' argument must be a TypedArray or DataView");
                const Value::Bytes b = v.bytes();
                return kind == kBuffer ? U(reinterpret_cast<std::uintptr_t>(b.data)) : U(b.size);
            }
            case kVoid: return 0;
            default: return pointer(kind, v, text);
        }
    }

    Value number(U v) { return v < (U(1) << 53) - 1 ? Value(double(v)) : ctx.bigUint64(v); }

    /// The JavaScript value of what C gave as `kind`.
    Value fromC(std::uint8_t kind, U bits)
    {
        switch (kind) {
            case kChar: case kI8: return Value(std::int32_t(std::int8_t(bits)));
            case kU8: return Value(std::int32_t(std::uint8_t(bits)));
            case kI16: return Value(std::int32_t(std::int16_t(bits)));
            case kU16: return Value(std::int32_t(std::uint16_t(bits)));
            case kI32: return Value(std::int32_t(bits));
            case kU32: return Value(double(std::uint32_t(bits)));
            case kI64: return bigint(std::int64_t(bits));
            case kU64: case kBufferLength: return ctx.bigUint64(bits);
            case kI64Fast: {
                const std::int64_t v = std::int64_t(bits);
                return v > -(std::int64_t(1) << 53) && v < (std::int64_t(1) << 53) ? Value(double(v)) : bigint(v);
            }
            case kU64Fast: return number(bits);
            case kF64: return Value(doubleOf(bits));
            case kF32: {
                float f;
                const std::uint32_t low = std::uint32_t(bits);
                std::memcpy(&f, &low, 4);
                return Value(double(f));
            }
            case kBool: return Value((bits & 0xff) != 0);
            case kVoid: return Value::undefined();
            case kCString: {
                const char* s = reinterpret_cast<const char*>(std::uintptr_t(bits));
                return s ? utf8String(ctx, std::string_view(s, std::strlen(s))) : Value::null();
            }
            default: return bits ? number(bits) : Value::null();
        }
    }
};

// What a callback threw: the call of C that it ran in throws it once C has returned (C++ cannot unwind through C).
thread_local std::exception_ptr tlPending;
thread_local bool tlThrew = false;  // read after every call: a plain flag costs no check of the other's construction

Value invoke(Ffi& st, const Signature& sig, void* fn, CallInfo& ci)
{
    U g[8] = {};
    D f[8] = {};
    U s[kCallStackWords];
    if (sig.stackBytes)
        std::memset(s, 0, sizeof s);
    std::vector<std::string> text;
    const script::CallInfo::Args args = ci.args();
    const Value undefined = Value::undefined();
    std::size_t i = 0;
    for (const Place& p : sig.args) {
        const U bits = st.toC(p.kind, i < args.size() ? args[i] : undefined, &text);
        i++;
        if (p.where == 0)
            g[p.at] = bits;
        else if (p.where == 1)
            f[p.at] = doubleOf(bits);
        else
            std::memcpy(reinterpret_cast<char*>(s) + p.at, &bits, p.size);
    }
    const U result = sig.ret == kF64 || sig.ret == kF32 ? bitsOf(call<D>(sig, fn, g, f, s)) : call<U>(sig, fn, g, f, s);
    if (tlThrew) {
        tlThrew = false;
        std::rethrow_exception(std::exchange(tlPending, nullptr));
    }
    return st.fromC(sig.ret, result);
}

// ---- callbacks ----

constexpr int kCallbacks = 256;
#if defined(_WIN32)
// On Windows a floating-point argument among the first four is in the vector register of its place, which a function
// with an integer parameter there does not read. Each choice of those four (Signature::vectorMask, 1 to 15) has
// kMaskedSlots thunks of its own, at the slots after the kCallbacks of the integer ones.
constexpr int kMaskedSlots = 8;
constexpr int kAllSlots = kCallbacks + 15 * kMaskedSlots;
#else
constexpr int kAllSlots = kCallbacks;
#endif

struct Callback
{
    std::atomic<Runtime*> rt{nullptr};  // null: the slot is free
    Ffi* st = nullptr;
    Value fn;
    Signature sig;
    bool threadsafe = false;
    std::uint32_t generation = 0;  // a call posted for a callback that was closed since is dropped
    std::string text;              // the string it returned last as a cstring: C reads it after the return
};
Callback gCallbacks[kAllSlots];
std::mutex gCallbackMutex;  // taking and freeing a slot, and a call from a thread that is not the callback's
thread_local Runtime* tlRuntime = nullptr;
thread_local int tlSlot = 0;

U argumentBits(const Place& p, const U* g, const D* f, const U* s)
{
    if (p.where == 0)
        return g[p.at];
    if (p.where == 1)
        return bitsOf(f[p.at]);
    U bits = 0;
    std::memcpy(&bits, reinterpret_cast<const char*>(s) + p.at, p.size);
    return bits;
}

void arguments(Callback& cb, std::vector<Value>& out, const U* g, const D* f, const U* s)
{
    out.reserve(cb.sig.args.size());
    for (const Place& p : cb.sig.args)
        out.push_back(cb.st->fromC(p.kind == kBuffer ? std::uint8_t(kPtr) : p.kind, argumentBits(p, g, f, s)));
}

/// C called the callback of `slot` with these registers and words of the stack.
U enter(int slot, const U* g, const D* f, const U* s)
{
    Callback& cb = gCallbacks[slot];
    Runtime* rt = cb.rt.load(std::memory_order_acquire);
    if (rt != tlRuntime || cb.threadsafe) {
        // Not on its thread, or asked for as threadsafe: the arguments are copied and JavaScript runs from the loop.
        // C gets 0 at once.
        std::lock_guard<std::mutex> lock(gCallbackMutex);
        rt = cb.rt.load();
        if (!rt)
            return 0;
        std::array<U, kGprs> gs;
        std::array<D, kFprs> fs;
        std::array<U, kCallbackStackWords> ss;
        std::memcpy(gs.data(), g, sizeof gs);
        std::memcpy(fs.data(), f, sizeof fs);
        std::memcpy(ss.data(), s, sizeof ss);
        rt->loop().tryPost([slot, generation = cb.generation, gs, fs, ss] {
            Callback& c = gCallbacks[slot];
            Runtime* owner = c.rt.load();
            if (!owner || owner != tlRuntime || c.generation != generation)
                return;
            std::vector<Value> args;
            arguments(c, args, gs.data(), fs.data(), ss.data());
            owner->callback(c.fn, args.data(), args.size());
        });
        return 0;
    }
    try {
        std::vector<Value> args;
        arguments(cb, args, g, f, s);
        const Value result = cb.fn.call(args.data(), args.size());
        if (cb.sig.ret == kCString && result.isString()) {
            cb.text = result.toString();
            return U(reinterpret_cast<std::uintptr_t>(cb.text.c_str()));
        }
        return cb.st->toC(cb.sig.ret, result, nullptr);
    } catch (...) {
        if (!tlThrew) {
            tlPending = std::current_exception();
            tlThrew = true;
        }
        return 0;
    }
}

#if defined(_MSC_VER)
#define PECHKA_NOINLINE __declspec(noinline)
#else
#define PECHKA_NOINLINE __attribute__((noinline))
#endif

// The words of stack a callback reads: kCallbackStackWords of them.
#if defined(_WIN32)
#define PECHKA_S16_PARAMS                                                                                                   \
    U s0, U s1, U s2, U s3, U s4, U s5, U s6, U s7, U s8, U s9, U s10, U s11, U s12, U s13, U s14, U s15, U s16, U s17, \
        U s18, U s19, U s20, U s21, U s22, U s23
#define PECHKA_S16 s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15, s16, s17, s18, s19, s20, s21, s22, s23
#else
#define PECHKA_S16_PARAMS U s0, U s1, U s2, U s3, U s4, U s5, U s6, U s7, U s8, U s9, U s10, U s11, U s12, U s13, U s14, U s15
#define PECHKA_S16 s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15
#endif
#if defined(_WIN32)
#define PECHKA_THUNK_PARAMS U g0, U g1, U g2, U g3, PECHKA_S16_PARAMS
#define PECHKA_THUNK_ARGS g0, g1, g2, g3, PECHKA_S16
#define PECHKA_THUNK_G g0, g1, g2, g3
#define PECHKA_THUNK_F 0, 0, 0, 0
#elif defined(__aarch64__)
#define PECHKA_THUNK_PARAMS \
    U g0, U g1, U g2, U g3, U g4, U g5, U g6, U g7, D f0, D f1, D f2, D f3, D f4, D f5, D f6, D f7, PECHKA_S16_PARAMS
#define PECHKA_THUNK_ARGS g0, g1, g2, g3, g4, g5, g6, g7, f0, f1, f2, f3, f4, f5, f6, f7, PECHKA_S16
#define PECHKA_THUNK_G g0, g1, g2, g3, g4, g5, g6, g7
#define PECHKA_THUNK_F f0, f1, f2, f3, f4, f5, f6, f7
#else
#define PECHKA_THUNK_PARAMS \
    U g0, U g1, U g2, U g3, U g4, U g5, D f0, D f1, D f2, D f3, D f4, D f5, D f6, D f7, PECHKA_S16_PARAMS
#define PECHKA_THUNK_ARGS g0, g1, g2, g3, g4, g5, f0, f1, f2, f3, f4, f5, f6, f7, PECHKA_S16
#define PECHKA_THUNK_G g0, g1, g2, g3, g4, g5
#define PECHKA_THUNK_F f0, f1, f2, f3, f4, f5, f6, f7
#endif

// The two entries all callbacks share: one gives its result in the integer register, one in the vector register.
PECHKA_NOINLINE U entryInteger(PECHKA_THUNK_PARAMS)
{
    const U g[] = {PECHKA_THUNK_G};
    const D f[] = {PECHKA_THUNK_F};
    const U s[] = {PECHKA_S16};
    return enter(tlSlot, g, f, s);
}
PECHKA_NOINLINE D entryVector(PECHKA_THUNK_PARAMS)
{
    const U g[] = {PECHKA_THUNK_G};
    const D f[] = {PECHKA_THUNK_F};
    const U s[] = {PECHKA_S16};
    return doubleOf(enter(tlSlot, g, f, s));
}
// A callback's C function: it notes its slot and goes on to the entry with the arguments where they are (the
// compiler makes it a jump).
template <int N>
U thunkInteger(PECHKA_THUNK_PARAMS)
{
    tlSlot = N;
    return entryInteger(PECHKA_THUNK_ARGS);
}
template <int N>
D thunkVector(PECHKA_THUNK_PARAMS)
{
    tlSlot = N;
    return entryVector(PECHKA_THUNK_ARGS);
}
using ThunkInteger = U (*)(PECHKA_THUNK_PARAMS);
using ThunkVector = D (*)(PECHKA_THUNK_PARAMS);
template <std::size_t... I>
constexpr std::array<ThunkInteger, sizeof...(I)> thunksInteger(std::index_sequence<I...>)
{
    return {{&thunkInteger<int(I)>...}};
}
template <std::size_t... I>
constexpr std::array<ThunkVector, sizeof...(I)> thunksVector(std::index_sequence<I...>)
{
    return {{&thunkVector<int(I)>...}};
}
const std::array<ThunkInteger, kCallbacks> kThunksInteger = thunksInteger(std::make_index_sequence<kCallbacks>());
const std::array<ThunkVector, kCallbacks> kThunksVector = thunksVector(std::make_index_sequence<kCallbacks>());

#if defined(_WIN32)
template <int M>
using MA0 = std::conditional_t<(M & 1) != 0, D, U>;
template <int M>
using MA1 = std::conditional_t<(M & 2) != 0, D, U>;
template <int M>
using MA2 = std::conditional_t<(M & 4) != 0, D, U>;
template <int M>
using MA3 = std::conditional_t<(M & 8) != 0, D, U>;
template <class A>
U integerOf(A a)
{
    if constexpr (std::is_same_v<A, D>)
        return 0;
    else
        return a;
}
template <class A>
D vectorOf(A a)
{
    if constexpr (std::is_same_v<A, D>)
        return a;
    else
        return 0;
}
#define PECHKA_MASKED_PARAMS MA0<M> a0, MA1<M> a1, MA2<M> a2, MA3<M> a3, PECHKA_S16_PARAMS
#define PECHKA_MASKED_ARGS a0, a1, a2, a3, PECHKA_S16
template <int M>
PECHKA_NOINLINE U entryMaskedInteger(PECHKA_MASKED_PARAMS)
{
    const U g[] = {integerOf(a0), integerOf(a1), integerOf(a2), integerOf(a3)};
    const D f[] = {vectorOf(a0), vectorOf(a1), vectorOf(a2), vectorOf(a3)};
    const U s[] = {PECHKA_S16};
    return enter(tlSlot, g, f, s);
}
template <int M>
PECHKA_NOINLINE D entryMaskedVector(PECHKA_MASKED_PARAMS)
{
    const U g[] = {integerOf(a0), integerOf(a1), integerOf(a2), integerOf(a3)};
    const D f[] = {vectorOf(a0), vectorOf(a1), vectorOf(a2), vectorOf(a3)};
    const U s[] = {PECHKA_S16};
    return doubleOf(enter(tlSlot, g, f, s));
}
template <int N, int M>
U thunkMaskedInteger(PECHKA_MASKED_PARAMS)
{
    tlSlot = N;
    return entryMaskedInteger<M>(PECHKA_MASKED_ARGS);
}
template <int N, int M>
D thunkMaskedVector(PECHKA_MASKED_PARAMS)
{
    tlSlot = N;
    return entryMaskedVector<M>(PECHKA_MASKED_ARGS);
}
using MaskedThunks = std::array<void*, 2 * kMaskedSlots>;  // the integer ones, then the vector ones
template <int M, std::size_t... I>
MaskedThunks maskedThunks(std::index_sequence<I...>)
{
    return {{reinterpret_cast<void*>(&thunkMaskedInteger<kCallbacks + (M - 1) * kMaskedSlots + int(I), M>)...,
             reinterpret_cast<void*>(&thunkMaskedVector<kCallbacks + (M - 1) * kMaskedSlots + int(I), M>)...}};
}
template <std::size_t... M>
std::array<MaskedThunks, 15> allMaskedThunks(std::index_sequence<M...>)
{
    return {{maskedThunks<int(M) + 1>(std::make_index_sequence<kMaskedSlots>())...}};
}
const std::array<MaskedThunks, 15> kMaskedThunks = allMaskedThunks(std::make_index_sequence<15>());
#endif

void* thunkOf(int slot, std::uint8_t ret)
{
    const bool vector = ret == kF64 || ret == kF32;
#if defined(_WIN32)
    if (slot >= kCallbacks) {
        const int i = slot - kCallbacks;
        return kMaskedThunks[std::size_t(i / kMaskedSlots)][std::size_t(i % kMaskedSlots + (vector ? kMaskedSlots : 0))];
    }
#endif
    return vector ? reinterpret_cast<void*>(kThunksVector[slot]) : reinterpret_cast<void*>(kThunksInteger[slot]);
}

std::atomic<int> gOpenCallbacks{0};
void freeCallback(Callback& cb)
{
    gOpenCallbacks.fetch_sub(1);
    cb.rt.store(nullptr, std::memory_order_release);
    cb.fn = Value();
    cb.generation++;
}

// ---- the call from compiled JavaScript ----

/// A function of a library, with what `invoke` needs to call it.
struct Bound
{
    Signature sig;
    void* fn;
};

/// `invoke` for arguments that are numbers (`Context::NumberEntry`). It makes no value and runs no script: while a
/// JSCallback is open C might call one, so the call is left to `invoke` then.
int callNumbers(void* target, std::uint64_t* slots) noexcept
{
    const Bound& b = *static_cast<const Bound*>(target);
    if (gOpenCallbacks.load(std::memory_order_relaxed) != 0)
        return 1;
    U g[8] = {};
    D f[8] = {};
    const std::uint64_t* in = slots;
    for (const Place& p : b.sig.args) {
        const U bits = *in++;
        switch (p.kind) {
            case kChar: case kI8: g[p.at] = U(std::int64_t(std::int8_t(bits))); break;
            case kU8: g[p.at] = std::uint8_t(bits); break;
            case kI16: g[p.at] = U(std::int64_t(std::int16_t(bits))); break;
            case kU16: g[p.at] = std::uint16_t(bits); break;
            case kI32: g[p.at] = U(std::int64_t(std::int32_t(bits))); break;
            case kU32: g[p.at] = std::uint32_t(bits); break;
            case kF64: case kF32: f[p.at] = doubleOf(bits); break;
            case kPtr: g[p.at] = address(doubleOf(bits)); break;
            default: g[p.at] = wrap64(doubleOf(bits)); break;
        }
    }
    const std::uint8_t ret = b.sig.ret;
    const U r = ret == kF64 || ret == kF32 ? bitsOf(call<D>(b.sig, b.fn, g, f, nullptr)) : call<U>(b.sig, b.fn, g, f, nullptr);
    switch (ret) {
        case kChar: case kI8: slots[0] = std::uint32_t(std::int8_t(r)); break;
        case kU8: slots[0] = std::uint8_t(r); break;
        case kI16: slots[0] = std::uint32_t(std::int16_t(r)); break;
        case kU16: slots[0] = std::uint16_t(r); break;
        case kU32: slots[0] = bitsOf(double(std::uint32_t(r))); break;
        case kBool: slots[0] = (r & 0xff) != 0; break;
        default: slots[0] = r;
    }
    return 0;
}

bool numberEntry(void* data, script::Context::NumberEntry& out)
{
    using Entry = script::Context::NumberEntry;
    const Bound& b = *static_cast<const Bound*>(data);
    if (b.sig.stackBytes || b.sig.args.size() > Entry::kMost)
        return false;
    for (const Place& p : b.sig.args) {
        Entry::Kind kind;
        switch (p.kind) {
            case kChar: case kI8: case kU8: case kI16: case kU16: case kI32: case kU32: kind = Entry::Int32; break;
            case kF32: kind = Entry::Float; break;
            case kF64: case kPtr: case kI64: case kU64: case kI64Fast: case kU64Fast: kind = Entry::Double; break;
            default: return false;
        }
        out.params[out.count++] = kind;
    }
    switch (b.sig.ret) {
        case kChar: case kI8: case kU8: case kI16: case kU16: case kI32: out.result = Entry::Int32; break;
        case kU32: case kF64: out.result = Entry::Double; break;
        case kF32: out.result = Entry::Float; break;
        case kBool: out.result = Entry::Bool; break;
        case kVoid: out.result = Entry::None; break;
        default: return false;
    }
    out.call = &callNumbers;
    out.target = data;
    // Every type one that the engine passes itself: it calls the C function.
    unsigned whole = 0;
    bool plain = b.sig.ret == kI32 || b.sig.ret == kF64 || b.sig.ret == kF32 || b.sig.ret == kBool || b.sig.ret == kVoid;
    for (const Place& p : b.sig.args) {
        plain = plain && (p.kind == kI32 || p.kind == kPtr || p.kind == kF64 || p.kind == kF32);
        whole += p.where == 0;
    }
    if (plain && whole <= Entry::kMostWhole) {
        for (std::size_t i = 0; i < b.sig.args.size(); i++)
            if (b.sig.args[i].kind == kPtr)
                out.params[i] = Entry::Address;
        static_assert(sizeof gOpenCallbacks == sizeof(int));
        out.function = b.fn;
        out.busy = reinterpret_cast<const int*>(&gOpenCallbacks);
    }
    return true;
}

// ---- memory at an address ----

void releaseNothing(void*, void*) {}
struct Deallocator
{
    void (*fn)(void*, void*);
    void* context;
};
void releaseWith(void* data, void* owner)
{
    std::unique_ptr<Deallocator> d(static_cast<Deallocator*>(owner));
    d->fn(data, d->context);
}

Value ffiObject(Runtime& rt)
{
    script::Context& ctx = rt.context();
    Value n = ctx.object();
    const Value bigInt = ctx.global().get("BigInt");
    auto st = std::make_shared<Ffi>(
        Ffi{rt, ctx, bigInt.get("asIntN"), bigInt.get("asUintN"), ctx.global().get("String"), ctx.global().get("Number")});
    tlRuntime = &rt;
    rt.atShutdown([st] {
        std::lock_guard<std::mutex> lock(gCallbackMutex);
        for (Callback& cb : gCallbacks)
            if (cb.rt.load() == &st->rt)
                freeCallback(cb);
        st->asIntN = st->asUintN = st->toText = st->toNumber = Value();
    });

    def(ctx, n, "open", [&ctx](CallInfo& ci) -> Value {
#if defined(_WIN32)
        const std::u16string_view path = ci.arg(0).units();
        const HMODULE lib = LoadLibraryW(std::wstring(path.begin(), path.end()).c_str());
        if (!lib)
            return ctx.str("error " + std::to_string(GetLastError()));
#else
        void* lib = ::dlopen(ci.arg(0).toString().c_str(), RTLD_LAZY);
        if (!lib)
            return ctx.str(::dlerror());
#endif
        return Value(double(reinterpret_cast<std::uintptr_t>(lib)));
    }, 1);
    def(ctx, n, "sym", [](CallInfo& ci) -> Value {
        const std::uintptr_t lib = std::uintptr_t(ci.arg(0).toDouble());
        const std::string name = ci.arg(1).toString();
#if defined(_WIN32)
        void* p = reinterpret_cast<void*>(GetProcAddress(reinterpret_cast<HMODULE>(lib), name.c_str()));
#else
        void* p = ::dlsym(reinterpret_cast<void*>(lib), name.c_str());
#endif
        return Value(double(reinterpret_cast<std::uintptr_t>(p)));
    }, 2);
    def(ctx, n, "close", [](CallInfo& ci) -> Value {
        const std::uintptr_t lib = std::uintptr_t(ci.arg(0).toDouble());
#if defined(_WIN32)
        FreeLibrary(reinterpret_cast<HMODULE>(lib));
#else
        ::dlclose(reinterpret_cast<void*>(lib));
#endif
        return Value::undefined();
    }, 1);

    def(ctx, n, "bind", [&ctx, st](CallInfo& ci) -> Value {
        auto b = std::make_shared<Bound>(Bound{layout(ci.arg(2), std::uint8_t(ci.arg(3).toInt())), nullptr});
        if (b->sig.stackBytes > kCallStackWords * 8)
            st->fail("bun:ffi: too many arguments");
        b->fn = reinterpret_cast<void*>(std::uintptr_t(st->pointer(kPtr, ci.arg(1), nullptr)));
        Value f = ctx.function(ci.arg(0).toString(), [st, b](CallInfo& call) -> Value { return invoke(*st, b->sig, b->fn, call); },
                               int(b->sig.args.size()));
        ctx.numberEntry(f, b.get(), &numberEntry);
        return f;
    }, 4);

    def(ctx, n, "ptr", [&ctx](CallInfo& ci) -> Value {
        const Value v = ci.arg(0);
        auto error = [&](const std::string& message) {
            Value e = ctx.makeException(ErrorCode::TypeError, message);
            e.set("code", ctx.str("ERR_INVALID_ARG_TYPE"));
            return e;
        };
        if (!v.isObject() || !(v.isTypedArray() || v.isDataView() || v.isArrayBuffer()))
            return error(std::string("Expected ArrayBufferView but received JSType(") +
                         (v.isString() ? "2" : v.isObject() ? "34" : "0") + ")");
        const Value::Bytes b = v.bytes();
        if (b.size == 0)
            return error("ArrayBufferView must have a length > 0. A pointer to empty memory doesn't work");
        double offset = 0;
        if (ci.arg(1).isNumber()) {
            offset = std::trunc(ci.arg(1).toDouble());
            if (offset != offset)
                offset = 0;
            if (offset > double(b.size))
                return error("byteOffset out of bounds");
        } else if (!ci.arg(1).isNullish()) {
            return error("Expected number for byteOffset");
        }
        return Value(double(reinterpret_cast<std::uintptr_t>(b.data)) + offset);
    }, 1);

    // The offset that read, toArrayBuffer and cstring take.
    auto offsetOf = [st](const Value& v) -> std::intptr_t {
        if (v.isUndefined())
            return 0;
        if (!v.isNumber())
            st->fail("Expected number for byteOffset", "ERR_INVALID_ARG_TYPE");
        return std::intptr_t(v.toDouble());
    };
    Value read = ctx.object();
    n.set("read", read);
    auto reader = [&](const char* name, std::uint8_t kind, unsigned size) {
        def(ctx, read, name, [st, offsetOf, kind, size](CallInfo& ci) -> Value {
            const Value v = ci.arg(0);
            if (!v.isNumber() && !v.isBigInt())
                st->fail("Expected a pointer", "ERR_INVALID_ARG_TYPE");
            const std::intptr_t base = std::intptr_t(st->pointer(kPtr, v, nullptr));
            if (base <= 0)
                st->fail("ptr cannot be zero, that would segfault Bun :(", "ERR_INVALID_ARG_TYPE");
            U bits = 0;
            std::memcpy(&bits, reinterpret_cast<const void*>(base + offsetOf(ci.arg(1))), size);
            if (kind == kPtr)
                return Value(double(bits));  // a number even when it is 0 or large
            if (kind == kVoid)
                return Value(double(std::int64_t(bits)));  // intptr
            return st->fromC(kind, bits);
        }, 2);
    };
    reader("u8", kU8, 1);
    reader("u16", kU16, 2);
    reader("u32", kU32, 4);
    reader("ptr", kPtr, 8);
    reader("i8", kI8, 1);
    reader("i16", kI16, 2);
    reader("i32", kI32, 4);
    reader("i64", kI64, 8);
    reader("u64", kU64, 8);
    reader("intptr", kVoid, 8);
    reader("f32", kF32, 4);
    reader("f64", kF64, 8);

    // The bytes of (address, offset, length) as toArrayBuffer and CString take them: to the 0 byte with no length.
    auto span = [st, offsetOf](CallInfo& ci, const char*& data, std::size_t& size) {
        const Value v = ci.arg(0);
        if (!v.isNumber() && !v.isBigInt())
            st->fail("ptr must be a number.", "ERR_INVALID_ARG_TYPE");
        const std::uintptr_t base = std::uintptr_t(st->pointer(kPtr, v, nullptr));
        if (!base)
            st->fail("ptr cannot be zero, that would segfault Bun :(", "ERR_INVALID_ARG_TYPE");
        data = reinterpret_cast<const char*>(base) + offsetOf(ci.arg(1));
        const Value length = ci.arg(2);
        if (length.isUndefined()) {
            size = std::strlen(data);
            return;
        }
        if (!length.isNumber())
            st->fail("length must be a number.", "ERR_INVALID_ARG_TYPE");
        const double count = std::trunc(length.toDouble());
        if (!(count > 0))
            st->fail("length must be > 0. This usually means a bug in your code.", "ERR_INVALID_ARG_TYPE");
        size = std::size_t(count);
    };
    def(ctx, n, "toArrayBuffer", [&ctx, st, span](CallInfo& ci) -> Value {
        if (ci.size() == 0)
            st->fail("Missing argument", "ERR_INVALID_ARG_TYPE");
        const char* data;
        std::size_t size;
        span(ci, data, size);
        // (address, offset, length, context, deallocator) or (address, offset, length, deallocator)
        const Value deallocator = ci.arg(4).isNullish() ? ci.arg(3) : ci.arg(4);
        if (deallocator.isNullish())
            return ctx.newArrayBuffer(const_cast<char*>(data), size, releaseNothing);
        if (!deallocator.isNumber() && !deallocator.isBigInt())
            st->fail("Expected callback to be a C pointer (number or BigInt)", "ERR_INVALID_ARG_TYPE");
        auto d = std::make_unique<Deallocator>();
        d->fn = reinterpret_cast<void (*)(void*, void*)>(std::uintptr_t(st->pointer(kPtr, deallocator, nullptr)));
        d->context = ci.arg(4).isNullish() ? nullptr
                                           : reinterpret_cast<void*>(std::uintptr_t(st->pointer(kPtr, ci.arg(3), nullptr)));
        const Value buffer = ctx.newArrayBuffer(const_cast<char*>(data), size, releaseWith, d.get());
        d.release();
        return buffer;
    }, 1);
    def(ctx, n, "cstring", [&ctx, span](CallInfo& ci) -> Value {
        const char* data;
        std::size_t size;
        span(ci, data, size);
        return utf8String(ctx, std::string_view(data, size));
    }, 3);

    def(ctx, n, "callback", [st](CallInfo& ci) -> Value {
        Signature sig = layout(ci.arg(1), std::uint8_t(ci.arg(2).toInt()));
        if (sig.stackBytes > kCallbackStackWords * 8)
            st->fail("bun:ffi: unsupported callback signature");
        int from = 0, to = kCallbacks;
#if defined(_WIN32)
        if (sig.vectorMask) {
            from = kCallbacks + int(sig.vectorMask - 1) * kMaskedSlots;
            to = from + kMaskedSlots;
        }
#endif
        std::lock_guard<std::mutex> lock(gCallbackMutex);
        for (int slot = from; slot < to; slot++) {
            Callback& cb = gCallbacks[slot];
            if (cb.rt.load())
                continue;
            cb.st = st.get();
            cb.fn = ci.arg(0);
            cb.sig = std::move(sig);
            cb.threadsafe = ci.arg(3).toBool();
            cb.rt.store(&st->rt, std::memory_order_release);
            gOpenCallbacks.fetch_add(1);
            return Value(double(reinterpret_cast<std::uintptr_t>(thunkOf(slot, cb.sig.ret))));
        }
        st->fail("bun:ffi: too many open JSCallbacks (" + std::to_string(to - from) + "): close the ones that are done");
    }, 4);
    def(ctx, n, "closeCallback", [st](CallInfo& ci) -> Value {
        void* p = reinterpret_cast<void*>(std::uintptr_t(ci.arg(0).toDouble()));
        std::lock_guard<std::mutex> lock(gCallbackMutex);
        for (int slot = 0; slot < kAllSlots; slot++) {
            Callback& cb = gCallbacks[slot];
            if (cb.rt.load() == &st->rt && thunkOf(slot, cb.sig.ret) == p)
                freeCallback(cb);
        }
        return Value::undefined();
    }, 1);
    return n;
}

}  // namespace

void installFfiNatives(Runtime& rt, Value& native)
{
    // Made at the first use: a program that calls no C function pays for one function at the start.
    native.set("ffi", rt.context().function("ffi", [&rt](CallInfo&) -> Value { return ffiObject(rt); }, 0));
}

}  // namespace pechka
