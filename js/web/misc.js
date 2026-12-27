// structuredClone, reportError and navigator.
'use strict';

// ---- structuredClone ----
function dataCloneError() {
    const { DOMException } = require('web/events');
    return new DOMException('The object can not be cloned.', 'DataCloneError');
}

// What has the prototype of a plain object and is none: not cloned.
const notPlain = new Set([Math, JSON, Reflect, Atomics, globalThis]);
const errorKinds = { EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };
const typedKinds = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float16Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array };

const kNone = [], cloneData = native.cloneData;
function structuredClone(value, options) {
    if (options === undefined && value !== undefined) {
        if (typeof value === 'object' ? value === null : typeof value !== 'function' && typeof value !== 'symbol') return value;
        // Plain data all the way down (the usual case) is copied by the engine in one walk.
        const copy = cloneData(value);
        if (copy !== undefined) return copy;
    } else if (arguments.length === 0) throw new TypeError('structuredClone requires 1 argument');
    return cloneWhole(value, options);
}
function cloneWhole(value, options) {
    const transfer = options && options.transfer ? Array.from(options.transfer) : kNone;
    if (transfer.length === 0 && options !== undefined) {
        const copy = cloneData(value);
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
            if (v.resizable) {
                out = new ArrayBuffer(v.byteLength, { maxByteLength: v.maxByteLength });
                new Uint8Array(out).set(new Uint8Array(v));
            } else out = v.slice(0);
        } else if (v instanceof SharedArrayBuffer) {
            // Not copied: another buffer on the same memory.
            out = native.worker.shared(native.worker.share(v));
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
    userAgent: 'Bun/1.5.0',
    hardwareConcurrency: native.osInfo().cpus,
    platform: native.platform,
    language: 'en-US',
    languages: ['en-US'],
    onLine: true,
    [Symbol.toStringTag]: 'Navigator',
};

module.exports = { structuredClone, reportError, navigator };
