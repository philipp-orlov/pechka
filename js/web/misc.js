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

const getters = (proto, names) => Object.fromEntries(names.map((k) => [k, Object.getOwnPropertyDescriptor(proto, k).get]));
const bufferGetters = getters(ArrayBuffer.prototype, ['detached', 'resizable', 'byteLength', 'maxByteLength']);
const typedProto = Object.getPrototypeOf(Uint8Array.prototype);
const typedGetters = { ...getters(typedProto, ['buffer', 'byteOffset', 'length']), kind: Object.getOwnPropertyDescriptor(typedProto, Symbol.toStringTag).get };
const dataViewGetters = getters(DataView.prototype, ['buffer', 'byteOffset', 'byteLength']);
dataViewGetters.length = dataViewGetters.byteLength;
const { kind } = native.kinds;  // a function of the engine, see Context::kindFunctions
/// Whether an object of kind 0 has the name of a built-in kind only because it was made of that kind's prototype.
function madeOfPrototype(v, name) { return /^\[object (Map|Set|WeakMap|WeakSet|Promise|ArrayBuffer|SharedArrayBuffer|DataView|BigInt|Symbol)\]$/.test(name) || v[Symbol.toStringTag] === undefined; }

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
function put(to, k, v) {
    if (k === '__proto__') Object.defineProperty(to, k, { value: v, writable: true, enumerable: true, configurable: true });
    else to[k] = v;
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
        if (!(t instanceof ArrayBuffer) || t.detached) throw dataCloneError();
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
            for (const k of Object.keys(v)) put(out, k, clone(v[k]));
            return out;
        }
        // By what it is, whatever its prototype and its own methods are.
        const what = kind(v);
        if (what === 9) out = new Date(Date.prototype.getTime.call(v));
        else if (what === 10) out = new RegExp(v);
        else if (what === 16) {
            const { detached, resizable, byteLength, maxByteLength } = bufferGetters;
            if (detached.call(v)) throw dataCloneError();
            if (resizable.call(v)) {
                out = new ArrayBuffer(byteLength.call(v), { maxByteLength: maxByteLength.call(v) });
                new Uint8Array(out).set(new Uint8Array(v));
            } else out = ArrayBuffer.prototype.slice.call(v, 0);
        } else if (what === 23) {
            // Not copied: another buffer on the same memory.
            out = native.worker.shared(native.worker.share(v));
        } else if (what === 17 || what === 18) {
            const { buffer, byteOffset, length } = what === 18 ? dataViewGetters : typedGetters;
            const buf = clone(buffer.call(v));
            // (The kind of the view, not its class: a Buffer comes out a Uint8Array.)
            out = new (what === 18 ? DataView : typedKinds[typedGetters.kind.call(v)])(buf, byteOffset.call(v), length.call(v));
        } else if (what === 11) {
            out = new Map();
            memory.set(v, out);
            for (const [k, x] of Map.prototype.entries.call(v)) out.set(clone(k), clone(x));
            return out;
        } else if (what === 12) {
            out = new Set();
            memory.set(v, out);
            for (const x of Set.prototype.values.call(v)) out.add(clone(x));
            return out;
        } else if (what === 3) {
            const { DOMException } = require('web/events');
            if (v instanceof DOMException) out = new DOMException(v.message, v.name);
            else {
                out = new (errorKinds[v.name] || Error)(v.message);
                const { stack } = v;
                if (typeof stack === 'string') out.stack = stack;
                else delete out.stack;
            }
        } else if (what === 4 || what === 5 || what === 6 || what === 8) {
            out = Object((what === 4 ? Boolean : what === 5 ? Number : what === 6 ? String : BigInt).prototype.valueOf.call(v));
        } else if (typeof Blob === 'function' && v instanceof Blob) {
            out = typeof File === 'function' && v instanceof File ? new File([v], v.name, { type: v.type, lastModified: v.lastModified }) : v.slice(0, v.size, v.type);
        } else {
            // An object of a class of the program is copied as a plain object; one of any other built-in kind is not.
            const name = Object.prototype.toString.call(v);
            if (what !== 0 || notPlain.has(v) || (name !== '[object Object]' && !madeOfPrototype(v, name))) throw dataCloneError();
            out = {};
            memory.set(v, out);
            for (const k of Object.keys(v)) put(out, k, clone(v[k]));
            return out;
        }
        memory.set(v, out);
        return out;
    };
    return clone(value);
}

function reportError(e) {
    internal.onUncaughtBeside(e);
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
