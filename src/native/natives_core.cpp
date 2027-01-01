// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The natives of the process: output, timers, the environment, module compilation, and a look inside values.
#if defined(__linux__)
#include <fcntl.h>
#if !defined(_WIN32)
#include <sys/uio.h>
#endif
#include <deque>
#include <malloc.h>  // mallinfo2 with glibc
#endif
#if defined(__APPLE__)
#include <fcntl.h>
#include <mach/mach.h>
#include <malloc/malloc.h>
#include <sys/sysctl.h>
#include <sys/time.h>
#include <sys/uio.h>

#include <deque>
#endif
#include <signal.h>
#include <sys/stat.h>
#if defined(_WIN32)
#include <direct.h>
#include <io.h>
#include <process.h>
#else
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/utsname.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <atomic>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "pechka/native/bundle_graph.hpp"
#include "json/json.hpp"
#include "json/writer.hpp"
#include "mem/size_class_pool.hpp"
#include "pechka/native/packages.hpp"
#include "pechka/rt/os.hpp"
#include "pechka/rt/runtime.hpp"
#include "pechka/rt/standalone.hpp"
#include "script/transpile.hpp"
#include "script/zone.hpp"
#include "sys/fs.hpp"
#include "sys/proc.hpp"
#include "jsonc.hpp"
#include "module_files.hpp"
#include "modules_ahead.hpp"
#include "on_threads.hpp"
#include "text_codec.hpp"
#include "workspaces.hpp"

#if defined(_WIN32)
#define environ _environ
#else
extern char** environ;
#endif

