// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// The runtime: one Context, one IoLoop that owns the thread JavaScript runs on, and a pool for blocking work.
//
// Everything that touches a `script::Value` runs on the loop thread. Work on the pool sees plain C++ data only and comes
// back with `post`. The loop runs while something holds a reference (`ref`/`unref`): a timer, a pending operation, a
// server. After every call into JavaScript, `afterCallback` runs the `process.nextTick` queue and the promise jobs.
#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "net/io_loop.hpp"
#include "pechka/rt/standalone.hpp"
#include "script/script.hpp"
#include "sched/thread_pool.hpp"

namespace pechka {

struct WorkerLink;

class Runtime
{
public:
    struct Options
    {
        std::vector<std::string> argv;  ///< process.argv: the runtime's path, the script, its arguments
        std::string evalSource;         ///< `-e`: run this instead of a file
        bool printResult = false;       ///< `-p`: print the value of `evalSource`
        std::string command;            ///< "test" for `pechka test`; empty to run a file
        /// A worker's: its tie to the runtime that started it (natives_worker.cpp); null on the main thread.
        std::shared_ptr<WorkerLink> worker;
        int threadId = 0;
        std::string workerData;  ///< the serialized `workerData`; a worker made from source has it in `evalSource`
        /// A standalone executable's program (`pechka build --compile`): run it in place of a file; null otherwise.
        std::shared_ptr<const standalone::Program> program;
    };

    explicit Runtime(Options options);
    ~Runtime();
    Runtime(const Runtime&) = delete;
    Runtime& operator=(const Runtime&) = delete;

    /// Run the program and the loop until no work is left; the exit code.
    int run();

    script::Context& context() noexcept { return ctx_; }
    net::IoLoop& loop() noexcept { return *loop_; }
    const Options& options() const noexcept { return options_; }

    /// Hold the loop open, and let it go. The loop stops when the count reaches zero.
    void ref() noexcept { ++refs_; }
    void unref() noexcept;

    /// Call a JavaScript function from the loop, then run what it queued (`afterCallback`). An exception goes to the
    /// program's `uncaughtException` handling.
    void callback(const script::Value& fn, const std::vector<script::Value>& args = {});
    /// The same with `count` arguments at `args` (no vector made: for what runs for every request).
    void callback(const script::Value& fn, const script::Value* args, std::size_t count);
    void afterCallback();

    /// Run `work` on the pool and `done` on the loop thread afterwards, holding the loop open between. Each captures
    /// what it needs; `work` must not touch a Value.
    void runBlocking(std::function<void()> work, std::function<void()> done);

    /// The deadline of the next JavaScript timer, in milliseconds of `nowMs`, or a negative value for none; `keepsAlive`
    /// says whether it holds the loop open.
    void armTimer(double deadlineMs, bool keepsAlive);
    /// Milliseconds since the runtime started, from the monotonic clock, with fractions.
    double nowMs() const noexcept;
    /// `setImmediate`'s queue has callbacks: run them on the next round of the loop.
    void scheduleImmediate(bool keepsAlive);

    /// Flush what is buffered and leave the process with `code`. In a worker: end the worker, not the process (the
    /// program stops at the engine's next interrupt check, the loop at once).
    void exit(int code);
    bool isWorker() const noexcept { return options_.worker != nullptr; }
    /// From any thread: stop the worker's program at the engine's next interrupt check (`Worker.terminate`).
    void interrupt() noexcept { interrupted_.store(true); }
    /// The worker ended by `exit` or `terminate`: no more JavaScript runs.
    bool exiting() const noexcept { return exiting_; }
    /// True once the worker is ending (by `exit`, or by `terminate`'s interrupt): JavaScript is not called again.
    bool stoppedByInterrupt() noexcept;

    /// Run when the runtime ends, before the loop and the context go: natives let go of their watchers and values here.
    void atShutdown(std::function<void()> hook) { shutdown_.push_back(std::move(hook)); }
    /// `hook` runs once at the end of the current turn: when the JavaScript that runs now, its ticks and its promise
    /// jobs are done and the loop is next. For what a native holds only while JavaScript runs on (a read snapshot).
    void atTurnEnd(std::function<void()> hook) { turnEnd_.push_back(std::move(hook)); }

