// Structured clone to bytes and back: what crosses between workers (and node:v8 serialize). The types of the HTML
// standard's StructuredSerialize: primitives (bigint too), wrapper objects, Date, RegExp, Array (holes kept), plain
// objects (own enumerable string keys), Map, Set, ArrayBuffer, the typed arrays and DataView (sharing their buffer as
// the original did), Error and its kinds. An object met twice is one object after (cycles too). A function or a symbol
// is a DataCloneError. A SharedArrayBuffer is not copied: in a message between threads it is written as its place in the
// list of buffers that goes with the bytes (wire_message.hpp), and the reader gets a list of buffers on the same memory. A large
// ArrayBuffer that is transferred goes in that list too, and its memory with it. In bytes that are no message
// (node:v8's serialize) it is a DataCloneError.
'use strict';

const T = {
    undefined: 0, null: 1, true: 2, false: 3, int: 4, double: 5, string: 6, bigint: 7, array: 8, hole: 9, object: 10,
    ref: 11, date: 12, regexp: 13, map: 14, set: 15, arrayBuffer: 16, view: 17, error: 18, boolean: 19, number: 20,
    stringObject: 21, bigintObject: 22, end: 23, port: 24, sharedBuffer: 25, movedBuffer: 26,
};
const kViews = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array,
    Float64Array, BigInt64Array, BigUint64Array, DataView];
const kErrors = { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError };

function dataCloneError() {
    const { DOMException } = require('web/events');
    return new DOMException('The object can not be cloned.', 'DataCloneError');
}

// Set by web/message once a program has a MessagePort: object(writer, v) writes v when it is a port of the message's
// transfer list (true then); id(port) is its mailbox. marked: some object may not be cloned (markAsUncloneable), so no
// message goes without a look at each of its objects here.
const hooks = { object: null, id: null, marked: false };
// The ports that came with the message read last, or null.
let received = null;

class Writer {
    constructor() {
        this.buf = new Uint8Array(256);
        this.dv = null;  // made for the first double
        this.at = 0;
        this.seen = new Map();
        this.ports = null;  // the ports that move with the message: each is written as its index here
        this.share = false;  // the bytes are a message between threads, which may name buffers
        this.buffers = null;  // the SharedArrayBuffers in it, and the ArrayBuffers of `moves`
        this.moves = null;  // the ArrayBuffers that move with the message
    }
    room(n) {
        if (this.at + n <= this.buf.length) return;
        let size = this.buf.length * 2;
        while (size < this.at + n) size *= 2;
        const next = new Uint8Array(size);
        next.set(this.buf.subarray(0, this.at));
        this.buf = next;
        this.dv = null;
    }
    byte(b) { this.room(1); this.buf[this.at++] = b; }
    uint(n) {  // LEB128
        this.room(10);
        do {
            let b = n % 128;
            n = Math.floor(n / 128);
            if (n > 0) b |= 128;
            this.buf[this.at++] = b;
        } while (n > 0);
    }
    double(x) {
        this.room(8);
        if (this.dv === null) this.dv = new DataView(this.buf.buffer);
        this.dv.setFloat64(this.at, x, true);
        this.at += 8;
    }
    bytes(u8) { this.uint(u8.length); this.room(u8.length); this.buf.set(u8, this.at); this.at += u8.length; }
    string(s) {
        // A short string (most keys and values) is written in place: at most three bytes a unit, so its length is one byte.
        const most = s.length * 3;
        if (most < 128) {
            this.room(most + 1);
            const n = native.text.writeUtf8(s, this.buf, this.at + 1);
            this.buf[this.at] = n;
            this.at += n + 1;
            return;
        }
        this.bytes(native.text.encodeUtf8(s));
    }

