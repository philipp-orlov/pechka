// Timers: a binary heap in JavaScript, and one native timer armed for the earliest deadline (no native timer for each).
// Node's order: timers due at the same time run in the order they were made; microtasks run after each callback.
'use strict';

const asyncContext = require('internal/async_context');

const kMaxDelay = 2 ** 31 - 1;
const flags = new Int32Array(native.flags.buffer);  // [1]: the timers and immediates that hold the loop (read by C++)
let nextId = 1;
let seq = 0;
const lists = new Map();  // delay -> its TimerList
const heap = [];          // the lists by the first timer of each; one that ran empty stays until its time comes
let empty = 0;            // how many of the heap have no timer
let armedFor = -1;        // when the native timer fires: at the first deadline or before it

/// The timers of one delay, first to last due: a program's timers have few delays, and a timer made later is due later.
class TimerList {
    constructor(delay) {
        this.delay = delay;
        this.head = null;
        this.tail = null;
        this.when = 0;  // of `head`
        this.seq = 0;
        this.index = -1;  // in the heap
    }
}
let add, remove, isTimer, closeById, running;

class Timeout {
    #delay; #callback; #args; #repeat; #id; #context;
    #ref = true;
    #destroyed = false;  // it has run, or was cleared
    #cleared = false;
    #when = 0;
    #seq = 0;
    #list = null;
    #prev = null;
    #next = null;
    constructor(callback, delay, args, repeat) {
        delay = Number(delay);
        if (!(delay >= 1 && delay <= kMaxDelay)) delay = 1;
        this.#delay = delay;
        this.#callback = callback;
        this.#args = args;
        this.#repeat = repeat ? delay : null;
        this.#id = nextId++;
        this.#context = asyncContext.used ? native.asyncContext() : undefined;
        flags[1]++;
        add(this, native.now() + delay);
    }
    ref() {
        if (!this.#ref) {
            this.#ref = true;
            if (!this.#destroyed) flags[1]++;
        }
        return this;
    }
    unref() {
        if (this.#ref) {
            this.#ref = false;
            if (!this.#destroyed) flags[1]--;
        }
        return this;
    }
    hasRef() { return this.#ref && !this.#destroyed; }
    /// (One that has run runs again.)
    refresh() {
        if (!this.#cleared) {
            if (this.#destroyed) {
                this.#destroyed = false;
                if (this.#ref) flags[1]++;
            }
            remove(this);
            add(this, native.now() + this.#delay);
        }
        return this;
    }
    close() {
        this.#cleared = true;
        this.#args = this.#context = undefined;  // (it never runs again; `_onTimeout` stays to be read, as in Bun)
        if (!this.#destroyed) {
            this.#destroyed = true;
            if (this.#ref) flags[1]--;
            remove(this);
        }
        return this;
    }
    get _idleTimeout() { return this.#delay; }
    set _idleTimeout(delay) { this.#delay = delay; }
    get _onTimeout() { return this.#callback; }
    set _onTimeout(callback) { this.#callback = callback; }
    get _repeat() { return this.#repeat; }
    set _repeat(delay) { this.#repeat = delay; }
    get _destroyed() { return this.#destroyed; }
    [Symbol.toPrimitive]() { return this.#id; }
    [Symbol.dispose]() { this.close(); }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `Timeout (#${this.#id}${this.#repeat === null ? '' : ', repeats'})`; }

    static {
        add = (t, when) => {
            let list = lists.get(t.#delay);
            if (list === undefined) lists.set(t.#delay, list = new TimerList(t.#delay));
            t.#when = when;
            t.#seq = seq++;
            t.#list = list;
            let prev = list.tail;
            while (prev !== null && prev.#when > when) prev = prev.#prev;  // (an interval may run a little early)
            const next = prev === null ? list.head : prev.#next;
            t.#prev = prev;
            t.#next = next;
            if (next === null) list.tail = t;
            else next.#prev = t;
            if (prev !== null) { prev.#next = t; return; }
            list.head = t;
            list.when = when;
            list.seq = t.#seq;
            if (list.index < 0) {
                list.index = heap.length;
                heap.push(list);
            } else if (next === null) {
                empty--;
                down(list.index);
            }
            up(list.index);
            arm();
        };
        remove = (t) => {
            const list = t.#list, prev = t.#prev, next = t.#next;
            if (list === null) return;
            t.#list = t.#prev = t.#next = null;
            if (next === null) list.tail = prev;
            else next.#prev = prev;
            if (prev !== null) { prev.#next = next; return; }
            list.head = next;
            if (next !== null) {
                list.when = next.#when;
                list.seq = next.#seq;
                down(list.index);
                return;
            }
            if (++empty > 64 && empty * 2 > heap.length) dropEmpty();
        };
        isTimer = (t) => typeof t === 'object' && #id in t;
        closeById = (id) => {
            for (const list of heap) for (let t = list.head; t !== null; t = t.#next) if (t.#id === id) return void t.close();
        };
        /// The first timer, which is due, is taken out (or goes back for its next time) and runs.
        running = (now) => {
            const t = heap[0].head, when = t.#when;
            remove(t);
            if (t.#repeat !== null) add(t, Math.max(now, when) + t.#repeat);
            const around = asyncContext.used ? asyncContext.enter(t.#context) : undefined;
            try {
                const args = t.#args;
                if (args === undefined) t._onTimeout();
                else t._onTimeout(...args);
            } catch (e) {
                internal.onUncaught(e);
            }
            if (asyncContext.used) native.asyncContext(around);
            if (t.#list === null && !t.#destroyed) {
                t.#destroyed = true;
                if (t.#ref) flags[1]--;
            }
        };
    }
}
Object.defineProperty(Timeout.prototype, Symbol.toStringTag, { value: 'Timeout', configurable: true });

// ---- the heap, by (when, seq) ----
function less(a, b) { return a.when < b.when || (a.when === b.when && a.seq < b.seq); }
function up(i) {
    const t = heap[i];
    while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(t, heap[p])) break;
        heap[i] = heap[p]; heap[i].index = i; i = p;
    }
    heap[i] = t; t.index = i;
}
function down(i) {
    const t = heap[i], n = heap.length;
    for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && less(heap[c + 1], heap[c])) c++;
        if (!less(heap[c], t)) break;
        heap[i] = heap[c]; heap[i].index = i; i = c;
    }
    heap[i] = t; t.index = i;
}
/// The first list, which has no timer, goes out of the heap. (Lists of many delays are not kept.)
function dropFirst() {
    const list = heap[0], last = heap.pop();
    list.index = -1;
    empty--;
    if (last !== list) {
        heap[0] = last;
        down(0);
    }
    if (lists.size > 64) lists.delete(list.delay);
}
/// All that have no timer go out of it.
function dropEmpty() {
    let n = 0;
    for (const list of heap) {
        if (list.head === null) { list.index = -1; lists.delete(list.delay); } else { heap[n] = list; list.index = n++; }
    }
    heap.length = n;
    empty = 0;
    for (let i = n >> 1; i-- > 0;) down(i);
}

/// The native timer fires at the first deadline, or before it when that timer was cleared: `onTimer` then arms it again.
function arm() {
    if (heap.length === 0) return;
    const when = heap[0].when;
    if (armedFor >= 0 && armedFor <= when) return;
    armedFor = when;
    native.armTimer(when);
}

function clear(t) {
    if (isTimer(t)) t.close();
    else if (typeof t === 'number' || typeof t === 'string') closeById(Number(t));
}

let runMicrotasks = null;  // set by process: runs nextTicks and promise jobs

function onTimer() {
    armedFor = -1;
    const now = native.now();
    while (heap.length !== 0 && heap[0].when <= now + 0.5) {
        if (heap[0].head === null) { dropFirst(); continue; }
        running(now);
        if (runMicrotasks) runMicrotasks();
    }
    arm();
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
// Those that wait, first to last, and those of the turn that runs now: one that is cleared leaves its list at once.
let runImmediates, closeImmediate;
let firstImmediate = null, lastImmediate = null, immediateNow = null;
class Immediate {
    #callback; #args; #context;
    #id = nextId++;
    #destroyed = false;
    #ref = true;
    #prev = lastImmediate;
    #next = null;
    constructor(callback, args) {
        this.#callback = callback;
        this.#args = args;
        this.#context = asyncContext.used ? native.asyncContext() : undefined;
        flags[1]++;
        if (lastImmediate !== null) lastImmediate.#next = this;
        else {
            firstImmediate = this;
            native.scheduleImmediate();
        }
        lastImmediate = this;
    }
    ref() {
        if (!this.#ref) {
            this.#ref = true;
            if (!this.#destroyed) flags[1]++;
        }
        return this;
    }
    unref() {
        if (this.#ref) {
            this.#ref = false;
            if (!this.#destroyed) flags[1]--;
        }
        return this;
    }
    hasRef() { return this.#ref && !this.#destroyed; }
    get _destroyed() { return this.#destroyed; }
    [Symbol.dispose]() { closeImmediate(this); }
    [Symbol.for('nodejs.util.inspect.custom')]() { return `Immediate (#${this.#id})`; }
    static {
        closeImmediate = (im) => {
            if (typeof im !== 'object' || im === null || !(#ref in im) || im.#destroyed) return;
            im.#destroyed = true;
            if (im.#ref) flags[1]--;
            const prev = im.#prev, next = im.#next;
            if (prev !== null) prev.#next = next;
            else if (immediateNow === im) immediateNow = next;
            else firstImmediate = next;
            if (next !== null) next.#prev = prev;
            else if (lastImmediate === im) lastImmediate = prev;
            im.#callback = im.#args = im.#context = undefined;
            im.#prev = im.#next = null;
        };
        const run = (im) => {
            const callback = im.#callback, args = im.#args, context = im.#context;
            closeImmediate(im);
            const around = asyncContext.used ? asyncContext.enter(context) : undefined;
            try {
                if (args === undefined) callback.call(im);
                else callback.call(im, ...args);
            } catch (e) {
                internal.onUncaught(e);
            }
            if (asyncContext.used) native.asyncContext(around);
        };
        /// (One made meanwhile waits for the next turn.)
        runImmediates = () => {
            immediateNow = firstImmediate;
            firstImmediate = lastImmediate = null;
            while (immediateNow !== null) {
                run(immediateNow);
                if (runMicrotasks) runMicrotasks();
            }
        };
    }
}
Object.defineProperty(Immediate.prototype, Symbol.toStringTag, { value: 'Immediate', configurable: true });
function setImmediate(callback, ...args) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    return new Immediate(callback, args.length ? args : undefined);
}
function clearImmediate(im) { closeImmediate(im); }
function invalidCallback(callback) {
    const e = new TypeError(`The "callback" argument must be of type function. Received ${callback === null ? 'null' : typeof callback}`);
    e.code = 'ERR_INVALID_ARG_TYPE';
    return e;
}

module.exports = {
    Timeout, Immediate,
    setTimeout, clearTimeout, setInterval, clearInterval: clearTimeout, setImmediate, clearImmediate,
    onTimer, onImmediate: runImmediates,
    setMicrotaskRunner(fn) { runMicrotasks = fn; },
};