namespace pechka {

namespace {

using script::CallInfo;
using script::Value;

/// A native function on `target` named `name`.
template <class F>
void def(script::Context& ctx, Value& target, const char* name, F&& f, int arity = 0)
{
    target.set(name, ctx.function(name, std::forward<F>(f), arity));
}

/// The sizes in a standalone executable's packed files: little-endian 64-bit numbers.
std::uint64_t load64(const char* p)
{
    std::uint64_t v = 0;
    for (int i = 7; i >= 0; --i)
        v = (v << 8) | static_cast<unsigned char>(p[i]);
    return v;
}
void store64(std::string& to, std::uint64_t v)
{
    for (int i = 0; i < 8; ++i)
        to.push_back(static_cast<char>(v >> (8 * i)));
}

/// The bytes a string or a byte view stands for: a string goes through UTF-8 into `scratch`.
std::string_view bytesOf(const Value& v, std::string& scratch)
{
    if (v.isString()) {
        if (const std::string_view text = v.latin1(); text.data() && isAscii(text))
            return text;
        scratch = wellFormedUtf8(v);
        return scratch;
    }
    const Value::Bytes b = v.bytes();
    return std::string_view(reinterpret_cast<const char*>(b.data), b.size);
}

Value strings(script::Context& ctx, const std::vector<std::string>& items)
{
    Value out = ctx.array(items.size());
    for (const std::string& s : items)
        out.push(ctx.str(s));
    return out;
}

std::uint64_t residentBytes()
{
#if defined(_WIN32)
    return os::residentBytes();
#else
    return sys::residentBytes();
#endif
}

/// What `Context::compileModule` and `script::transpile` say of a module, as the loader reads it.
Value moduleInfoObject(script::Context& ctx, const script::ModuleInfo& info)
{
    Value out = ctx.object();
    Value requests = ctx.array();
    for (const script::ModuleInfo::Request& r : info.requests) {
        Value o = ctx.object();
        o.set("specifier", ctx.str(r.specifier));
        o.set("type", ctx.str(r.type));
        if (!r.phase.empty())
            o.set("phase", ctx.str(r.phase));
        requests.push(o);
    }
    out.set("requests", requests);
    Value imports = ctx.array();
    for (const script::ModuleInfo::Import& i : info.imports) {
        Value o = ctx.object();
        o.set("request", Value(i.request));
        o.set("name", ctx.str(i.name));
        imports.push(o);
    }
    out.set("imports", imports);
    Value exports = ctx.array();
    for (const script::ModuleInfo::Export& e : info.exports) {
        Value o = ctx.object();
        o.set("name", ctx.str(e.name));
        o.set("request", e.request == script::ModuleInfo::kLocal ? Value(-1) : Value(e.request));
        o.set("importName", ctx.str(e.importName));
        o.set("fixed", Value(e.fixed));
        exports.push(o);
    }
    out.set("exports", exports);
    Value stars = ctx.array();
    for (std::uint32_t s : info.starExports)
        stars.push(Value(s));
    out.set("stars", stars);
    out.set("isModule", Value(info.isModule));
    out.set("isAsync", Value(info.isAsync));
    return out;
}

/// The same as JSON.
std::string moduleInfoJson(const script::ModuleInfo& info)
{
    return json::toString([&](json::Writer& w) {
        w.beginObject().key("requests").beginArray();
        for (const script::ModuleInfo::Request& r : info.requests) {
            w.beginObject().key("specifier").value(r.specifier).key("type").value(r.type);
            if (!r.phase.empty())
                w.key("phase").value(r.phase);
            w.endObject();
        }
        w.endArray().key("imports").beginArray();
        for (const script::ModuleInfo::Import& i : info.imports)
            w.beginObject().key("request").value(i.request).key("name").value(i.name).endObject();
        w.endArray().key("exports").beginArray();
        for (const script::ModuleInfo::Export& e : info.exports) {
            w.beginObject().key("name").value(e.name).key("request");
            if (e.request == script::ModuleInfo::kLocal)
                w.value(-1);
            else
                w.value(e.request);
            w.key("importName").value(e.importName).key("fixed").value(e.fixed).endObject();
        }
        w.endArray().key("stars").beginArray();
        for (const std::uint32_t s : info.starExports)
            w.value(s);
        w.endArray().key("isModule").value(info.isModule).key("isAsync").value(info.isAsync).endObject();
    });
}

/// A bundle between the walk of its graph and the join of its text (`bundleGraph` or `bundleRowsOf`, then
/// `bundleJoin`): the modules of the native walk, what tree shaking leaves of them, and the text of the bundle's list
/// of modules.
struct PendingBundle
{
    std::vector<BundleModule> modules;
    std::vector<ShakeModule> mods;
    std::vector<ShakeVerdict> verdicts;
    std::vector<std::size_t> leaves;  // the modules whose code the bundler makes itself, of those that stay
    std::deque<std::string> texts;
    BundleRows rows;
};

/// What the bundler needs to know of `rows`: [modules, isAsync, externals, requiresExternal, entryNames].
Value rowsValue(script::Context& ctx, const BundleRows& rows)
{
    const auto strings = [&ctx](const std::vector<std::string>& list) {
        std::vector<Value> out;
        out.reserve(list.size());
        for (const std::string& s : list)
            out.push_back(ctx.str(s));
        return ctx.array(out.data(), out.size());
    };
    const Value row[5] = {Value(double(rows.modules)), Value(rows.async), strings(rows.externals), Value(rows.requiresExternal),
                          strings(rows.entryNames)};
    return ctx.array(row, 5);
}

const char kManifestKey = 0;

}  // namespace

Value manifestHandle(script::Context& ctx, std::unique_ptr<SlimManifest> m)
{
    return ctx.native(&kManifestKey, m.release(), [](void* p) { delete static_cast<SlimManifest*>(p); });
}

void installCoreNatives(Runtime& rt, Value& native)
{
    script::Context& ctx = rt.context();

    // write(fd, stringOrBytes): the whole of it, now. Negative errno on failure.
    def(ctx, native, "write", [](CallInfo& ci) -> Value {
        std::string scratch;
        const std::string_view data = bytesOf(ci.arg(1), scratch);
        const int e = sys::fs::writeAll(ci.arg(0).toInt(), data.data(), data.size());
        return Value(e ? -e : std::int32_t(data.size()));
    }, 2);
#if defined(_WIN32)
    def(ctx, native, "isatty", [](CallInfo& ci) -> Value { return Value(::_isatty(ci.arg(0).toInt()) != 0); }, 1);
    def(ctx, native, "terminalSize", [&ctx](CallInfo& ci) -> Value {
        int columns = 0, rows = 0;
        if (!os::terminalSize(ci.arg(0).toInt(), columns, rows))
            return Value::undefined();
        Value out = ctx.array();
        out.push(Value(std::int32_t(columns)));
        out.push(Value(std::int32_t(rows)));
        return out;
    }, 1);
#else
    def(ctx, native, "isatty", [](CallInfo& ci) -> Value { return Value(::isatty(ci.arg(0).toInt()) == 1); }, 1);
    def(ctx, native, "terminalSize", [&ctx](CallInfo& ci) -> Value {
        struct winsize ws;
        if (::ioctl(ci.arg(0).toInt(), TIOCGWINSZ, &ws) != 0)
            return Value::undefined();
        Value out = ctx.array();
        out.push(Value(std::int32_t(ws.ws_col)));
        out.push(Value(std::int32_t(ws.ws_row)));
        return out;
    }, 1);
#endif

    // ---- the loop ----
    def(ctx, native, "now", [&rt](CallInfo&) -> Value { return Value(rt.nowMs()); });
    ctx.numberEntry(native.get("now"), &rt, [](void* data, script::Context::NumberEntry& entry) {
        entry.target = data;
        entry.call = [](void* target, std::uint64_t* slots) {
            const double now = static_cast<Runtime*>(target)->nowMs();
            std::memcpy(slots, &now, sizeof now);
            return 0;
        };
        entry.result = script::Context::NumberEntry::Double;
        return true;
    });
    // A pending promise with no resolving functions, and its settling: a client's command costs one cell, not the
    // promise, its two functions and the executor of `new Promise`.
    // With an argument, that is the promise's prototype (a class of the client's that extends Promise).
    def(ctx, native, "promise", [&ctx](CallInfo& ci) -> Value {
        Value p = ctx.newPromise();
        if (!ci.args().empty())
            p.setPrototype(ci.arg(0));
        return p;
    });
    def(ctx, native, "settle", [&ctx](CallInfo& ci) -> Value {
        ctx.resolvePromise(ci.arg(0), ci.arg(1));
        return Value();
    }, 2);
    def(ctx, native, "fail", [&ctx](CallInfo& ci) -> Value {
        ctx.rejectPromise(ci.arg(0), ci.arg(1));
        return Value();
    }, 2);
    def(ctx, native, "armTimer", [&rt](CallInfo& ci) -> Value {
        rt.armTimer(ci.arg(0).toDouble());
        return Value::undefined();
    }, 1);
    def(ctx, native, "scheduleImmediate", [&rt](CallInfo&) -> Value {
        rt.scheduleImmediate();
        return Value::undefined();
    });
    def(ctx, native, "ref", [&rt](CallInfo&) -> Value {
        rt.ref();
        return Value::undefined();
    });
    def(ctx, native, "unref", [&rt](CallInfo&) -> Value {
        rt.unref();
        return Value::undefined();
    });
    // drainJobs(): the nextTick queue and the promise jobs, now (between two timers, as Node does).
    def(ctx, native, "drainJobs", [&rt](CallInfo&) -> Value {
        rt.afterCallback();
        return Value::undefined();
    });
    // runJobs(): the promise jobs alone, now, also from inside a job (a plugin's async callback is run to its end
    // while a module loads).
    def(ctx, native, "runJobs", [&ctx](CallInfo&) -> Value {
        ctx.runJobs();
        return Value::undefined();
    });
    def(ctx, native, "exit", [&rt](CallInfo& ci) -> Value {
        rt.exit(ci.arg(0).toInt());
        return Value::undefined();  // a worker's: the program stops at the next interrupt check
    }, 1);
    def(ctx, native, "hasStartFiles", [](CallInfo&) -> Value {
        static constexpr const char* kStartFiles[] = {
            "bunfig.toml", ".env", ".env.local",
            ".env.development", ".env.development.local",
            ".env.production", ".env.production.local",
            ".env.test", ".env.test.local",
        };
        sys::fs::Stat st;
        for (const char* f : kStartFiles)
            if (sys::fs::stat(f, st) == 0 && st.isFile())
                return Value(true);
        return Value(false);
    });
    def(ctx, native, "gc", [&ctx](CallInfo&) -> Value {
        // Scrub stale C++ stack temporaries below SP before GC so dead large ArrayBuffers aren't pinned conservatively.
        static void (*const scrub)() noexcept = []() noexcept {
            volatile std::uint64_t zero[128] = {};
            (void)zero;
        };
        scrub();
        ctx.collectGarbage();
        trimAllWorkspaces();
        mem::SizeClassPool::global().releaseIdleLarge();
        mem::SizeClassPool::global().trim(true);
        json::Json::trimCache();
        sys::trimHeap();  // what the cells held outside the engine's heap goes back to the system too
        return Value::undefined();
    });

    // ---- the process ----
    native.set("argv", strings(ctx, rt.options().argv));
#if defined(_WIN32) || defined(__APPLE__)
    native.set("execPath", ctx.str(os::exePath()));
#else
    {
        char path[PATH_MAX];
        const ssize_t n = ::readlink("/proc/self/exe", path, sizeof path - 1);
        native.set("execPath", ctx.str(n > 0 ? std::string(path, std::size_t(n)) : rt.options().argv.at(0)));
    }
#endif
    native.set("evalSource", rt.options().evalSource.empty() ? Value::undefined() : ctx.str(rt.options().evalSource));
    native.set("evalName", ctx.str(rt.options().evalName));
    native.set("printResult", Value(rt.options().printResult));
    native.set("command", ctx.str(rt.options().command));
    native.set("check", Value(rt.options().check));
    native.set("checkRunsExternalCode", Value(rt.options().checkRunsExternalCode));
    native.set("watch", Value(rt.options().watch));
    native.set("commandLine", strings(ctx, rt.options().commandLine));
    native.set("runOptions", strings(ctx, rt.options().runOptions));
    native.set("execArgv", strings(ctx, rt.options().execArgv));
    // standalone: a standalone executable's program { name, info } (`pechka build --compile`), else undefined. Its source
    // is `standaloneSource()`: made a string only when there is no image to run.
    if (const auto& program = rt.options().program) {
        Value s = ctx.object();
        s.set("name", ctx.str(std::string(standalone::kRoot) + std::string(program->name)));
        s.set("info", program->info.empty() ? Value::undefined() : ctx.str(program->info));
        // files: the names of the embedded files, in the payload's order (`standaloneFile(index)` gives the bytes).
        std::vector<Value> names;
        for (std::string_view rest = program->files; rest.size() >= 8;) {
            const std::uint64_t nameBytes = load64(rest.data());
            names.push_back(ctx.str(std::string(rest.substr(8, nameBytes))));
            rest.remove_prefix(8 + nameBytes);
            rest.remove_prefix(8 + load64(rest.data()));
        }
        s.set("files", ctx.array(names.data(), names.size()));
        native.set("standalone", s);
    } else {
        native.set("standalone", Value::undefined());
    }
    // allocUnsafe(size) -> Uint8Array: its bytes are not cleared.
    def(ctx, native, "allocUnsafe", [&ctx](CallInfo& ci) -> Value {
        const double size = ci.arg(0).toDouble();
        if (!(size > -1) && size == size)
            ci.fail(script::ErrorCode::RangeError, "Invalid typed array length: " + ci.arg(0).toString());
        if (size > double(std::size_t(1) << 35))
            ci.fail(script::ErrorCode::RangeError, "Out of memory");
        return ctx.newUint8ArrayUncleared(size == size ? std::size_t(size) : 0);
    }, 1);
    // standaloneFunction(): the module function of the standalone program from its code image; undefined when there is
    // no image or it does not load (the loader then compiles the source).
    def(ctx, native, "standaloneFunction", [&rt, &ctx](CallInfo&) -> Value {
        const auto& program = rt.options().program;
        if (!program || program->image.empty())
            return Value::undefined();
        // The payload lives as long as the runtime (`Options::program`), so each function is read at its first call.
        const script::Assembly a = ctx.loadImage(program->image.data(), program->image.size(), program->source,
                                                 std::string(standalone::kRoot) + std::string(program->name),
                                                 /*bytesStay=*/true);
        if (!a)
            return Value::undefined();
        return ctx.run(a);
    });
    // standaloneFile(index) -> Uint8Array: a copy of the bytes of an embedded file.
    def(ctx, native, "standaloneFile", [&rt, &ctx](CallInfo& ci) -> Value {
        const auto& program = rt.options().program;
        if (!program)
            return Value::undefined();
        std::int64_t index = std::int64_t(ci.arg(0).toDouble());
        for (std::string_view rest = program->files; rest.size() >= 8; --index) {
            rest.remove_prefix(8 + load64(rest.data()));
            const std::uint64_t bytes = load64(rest.data());
            if (index == 0) {
                Value u8 = ctx.newUint8ArrayUncleared(bytes);
                if (bytes)
                    std::memcpy(u8.bytes().data, rest.data() + 8, bytes);
                return u8;
            }
            rest.remove_prefix(8 + bytes);
        }
        return Value::undefined();
    }, 1);
    def(ctx, native, "standaloneSource", [&rt, &ctx](CallInfo&) -> Value {
        const auto& program = rt.options().program;
        return program ? ctx.str(program->source) : Value::undefined();
    }, 0);
    // writeExecutable(outfile, name, source, bytecode, scriptParams, files) -> { bytes, bytecode } or { error }: a standalone
    // executable of the bundle `source`. With `bytecode`, the code image of the bundle goes in too, when the engine can
    // write one (not for a direct eval or a tagged template).
    def(ctx, native, "writeExecutable", [&ctx](CallInfo& ci) -> Value {
        standalone::Payload p;
        const std::string outfile = ci.arg(0).toString();
        p.name = ci.arg(1).toString();
        std::string scratch;
        p.source = std::string(bytesOf(ci.arg(2), scratch));
        Value out = ctx.object();
        if (ci.arg(3).toBool()) {
            std::vector<std::string> params;
            const Value list = ci.arg(4);
            for (std::uint32_t i = 0, n = list.isNullish() ? 0 : list.length(); i < n; ++i)
                params.push_back(list.get(i).toString());
            try {
                script::ModuleInfo info;
                // Every function compiled now: the image then holds the whole program, and it starts with no parse.
                const script::Assembly a = ctx.compileModule(p.source, standalone::kRoot + p.name, info, params,
                                                             script::Language::JavaScript, /*lazy=*/false);
                std::vector<std::uint8_t> image = a.serialize();
                p.image.assign(image.begin(), image.end());
                p.info = moduleInfoJson(info);
            } catch (const std::exception&) {
                p.image.clear();  // no image of this program: it is compiled at its start, which reports an error
                p.info.clear();
            }
        }
        // The files to embed: [name, bytes, name, bytes, ...].
        const Value files = ci.arg(5);
        for (std::uint32_t i = 0, n = files.isNullish() ? 0 : files.length(); i + 1 < n; i += 2) {
            const std::string name = files.get(i).toString();
            std::string hold;
            const std::string_view data = bytesOf(files.get(i + 1), hold);
            store64(p.files, name.size());
            p.files += name;
            store64(p.files, data.size());
            p.files += data;
        }
        std::uint64_t bytes = 0;
        const std::string error = standalone::write(outfile, p, bytes);
        if (!error.empty()) {
            out.set("error", ctx.str(error));
            return out;
        }
        out.set("bytes", Value(double(bytes)));
        out.set("bytecode", Value(!p.image.empty()));
        return out;
    }, 5);
#if defined(_WIN32)
    native.set("pid", Value(std::int32_t(::_getpid())));
    native.set("ppid", Value(std::int32_t(os::parentProcessId())));
#else
    native.set("pid", Value(std::int32_t(::getpid())));
    native.set("ppid", Value(std::int32_t(::getppid())));
#endif
#if defined(__aarch64__)
    native.set("arch", ctx.str("arm64"));
#elif defined(__x86_64__)
    native.set("arch", ctx.str("x64"));
#else
    native.set("arch", ctx.str("unknown"));
#endif
#if defined(__linux__)
    native.set("platform", ctx.str("linux"));
#elif defined(__APPLE__)
    native.set("platform", ctx.str("darwin"));
#elif defined(_WIN32)
    native.set("platform", ctx.str("win32"));
#else
    native.set("platform", ctx.str("unknown"));
#endif
    // How often a variable was set or removed, by any thread: a Uint32Array of one.
    static std::uint32_t envChanges = 0;
    native.set("envChanges", ctx.global().get("Uint32Array").construct({ctx.newArrayBuffer(&envChanges, sizeof envChanges, [](void*, void*) {}, nullptr)}));
    def(ctx, native, "getenv", [&ctx](CallInfo& ci) -> Value {
        const char* v = std::getenv(ci.arg(0).toString().c_str());
        return v ? ctx.str(v) : Value::undefined();
    }, 1);
#if defined(_WIN32)
    def(ctx, native, "setenv", [](CallInfo& ci) -> Value {
        std::atomic_ref<std::uint32_t>(envChanges).fetch_add(1);
        const std::string name = ci.arg(0).toString(), value = ci.arg(1).toString();
        ::_putenv_s(name.c_str(), value.c_str());
        if (_stricmp(name.c_str(), "TZ") == 0)
            applyTimeZone(value.c_str());  // a program that sets TZ changes the zone of its dates
        return Value::undefined();
    }, 2);
    // An empty value removes the variable from the C runtime's environment.
    def(ctx, native, "unsetenv", [](CallInfo& ci) -> Value {
        std::atomic_ref<std::uint32_t>(envChanges).fetch_add(1);
        const std::string name = ci.arg(0).toString();
        ::_putenv_s(name.c_str(), "");
        if (_stricmp(name.c_str(), "TZ") == 0)
            applyTimeZone(nullptr);
        return Value::undefined();
    }, 1);
#else
    def(ctx, native, "setenv", [](CallInfo& ci) -> Value {
        std::atomic_ref<std::uint32_t>(envChanges).fetch_add(1);
        const std::string name = ci.arg(0).toString();
        ::setenv(name.c_str(), ci.arg(1).toString().c_str(), 1);
        if (name == "TZ") {
            ::tzset();  // the C library reads TZ once: a program that sets it changes the zone of its dates
            script::localZoneChanged();
        }
        return Value::undefined();
    }, 2);
    def(ctx, native, "unsetenv", [](CallInfo& ci) -> Value {
        std::atomic_ref<std::uint32_t>(envChanges).fetch_add(1);
        const std::string name = ci.arg(0).toString();
        ::unsetenv(name.c_str());
        if (name == "TZ") {
            ::tzset();
            script::localZoneChanged();
        }
        return Value::undefined();
    }, 1);
#endif
    def(ctx, native, "envKeys", [&ctx](CallInfo&) -> Value {
        Value out = ctx.array();
        for (char** e = environ; e && *e; ++e) {
#if defined(_WIN32)
            if (**e == '=')
                continue;  // the current directory of each drive ("=C:"), hidden as in Node
#endif
            const char* eq = std::strchr(*e, '=');
            out.push(ctx.str(eq ? std::string_view(*e, std::size_t(eq - *e)) : std::string_view(*e)));
        }
        return out;
    });
#if defined(_WIN32)
    def(ctx, native, "cwd", [&ctx](CallInfo&) -> Value {
        char* buf = ::_getcwd(nullptr, 0);
        Value out = buf ? ctx.str(buf) : Value::undefined();
        std::free(buf);
        return out;
    });
    def(ctx, native, "chdir", [](CallInfo& ci) -> Value {
        return Value(::_chdir(ci.arg(0).toString().c_str()) == 0 ? 0 : -errno);
    }, 1);
    def(ctx, native, "umask", [](CallInfo& ci) -> Value {
        if (ci.arg(0).isUndefined()) {
            const int old = ::_umask(0);
            ::_umask(old);
            return Value(std::int32_t(old));
        }
        return Value(std::int32_t(::_umask(ci.arg(0).toInt() & (_S_IREAD | _S_IWRITE))));
    }, 1);
    def(ctx, native, "kill", [](CallInfo& ci) -> Value {
        const int e = os::killProcess(ci.arg(0).toInt(), ci.arg(1).toInt());
        return Value(e ? -e : 0);
    }, 2);
    // Windows has no user and group numbers: -1, as Node's os.userInfo() says there.
    def(ctx, native, "ids", [&ctx](CallInfo&) -> Value {
        Value out = ctx.array();
        for (int k = 0; k < 4; ++k)
            out.push(Value(-1));
        return out;
    });
#else
    def(ctx, native, "cwd", [&ctx](CallInfo&) -> Value {
        char buf[PATH_MAX];
        return ::getcwd(buf, sizeof buf) ? ctx.str(buf) : Value::undefined();
    });
    def(ctx, native, "chdir", [](CallInfo& ci) -> Value {
        return Value(::chdir(ci.arg(0).toString().c_str()) == 0 ? 0 : -errno);
    }, 1);
    def(ctx, native, "umask", [](CallInfo& ci) -> Value {
        if (ci.arg(0).isUndefined()) {
            const mode_t old = ::umask(0);
            ::umask(old);
            return Value(std::int32_t(old));
        }
        return Value(std::int32_t(::umask(mode_t(ci.arg(0).toInt()))));
    }, 1);
    def(ctx, native, "kill", [](CallInfo& ci) -> Value {
        return Value(::kill(pid_t(ci.arg(0).toInt()), ci.arg(1).toInt()) == 0 ? 0 : -errno);
    }, 2);
    def(ctx, native, "ids", [&ctx](CallInfo&) -> Value {
        Value out = ctx.array();
        out.push(Value(std::int32_t(::getuid())));
        out.push(Value(std::int32_t(::geteuid())));
        out.push(Value(std::int32_t(::getgid())));
        out.push(Value(std::int32_t(::getegid())));
        return out;
    });
#endif
    // The engine's async context (AsyncLocalStorage, js/internal/async_context.js): promise jobs carry it themselves.
    native.set("sameData", ctx.sameDataFunction());
    native.set("few", ctx.bytesFunctions());
    native.set("kinds", ctx.kindFunctions());
    native.set("asyncContext", ctx.asyncContextFunction());
    // watchPromise(promise, onFulfilled, onRejected): `then` that leaves a rejection as unhandled as it was.
    def(ctx, native, "watchPromise", [&ctx](CallInfo& ci) -> Value {
        ctx.watchPromise(ci.arg(0), ci.arg(1), ci.arg(2));
        return Value::undefined();
    }, 3);
    // onErrorMade(fn): fn(error) at the first read of an error's stack while there is an Error.prepareStackTrace.
    def(ctx, native, "onErrorMade", [&ctx](CallInfo& ci) -> Value {
        ctx.setPrepareStackHandler([fn = ci.arg(0)](const Value& error) { fn.call({error}); });
        return Value::undefined();
    }, 1);
    def(ctx, native, "rss", [](CallInfo&) -> Value { return Value(double(residentBytes())); }, 0);
    // (With an argument that is true, the count of the objects too, which takes a look at the whole heap.)
    def(ctx, native, "memoryUsage", [&ctx](CallInfo& ci) -> Value {
        const script::Context::Stats s = ctx.stats(ci.arg(0).toBool());
        Value out = ctx.object();
        out.set("rss", Value(double(residentBytes())));
        out.set("heapTotal", Value(double(s.reservedBytes)));
        out.set("heapUsed", Value(double(s.heapBytes)));
        out.set("liveObjects", Value(double(s.liveObjects)));
#if defined(__GLIBC__) && (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 33))
        // The general allocator (the C++ side: the libraries' buffers and tables): bytes in use, and bytes it holds free.
        const struct mallinfo2 mi = ::mallinfo2();
        out.set("mallocUsed", Value(double(mi.uordblks) + double(mi.hblkhd)));
        out.set("mallocFree", Value(double(mi.fordblks)));
#elif defined(__APPLE__)
        malloc_statistics_t mi{};
        ::malloc_zone_statistics(nullptr, &mi);
        out.set("mallocUsed", Value(double(mi.size_in_use)));
        out.set("mallocFree", Value(double(mi.size_allocated - mi.size_in_use)));
#else
        out.set("mallocUsed", Value(0.0));
        out.set("mallocFree", Value(0.0));
#endif
        return out;
    });
#if defined(_WIN32)
    def(ctx, native, "resourceUsage", [&ctx](CallInfo&) -> Value {
        const os::Usage u = os::usage();
        Value out = ctx.array();
        out.push(Value(u.userMicros));
        out.push(Value(u.systemMicros));
        out.push(Value(u.maxResidentKb));
        return out;
    });
    def(ctx, native, "osInfo", [&ctx](CallInfo&) -> Value {
        const os::Info i = os::info();
        Value out = ctx.object();
        out.set("sysname", ctx.str("Windows_NT"));
        out.set("release", ctx.str(i.release));
        out.set("version", ctx.str(i.version));
        out.set("machine", ctx.str("x86_64"));
        out.set("hostname", ctx.str(i.hostname));
        out.set("cpus", Value(std::int32_t(i.cpus)));
        out.set("totalmem", Value(i.totalBytes));
        out.set("freemem", Value(i.freeBytes));
        out.set("uptime", Value(i.uptimeSeconds));
        Value l = ctx.array();
        for (int k = 0; k < 3; ++k)
            l.push(Value(0.0));  // Windows has no load average: [0, 0, 0], as in Node
        out.set("loadavg", l);
        return out;
    });
#else
    def(ctx, native, "hostname", [&ctx](CallInfo&) -> Value {
        char host[256] = {};
        ::gethostname(host, sizeof host - 1);
        return ctx.str(host);
    });
    def(ctx, native, "resourceUsage", [&ctx](CallInfo&) -> Value {
        struct rusage ru;
        ::getrusage(RUSAGE_SELF, &ru);
        Value out = ctx.array();
        out.push(Value(double(ru.ru_utime.tv_sec) * 1e6 + double(ru.ru_utime.tv_usec)));
        out.push(Value(double(ru.ru_stime.tv_sec) * 1e6 + double(ru.ru_stime.tv_usec)));
        out.push(Value(double(ru.ru_maxrss)));
        return out;
    });
    def(ctx, native, "osInfo", [&ctx](CallInfo&) -> Value {
        struct utsname u;
        ::uname(&u);
        char host[256] = {};
        ::gethostname(host, sizeof host - 1);
        Value out = ctx.object();
        out.set("sysname", ctx.str(u.sysname));
        out.set("release", ctx.str(u.release));
        out.set("version", ctx.str(u.version));
        out.set("machine", ctx.str(u.machine));
        out.set("hostname", ctx.str(host));
        out.set("cpus", Value(std::int32_t(::sysconf(_SC_NPROCESSORS_ONLN))));
        out.set("totalmem", Value(double(::sysconf(_SC_PHYS_PAGES)) * double(::sysconf(_SC_PAGESIZE))));
#if defined(__APPLE__)
        // macOS has no _SC_AVPHYS_PAGES and no /proc: the free pages from the host's statistics, the uptime from the
        // time of the start.
        vm_statistics64 vm{};
        mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
        ::host_statistics64(mach_host_self(), HOST_VM_INFO64, reinterpret_cast<host_info64_t>(&vm), &count);
        out.set("freemem", Value(double(vm.free_count) * double(::sysconf(_SC_PAGESIZE))));
        double uptime = 0;
        timeval boot{}, now{};
        std::size_t size = sizeof boot;
        int name[2] = {CTL_KERN, KERN_BOOTTIME};
        if (::sysctl(name, 2, &boot, &size, nullptr, 0) == 0 && ::gettimeofday(&now, nullptr) == 0)
            uptime = double(now.tv_sec - boot.tv_sec) + double(now.tv_usec - boot.tv_usec) / 1e6;
#else
        out.set("freemem", Value(double(::sysconf(_SC_AVPHYS_PAGES)) * double(::sysconf(_SC_PAGESIZE))));
        double uptime = 0;
        if (const int fd = ::open("/proc/uptime", O_RDONLY | O_CLOEXEC); fd >= 0) {
            char text[64];
            const ssize_t n = ::read(fd, text, sizeof text - 1);
            ::close(fd);
            text[n > 0 ? n : 0] = '\0';
            uptime = std::strtod(text, nullptr);
        }
#endif
        out.set("uptime", Value(uptime));
        double load[3] = {0, 0, 0};
        ::getloadavg(load, 3);
        Value l = ctx.array();
        for (double d : load)
            l.push(Value(d));
        out.set("loadavg", l);
        return out;
    });
#endif

    // ---- modules ----
    // fileAt(folder, specifier): `ModuleFiles::find`, undefined when it finds none.
    struct Modules
    {
        ModuleFiles files;
        std::unique_ptr<ModulesAhead> ahead;
    };
    const auto modules = std::make_shared<Modules>();
    def(ctx, native, "fileAt", [&ctx, modules](CallInfo& ci) -> Value {
        const std::string found = modules->files.find(ci.arg(0).toString(), ci.arg(1).toString());
        return found.empty() ? Value::undefined() : ctx.str(found);
    }, 2);
    // compileFile(file, ahead) -> as `compile` { ..., packages? }, of a JavaScript file by the names of a CommonJS module, and no
    // string is made of its text. Undefined: the loader reads the file, for its text is no plain JavaScript or has a syntax error.
    // `ahead`: the files that it loads are read by other threads from now on (modules_ahead.hpp), up to `endAhead()`;
    // `packages`: the specifiers among those that are no paths, for `followFiles`.
    def(ctx, native, "compileFile", [&ctx, modules](CallInfo& ci) -> Value {
        static const std::vector<std::string> params = {"exports", "require", "module", "__filename", "__dirname"};
        const std::string file = ci.arg(0).toString();
        const bool wanted = ci.arg(1).toBool();
        std::vector<std::string> needs;
        std::optional<script::ParsedModule> module;
        if (modules->ahead)
            module = modules->ahead->take(file);
        if (module)
            needs = module->needs();
        if (!module) {
            sys::fs::Stat st;
            module = readModule(file, params, st);
            if (!module)
                return Value::undefined();
            if (wanted) {
                if (!modules->ahead)
                    modules->ahead = std::make_unique<ModulesAhead>(modules->files, params);
                modules->ahead->follow(file, needs = module->needs());
            }
        }
        script::ModuleInfo info;
        const script::Assembly a = ctx.compileModule(std::move(*module), info);
        Value out = moduleInfoObject(ctx, info);
        out.set("fn", ctx.run(a));
        if (wanted) {
            Value packages = ctx.array();
            for (const std::string& specifier : needs)
                if (specifier[0] != '.' && specifier[0] != '/')
                    packages.push(ctx.str(specifier));
            if (packages.length())
                out.set("packages", packages);
        }
        return out;
    }, 2);
    // followFiles([file, ...]): the program is about to load these.
    def(ctx, native, "followFiles", [modules](CallInfo& ci) -> Value {
        std::vector<std::string> files;
        const Value list = ci.arg(0);
        for (std::uint32_t i = 0; i < list.length(); ++i)
            files.push_back(list.get(i).toString());
        if (modules->ahead)
            modules->ahead->follow("/", files);
        return Value::undefined();
    }, 1);
    def(ctx, native, "endAhead", [modules](CallInfo&) -> Value {
        modules->ahead.reset();
        modules->files.clear();
        return Value::undefined();
    });
    // compile(source, name, typescript, scriptParams) -> { fn, requests, imports, exports, stars, isModule, isAsync }
    // setReplacements([name, text, ...], [name, ...]): what --define and --drop change in the code compiled from here on.
    const auto replacements = std::make_shared<script::SourceReplacements>();
    def(ctx, native, "setReplacements", [replacements](CallInfo& ci) -> Value {
        replacements->defines.clear();
        replacements->drop.clear();
        for (std::uint32_t i = 0, n = ci.arg(0).length(); i + 1 < n; i += 2)
            replacements->defines.emplace_back(ci.arg(0).get(i).toString(), ci.arg(0).get(i + 1).toString());
        for (std::uint32_t i = 0, n = ci.arg(1).length(); i < n; ++i)
            replacements->drop.push_back(ci.arg(1).get(i).toString());
        return Value::undefined();
    }, 2);
    def(ctx, native, "compile", [&ctx, replacements](CallInfo& ci) -> Value {
        const std::string source = ci.arg(0).toString();
        const std::string name = ci.arg(1).toString();
        std::vector<std::string> params;
        const Value list = ci.arg(3);
        if (!list.isNullish())
            for (std::uint32_t i = 0, n = list.length(); i < n; ++i)
                params.push_back(list.get(i).toString());
        script::ModuleInfo info;
        if (!replacements->defines.empty() || !replacements->drop.empty())
            info.replace = replacements.get();
        info.jsx = ci.arg(4).toBool();
        const script::Assembly a = ctx.compileModule(source, name, info, params,
                                                     ci.arg(2).toBool() ? script::Language::TypeScript : script::Language::JavaScript);
        Value out = moduleInfoObject(ctx, info);
        out.set("fn", ctx.run(a));
        return out;
    }, 5);
    // transpile(source, name, typescript, functionForm, minify, scriptParams, dropUnreadImports?, replace?) -> moduleInfo +
    // {code, requires, dynamicImports}: the source printed as plain JavaScript (script/transpile.hpp). `replace`: with
    // the replacements of setReplacements.
    def(ctx, native, "transpile", [&ctx, replacements](CallInfo& ci) -> Value {
        script::TranspileOptions o;
        o.typescript = ci.arg(2).toBool();
        o.form = ci.arg(3).toBool() ? script::TranspileOptions::Form::Function : script::TranspileOptions::Form::Module;
        o.minify = ci.arg(4).toBool();
        const Value list = ci.arg(5);
        if (!list.isNullish())
            for (std::uint32_t i = 0, n = list.length(); i < n; ++i)
                o.scriptParams.push_back(list.get(i).toString());
        if (!ci.arg(6).isNullish())
            o.dropUnreadImports = ci.arg(6).toBool();
        if (ci.arg(7).toBool()) {
            o.defines = replacements->defines;
            o.drop = replacements->drop;
        }
        const script::TranspileResult r = script::transpile(ci.arg(0).toString(), ci.arg(1).toString(), o);
        Value out = moduleInfoObject(ctx, r.info);
        out.set("code", ctx.str(r.code));
        Value requireCalls = ctx.array();
        for (const std::string& s : r.requireCalls)
            requireCalls.push(ctx.str(s));
        out.set("requires", requireCalls);
        Value optional = ctx.array();
        for (const std::string& s : r.optionalRequires)
            optional.push(ctx.str(s));
        out.set("optionalRequires", optional);
        Value dynamic = ctx.array();
        for (const std::string& s : r.dynamicImports)
            dynamic.push(ctx.str(s));
        out.set("dynamicImports", dynamic);
        return out;
    }, 8);
    // A slim manifest (packages.hpp) kept as its bytes, for the package manager: the text of a large
    // package is megabytes, and what is read of it is the head line, the versions and one version's line.
    //   manifestOpen(file | null, text) -> handle | null   from the cache file, or from a text just made
    //   manifestHead(handle) -> the first line; manifestVersions(handle) -> [version, ...] in the text's order
    //   manifestLine(handle, version) -> its JSON text | undefined; manifestBody(handle) -> the lines after the head
    def(ctx, native, "manifestOpen", [&ctx](CallInfo& ci) -> Value {
        if (ci.arg(0).isString()) {
            auto m = openManifest(ci.arg(0).toString());
            return m ? manifestHandle(ctx, std::move(m)) : Value::null();
        }
        auto m = std::make_unique<SlimManifest>();
        m->text = ci.arg(1).toString();
        const std::size_t nl = m->text.find('\n');
        if (nl == std::string::npos)
            return Value::null();
        m->body = nl + 1;
        return manifestHandle(ctx, std::move(m));
    }, 2);
    const auto manifestOf = [](CallInfo& ci) -> SlimManifest& {
        auto* m = static_cast<SlimManifest*>(ci.arg(0).nativeHandle(&kManifestKey));
        if (!m)
            ci.fail(script::ErrorCode::TypeError, "not a manifest");
        return *m;
    };
    def(ctx, native, "manifestHead", [&ctx, manifestOf](CallInfo& ci) -> Value {
        const SlimManifest& m = manifestOf(ci);
        return ctx.str(m.view().substr(0, m.body - 1));
    }, 1);
    def(ctx, native, "manifestBody", [&ctx, manifestOf](CallInfo& ci) -> Value {
        const SlimManifest& m = manifestOf(ci);
        return ctx.str(m.view().substr(m.body));
    }, 1);
    def(ctx, native, "manifestVersions", [&ctx, manifestOf](CallInfo& ci) -> Value {
        const SlimManifest& m = manifestOf(ci);
        const std::string_view t = m.view();
        std::vector<Value> versions;
        for (std::size_t at = m.body; at < t.size();) {
            const std::size_t tab = t.find('\t', at);
            if (tab == std::string_view::npos)
                break;
            versions.push_back(ctx.text(t.substr(at, tab - at)));
            const std::size_t end = t.find('\n', tab);
            if (end == std::string_view::npos)
                break;
            at = end + 1;
        }
        return ctx.array(versions.data(), versions.size());
    }, 1);
    def(ctx, native, "manifestLine", [&ctx, manifestOf](CallInfo& ci) -> Value {
        const SlimManifest& m = manifestOf(ci);
        const std::string_view t = m.view();
        const std::string needle = "\n" + ci.arg(1).toString() + "\t";
        const std::size_t at = t.find(needle, m.body - 1);
        if (at == std::string_view::npos)
            return Value::undefined();
        const std::size_t from = at + needle.size(), end = t.find('\n', from);
        return ctx.str(t.substr(from, end == std::string_view::npos ? std::string_view::npos : end - from));
    }, 2);
    // manifestClose(handle): its memory goes now, not when the handle is collected.
    def(ctx, native, "manifestClose", [manifestOf](CallInfo& ci) -> Value {
        manifestOf(ci).close();
        return Value::undefined();
    }, 1);
    // manifestParse(bytes, done): a packument made slim off the loop's thread (a large one is megabytes of JSON, and
    // the requests for the others wait while the loop parses); done(handle | null), the handle as manifestOpen's.
    def(ctx, native, "manifestParse", [&ctx, &rt](CallInfo& ci) -> Value {
        struct Job
        {
            Value keep;  // the bytes stay alive while the thread reads them
            std::string_view json;
            std::unique_ptr<SlimManifest> made;
        };
        auto job = std::make_shared<Job>();
        job->keep = ci.arg(0);
        const Value::Bytes b = job->keep.bytes();
        job->json = std::string_view(reinterpret_cast<const char*>(b.data), b.size);
        const Value done = ci.arg(1);
        rt.runBlocking([job] { job->made = slimManifest(job->json); }, [&ctx, job, done] {
            job->keep = Value();
            done.call({job->made ? manifestHandle(ctx, std::move(job->made)) : Value::null()});
        });
        return Value::undefined();
    }, 2);
    // manifestSave(handle, file, head) -> bool: `head`, a line feed and the version lines written to `file`.
    def(ctx, native, "manifestSave", [manifestOf](CallInfo& ci) -> Value {
        const SlimManifest& m = manifestOf(ci);
        const std::string file = ci.arg(1).toString(), head = ci.arg(2).toString();
        FILE* f = std::fopen(file.c_str(), "wb");
        if (!f)
            return Value(false);
        bool ok = std::fwrite(head.data(), 1, head.size(), f) == head.size() && std::fputc('\n', f) != EOF;
        const std::string_view body = m.view().substr(m.body);
        ok = ok && std::fwrite(body.data(), 1, body.size(), f) == body.size();
        return Value(std::fclose(f) == 0 && ok);
    }, 3);

    // The code that transpileFiles printed stays here until the bundle is joined: a result's `code` is its number.
    // The text of a bundle is put together here, so that a bundle of megabytes never becomes a string of the engine:
    //   bundleGraph or (for a graph that the bundler walked itself) bundleRowsOf, then bundleRows, then bundleJoin.
    auto printed = std::make_shared<std::vector<script::TranspileResult>>();
    auto pending = std::make_shared<PendingBundle>();
    rt.atShutdown([printed, pending] {
        printed->clear();
        *pending = PendingBundle();
    });
    // bundleJoin(parts) -> Uint8Array: each part a string, or `true` for the bundle's list of modules (`bundleRows`).
    // The printed codes are then freed.
    // bundleWrite(file, parts) -> the number of bytes, or a string that says why not: the same text written to
    // `file` from its pieces, with no copy of it made here.
    const auto piecesOf = [pending](const Value& parts, std::vector<std::string>& texts, std::vector<std::string_view>& pieces) {
        const std::uint32_t count = parts.length();
        texts.resize(count);
        std::size_t total = 0;
        for (std::uint32_t i = 0; i < count; ++i) {
            const Value part = parts.get(i);
            const std::size_t first = pieces.size();
            if (part.isBool()) {
                pieces.insert(pieces.end(), pending->rows.pieces.begin(), pending->rows.pieces.end());
            } else {
                texts[i] = part.toString();
                pieces.push_back(texts[i]);
            }
            for (std::size_t k = first; k < pieces.size(); ++k)
                total += pieces[k].size();
        }
        return total;
    };
    const auto done = [printed, pending] {
        *pending = PendingBundle();
        printed->clear();
        printed->shrink_to_fit();
    };
    def(ctx, native, "bundleJoin", [&ctx, piecesOf, done](CallInfo& ci) -> Value {
        // The pieces, then the exact size, then each one copied once into the array that is returned.
        std::vector<std::string> texts;
        std::vector<std::string_view> pieces;
        const std::size_t total = piecesOf(ci.arg(0), texts, pieces);
        Value bytes = ctx.newUint8ArrayUncleared(total);
        char* to = total ? reinterpret_cast<char*>(bytes.bytes().data) : nullptr;
        for (const std::string_view piece : pieces) {
            std::memcpy(to, piece.data(), piece.size());
            to += piece.size();
        }
        done();
        return bytes;
    }, 1);
    def(ctx, native, "bundleWrite", [&ctx, piecesOf, done](CallInfo& ci) -> Value {
        std::vector<std::string> texts;
        std::vector<std::string_view> pieces;
        const std::size_t total = piecesOf(ci.arg(1), texts, pieces);
        const std::string file = ci.arg(0).toString();
#if defined(_WIN32)
        // One write of the pieces joined: a call to the system costs more here than the copy.
        std::string joined;
        joined.reserve(total);
        for (const std::string_view piece : pieces)
            joined.append(piece.data(), piece.size());
        const int e = sys::fs::writeFile(file.c_str(), joined.data(), joined.size());
        done();
        return e == 0 ? Value(double(total)) : ctx.str(sys::fs::errorText(e));
#else
        // The pieces that follow one another in memory (the statements of a module that stay) go as one.
        std::vector<iovec> vectors;
        for (const std::string_view piece : pieces) {
            if (piece.empty())
                continue;
            if (!vectors.empty() && static_cast<const char*>(vectors.back().iov_base) + vectors.back().iov_len == piece.data())
                vectors.back().iov_len += piece.size();
            else
                vectors.push_back(iovec{const_cast<char*>(piece.data()), piece.size()});
        }
        const int fd = ::open(file.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0666);
        std::string error;
        if (fd < 0)
            error = std::strerror(errno);
        for (std::size_t at = 0; error.empty() && at < vectors.size();) {
            const ssize_t n = ::writev(fd, &vectors[at], int(std::min<std::size_t>(vectors.size() - at, 1024)));
            if (n < 0) {
                if (errno != EINTR)
                    error = std::strerror(errno);
                continue;
            }
            // What was written is taken off the front.
            std::size_t left = std::size_t(n);
            while (at < vectors.size() && left >= vectors[at].iov_len)
                left -= vectors[at++].iov_len;
            if (at < vectors.size()) {
                vectors[at].iov_base = static_cast<char*>(vectors[at].iov_base) + left;
                vectors[at].iov_len -= left;
            }
        }
        if (fd >= 0)
            ::close(fd);
        done();
        return error.empty() ? Value(double(total)) : ctx.str(error);
#endif
    }, 2);
    def(ctx, native, "stripJsonc", [&ctx](CallInfo& ci) -> Value { return ctx.str(stripJsonc(ci.arg(0).toString())); }, 1);
    // bundleGraph(entry, options) -> leaves | null: the module graph of a bundle, walked on all cores (see
    // native/bundle_graph.hpp) and shaken; null when it gives up (the bundler then walks it in JavaScript). options:
    // { minify, scriptParams, defines, importConditions, requireConditions, external, nodeBuiltins, bunBuiltins, leaves,
    // production, cwd, root }. The result names the files that stay whose code the bundler makes itself (JSON, a text,
    // a file to copy): their codes, in that order, go to bundleRows.
    def(ctx, native, "bundleGraph", [&ctx, pending](CallInfo& ci) -> Value {
        const Value o = ci.arg(1);
        const auto strings = [](const Value& list) {
            std::vector<std::string> out;
            if (!list.isNullish())
                for (std::uint32_t i = 0, n = list.length(); i < n; ++i)
                    out.push_back(list.get(i).toString());
            return out;
        };
        BundleGraphOptions options;
        options.transpile.form = script::TranspileOptions::Form::Function;
        options.transpile.minify = o.get("minify").toBool();
        options.transpile.indent = -1;  // two bytes less for each line of the bundle
        options.transpile.fixedExports = false;
        options.transpile.scriptParams = strings(o.get("scriptParams"));
        const std::vector<std::string> defines = strings(o.get("defines"));
        for (std::size_t i = 0; i + 1 < defines.size(); i += 2)
            options.transpile.defines.emplace_back(defines[i], defines[i + 1]);
        options.importConditions = strings(o.get("importConditions"));
        options.requireConditions = strings(o.get("requireConditions"));
        options.externals = strings(o.get("external"));
        options.nodeBuiltins = strings(o.get("nodeBuiltins"));
        options.bunBuiltins = strings(o.get("bunBuiltins"));
        options.leafExtensions = strings(o.get("leaves"));
        options.production = o.get("production").toBool();
        options.cwd = o.get("cwd").toString();
        options.root = o.get("root").toString();
        std::string why;
        *pending = PendingBundle();
        if (!bundleGraph(ci.arg(0).toString(), options, pending->modules, why)) {
            pending->modules = {};
            return Value::null();
        }
        pending->mods = shakeModules(pending->modules);
        pending->verdicts = shake(pending->mods);
        Value leaves = ctx.array();
        for (std::size_t at = 0; at < pending->modules.size(); ++at) {
            if (pending->modules[at].leaf && pending->verdicts[at].live) {
                pending->leaves.push_back(at);
                leaves.push(ctx.str(pending->modules[at].file));
            }
        }
        return leaves;
    }, 2);
    // bundleRows(codes, minify) -> [modules, isAsync, externals, requiresExternal, entryNames]: after bundleGraph, with
    // the codes of its leaves: the bundle's list of modules is ready for bundleJoin.
    def(ctx, native, "bundleRows", [&ctx, pending](CallInfo& ci) -> Value {
        const Value codes = ci.arg(0);
        for (std::uint32_t k = 0; k < pending->leaves.size() && k < codes.length(); ++k)
            pending->mods[pending->leaves[k]].text = pending->texts.emplace_back(codes.get(k).toString());
        bundleRows(pending->mods, pending->verdicts, ci.arg(1).toBool(), pending->rows);
        return rowsValue(ctx, pending->rows);
    }, 2);
    // bundleRowsOf(modules, minify) -> as bundleRows, for a graph that the bundler walked itself. A module: [isModule,
    // pure, isAsync, code (the number of its printed code, or its text), name, deps (a number, or a string for an
    // external module), exports (flat: name, request or -1, import name), stars, mapKeys, mapValues (the specifiers of
    // its require() and import() calls, and their deps)].
    def(ctx, native, "bundleRowsOf", [&ctx, printed, pending](CallInfo& ci) -> Value {
        const Value list = ci.arg(0);
        *pending = PendingBundle();
        std::deque<std::string>& texts = pending->texts;  // what the views of the modules look at
        const auto text = [&texts](const Value& v) -> std::string_view { return texts.emplace_back(v.toString()); };
        std::vector<ShakeModule>& mods = pending->mods;
        mods.resize(list.length());
        for (std::uint32_t at = 0; at < mods.size(); ++at) {
            const Value row = list.get(at);
            ShakeModule& m = mods[at];
            m.esm = row.get(std::uint32_t(0)).toBool();
            m.pure = row.get(std::uint32_t(1)).toBool();
            m.async = row.get(std::uint32_t(2)).toBool();
            const Value code = row.get(std::uint32_t(3));
            if (code.isNumber() && std::size_t(code.toDouble()) < printed->size()) {
                m.printed = &(*printed)[std::size_t(code.toDouble())];
                m.take(*m.printed);
            } else {
                m.text = text(code);
            }
            m.name = text(row.get(std::uint32_t(4)));
            const Value deps = row.get(std::uint32_t(5));
            for (std::uint32_t k = 0, n = deps.length(); k < n; ++k) {
                const Value d = deps.get(k);
                m.deps.push_back(d.isNumber() ? long(d.toDouble()) : -1);
                m.externals.push_back(d.isNumber() ? std::string_view() : text(d));
            }
            const Value exports = row.get(std::uint32_t(6));
            for (std::uint32_t k = 0, n = exports.length(); k + 2 < n; k += 3)
                m.exports.push_back({text(exports.get(k)), long(exports.get(k + 1).toDouble()), text(exports.get(k + 2))});
            const Value stars = row.get(std::uint32_t(7));
            for (std::uint32_t k = 0, n = stars.length(); k < n; ++k)
                m.stars.push_back(std::uint32_t(stars.get(k).toDouble()));
            const Value keys = row.get(std::uint32_t(8)), values = row.get(std::uint32_t(9));
            for (std::uint32_t k = 0, n = keys.length(); k < n; ++k) {
                const Value d = values.get(k);
                m.map.push_back({text(keys.get(k)), d.isNumber() ? long(d.toDouble()) : -1, d.isNumber() ? std::string_view() : text(d)});
                m.loads.push_back(m.map.back().module);
            }
        }
        pending->verdicts = shake(mods);
        bundleRows(mods, pending->verdicts, ci.arg(1).toBool(), pending->rows);
        return rowsValue(ctx, pending->rows);
    }, 2);
    // transpileFiles(items, minify, scriptParams, defines) -> [result or {error}]: items are [path, typescript, prefix, source?];
    // defines a flat [name, text, ...]; each file
    // is read, given its prefix (a pragma) and printed as `transpile` does, on as many threads as there are cores.
    // A result's `code` is a number for bundleJoin.
    def(ctx, native, "transpileFiles", [&ctx, printed](CallInfo& ci) -> Value {
        struct Item
        {
            std::string path, prefix, source;
            bool typescript = false, given = false;
            script::TranspileResult result;
            std::string error;
        };
        const Value list = ci.arg(0);
        std::vector<Item> items(list.length());
        for (std::uint32_t i = 0; i < items.size(); ++i) {
            const Value it = list.get(i);
            items[i].path = it.get(std::uint32_t(0)).toString();
            items[i].typescript = it.get(std::uint32_t(1)).toBool();
            if (it.get(std::uint32_t(2)).isString())
                items[i].prefix = it.get(std::uint32_t(2)).toString();
            if (it.get(std::uint32_t(3)).isString()) {
                items[i].given = true;
                items[i].source = it.get(std::uint32_t(3)).toString();
            }
        }
        script::TranspileOptions base;
        base.form = script::TranspileOptions::Form::Function;
        base.minify = ci.arg(1).toBool();
        base.indent = -1;  // two bytes less for each line of the bundle
        base.fixedExports = false;
        const Value params = ci.arg(2);
        if (!params.isNullish())
            for (std::uint32_t i = 0, n = params.length(); i < n; ++i)
                base.scriptParams.push_back(params.get(i).toString());
        const Value defines = ci.arg(3);  // [name, text, ...]
        if (!defines.isNullish())
            for (std::uint32_t i = 0, n = defines.length(); i + 1 < n; i += 2)
                base.defines.emplace_back(defines.get(i).toString(), defines.get(i + 1).toString());
        std::atomic<std::size_t> next{0};
        auto work = [&] {
            for (std::size_t i = next++; i < items.size(); i = next++) {
                Item& item = items[i];
                script::TranspileOptions o = base;
                o.typescript = item.typescript;
                transpileFile(item.path, item.prefix, o, item.result, item.error, item.given ? &item.source : nullptr);
            }
        };
        onThreads((items.size() + 3) / 4, work);  // (a thread for every four files)
        Value out = ctx.array();
        for (Item& item : items) {
            if (!item.error.empty()) {
                Value e = ctx.object();
                e.set("error", ctx.str(item.error));
                out.push(e);
                continue;
            }
            const script::TranspileResult& r = item.result;
            Value o = moduleInfoObject(ctx, r.info);
            o.set("code", Value(double(printed->size())));
            Value requireCalls = ctx.array();
            for (const std::string& s : r.requireCalls)
                requireCalls.push(ctx.str(s));
            o.set("requires", requireCalls);
            Value optional = ctx.array();
            for (const std::string& s : r.optionalRequires)
                optional.push(ctx.str(s));
            o.set("optionalRequires", optional);
            Value dynamic = ctx.array();
            for (const std::string& s : r.dynamicImports)
                dynamic.push(ctx.str(s));
            o.set("dynamicImports", dynamic);
            out.push(o);
            printed->push_back(std::move(item.result));
        }
        return out;
    }, 4);
    // evalScript(source, name): a classic script in the global scope (`-e`, `vm.runInThisContext`).
    def(ctx, native, "evalScript", [&ctx](CallInfo& ci) -> Value {
        return ctx.eval(ci.arg(0).toString(), ci.arg(1).isUndefined() ? "[eval]" : ci.arg(1).toString());
    }, 2);
    // compileScript(source, name): a function that runs such a script, each time it is called; throws the SyntaxError of one that is none.
    def(ctx, native, "compileScript", [&ctx](CallInfo& ci) -> Value {
        return ctx.function("", [&ctx, script = ctx.compile(ci.arg(0).toString(), ci.arg(1).toString())](CallInfo&) -> Value { return ctx.run(script); });
    }, 2);

    // refuseStrings: the level of --disallow-code-generation-from-strings; withStrings(fn): fn(), which may make code
    // from strings at any level (js/internal/code_strings.js).
    native.set("refuseStrings", Value(rt.options().refuseStrings));
    def(ctx, native, "withStrings", [&ctx](CallInfo& ci) -> Value {
        const bool before = ctx.runtimeCode();
        ctx.setRuntimeCode(true);
        struct Restore
        {
            script::Context& ctx;
            bool to;
            ~Restore() { ctx.setRuntimeCode(to); }
        } restore{ctx, before};
        return ci.arg(0).call({});
    }, 1);

    // ---- a look inside values (util.inspect, util.types, Bun.peek) ----
    // promiseState(p) -> [state, value]: 0 pending, 1 fulfilled, 2 rejected; undefined for a value that is no promise.
    def(ctx, native, "promiseState", [&ctx](CallInfo& ci) -> Value {
        const Value p = ci.arg(0);
        if (!p.isPromise())
            return Value::undefined();
        Value result;
        const Value::PromiseState s = p.promiseState(&result);
        Value out = ctx.array();
        out.push(Value(std::int32_t(s)));
        out.push(s == Value::PromiseState::Pending ? Value::undefined() : result);
        return out;
    }, 1);
    // peek(value): what a fulfilled or rejected promise holds; any other value itself
    def(ctx, native, "peek", [](CallInfo& ci) -> Value {
        Value result;
        const Value& p = ci.arg(0);
        return p.isPromise() && p.promiseState(&result) != Value::PromiseState::Pending ? result : p;
    }, 1);
    def(ctx, native, "isProxy", [](CallInfo& ci) -> Value { return Value(ci.arg(0).isProxy()); }, 1);
    // cloneData(object): a deep copy of plain data (script::Context::cloneDataFunction), or undefined for what is not.
    native.set("cloneData", ctx.cloneDataFunction());
    // settleAsyncWaits(): the promises of the Atomics.waitAsync waits that ended (script::Context::settleAsyncWaits);
    // a negative number when no wait is left.
    def(ctx, native, "settleAsyncWaits", [&ctx](CallInfo&) -> Value { return Value(ctx.settleAsyncWaits()); }, 0);
}

}  // namespace pechka