    value(v) {
        switch (typeof v) {
            case 'undefined': return this.byte(T.undefined);
            case 'boolean': return this.byte(v ? T.true : T.false);
            case 'number':
                if (Number.isInteger(v) && v >= 0 && v <= 0xffffffff && !Object.is(v, -0)) { this.byte(T.int); return this.uint(v); }
                this.byte(T.double);
                return this.double(v);
            case 'string': this.byte(T.string); return this.string(v);
            case 'bigint': this.byte(T.bigint); return this.string(v.toString(16));
            case 'symbol': throw dataCloneError(String(v));
            case 'function': throw dataCloneError(`${v.name ? v.name : 'function'}`);
        }
        if (v === null) return this.byte(T.null);
        const index = this.seen.get(v);
        if (index !== undefined) { this.byte(T.ref); return this.uint(index); }
        this.seen.set(v, this.seen.size);
        this.object(v);
    }

    object(v) {
        if (hooks.object !== null && hooks.object(this, v)) return;
        // The common case first: a plain object needs none of the class tests below.
        if (Object.getPrototypeOf(v) === Object.prototype && !(Symbol.toStringTag in v)) {
            this.byte(T.object);
            return this.extraKeys(v, null);
        }
        if (Array.isArray(v)) {
            this.byte(T.array);
            this.uint(v.length);
            for (let i = 0; i < v.length; i++) {
                if (i in v) this.value(v[i]); else this.byte(T.hole);
            }
            return this.extraKeys(v, (k) => !(String(k >>> 0) === k && (k >>> 0) < v.length));
        }
        if (v instanceof Date) { this.byte(T.date); return this.double(v.getTime()); }
        if (v instanceof RegExp) { this.byte(T.regexp); this.string(v.source); return this.string(v.flags); }
        if (v instanceof Map) {
            this.byte(T.map);
            this.uint(v.size);
            for (const [k, x] of v) { this.value(k); this.value(x); }
            return;
        }
        if (v instanceof Set) {
            this.byte(T.set);
            this.uint(v.size);
            for (const x of v) this.value(x);
            return;
        }
        if (v instanceof ArrayBuffer) {
            // (The engine copies a smaller one: `Value::takeBytes`.)
            if (this.moves !== null && v.byteLength > 8192 && !v.resizable && this.moves.includes(v)) {
                this.byte(T.movedBuffer);
                return this.uint((this.buffers || (this.buffers = [])).push(v) - 1);
            }
            this.byte(T.arrayBuffer);
            return this.bytes(new Uint8Array(v));
        }
        if (v instanceof SharedArrayBuffer) {
            if (!this.share) throw dataCloneError('the SharedArrayBuffer');
            this.byte(T.sharedBuffer);
            return this.uint((this.buffers || (this.buffers = [])).push(v) - 1);
        }
        if (ArrayBuffer.isView(v)) {
            const kind = kViews.findIndex((C) => v instanceof C);
            if (kind < 0) throw dataCloneError('the view');
            this.byte(T.view);
            this.uint(kind);
            this.value(v.buffer);
            this.uint(v.byteOffset);
            return this.uint(kind === 11 ? v.byteLength : v.length);
        }
        if (v instanceof Error) {
            this.byte(T.error);
            this.string(kErrors[v.name] ? v.name : 'Error');
            this.value(v.message === undefined ? undefined : String(v.message));
            this.value(typeof v.stack === 'string' ? v.stack : undefined);
            return this.value('cause' in v ? v.cause : undefined);
        }
        if (v instanceof Boolean) return this.byte(T.boolean), this.byte(v.valueOf() ? 1 : 0);
        if (v instanceof Number) return this.byte(T.number), this.double(v.valueOf());
        if (v instanceof String) return this.byte(T.stringObject), this.string(v.valueOf());
        if (typeof v.valueOf === 'function' && typeof v.valueOf() === 'bigint' && Object.prototype.toString.call(v) === '[object BigInt]') {
            this.byte(T.bigintObject);
            return this.string(v.valueOf().toString(16));
        }
        if (typeof v === 'function') throw dataCloneError('function');
        const tag = Object.prototype.toString.call(v);
        if (tag !== '[object Object]' && tag !== '[object Arguments]' && !(Symbol.toStringTag in v)) throw dataCloneError(tag);
        this.byte(T.object);
        this.extraKeys(v, () => true);
    }
    /// An object's own enumerable string keys and values (an array's beyond its elements), closed by `end`.
    extraKeys(v, wanted) {
        if (!Array.isArray(v)) {
            const keys = Object.keys(v);
            for (let i = 0; i < keys.length; i++) { const k = keys[i]; this.string(k); this.value(v[k]); }
            return this.uint(0), this.byte(T.end);
        }
        const keys = Object.keys(v).filter(wanted);
        this.uint(keys.length);
        for (const k of keys) { this.string(k); this.value(v[k]); }
    }
}