    /// The hooks the bootstrap module returned.
    script::Value hooks;
    /// What JavaScript sets to tell C++ that work waits: [0] nextTick callbacks queued.
    std::int32_t* flags = nullptr;

private:
    void install();
    void runImmediates();
    void reportPending();

    Options options_;
    script::Context ctx_;
    std::unique_ptr<net::IoLoop> loop_;
    std::unique_ptr<sched::ThreadPool> pool_;
    std::int64_t refs_ = 0;
    std::uint64_t timerId_ = 0;
    double timerDeadline_ = -1;
    bool timerRef_ = false;
    bool immediatePosted_ = false;
    bool inAfterCallback_ = false;  ///< afterCallback runs: a callback inside it leaves its jobs to it
    bool immediateRef_ = false;
    std::int64_t startNs_ = 0;
    std::vector<script::Value> rejections_;
    std::vector<script::Value> jobErrors_;
    script::Value flagsArray_;
    bool stopping_ = false;
    bool exiting_ = false;
    int exitCode_ = 0;
    std::atomic<bool> interrupted_{false};
    std::vector<std::function<void()>> shutdown_;
    std::vector<std::function<void()>> turnEnd_;
};

/// The natives: each adds its functions to `native`.
void installCoreNatives(Runtime& rt, script::Value& native);
void installFsNatives(Runtime& rt, script::Value& native);
void installTextNatives(Runtime& rt, script::Value& native);
void installWorkerNatives(Runtime& rt, script::Value& native);
void installChannelNatives(Runtime& rt, script::Value& native);
/// Bytes as a string by the WHATWG UTF-8 decoder (each bad sequence one U+FFFD), as node and Bun read text files.
script::Value utf8String(script::Context& ctx, std::string_view bytes);
void installIoNatives(Runtime& rt, script::Value& native);
void installServeNatives(Runtime& rt, script::Value& native);
void installClientNatives(Runtime& rt, script::Value& native);
void installCryptoNatives(Runtime& rt, script::Value& native);
void installPkeyNatives(Runtime& rt, script::Value& native);
void installZipNatives(Runtime& rt, script::Value& native);
void installPassNatives(Runtime& rt, script::Value& native);
void installNetNatives(Runtime& rt, script::Value& native);
void installDnsNatives(Runtime& rt, script::Value& native);
void installUdpNatives(Runtime& rt, script::Value& native);
void installProcessNatives(Runtime& rt, script::Value& native);
void installFsMoreNatives(Runtime& rt, script::Value& native);
void installImageNatives(Runtime& rt, script::Value& native);
void installSqliteNatives(Runtime& rt, script::Value& native);
void installHashNatives(Runtime& rt, script::Value& native);
void installProtoNatives(Runtime& rt, script::Value& native);
void installFfiNatives(Runtime& rt, script::Value& native);
void installSecretsNatives(Runtime& rt, script::Value& native);
void installWasmNatives(Runtime& rt, script::Value& native);
void installIntlNatives(Runtime& rt, script::Value& native);
/// Date's text names the local zone as JavaScriptCore does ("Pacific Standard Time"), from ICU at the first use.
void installIntlZoneNames();
/// That name at the instant `utc` (milliseconds since 1970), as a script::LocalZone::name; empty with no ICU.
std::string localZoneName(double utc, const void* data);
#if defined(_WIN32)
/// Loads icu.dll for Intl, which first sets ICU's default locale (natives_intl.cpp). Any other first use of icu.dll
/// takes about 7 ms more.
void loadIntlIcu();
void installZoneNatives(Runtime& rt, script::Value& native);
/// The zone of every date from TZ's value (null: none): a zone that ICU names, else the C runtime's reading of it.
void applyTimeZone(const char* tz);
#endif

/// The text of a string value as UTF-8 that a peer accepts (a WebSocket text frame): a surrogate with no partner
/// becomes U+FFFD, as in Bun. `Value::toString` writes such a unit as three bytes that are not UTF-8.
std::string wellFormedUtf8(const script::Value& text);

}  // namespace pechka
