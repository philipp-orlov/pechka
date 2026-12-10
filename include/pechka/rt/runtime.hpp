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
#include <cstring>
#if defined(__aarch64__)
#include <arm_neon.h>
#elif defined(__x86_64__)
#include <emmintrin.h>
#endif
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
/// What `Value::writeUtf8` wrote made well formed in place: each surrogate with no partner (written as ED A0..BF xx, which
/// UTF-8 never has) becomes U+FFFD, also three bytes, as TextEncoder makes it.
void wellFormUtf8InPlace(char* data, std::size_t size) noexcept;
/// The UTF-8 of text kept as Latin-1 (`Value::latin1`): its size, and the bytes written to `out`, which has room for it.
inline std::size_t latin1Utf8Size(std::string_view text) noexcept
{
    // one more byte for each character of 128 and up: sixteen top bits counted at a time
    const auto* p = reinterpret_cast<const unsigned char*>(text.data());
    const std::size_t n = text.size();
    std::size_t size = n, i = 0;
#if defined(__aarch64__)
    while (i + 16 <= n) {
        // (a byte of the sum holds 255 at most: that many vectors, then the sum is taken out)
        std::size_t blocks = (n - i) / 16;
        if (blocks > 255)
            blocks = 255;
        uint8x16_t sum = vdupq_n_u8(0);
        for (const std::size_t end = i + 16 * blocks; i < end; i += 16)
            sum = vsubq_u8(sum, vcltzq_s8(vreinterpretq_s8_u8(vld1q_u8(p + i))));
        size += vaddlvq_u8(sum);
    }
#elif defined(__x86_64__)
    if (i + 16 <= n) {
        const __m128i zero = _mm_setzero_si128(), one = _mm_set1_epi8(1);
        __m128i sum = zero;
        for (; i + 16 <= n; i += 16) {
            const __m128i v = _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i));
            sum = _mm_add_epi64(sum, _mm_sad_epu8(_mm_and_si128(_mm_srli_epi16(v, 7), one), zero));
        }
        size += std::size_t(_mm_cvtsi128_si64(_mm_add_epi64(sum, _mm_unpackhi_epi64(sum, sum))));
    }
#endif
    for (; i + 8 <= n; i += 8) {
        std::uint64_t w;
        std::memcpy(&w, p + i, 8);
        size += std::size_t((((w >> 7) & 0x0101010101010101ull) * 0x0101010101010101ull) >> 56);
    }
    for (; i < n; ++i)
        size += p[i] >> 7;
    return size;
}

/// (returns the end of what it wrote)
inline char* latin1ToUtf8(std::string_view text, char* out) noexcept
{
    const auto* p = reinterpret_cast<const unsigned char*>(text.data());
    const std::size_t n = text.size();
    std::size_t i = 0;
#if defined(__aarch64__) || defined(__x86_64__)
    // Sixteen characters copied as they are, then the place of the first one of 128 and up among them: what is before it
    // stays, and it (with those that follow it) is written as two bytes each. The sixteen bytes written always fit:
    // what is left to write is at least as long as what is left to read.
    while (i + 16 <= n) {
#if defined(__aarch64__)
        const uint8x16_t v = vld1q_u8(p + i);
        vst1q_u8(reinterpret_cast<std::uint8_t*>(out), v);
        // (four bits of the mask to a byte)
        const std::uint64_t high = vget_lane_u64(
            vreinterpret_u64_u8(vshrn_n_u16(vreinterpretq_u16_u8(vcltzq_s8(vreinterpretq_s8_u8(v))), 4)), 0);
        if (high == 0) {
            i += 16;
            out += 16;
            continue;
        }
        const std::size_t k = std::size_t(__builtin_ctzll(high)) >> 2;
#else
        const __m128i v = _mm_loadu_si128(reinterpret_cast<const __m128i*>(p + i));
        _mm_storeu_si128(reinterpret_cast<__m128i*>(out), v);
        const unsigned high = unsigned(_mm_movemask_epi8(v));
        if (high == 0) {
            i += 16;
            out += 16;
            continue;
        }
        const std::size_t k = std::size_t(__builtin_ctz(high));
#endif
        i += k;
        out += k;
        do {
            *out++ = char(0xC0 | (p[i] >> 6));
            *out++ = char(0x80 | (p[i] & 0x3F));
        } while (++i < n && p[i] >= 0x80);
    }
#endif
    while (i < n) {
        std::size_t j = i;  // a run of ASCII, a word at a time
        for (std::uint64_t w; j + 8 <= n && (std::memcpy(&w, p + j, 8), !(w & 0x8080808080808080ull));)
            j += 8;
        while (j < n && p[j] < 0x80)
            ++j;
        std::memcpy(out, p + i, j - i);
        out += j - i;
        for (i = j; i < n && p[i] >= 0x80; ++i) {
            *out++ = char(0xC0 | (p[i] >> 6));
            *out++ = char(0x80 | (p[i] & 0x3F));
        }
    }
    return out;
}

}  // namespace pechka