class Reader {
    constructor(u8) {
        this.buf = u8;
        this.dv = null;  // made for the first double
        this.at = 0;
        this.objects = [];
        this.ports = null;
        this.buffers = undefined;  // what came with the bytes
    }
    byte() { return this.buf[this.at++]; }
    uint() {
        let n = 0, scale = 1, b;
        do { b = this.buf[this.at++]; n += (b & 127) * scale; scale *= 128; } while (b & 128);
        return n;
    }
    double() {
        if (this.dv === null) this.dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
        const x = this.dv.getFloat64(this.at, true);
        this.at += 8;
        return x;
    }
    bytes() { const n = this.uint(); const out = this.buf.slice(this.at, this.at + n); this.at += n; return out; }
    string() { const n = this.uint(); const s = native.text.decodeUtf8(this.buf, this.at, this.at + n, false, false); this.at += n; return s; }
    keep(o) { this.objects.push(o); return o; }

    value() {
        const tag = this.byte();
        switch (tag) {
            case T.undefined: return undefined;
            case T.null: return null;
            case T.true: return true;
            case T.false: return false;
            case T.int: return this.uint();
            case T.double: return this.double();
            case T.string: return this.string();
            case T.bigint: return hexBigInt(this.string());
            case T.ref: return this.objects[this.uint()];
            case T.array: {
                const a = this.keep(new Array(this.uint()));
                for (let i = 0; i < a.length; i++) {
                    if (this.buf[this.at] === T.hole) { this.at++; continue; }
                    a[i] = this.value();
                }
                for (let n = this.uint(); n > 0; n--) { const k = this.string(); a[k] = this.value(); }
                return a;
            }
            case T.object: {
                const o = this.keep({});
                for (;;) {
                    if (this.buf[this.at] === 0 && this.buf[this.at + 1] === T.end) { this.at += 2; return o; }
                    const k = this.string();
                    o[k] = this.value();
                }
            }
            case T.date: return this.keep(new Date(this.double()));
            case T.regexp: { const source = this.string(); return this.keep(new RegExp(source, this.string())); }
            case T.map: {
                const m = this.keep(new Map());
                for (let n = this.uint(); n > 0; n--) { const k = this.value(); m.set(k, this.value()); }
                return m;
            }
            case T.set: {
                const s = this.keep(new Set());
                for (let n = this.uint(); n > 0; n--) s.add(this.value());
                return s;
            }
            case T.arrayBuffer: return this.keep(this.bytes().buffer);
            case T.view: {
                const slot = this.objects.length;
                this.objects.push(null);  // its place in the order, filled when its buffer is read
                const C = kViews[this.uint()];
                const buffer = this.value();
                const offset = this.uint(), length = this.uint();
                const view = new C(buffer, offset, length);
                this.objects[slot] = view;
                return view;
            }
            case T.error: {
                const slot = this.objects.length;
                this.objects.push(null);
                const C = kErrors[this.string()] || Error;
                const message = this.value(), stack = this.value(), cause = this.value();
                const e = message === undefined ? new C() : new C(message);
                if (stack !== undefined) Object.defineProperty(e, 'stack', { value: stack, writable: true, configurable: true });
                // As `new Error(message, { cause })` makes it: not enumerable.
                if (cause !== undefined) Object.defineProperty(e, 'cause', { value: cause, writable: true, configurable: true });
                this.objects[slot] = e;
                return e;
            }
            case T.boolean: return this.keep(Object(this.byte() === 1));
            case T.number: return this.keep(Object(this.double()));
            case T.stringObject: return this.keep(Object(this.string()));
            case T.bigintObject: return this.keep(Object(hexBigInt(this.string())));
            case T.port: return this.keep(this.ports[this.uint()]);
            case T.sharedBuffer:
            case T.movedBuffer: return this.keep(this.buffers[this.uint()]);
        }
        throw new Error(`the serialized data is damaged (tag ${tag})`);
    }
}

