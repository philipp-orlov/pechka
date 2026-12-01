// performance, structuredClone, reportError and navigator.
'use strict';

const timeOrigin = Date.now() - native.now();

class PerformanceEntry {
    constructor(name, entryType, startTime, duration, detail) {
        this.name = name;
        this.entryType = entryType;
        this.startTime = startTime;
        this.duration = duration;
        if (detail !== undefined) this.detail = detail;
    }
    toJSON() { return { name: this.name, entryType: this.entryType, startTime: this.startTime, duration: this.duration }; }
}
const entries = [];
const performance = {
    now: () => native.now(),
    get timeOrigin() { return timeOrigin; },
    mark(name, options = {}) {
        const e = new PerformanceEntry(String(name), 'mark', options.startTime !== undefined ? options.startTime : native.now(), 0, options.detail);
        entries.push(e);
        return e;
    },
    measure(name, start, end) {
        const find = (m) => {
            if (m === undefined) return undefined;
            if (typeof m === 'number') return m;
            for (let i = entries.length - 1; i >= 0; i--) if (entries[i].name === m && entries[i].entryType === 'mark') return entries[i].startTime;
            throw new SyntaxError(`The "${m}" performance mark has not been set`);
        };
        let s, e;
        if (start !== null && typeof start === 'object') {
            s = find(start.start) || 0;
            e = start.end !== undefined ? find(start.end) : start.duration !== undefined ? s + start.duration : native.now();
        } else {
            s = find(start) || 0;
            e = end !== undefined ? find(end) : native.now();
        }
        const m = new PerformanceEntry(String(name), 'measure', s, e - s);
        entries.push(m);
        return m;
    },
    getEntries: () => entries.slice(),
    getEntriesByName: (name, type) => entries.filter((e) => e.name === name && (type === undefined || e.entryType === type)),
    getEntriesByType: (type) => entries.filter((e) => e.entryType === type),
    clearMarks(name) { removeEntries('mark', name); },
    clearMeasures(name) { removeEntries('measure', name); },
    toJSON() { return { timeOrigin }; },
    eventLoopUtilization: () => ({ idle: 0, active: 0, utilization: 0 }),
    timerify: (fn) => fn,
    [Symbol.toStringTag]: 'Performance',
};
function removeEntries(type, name) {
    for (let i = entries.length - 1; i >= 0; i--)
        if (entries[i].entryType === type && (name === undefined || entries[i].name === name)) entries.splice(i, 1);
}

// ---- structuredClone ----
function dataCloneError() {
    const { DOMException } = require('web/events');
    return new DOMException('The object can not be cloned.', 'DataCloneError');
}

// What has the prototype of a plain object and is none: not cloned.
const notPlain = new Set([Math, JSON, Reflect, Atomics, globalThis]);
const errorKinds = { EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
const typedKinds = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array };

function structuredClone(value, options) {
    if (arguments.length === 0) throw new TypeError('structuredClone requires 1 argument');
    const transfer = options && options.transfer ? Array.from(options.transfer) : [];
    if (transfer.length === 0) {
        if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
            if (typeof value === 'symbol') throw dataCloneError();
            return value;
        }
        // Plain data all the way down (the usual case) is copied by the engine in one walk.
        const copy = native.cloneData(value);
        if (copy !== undefined) return copy;
    }
    const memory = new Map();
    const moved = new Map();
    for (const t of transfer) {
        if (!(t instanceof ArrayBuffer)) throw dataCloneError();
        if (moved.has(t)) {
            const { DOMException } = require('web/events');
            throw new DOMException('Transfer list contains duplicate ArrayBuffer', 'DataCloneError');
        }
        moved.set(t, null);
    }
    for (const t of transfer) moved.set(t, t.transfer());
    const clone = (v) => {
        if (v === null || (typeof v !== 'object' && typeof v !== 'function')) {
            if (typeof v === 'symbol') throw dataCloneError();
            return v;
        }
        if (typeof v === 'function') throw dataCloneError();
        if (memory.has(v)) return memory.get(v);
        if (moved.has(v)) return moved.get(v);
        // (process.env is a Proxy here and a plain object to a program: its variables are copied.)
        if (native.isProxy(v) && !(typeof process === 'object' && v === process.env)) throw dataCloneError();
        let out;
        if (Array.isArray(v)) {
            out = new Array(v.length);
            memory.set(v, out);
            const keys = Object.keys(v), n = v.length;
            // No hole and no other property (the last key is the last index): by index, not by key.
            if (keys.length === n && n > 0 && keys[n - 1] === String(n - 1)) for (let i = 0; i < n; i++) out[i] = clone(v[i]);
            else for (const k of keys) out[k] = clone(v[k]);
            return out;
        }
        if (Object.getPrototypeOf(v) === Object.prototype && !notPlain.has(v) && Object.prototype.toString.call(v) !== '[object Arguments]') {
            // A plain object, the usual case: none of the classes below.
            out = {};
            memory.set(v, out);
            for (const k of Object.keys(v)) out[k] = clone(v[k]);
            return out;
        }
        if (v instanceof Date) out = new Date(v.getTime());
        else if (v instanceof RegExp) out = new RegExp(v.source, v.flags);
        else if (v instanceof ArrayBuffer) {
            if (v.detached) throw dataCloneError();
            out = v.slice(0);
        } else if (ArrayBuffer.isView(v)) {
            const buf = clone(v.buffer);
            // (The kind of the view, not its class: a Buffer comes out a Uint8Array.)
            out = v instanceof DataView ? new DataView(buf, v.byteOffset, v.byteLength) : new typedKinds[v[Symbol.toStringTag]](buf, v.byteOffset, v.length);
        } else if (v instanceof Map) {
            out = new Map();
            memory.set(v, out);
            for (const [k, x] of v) out.set(clone(k), clone(x));
            return out;
        } else if (v instanceof Set) {
            out = new Set();
            memory.set(v, out);
            for (const x of v) out.add(clone(x));
            return out;
        } else if (v instanceof Error) {
            const { DOMException } = require('web/events');
            if (v instanceof DOMException) out = new DOMException(v.message, v.name);
            else {
                out = new (errorKinds[v.name] || Error)(v.message);
                out.stack = v.stack;
            }
        } else if (v instanceof Boolean || v instanceof Number || v instanceof String || (typeof BigInt === 'function' && v instanceof BigInt)) {
            out = Object(v.valueOf());
        } else if (typeof Blob === 'function' && v instanceof Blob) {
            out = typeof File === 'function' && v instanceof File ? new File([v], v.name, { type: v.type, lastModified: v.lastModified }) : v.slice(0, v.size, v.type);
        } else {
            // An object of a class of the program is copied as a plain object; one of any other built-in kind is not.
            if (notPlain.has(v) || Object.prototype.toString.call(v) !== '[object Object]') throw dataCloneError();
            out = {};
            memory.set(v, out);
            for (const k of Object.keys(v)) out[k] = clone(v[k]);
            return out;
        }
        memory.set(v, out);
        return out;
    };
    return clone(value);
}

function reportError(e) {
    internal.onUncaught(e);
}

const navigator = {
    userAgent: 'Bun/1.4.5',
    hardwareConcurrency: native.osInfo().cpus,
    platform: native.platform,
    language: 'en-US',
    languages: ['en-US'],
    onLine: true,
    [Symbol.toStringTag]: 'Navigator',
};

module.exports = { performance, PerformanceEntry, structuredClone, reportError, navigator };
