// The fake clock of bun:test and vitest: timers that run when a test moves the clock, and the Date, performance.now() and
// process.hrtime() that read it. setSystemTime() alone fakes only the date.
'use strict';

const state = require('internal/test_state');
const asyncContext = require('internal/async_context');
const { Timeout } = require('internal/timers');

const kMaxDelay = 2 ** 31 - 1, kFrame = 16;
const kDefault = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date', 'performance', 'hrtime'];
const realImmediate = setImmediate, realInterval = setInterval, realClearInterval = clearInterval;
const turn = () => new Promise((resolve) => realImmediate(resolve));

// ---- the date ----
const RealDate = Date;
let frozen = null;  // the time that setSystemTime() set without fake timers
let clock = null;   // the fake clock when fake timers are on

const dateNow = () => (clock !== null && clock.fakes.has('Date') ? Math.floor(clock.start + clock.now) : frozen !== null ? frozen : RealDate.now());
const isMocked = () => frozen !== null || (clock !== null && clock.fakes.has('Date'));
const now = () => dateNow();
/// One Date for the whole run: a program that keeps it, or compares it, never sees another.
function installDate() {
    const TestDate = function Date(...args) {
        if (new.target === undefined) return new RealDate(dateNow()).toString();
        return Reflect.construct(RealDate, args.length === 0 ? [dateNow()] : args, new.target);
    };
    for (const k of Reflect.ownKeys(RealDate)) Object.defineProperty(TestDate, k, Object.getOwnPropertyDescriptor(RealDate, k));
    TestDate.now = Object.defineProperty(now, 'name', { value: 'now' });
    Object.defineProperty(TestDate, 'now', { enumerable: false });
    Object.defineProperty(RealDate.prototype, 'constructor', { value: TestDate });
    Object.defineProperty(globalThis, 'Date', { value: TestDate, writable: true, configurable: true });
}
/// Intl.DateTimeFormat without an argument reads the date itself.
let intlDone = false;
function patchIntl() {
    if (intlDone || typeof Intl === 'undefined') return;
    intlDone = true;
    const proto = Intl.DateTimeFormat.prototype;
    const { get } = Object.getOwnPropertyDescriptor(proto, 'format'), { formatToParts } = proto;
    const made = new WeakMap();
    Object.defineProperty(proto, 'format', { configurable: true, get() {
        const real = get.call(this);
        if (!made.has(this)) made.set(this, (date) => real(date === undefined ? dateNow() : date));
        return made.get(this);
    } });
    Object.defineProperty(proto, 'formatToParts', { value(date) { return formatToParts.call(this, date === undefined ? dateNow() : date); }, writable: true, configurable: true });
}
const timeOf = (t) => (typeof t === 'number' ? t : new RealDate(t).getTime());

function setSystemTime(time) {
    patchIntl();
    byPreload = state.preloading;
    if (clock !== null) {
        clock.start = (time === undefined || time === null ? RealDate.now() : timeOf(time)) - clock.now;
        return;
    }
    frozen = time === undefined || time === null ? null : timeOf(time);
}

// ---- the timers ----
let nextId = 1, order = 0;
/// A timer of the fake clock. (For the real functions it is one that has ended.)
class FakeTimeout {
    // (Its own ones: Timeout.prototype, which it gets below, has accessors of these names.)
    _onTimeout; _idleTimeout; _repeat; _destroyed;
    constructor(callback, delay, args, repeat, immediate = false) {
        this._id = nextId++;
        this._onTimeout = callback;
        this._timerArgs = args;
        this._destroyed = true;
        this._ref = true;
        this._idleTimeout = delay;
        this._repeat = repeat ? delay : null;
        this._context = asyncContext.used ? native.asyncContext() : undefined;
        this._clock = clock;
        this._immediate = immediate;
        this._when = 0;
        this._seq = 0;
    }
    ref() { this._ref = true; return this; }
    unref() { this._ref = false; return this; }
    hasRef() { return this._ref; }
    refresh() { if (this._clock.remove(this)) this._clock.add(this, this._idleTimeout); return this; }
    close() { this._clock.remove(this); return this; }
    [Symbol.toPrimitive]() { return this._id; }
    [Symbol.dispose]() { this._clock.remove(this); }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `Timeout (#${this._id})`; }
}
Object.setPrototypeOf(FakeTimeout.prototype, Timeout.prototype);
Object.defineProperty(FakeTimeout.prototype, 'constructor', { value: Timeout });

