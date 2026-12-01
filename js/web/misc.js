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
function dataCloneError(what) {
    const { DOMException } = require('web/events');
    return new DOMException(`${what} could not be cloned.`, 'DataCloneError');
}

function structuredClone(value, options) {
    const transfer = options && options.transfer ? Array.from(options.transfer) : [];
    const memory = new Map();
    const moved = new Map();
    for (const t of transfer) {
        if (!(t instanceof ArrayBuffer)) throw dataCloneError('Value');
        moved.set(t, t.transfer());
    }
    const clone = (v) => {
        if (v === null || (typeof v !== 'object' && typeof v !== 'function')) {
            if (typeof v === 'symbol') throw dataCloneError(String(v));
            return v;
        }
        if (typeof v === 'function') throw dataCloneError(`${Function.prototype.toString.call(v).slice(0, 40)}`);
        if (memory.has(v)) return memory.get(v);
        if (moved.has(v)) return moved.get(v);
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
        if (Object.getPrototypeOf(v) === Object.prototype && v[Symbol.toStringTag] === undefined) {
            // A plain object, the usual case: none of the classes below, and not Math or JSON, which have a tag.
            out = {};
            memory.set(v, out);
            for (const k of Object.keys(v)) out[k] = clone(v[k]);
            return out;
        }
        if (v instanceof Date) out = new Date(v.getTime());
        else if (v instanceof RegExp) out = new RegExp(v.source, v.flags);
        else if (v instanceof ArrayBuffer) out = v.slice(0);
        else if (ArrayBuffer.isView(v)) {
            const buf = clone(v.buffer);
            out = v instanceof DataView ? new DataView(buf, v.byteOffset, v.byteLength) : new v.constructor(buf, v.byteOffset, v.length);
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
            const C = { EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError }[v.name] || Error;
            out = new C(v.message);
            memory.set(v, out);
            if (v.stack !== undefined) out.stack = v.stack;
            if ('cause' in v) out.cause = clone(v.cause);
            return out;
        } else if (v instanceof Boolean || v instanceof Number || v instanceof String || (typeof BigInt === 'function' && v instanceof BigInt)) {
            out = Object(v.valueOf());
        } else if (v instanceof WeakMap || v instanceof WeakSet || v instanceof Promise || (typeof WeakRef === 'function' && v instanceof WeakRef)) {
            throw dataCloneError(Object.prototype.toString.call(v));
        } else {
            const tag = Object.prototype.toString.call(v);
            if (tag !== '[object Object]' && tag !== '[object Arguments]' && !(typeof Blob === 'function' && v instanceof Blob))
                throw dataCloneError(tag);
            out = {};
            memory.set(v, out);
            for (const k of Object.keys(v)) out[k] = clone(v[k]);
            return out;
        }
        memory.set(v, out);
        return out;
    };
    if (arguments.length === 0) throw new TypeError('structuredClone requires 1 argument');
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
