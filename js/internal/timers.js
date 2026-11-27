// Timers: a binary heap in JavaScript, and one native timer armed for the earliest deadline (no native timer for each).
// Node's order: timers due at the same time run in the order they were made; microtasks run after each callback.
'use strict';

const asyncContext = require('internal/async_context');

const kMaxDelay = 2 ** 31 - 1;
let nextId = 1;
let seq = 0;
const heap = [];
let refCount = 0;  // active timers that keep the loop alive
let armedFor = -1;
let armedRef = false;

class Timeout {
    constructor(callback, delay, args, repeat) {
        delay = Number(delay);
        if (!(delay >= 1 && delay <= kMaxDelay)) delay = 1;
        this._idleTimeout = delay;
        this._onTimeout = callback;
        this._timerArgs = args;
        this._repeat = repeat ? delay : null;
        this._destroyed = false;
        this._ref = true;
        this._id = nextId++;
        this._when = 0;
        this._seq = 0;
        this._index = -1;
        this._context = asyncContext.used ? native.getAsyncContext() : undefined;
        refCount++;
        schedule(this, native.now() + delay);
    }
    ref() {
        if (!this._ref) {
            this._ref = true;
            if (!this._destroyed) { refCount++; rearm(); }
        }
        return this;
    }
    unref() {
        if (this._ref) {
            this._ref = false;
            if (!this._destroyed) { refCount--; rearm(); }
        }
        return this;
    }
    hasRef() { return this._ref; }
    refresh() {
        if (!this._destroyed) {
            remove(this);
            schedule(this, native.now() + this._idleTimeout);
        }
        return this;
    }
    close() { clear(this); return this; }
    [Symbol.toPrimitive]() { return this._id; }
    [Symbol.dispose]() { clear(this); }
}

// ---- the heap, by (when, seq) ----
function less(a, b) { return a._when < b._when || (a._when === b._when && a._seq < b._seq); }
function up(i) {
    const t = heap[i];
    while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(t, heap[p])) break;
        heap[i] = heap[p]; heap[i]._index = i; i = p;
    }
    heap[i] = t; t._index = i;
}
function down(i) {
    const t = heap[i], n = heap.length;
    for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && less(heap[c + 1], heap[c])) c++;
        if (!less(heap[c], t)) break;
        heap[i] = heap[c]; heap[i]._index = i; i = c;
    }
    heap[i] = t; t._index = i;
}
function schedule(t, when) {
    t._when = when;
    t._seq = seq++;
    heap.push(t);
    up(heap.length - 1);
    rearm();
}
function remove(t) {
    const i = t._index;
    if (i < 0) return;
    const last = heap.pop();
    if (i < heap.length) {
        heap[i] = last; last._index = i;
        up(i); down(last._index);
    }
    t._index = -1;
}

function rearm() {
    const when = heap.length ? heap[0]._when : -1;
    const keep = refCount > 0;
    if (when === armedFor && keep === armedRef) return;
    armedFor = when;
    armedRef = keep;
    native.armTimer(when, keep && when >= 0);
}

function clear(t) {
    if (!(t instanceof Timeout) || t._destroyed) {
        if (typeof t === 'number' || typeof t === 'string') {
            const id = Number(t);
            for (const x of heap) if (x._id === id) return clear(x);
        }
        return;
    }
    t._destroyed = true;
    if (t._ref) refCount--;
    remove(t);
    rearm();
}

let runMicrotasks = null;  // set by process: runs nextTicks and promise jobs

function onTimer() {
    armedFor = -1;
    const now = native.now();
    while (heap.length && heap[0]._when <= now + 0.5) {
        const t = heap[0];
        remove(t);
        if (t._repeat !== null) {
            schedule(t, Math.max(now, t._when) + t._repeat);
        } else {
            t._destroyed = true;
            if (t._ref) refCount--;
        }
        const around = asyncContext.used ? asyncContext.enter(t._context) : undefined;
        try {
            const args = t._timerArgs;
            if (args === undefined) t._onTimeout();
            else t._onTimeout(...args);
        } catch (e) {
            internal.onUncaught(e);
        }
        if (asyncContext.used) native.setAsyncContext(around);
        if (runMicrotasks) runMicrotasks();
    }
    rearm();
}

function setTimeout(callback, delay, ...args) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    return new Timeout(callback, delay, args.length ? args : undefined, false);
}
function setInterval(callback, delay, ...args) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    return new Timeout(callback, delay, args.length ? args : undefined, true);
}
function clearTimeout(t) { if (t != null) clear(t); }

// ---- setImmediate ----
class Immediate {
    constructor(callback, args) {
        this._onImmediate = callback;
        this._argv = args;
        this._context = asyncContext.used ? native.getAsyncContext() : undefined;
        this._destroyed = false;
        this._ref = true;
    }
    ref() { if (!this._ref) { this._ref = true; immediateRefs++; native.scheduleImmediate(true); } return this; }
    unref() { if (this._ref) { this._ref = false; immediateRefs--; } return this; }
    hasRef() { return this._ref; }
    [Symbol.dispose]() { clearImmediate(this); }
}
let immediates = [];
let immediateRefs = 0;
function setImmediate(callback, ...args) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    const im = new Immediate(callback, args.length ? args : undefined);
    immediates.push(im);
    immediateRefs++;
    native.scheduleImmediate(true);
    return im;
}
function clearImmediate(im) {
    if (!(im instanceof Immediate) || im._destroyed) return;
    im._destroyed = true;
    if (im._ref) immediateRefs--;
}
function onImmediate() {
    const queue = immediates;
    immediates = [];
    for (const im of queue) {
        if (im._destroyed) continue;
        im._destroyed = true;
        if (im._ref) immediateRefs--;
        const around = asyncContext.used ? asyncContext.enter(im._context) : undefined;
        try {
            if (im._argv === undefined) im._onImmediate();
            else im._onImmediate(...im._argv);
        } catch (e) {
            internal.onUncaught(e);
        }
        if (asyncContext.used) native.setAsyncContext(around);
        if (runMicrotasks) runMicrotasks();
    }
    if (immediates.length) native.scheduleImmediate(immediateRefs > 0);
}

function invalidCallback(callback) {
    const e = new TypeError(`The "callback" argument must be of type function. Received ${callback === null ? 'null' : typeof callback}`);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}

module.exports = {
    Timeout, Immediate,
    setTimeout, clearTimeout, setInterval, clearInterval: clearTimeout, setImmediate, clearImmediate,
    onTimer, onImmediate,
    setMicrotaskRunner(fn) { runMicrotasks = fn; },
};