class Clock {
    constructor(start, limit) {
        this.start = start;  // the date at 0
        this.now = 0;
        this.limit = limit;
        this.timers = [];    // by the time they are due
        this.ticks = [];     // of the faked nextTick and queueMicrotask
        this.running = 0;
        this.fakes = new Set();
        this.saved = [];
        this.mode = 'manual';
        this.pacer = null;
    }
    add(t, delay) {
        t._when = this.now + (delay || (this.running !== 0 && !t._immediate ? 1 : 0));
        t._seq = ++order;
        let i = this.timers.length;
        const before = (a, b) => a._when < b._when || (a._when === b._when && (a._immediate !== b._immediate ? a._immediate : a._seq < b._seq));
        while (i > 0 && before(t, this.timers[i - 1])) i--;
        this.timers.splice(i, 0, t);
        return t;
    }
    remove(t) {
        const i = t !== null && typeof t === 'object' ? this.timers.indexOf(t) : this.timers.findIndex((x) => x._id === Number(t));
        if (i >= 0) this.timers.splice(i, 1);
        return i >= 0;
    }
    call(fn, self, args, context) {
        const around = asyncContext.used ? asyncContext.enter(context) : undefined;
        this.running++;
        try { fn.apply(self, args); } finally {
            this.running--;
            if (asyncContext.used) native.asyncContext(around);
        }
    }
    runTicks() {
        for (let n = 0; this.ticks.length !== 0; n++) {
            if (n >= this.limit) throw this.endless();
            const { callback, args, context } = this.ticks.shift();
            try { this.call(callback, undefined, args, context); } catch (e) { this.tickError = e; throw e; }
        }
    }
    endless() { return new Error(`Aborting after running ${this.limit} timers, assuming an infinite loop!`); }
    /// Runs the first timer; gives what it threw as { error }.
    runFirst() {
        const t = this.timers.shift();
        this.now = Math.max(this.now, t._when);
        if (t._repeat !== null) this.add(t, Math.max(t._repeat, 1));
        let thrown;
        try { this.call(t._onTimeout, t, t._timerArgs, t._context); } catch (e) { thrown = { error: e }; }
        this.runTicks();
        return thrown;
    }
    /// Moves the clock to `target`. The first error of a timer is thrown at the end.
    advanceTo(target) {
        let first;
        this.runTicks();
        while (this.timers.length !== 0 && this.timers[0]._when <= target) first = this.runFirst() || first;
        this.now = Math.max(this.now, target);
        if (first !== undefined) throw first.error;
    }
    async advanceToAsync(target) {
        let first;
        await turn();
        this.runTicks();
        while (this === clock && this.timers.length !== 0 && this.timers[0]._when <= target) {
            first = this.runFirst() || first;
            await turn();
            this.runTicks();
        }
        this.now = Math.max(this.now, target);
        if (first !== undefined) throw first.error;
    }
    last() { return this.timers.length === 0 ? this.now : this.timers[this.timers.length - 1]._when; }

    // How the clock moves on its own.
    pace(mode, delta = 20) {
        if (this.pacer !== null) { realClearInterval(this.pacer); this.pacer = null; }
        this.mode = mode;
        const guarded = (fn) => {
            this.tickError = undefined;
            try { fn(); } catch (e) {
                if (this.tickError === e) this.pace('manual');
                throw e;
            }
        };
        if (mode === 'interval') this.pacer = realInterval(() => guarded(() => this.advanceTo(this.now + delta)), delta).unref();
        if (mode === 'nextTimerAsync') {
            const next = () => realImmediate(() => {
                if (clock !== this || this.mode !== mode) return;
                next();
                guarded(() => { if (this.timers.length !== 0) this.advanceTo(this.timers[0]._when); else this.runTicks(); });
            });
            next();
        }
    }
}

