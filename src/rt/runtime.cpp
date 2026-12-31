// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

#include "base/utf16.hpp"
#include "pechka/rt/runtime.hpp"

#include <chrono>
#include <cstdio>
#include <cstring>

#include "pechka/rt/embed.hpp"
#include "pechka/rt/os.hpp"
#include "script/zone.hpp"
#include "wasm/js.hpp"

namespace pechka {

namespace {

/// The index of an embedded source, or `kSourceCount` for none. The table is sorted by name.
std::size_t sourceIndex(std::string_view name) noexcept
{
    std::size_t low = 0, high = embed::kSourceCount;
    while (low < high) {
        const std::size_t mid = (low + high) / 2;
        const int order = std::string_view(embed::kSources[mid].name).compare(name);
        if (order == 0)
            return mid;
        if (order < 0)
            low = mid + 1;
        else
            high = mid;
    }
    return embed::kSourceCount;
}

/// The function of an embedded source: from its image, with no parse, or compiled when the image does not serve.
script::Value sourceFunction(script::Context& ctx, std::size_t index)
{
    const embed::Source& s = embed::kSources[index];
    const std::string_view text(s.data, s.size);
    const std::string name = embed::moduleName(s.name);
    const embed::Image& image = embed::kImages[index];
    if (image.size != 0)
        if (script::Assembly a = ctx.loadImage(image.data, image.size, text, name, /*bytesStay=*/true))  // static data
            return ctx.run(a);
    script::ModuleInfo info;
    info.hostScope = true;  // (as in its image, tools/mkimage.cpp)
    return ctx.run(ctx.compileModule(text, name, info, embed::moduleParams(s.name), script::Language::JavaScript));
}

std::int64_t monotonicNs()
{
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

script::Context::Options contextOptions(bool worker)
{
    script::Context::Options o;
    o.threadSafe = false;
    o.runtimeCode = true;
    o.stackLimit = 10000;
    o.language = script::Language::JavaScript;
    // An error's `stack` is a property of its own, as in Bun and Node (the engine's default is the accessor of the
    // proposal): programs list it with getOwnPropertyNames and store values to it that are no strings.
    o.ownErrorStack = true;
    // Garbage waits for a collection: a small budget keeps a small program small, and a program of many workers has one for each.
    // (It grows where collections are dear.)
    o.gcThreshold = std::size_t(worker ? 1 : 4) << 20;
    // A program that prints a line needs a little more than one.
    o.smallSegments = 2;
    return o;
}

}  // namespace

Runtime::Runtime(Options options)
    : options_(std::move(options)), ctx_(contextOptions(isWorker())), startNs_(monotonicNs())
{
    ctx_.setUnhandledRejectionHandler(
        [this](const script::Value& reason, const script::Value& promise) { rejections_.emplace_back(reason, promise); });
    ctx_.setJobErrorHandler([this](const script::Value& error) { jobErrors_.push_back(error); });
    if (isWorker()) {
        ctx_.setInterruptHandler([this] { return interrupted_.load(std::memory_order_relaxed); });
    }
    install();
}

Runtime::~Runtime()
{
    for (auto& hook : turnEnd_)
        hook();
    turnEnd_.clear();
    for (auto it = shutdown_.rbegin(); it != shutdown_.rend(); ++it)
        (*it)();
    shutdown_.clear();
    hooks = runTicks_ = script::Value();
    flagsArray_ = script::Value();
    rejections_.clear();
    jobErrors_.clear();
    if (pool_)
        pool_->shutdown();
    blocking_.reset();
}

namespace {

/// A group of natives that few programs use: `native[name]` is a getter that makes the group at its first read and
/// puts the object in its place. Each native function costs about 5,000 instructions to make, so the start leaves them.
void lazyGroup(Runtime& rt, script::Value& native, const char* name, void (*install)(Runtime&, script::Value&))
{
    native.defineAccessor(name, rt.context().function(name, [&rt, name, install](script::CallInfo& ci) -> script::Value {
        script::Value holder = rt.context().object();
        install(rt, holder);
        const script::Value group = holder.get(name);
        script::Value self = ci.thisValue();
        self.defineProperty(name, group, script::PropertyFlags::Default);
        return group;
    }, 0), script::Value::undefined());
}

}  // namespace

void Runtime::install()
{
    script::Value native = ctx_.object();
    flagsArray_ = ctx_.newUint8Array(32);  // the loader views it as an Int32Array of 8; no compile at the start
    flags = reinterpret_cast<std::int32_t*>(flagsArray_.bytes().data);
    native.set("flags", flagsArray_);
    installCoreNatives(*this, native);
    installFsNatives(*this, native);
    installTextNatives(*this, native);
    installIoNatives(*this, native);
    installServeNatives(*this, native);
    installClientNatives(*this, native);
    installCryptoNatives(*this, native);
    lazyGroup(*this, native, "pkey", installPkeyNatives);
    installZipNatives(*this, native);
    lazyGroup(*this, native, "html", installHtmlNatives);
    installPassNatives(*this, native);
    installNetNatives(*this, native);
    installDnsNatives(*this, native);
    installUdpNatives(*this, native);
    lazyGroup(*this, native, "proc", installProcessNatives);
    lazyGroup(*this, native, "fsx", installFsMoreNatives);
    lazyGroup(*this, native, "image", installImageNatives);
    installSqliteNatives(*this, native);
    installHashNatives(*this, native);
    installProtoNatives(*this, native);
    installFfiNatives(*this, native);
    installSecretsNatives(*this, native);
    installWorkerNatives(*this, native);
    lazyGroup(*this, native, "channel", installChannelNatives);
    lazyGroup(*this, native, "checker", installCheckNatives);
    // native.wasm: the natives of libwasm's JavaScript API (wasm::js), for js/web/webassembly.js.
    lazyGroup(*this, native, "wasm", [](Runtime& rt, script::Value& holder) {
        holder.set("wasm", wasm::js::natives(rt.context()));
    });
    // Date's text names the local zone as JavaScriptCore does ("Pacific Standard Time"), from the ICU the engine's Intl
    // is on; the offset stays the C library's (on Windows, applyTimeZone gives it when TZ names a zone). Once, by the
    // first runtime.
    static const bool zoneNamed = [] {
        script::LocalZone zone;
        zone.name = script::icuZoneName;
        script::setLocalZone(zone);
        // The engine's Intl and Temporal start from their images, with no parse (tools/mkimage.cpp).
        if (embed::kIntlImage.size != 0)
            script::setBuiltinImage("intl", embed::kIntlImage.data, embed::kIntlImage.size);
        if (embed::kTemporalImage.size != 0)
            script::setBuiltinImage("temporal", embed::kTemporalImage.data, embed::kTemporalImage.size);
        return true;
    }();
    (void)zoneNamed;
#if defined(_WIN32)
    installZoneNatives(*this, native);
    // A TZ from the start that names a zone (the C runtime knows none of them). Once, by the first runtime.
    static const bool zoneApplied = [] {
        if (const char* tz = std::getenv("TZ"); tz && *tz)
            applyTimeZone(tz);
        return true;
    }();
    (void)zoneApplied;
#endif

    // source(name): an embedded source as a string, made when the loader first asks for it.
    native.set("source", ctx_.function("source", [this](script::CallInfo& ci) -> script::Value {
        const std::size_t i = sourceIndex(ci.arg(0).toString());
        if (i == embed::kSourceCount)
            return script::Value::undefined();
        return ctx_.str(std::string_view(embed::kSources[i].data, embed::kSources[i].size));
    }, 1));
    native.set("hasSource", ctx_.function("hasSource", [](script::CallInfo& ci) -> script::Value {
        return script::Value(sourceIndex(ci.arg(0).toString()) != embed::kSourceCount);
    }, 1));
    // sourceFunction(name): the function an embedded source is compiled as (`embed::moduleParams`), or undefined for no
    // such source.
    native.set("sourceFunction", ctx_.function("sourceFunction", [this](script::CallInfo& ci) -> script::Value {
        const std::size_t i = sourceIndex(ci.arg(0).toString());
        if (i == embed::kSourceCount)
            return script::Value::undefined();
        return sourceFunction(ctx_, i);
    }, 1));
    // keepHostGlobals(): the embedded sources read the globals as they are now, whatever the program makes of them;
    // setHostGlobal(name, value): and this one as `value` (one that is made on first use).
    native.set("keepHostGlobals", ctx_.function("keepHostGlobals", [this](script::CallInfo&) -> script::Value {
        ctx_.keepHostGlobals();
        return script::Value::undefined();
    }, 0));
    native.set("setHostGlobal", ctx_.function("setHostGlobal", [this](script::CallInfo& ci) -> script::Value {
        ctx_.setHostGlobal(ci.arg(0).toString(), ci.arg(1));
        return script::Value::undefined();
    }, 2));

    const std::size_t boot = sourceIndex("internal/bootstrap.js");
    if (boot == embed::kSourceCount)
        throw std::runtime_error("the bootstrap module is not embedded");
    hooks = sourceFunction(ctx_, boot).call({native});
    runTicks_ = hooks.get("runTicks");
}

net::IoLoop& Runtime::makeLoop()
{
    const std::lock_guard<std::mutex> lock(loopMutex_);
    if (!loop_) {
        loop_ = std::make_unique<net::IoLoop>(4096, 8192);
        loop_->setSpin(spinUs_);
        loopMade_.store(loop_.get(), std::memory_order_release);
    }
    return *loop_;
}

void Runtime::setSpin(unsigned us)
{
    const std::lock_guard<std::mutex> lock(loopMutex_);
    spinUs_ = us;
    if (loop_)
        loop_->setSpin(us);
}

int Runtime::run()
{
    ctx_.setRuntimeCode(options_.refuseStrings == 0);
    if (!isWorker())
        script::Context::programBegins();
    try {
        hooks.get("runMain").call();
    } catch (const script::Exception& e) {
        if (!stoppedByInterrupt())
            hooks.get("onUncaught").call({e.value()});
    }
    afterCallback();
    for (;;) {
        if (exiting_)
            break;
        if (held() && !stopping_)
            loop().runWhile([this] { return turns(); });
        if (stoppedByInterrupt())
            break;
        // No work is left: `beforeExit` may make more.
        try {
            hooks.get("beforeExit").call();
        } catch (const script::Exception& e) {
            if (!stoppedByInterrupt())
                hooks.get("onUncaught").call({e.value()});
        }
        afterCallback();
        if (!held())
            break;
    }
    if (exiting_) {
        std::fflush(stdout);
        std::fflush(stderr);
        return exitCode_;
    }
    const script::Value code = hooks.get("exit").call();
    std::fflush(stdout);
    std::fflush(stderr);
    return code.toInt();
}

void Runtime::unref() noexcept { --refs_; }

void Runtime::callback(const script::Value& fn, const std::vector<script::Value>& args)
{
    if (exiting_)
        return;
    try {
        fn.call(args);
    } catch (const script::Exception& e) {
        if (!stoppedByInterrupt())
            hooks.get("onUncaught").call({e.value()});
    }
    afterCallback();
}

script::Value Runtime::callback(const script::Value& fn, const script::Value* args, std::size_t count)
{
    script::Value result;
    if (exiting_)
        return result;
    try {
        result = fn.call(args, count);
    } catch (const script::Exception& e) {
        if (!stoppedByInterrupt())
            hooks.get("onUncaught").call({e.value()});
    }
    afterCallback();
    return result;
}

script::Value Runtime::kept(const script::Value& fn)
{
    if (!fn.isFunction())
        return fn;
    const script::Value context = ctx_.asyncContext();
    if (context.isUndefined())
        return fn;
    return ctx_.function("", [this, fn, context](script::CallInfo& ci) -> script::Value {
        const InContext in(ctx_, context);
        const script::CallInfo::Args args = ci.args();
        return fn.call(args.data(), args.size());
    }, 0);
}

void Runtime::afterCallback()
{
    // A callback that a native call made at once, inside a job (a socket write that completed in the call): the jobs it
    // queued are run by the run of jobs already under way, not by one inside it (which looped).
    if (inAfterCallback_)
        return;
    inAfterCallback_ = true;
    struct Leave
    {
        bool& flag;
        ~Leave() { flag = false; }
    } leave{inAfterCallback_};
    // Node's order: the nextTick queue, then the promise jobs, until both are empty.
    for (;;) {
        if (stoppedByInterrupt())
            return;
        if (flags[0]) {
            try {
                runTicks_.call(nullptr, 0);
            } catch (const script::Exception& e) {
                hooks.get("onUncaught").call({e.value()});
            }
        }
        ctx_.runJobs();
        if (!rejections_.empty() || !jobErrors_.empty())
            reportPending();
        if (!flags[0] && !ctx_.hasPendingJobs())
            break;
    }
    if (!turnEnd_.empty()) {
        endingTurn_.swap(turnEnd_);  // (a hook may ask for the next turn's end)
        for (net::TaskCallback& hook : endingTurn_)
            hook();
        endingTurn_.clear();
    }
}

void Runtime::reportPending()
{
    std::vector<script::Value> errors;
    std::vector<std::pair<script::Value, script::Value>> rejections;
    errors.swap(jobErrors_);
    rejections.swap(rejections_);
    for (const script::Value& e : errors) {
        try {
            hooks.get("onUncaught").call({e});
        } catch (const script::Exception& inner) {
            hooks.get("onUncaught").call({inner.value()});
        }
    }
    for (const auto& [reason, promise] : rejections) {
        try {
            hooks.get("onUnhandledRejection").call({reason, promise});
        } catch (const script::Exception& inner) {
            hooks.get("onUncaught").call({inner.value()});
        }
    }
}

void Runtime::runBlocking(net::TaskCallback work, net::TaskCallback done)
{
    if (!blocking_)
        blocking_ = std::make_unique<BlockingPool>(loop(), [this] { land(true); });
    std::unique_ptr<BlockingPool::Op> op;
    if (spareOps_.empty()) {
        op = std::make_unique<BlockingPool::Op>();
    } else {
        op = std::move(spareOps_.back());
        spareOps_.pop_back();
    }
    op->work = std::move(work);
    op->done = std::move(done);
    op->asyncContext = ctx_.asyncContext();
    op->next = nullptr;
    blocking_->run(op.release());
    ref();
}

void Runtime::land(bool posted)
{
    BlockingPool::Op* next = blocking_->finished(posted);
    while (next) {
        std::unique_ptr<BlockingPool::Op> op(next);
        next = op->next;
        unref();
        if (exiting_)
            continue;
        try {
            if (op->asyncContext.isUndefined()) {
                op->done();
            } else {
                const InContext in(ctx_, op->asyncContext);
                op->done();
            }
            afterCallback();
        } catch (...) {
            // (As the loop does with what a task throws.)
        }
        op->work = nullptr;
        op->done = nullptr;
        op->asyncContext = script::Value();
        if (spareOps_.size() < kSpareOps)
            spareOps_.push_back(std::move(op));
    }
}

bool Runtime::turns()
{
    // What the pool finishes next lands here, with no turn of the loop, for as long as nothing else waits for one.
    if (blocking_) {
        const auto until = std::chrono::steady_clock::now() + std::chrono::microseconds(50);
        while (held() && !exiting_ && !loop_->pendingTasks() && blocking_->soon()) {
            land(false);
            if (std::chrono::steady_clock::now() >= until)
                break;
        }
        blocking_->help();
    }
    return held() && !exiting_;
}

sched::ThreadPool& Runtime::pool(std::size_t threads)
{
    // It starts with the first work for it: most programs never ask, and four threads take a fifth of a start.
    if (!pool_) {
        sched::ThreadPoolOptions po;
        po.threads = threads;
        po.namePrefix = "pechka";
        pool_ = std::make_unique<sched::ThreadPool>(po);
    }
    return *pool_;
}

double Runtime::nowMs() const noexcept { return double(monotonicNs() - startNs_) / 1e6; }

void Runtime::armTimer(double deadlineMs)
{
    if (timerId_)
        loop_->cancelTimer(timerId_);
    double delay = deadlineMs - nowMs();
    if (delay < 0)
        delay = 0;
    // The loop's timers have whole milliseconds: round up, so a timer never fires before its time.
    timerId_ = loop().addTimer(std::chrono::milliseconds(std::int64_t(delay) + (delay > std::int64_t(delay) ? 1 : 0)), [this] {
        timerId_ = 0;
        callback(hooks.get("onTimer"));
    });
}

void Runtime::scheduleImmediate()
{
    if (immediatePosted_)
        return;
    immediatePosted_ = true;
    loop().post([this] { runImmediates(); });
}

void Runtime::runImmediates()
{
    immediatePosted_ = false;
    callback(hooks.get("onImmediate"));
}

bool Runtime::stoppedByInterrupt() noexcept
{
    // `terminate` from the parent stops the program by the engine's interrupt: the worker ends with code 1.
    if (!exiting_ && interrupted_.load()) {
        exiting_ = true;
        exitCode_ = 1;
    }
    return exiting_;
}

void Runtime::exit(int code)
{
    if (isWorker()) {
        exiting_ = true;
        exitCode_ = code;
        interrupted_.store(true);
        return;  // the loop ends after this round: runWhile asks `exiting_`
    }
    std::fflush(stdout);
    std::fflush(stderr);
    os::quickExit(code);
}

void wellFormUtf8InPlace(char* data, std::size_t size) noexcept
{
    for (char *p = data, *end = data + size; (p = static_cast<char*>(std::memchr(p, 0xED, std::size_t(end - p))));) {
        if (end - p >= 3 && static_cast<unsigned char>(p[1]) >= 0xA0) {
            p[0] = char(0xEF);
            p[1] = char(0xBF);
            p[2] = char(0xBD);
            p += 3;
        } else {
            ++p;
        }
    }
}

std::string wellFormedUtf8(const script::Value& text)
{
    // Written straight from the string's cells (a rope a piece at a time; Latin-1 text not widened to UTF-16 first, which
    // would keep twice its length beside it), into a buffer of the exact size.
    if (const std::size_t length = text.stringLength()) {
        char room[4096];
        if (length * 3 <= sizeof room) {
            const std::size_t size = std::size_t(text.putUtf8(room) - room);
            if (size != length)
                wellFormUtf8InPlace(room, size);
            return std::string(room, size);
        }
        std::string out(length, '\0');  // ASCII, most likely: checked as it is copied
        if (text.putAscii(out.data()))
            return out;
    }
    if (const std::string_view bytes = text.latin1(); bytes.data()) {
        std::string out;
        out.resize(latin1Utf8Size(bytes));
        text.putUtf8(out.data());
        return out;  // (no surrogate in it)
    }
    const std::size_t size = text.utf8Length();
    if (size == ~std::size_t(0))
        return text.toString();
    std::string out;
    out.resize(size);
    text.putUtf8(out.data());
    if (size != text.stringLength())  // (all ASCII otherwise: no surrogate to look for)
        wellFormUtf8InPlace(out.data(), out.size());
    return out;
}

}  // namespace pechka