function hexBigInt(hex) { return hex[0] === '-' ? -BigInt('0x' + hex.slice(1)) : BigInt('0x' + hex); }

/// The head of a message: the format's version; version 2 lists the mailboxes of the ports that move with it.
function writeHead(w, ports) {
    if (ports === undefined) return w.byte(1);
    w.ports = ports;
    w.byte(2);
    w.uint(ports.length);
    for (const p of ports) w.uint(hooks.id(p));
}
function readHead(r) {
    const version = r.byte();
    received = null;
    if (version === 1) return;
    if (version !== 2) throw new Error('the serialized data is of another version');
    const { arrive } = require('web/message');
    r.ports = received = [];
    for (let n = r.uint(); n > 0; n--) received.push(arrive(r.uint()));
}
/// The ports that came with the message read last: a MessageEvent's `ports`.
function lastPorts() { return received === null ? undefined : received; }

/// `value` as bytes: a Uint8Array of its own. `ports`: the MessagePorts that move with it. `buffers`: the bytes are a
/// message between threads; the SharedArrayBuffers in it are added to this list, and those of `moves` (ArrayBuffers), which
/// the native takes from there.
function serialize(value, ports, buffers, moves) {
    const w = new Writer();
    if (moves !== undefined) w.moves = moves;
    w.share = buffers !== undefined;
    w.buffers = buffers;
    writeHead(w, ports);
    w.value(value);
    return w.buf.slice(0, w.at);
}

function deserialize(bytes, buffers) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength);
    const r = new Reader(u8);
    r.buffers = buffers;
    readHead(r);
    return r.value();
}

// ---- messages between threads: one writer and one reader for all of them, with nothing made for each message ----
const kInboxBytes = 16384;  // natives_worker.cpp `messageBytes`
let sharedWriter = null;
let writing = false;
/// `send(buffer, length, buffers)` with `value` as the first `length` bytes of `buffer`, which is the writer's own: `send` copies
/// what it keeps. Its result is given back.
function serializeFor(value, send, ports, moves) {
    if (writing) {
        // A getter of `value` sends a message of its own.
        const buffers = [], bytes = serialize(value, ports, buffers, moves);
        return send(bytes, bytes.length, buffers.length === 0 ? undefined : buffers);
    }
    const w = sharedWriter || (sharedWriter = new Writer());
    w.share = true;
    if (moves !== undefined) w.moves = moves;
    writing = true;
    try {
        w.at = 0;
        writeHead(w, ports);
        w.value(value);
        return send(w.buf, w.at, w.buffers === null ? undefined : w.buffers);
    } finally {
        if (w.seen.size !== 0) w.seen.clear();
        w.ports = w.buffers = w.moves = null;
        if (w.buf.length > 65536) sharedWriter = null;  // a large message does not keep its buffer
        writing = false;
    }
}
let sharedReader = null;
/// The value in the bytes of `inbox`, a buffer that the next message overwrites: all of it is copied out here. A large
/// message comes in an array of its own, which is not kept.
function deserializeFrom(inbox, buffers) {
    if (inbox.length !== kInboxBytes) return deserialize(inbox, buffers);
    let r = sharedReader;
    if (r === null || r.buf !== inbox) r = sharedReader = new Reader(inbox);
    r.at = 0;
    if (r.objects.length !== 0) r.objects = [];
    r.buffers = buffers;
    readHead(r);
    const value = r.value();
    r.buffers = undefined;
    return value;
}

module.exports = { serialize, deserialize, serializeFor, deserializeFrom, lastPorts, hooks };