function checked(callback) {
    if (typeof callback === 'function') return callback;
    throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
}
const delayOf = (ms) => { ms = Math.trunc(Number(ms)); return ms > 0 && ms <= kMaxDelay ? ms : ms > kMaxDelay ? 1 : 0; };
const clear = (t) => { if (t !== undefined && t !== null && clock !== null) clock.remove(t); };
/// The fake functions of globalThis, by name.
const kFakes = {
    setTimeout(callback, delay, ...args) { const ms = delayOf(delay); return clock.add(new FakeTimeout(checked(callback), ms, args, false), ms); },
    setInterval(callback, delay, ...args) { const ms = Math.max(delayOf(delay), 1); return clock.add(new FakeTimeout(checked(callback), ms, args, true), ms); },
    setImmediate(callback, ...args) { return clock.add(new FakeTimeout(checked(callback), 0, args, false, true), 0); },
    requestAnimationFrame(callback) {
        const ms = kFrame - (clock.now % kFrame);
        return clock.add(new FakeTimeout(function () { callback(clock.now); }, ms, undefined, false), ms)._id;
    },
    requestIdleCallback(callback, { timeout = 50 } = {}) {
        return clock.add(new FakeTimeout(function () { callback({ didTimeout: false, timeRemaining: () => 0 }); }, 0, undefined, false), Math.min(delayOf(timeout), 50))._id;
    },
    clearTimeout(t) { clear(t); }, clearInterval(t) { clear(t); }, clearImmediate(t) { clear(t); }, cancelAnimationFrame(t) { clear(t); }, cancelIdleCallback(t) { clear(t); },
    queueMicrotask(callback) { tick(checked(callback), []); },
};
function tick(callback, args) { clock.ticks.push({ callback, args, context: asyncContext.used ? native.asyncContext() : undefined }); }
// (Testing libraries look for this name.)
Object.defineProperty(kFakes.setTimeout, 'clock', { value: true });
const kOnlyWithDom = new Set(['requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback']);

function replace(object, key, value) {
    const own = Object.getOwnPropertyDescriptor(object, key);
    clock.saved.push(() => { if (own === undefined) delete object[key]; else Object.defineProperty(object, key, own); });
    Object.defineProperty(object, key, { value, writable: true, configurable: true, enumerable: own === undefined || own.enumerable });
}
function nowFrom(options, vi) {
    if (options.now !== undefined && options.now !== null) return timeOf(options.now);
    if (!vi) return RealDate.now();
    return frozen !== null ? frozen : globalThis.Date.now();
}

let byPreload = false;
/// `flavor`: { vi, vitest }.
function useFakeTimers(options, flavor) {
    if (options === null || typeof options !== 'object') options = {};
    const start = nowFrom(options, flavor.vi);
    useRealTimers();
    patchIntl();
    byPreload = state.preloading;
    const names = options.toFake || (flavor.vitest ? kDefault.concat('setImmediate', 'clearImmediate') : kDefault);
    const not = new Set(options.doNotFake || options.toNotFake || []);
    clock = new Clock(start, options.loopLimit || options.timerLimit || (flavor.vi ? 10_000 : 100_000));
    for (const name of names) {
        if (not.has(name) || clock.fakes.has(name) || (kOnlyWithDom.has(name) && typeof globalThis[name] !== 'function')) continue;
        clock.fakes.add(name);
        if (Object.hasOwn(kFakes, name)) replace(globalThis, name, kFakes[name]);
        else if (name === 'performance') replace(performance, 'now', function now() { return clock.now; });
        else if (name === 'nextTick') replace(process, 'nextTick', function nextTick(callback, ...args) { tick(checked(callback), args); });
        else if (name === 'hrtime') {
            const hrtime = function hrtime(prev) {
                let s = Math.floor(clock.now / 1000), n = Math.round((clock.now % 1000) * 1e6);
                if (prev !== undefined) { s -= prev[0]; n -= prev[1]; if (n < 0) { s--; n += 1e9; } }
                return [s, n];
            };
            hrtime.bigint = function bigint() { return BigInt(Math.round(clock.now * 1e6)); };
            replace(process, 'hrtime', hrtime);
        } else if (name === 'Date' && globalThis.Date.now !== now) replace(globalThis.Date, 'now', now);  // a spy, until the real timers are back
    }
    // (Bun.sleep, Bun.cron and AbortSignal.timeout.)
    if (clock.fakes.has('setTimeout')) internal.fakeTimers = { setTimeout: kFakes.setTimeout, clearTimeout: kFakes.clearTimeout, abort: !flavor.vitest };
    const pace = options.shouldAdvanceTime || options.advanceTimers;
    if (pace) clock.pace('interval', typeof options.advanceTimers === 'number' ? options.advanceTimers : options.advanceTimeDelta);
}
function useRealTimers() {
    frozen = null;
    if (clock === null) return;
    clock.pace('manual');
    for (const back of clock.saved.reverse()) back();
    clock = null;
    internal.fakeTimers = undefined;
}

function active() {
    if (clock === null) throw new Error('Fake timers are not active. Call useFakeTimers() first.');
    return clock;
}
/// The functions of jest and vi that move the clock; `Async` ones give a promise.
const moves = {
    advanceTimersByTime(ms = 0) {
        ms = Number(ms);
        if (!(ms >= 0)) throw new TypeError('advanceTimersByTime() expects a number of milliseconds that is not negative');
        active().advanceTo(clock.now + ms);
    },
    async advanceTimersByTimeAsync(ms = 0) { await active().advanceToAsync(clock.now + Number(ms)); },
    advanceTimersToNextTimer(steps = 1) {
        active();
        clock.runTicks();
        for (let i = 0; i < steps && clock.timers.length !== 0; i++) clock.advanceTo(clock.timers[0]._when);
    },
    async advanceTimersToNextTimerAsync(steps = 1) {
        const c = active();
        for (let i = 0; i < steps; i++) {
            await turn();
            if (c.timers.length === 0) break;
            await c.advanceToAsync(c.timers[0]._when);
        }
    },
    advanceTimersToNextFrame() { active().advanceTo(clock.now + kFrame - (clock.now % kFrame)); },
    runAllTimers() {
        const c = active();
        let first;
        c.runTicks();
        for (let n = 0; c.timers.length !== 0; n++) {
            if (n >= c.limit) throw c.endless();
            first = c.runFirst() || first;
        }
        if (first !== undefined) throw first.error;
    },
    async runAllTimersAsync() {
        const c = active();
        let first;
        await turn();
        c.runTicks();
        for (let n = 0; c.timers.length !== 0; n++) {
            if (n >= c.limit) throw c.endless();
            first = c.runFirst() || first;
            await turn();
            c.runTicks();
        }
        if (first !== undefined) throw first.error;
    },
    runOnlyPendingTimers() { active().advanceTo(clock.last()); },
    async runOnlyPendingTimersAsync() { await active().advanceToAsync(clock.last()); },
    runAllTicks() { active().runTicks(); },
    runAllImmediates() {
        const c = active();
        for (const t of c.timers.filter((x) => x._immediate)) if (c.remove(t)) c.call(t._onTimeout, t, t._timerArgs, t._context);
    },
    clearAllTimers() { if (clock !== null) { clock.timers = []; clock.ticks = []; } },
};

state.atFileEnd(() => { if (!byPreload) useRealTimers(); });

module.exports = {
    installDate, setSystemTime, useFakeTimers, useRealTimers, moves, dateNow,
    getTimerCount: () => active().timers.length + clock.ticks.length,
    isFakeTimers: () => clock !== null,
    mockedTime: () => (isMocked() ? new RealDate(dateNow()) : null),
    realTime: () => RealDate.now(),
    setTickMode: (mode, delta) => active().pace(mode, delta),
    /// poll(), waitFor() and waitUntil() move a fake clock on that nobody else moves.
    advanceIfFake(ms) { if (clock !== null && clock.fakes.has('setTimeout')) clock.advanceTo(clock.now + ms); },
};
