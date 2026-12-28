// Blob, File, FormData, Headers, Request and Response: the Fetch standard's objects without the network (fetch
// itself and Bun.serve use them). A body is kept as it was given (text, bytes, a Blob, form data, a stream) and made
// into bytes once, when it is read.
'use strict';

// web/streams, once something has loaded it: a program without a stream does without its classes.
let streams;
const isStream = (v) => (streams !== undefined || (streams = internal.loaded('web/streams')) !== undefined) && v instanceof streams.ReadableStream;
const readAll = (stream) => require('web/streams').readAll(stream);
const text = native.text;
const enc = (s) => text.encodeUtf8(s);
const dec = (b) => text.decodeUtf8(b, 0, b.length, false, false);

// ---- Blob and File ----
const kParts = Symbol('parts');
function bytesOfPart(part) {
    if (typeof part === 'string') return enc(part);
    if (part instanceof Blob) return null;  // flattened by the constructor
    if (part instanceof ArrayBuffer) return new Uint8Array(part.slice(0));
    if (ArrayBuffer.isView(part)) return new Uint8Array(part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength));
    return enc(String(part));
}
function concat(parts, total) {
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
}

/// The types Bun gives a charset to, when written exactly so.
const kCanonicalType = {
    __proto__: null,
    'text/plain': 'text/plain;charset=utf-8', 'text/html': 'text/html;charset=utf-8', 'text/css': 'text/css;charset=utf-8',
    'text/javascript': 'text/javascript;charset=utf-8', 'application/javascript': 'text/javascript;charset=utf-8',
    'text/jsx': 'text/javascript;charset=utf-8', 'application/json': 'application/json;charset=utf-8',
    'application/x-www-form-urlencoded': 'application/x-www-form-urlencoded;charset=UTF-8',
};

function blobType(type) {
    if (type === undefined || (type = String(type)) === '') return '';
    return kCanonicalType[type] || (/[^\x20-\x7e]/.test(type) ? '' : type.toLowerCase());
}

class Blob {
    constructor(parts = [], options = {}) {
        if (parts === null || typeof parts !== 'object' || typeof parts[Symbol.iterator] !== 'function')
            throw new TypeError("Failed to construct 'Blob': The provided value cannot be converted to a sequence.");
        const list = [];
        let size = 0;
        for (const part of parts) {
            if (part instanceof Blob) {
                for (const p of part._bytesList()) { list.push(p); size += p.length; }
            } else {
                const b = bytesOfPart(part);
                list.push(b);
                size += b.length;
            }
        }
        this[kParts] = list;
        this._size = size;
        this._type = blobType(options && options.type);
    }
    _bytesList() { return this[kParts]; }
    _bytes() {
        const list = this._bytesList();
        const b = concat(list, this._size);
        if (list.length > 1) this[kParts] = [b];
        return b;
    }
    get size() { return this._size; }
    get type() { return this._type; }
    slice(start = 0, end = this.size, contentType = '') {
        const size = this.size;
        const s = start < 0 ? Math.max(size + start, 0) : Math.min(start, size);
        const e = end < 0 ? Math.max(size + end, 0) : Math.min(end, size);
        const bytes = this._bytes().subarray(s, Math.max(s, e));
        // (The bytes of a blob never change: the slice shows the same ones.)
        const out = Object.create(Blob.prototype);
        out[kParts] = [bytes];
        out._size = bytes.length;
        out._type = blobType(contentType);
        return out;
    }
    async text() { return dec(this._bytes()); }
    image() { return new (require('bun/image').Image)(this, arguments[0]); }
    async arrayBuffer() { const b = this._bytes(); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
    async bytes() { return new Uint8Array(this._bytes()); }
    async json() { return JSON.parse(await this.text()); }
    async formData() { return parseFormData(this._bytes(), this.type); }
    stream() {
        const bytes = this._bytes();
        let sent = false;
        return new (require('web/streams').ReadableStream)({
            type: 'bytes',
            pull(c) {
                if (!sent && bytes.length) c.enqueue(bytes);
                sent = true;
                c.close();
            },
        });
    }
    get [Symbol.toStringTag]() { return 'Blob'; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        return `${this.constructor.name} (${this.size} bytes)` + (this.type ? ` { type: ${inspect(this.type)} }` : '');
    }
}

class File extends Blob {
    constructor(parts, name, options = {}) {
        if (arguments.length < 2) throw new TypeError("Failed to construct 'File': 2 arguments required.");
        super(parts, options);
        this._name = String(name);
        this._lastModified = options && options.lastModified !== undefined ? Number(options.lastModified) : Date.now();
    }
    get name() { return this._name; }
    get lastModified() { return this._lastModified; }
    get [Symbol.toStringTag]() { return 'File'; }
}

// ---- FormData ----
class FormData {
    constructor(form) {
        if (form !== undefined) throw new TypeError("Failed to construct 'FormData': the form argument is not supported");
        this._entries = [];
    }
    _value(value, filename) {
        if (value instanceof Blob) {
            if (!(value instanceof File) || filename !== undefined)
                return new File([value], filename !== undefined ? String(filename) : value instanceof File ? value.name : 'blob', { type: value.type });
            return value;
        }
        return String(value);
    }
    append(name, value, filename) { this._entries.push([String(name), this._value(value, filename)]); }
    set(name, value, filename) {
        name = String(name);
        const v = this._value(value, filename);
        const i = this._entries.findIndex(([k]) => k === name);
        if (i < 0) { this._entries.push([name, v]); return; }
        this._entries[i] = [name, v];
        this._entries = this._entries.filter(([k], j) => j <= i || k !== name);
    }
    get(name) { const e = this._entries.find(([k]) => k === String(name)); return e ? e[1] : null; }
    getAll(name) { return this._entries.filter(([k]) => k === String(name)).map((e) => e[1]); }
    has(name) { return this._entries.some(([k]) => k === String(name)); }
    delete(name) { this._entries = this._entries.filter(([k]) => k !== String(name)); }
    forEach(cb, thisArg) { for (const [k, v] of this._entries) cb.call(thisArg, v, k, this); }
    keys() { return this._entries.map((e) => e[0])[Symbol.iterator](); }
    values() { return this._entries.map((e) => e[1])[Symbol.iterator](); }
    entries() { return this._entries.map((e) => e.slice())[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    get [Symbol.toStringTag]() { return 'FormData'; }
}

function encodeMultipart(form) {
    const boundary = '----pechkaFormBoundary' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const parts = [];
    const esc = (s) => s.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22');
    for (const [name, value] of form._entries) {
        if (typeof value === 'string') {
            parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(name)}"\r\n\r\n${value.replace(/\r(?!\n)|(?<!\r)\n/g, '\r\n')}\r\n`);
        } else {
            parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(name)}"; filename="${esc(value.name)}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`);
            parts.push(value._bytes());
            parts.push('\r\n');
        }
    }
    parts.push(`--${boundary}--\r\n`);
    const blob = new Blob(parts);
    return { bytes: blob._bytes(), type: `multipart/form-data; boundary=${boundary}` };
}

function indexOfBytes(hay, needle, from) {
    outer: for (let i = from; i <= hay.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
        return i;
    }
    return -1;
}

function parseFormData(bytes, contentType) {
    const form = new FormData();
    const type = (contentType || '').toLowerCase();
    if (type.startsWith('application/x-www-form-urlencoded')) {
        const { URLSearchParams } = require('web/url');
        for (const [k, v] of new URLSearchParams(dec(bytes))) form.append(k, v);
        return form;
    }
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
    if (!type.startsWith('multipart/form-data') || !m) throw new TypeError('The body is not form data');
    const boundary = enc('--' + (m[1] || m[2]).trim());
    let pos = indexOfBytes(bytes, boundary, 0);
    while (pos >= 0) {
        pos += boundary.length;
        if (bytes[pos] === 0x2d && bytes[pos + 1] === 0x2d) break;
        if (bytes[pos] === 0x0d) pos += 2;
        const headerEnd = indexOfBytes(bytes, enc('\r\n\r\n'), pos);
        if (headerEnd < 0) break;
        const headers = dec(bytes.subarray(pos, headerEnd));
        const next = indexOfBytes(bytes, boundary, headerEnd + 4);
        if (next < 0) break;
        const body = bytes.subarray(headerEnd + 4, next - 2);
        const disp = /content-disposition:([^\r\n]*)/i.exec(headers);
        const name = disp && /\bname="([^"]*)"/i.exec(disp[1]);
        const filename = disp && /\bfilename="([^"]*)"/i.exec(disp[1]);
        const ctype = /content-type:\s*([^\r\n]*)/i.exec(headers);
        if (name) {
            if (filename) form.append(name[1], new File([body], filename[1], { type: ctype ? ctype[1].trim() : '' }));
            else form.append(name[1], dec(body));
        }
        pos = next;
    }
    return form;
}

// ---- Headers ----
const tokenRe = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const isBlank = (c) => c === 32 || c === 9 || c === 10 || c === 13;
function normalizeValue(v) {
    const s = typeof v === 'string' ? v : String(v);
    // Most values have no white space around them: only the two ends are looked at.
    if (s.length === 0 || (!isBlank(s.charCodeAt(0)) && !isBlank(s.charCodeAt(s.length - 1)))) return s;
    return s.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
}
/// The lower-case form of a header name that was checked before: the names of a program are few.
const kLowerNames = new Map();
function keyOf(name) {
    let key = kLowerNames.get(name);
    if (key === undefined) {
        checkName(name);
        key = name.toLowerCase();
        if (kLowerNames.size < 512) kLowerNames.set(name, key);
    }
    return key;
}
function checkName(name) {
    if (!tokenRe.test(name)) throw new TypeError(`Invalid header name: "${name}"`);
}
function checkValue(value) {
    if (/[\0\r\n]/.test(value)) throw new TypeError(`Invalid header value: "${value}"`);
}

class Headers {
    constructor(init) {
        this._map = new Map();  // lower-case name -> [original name, values[]]
        this._guard = 'none';
        if (init === undefined || init === null) return;
        if (init instanceof Headers) {
            for (const [k, entry] of init._map) this._map.set(k, [entry[0], entry[1].slice()]);
        } else if (typeof init === 'object' && typeof init[Symbol.iterator] === 'function') {
            for (const pair of init) {
                const p = Array.from(pair);
                if (p.length !== 2) throw new TypeError('Header pairs must have two items');
                this.append(p[0], p[1]);
            }
        } else if (typeof init === 'object') {
            for (const k of Object.keys(init)) this.append(k, init[k]);
        } else {
            throw new TypeError('Invalid headers');
        }
    }
    append(name, value) {
        if (typeof name !== 'string') name = String(name);
        value = normalizeValue(value);
        const key = keyOf(name);
        checkValue(value);
        if (this._guard === 'immutable') throw new TypeError('Headers are immutable');
        const entry = this._map.get(key);
        if (entry) entry[1].push(value);
        else this._map.set(key, [name, [value]]);
    }
    set(name, value) {
        if (typeof name !== 'string') name = String(name);
        value = normalizeValue(value);
        const key = keyOf(name);
        checkValue(value);
        if (this._guard === 'immutable') throw new TypeError('Headers are immutable');
        this._map.set(key, [name, [value]]);
    }
    delete(name) {
        if (this._guard === 'immutable') throw new TypeError('Headers are immutable');
        this._map.delete(String(name).toLowerCase());
    }
    get(name) {
        const entry = this._map.get(kLowerNames.get(name) || String(name).toLowerCase());
        if (!entry) return null;
        return entry[1].length === 1 ? entry[1][0] : entry[1].join(', ');
    }
    getSetCookie() { const e = this._map.get('set-cookie'); return e ? e[1].slice() : []; }
    getAll(name) { const e = this._map.get(String(name).toLowerCase()); return e ? e[1].slice() : []; }
    has(name) { return this._map.has(String(name).toLowerCase()); }
    get count() { return this._map.size; }
    *entries() {
        // Sorted by name, as Bun; its set-cookie lines come last.
        const keys = [...this._map.keys()].sort();
        for (const k of keys) if (k !== 'set-cookie') yield [k, this._map.get(k)[1].join(', ')];
        const cookies = this._map.get('set-cookie');
        if (cookies) for (const v of cookies[1]) yield ['set-cookie', v];
    }
    keys() { return (function* (h) { for (const [k] of h.entries()) yield k; })(this); }
    values() { return (function* (h) { for (const [, v] of h.entries()) yield v; })(this); }
    forEach(cb, thisArg) { for (const [k, v] of this.entries()) cb.call(thisArg, v, k, this); }
    [Symbol.iterator]() { return this.entries(); }
    toJSON() {
        const o = {};
        for (const [k, v] of this.entries()) {
            if (k === 'set-cookie') (o[k] || (o[k] = [])).push(v);
            else o[k] = v;
        }
        return o;
    }
    get [Symbol.toStringTag]() { return 'Headers'; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        return 'Headers ' + inspect(this.toJSON(), options);
    }
}

// ---- the body ----
/// What a body is made of, from what a program gave: { source, type, length } with source a Uint8Array, a Blob or a
/// ReadableStream (or null).
function extractBody(init, keepalive) {
    if (init === null || init === undefined) return { source: null, type: null };
    // A string gets no content-type in Bun's headers (Bun.serve sends text/plain;charset=utf-8 for it): `text`.
    if (typeof init === 'string') return { source: enc(init), type: null, text: true };
    if (init instanceof URLSearchParamsClass()) return { source: enc(init.toString()), type: 'application/x-www-form-urlencoded;charset=UTF-8' };
    if (init instanceof ArrayBuffer) return { source: new Uint8Array(init.slice(0)), type: null };
    if (ArrayBuffer.isView(init)) return { source: new Uint8Array(init.buffer.slice(init.byteOffset, init.byteOffset + init.byteLength)), type: null };
    if (init instanceof Blob) return { source: init, type: init.type || null };
    if (init instanceof FormData) {
        const { bytes, type } = encodeMultipart(init);
        return { source: bytes, type };
    }
    if (isStream(init)) {
        if (keepalive) throw new TypeError('A keepalive request cannot have a stream body');
        if (init.locked || require('web/streams').isDisturbed(init)) throw new TypeError('The body stream is locked or was read');
        return { source: init, type: null };
    }
    if (typeof init === 'object' && (typeof init[Symbol.asyncIterator] === 'function')) {
        return { source: require('web/streams').ReadableStream.from(init), type: null };
    }
    // A Bun.Image pipeline (the hook is there once the module is loaded).
    if (internal.imageBody !== undefined && typeof init === 'object') {
        const image = internal.imageBody(init);
        if (image !== null) return image;
    }
    return { source: enc(String(init)), type: null, text: true };
}
function URLSearchParamsClass() { return require('web/url').URLSearchParams; }

/// A body that arrives from the network in pieces (fetch over http). Read whole (`text`, `json`, `bytes`), the pieces
/// are joined with no stream between; `body` makes a stream of them when a program asks for one.
class IncomingBody {
    /// `exchange`: what fetches it, with a function `cancel`.
    constructor(exchange) {
        this.chunks = [];
        this.done = false;
        this.error = null;       // { reason } once the body failed
        this.controller = null;  // of the stream, once there is one
        this.waiter = null;      // [resolve, reject] of `all()` while the body is not complete
        this.exchange = exchange;
    }
    push(chunk) {
        if (this.done || this.error !== null) return;
        if (this.controller !== null) { try { this.controller.enqueue(chunk); } catch {} }
        else this.chunks.push(chunk);
    }
    end() {
        if (this.done || this.error !== null) return;
        this.done = true;
        if (this.controller !== null) { try { this.controller.close(); } catch {} }
        if (this.waiter !== null) this.waiter[0](this.joined());
    }
    fail(reason) {
        if (this.done || this.error !== null) return;
        this.error = { reason };
        this.chunks = [];
        if (this.controller !== null) { try { this.controller.error(reason); } catch {} }
        if (this.waiter !== null) this.waiter[1](reason);
    }
    joined() {
        const chunks = this.chunks;
        this.chunks = [];
        if (chunks.length === 1) return chunks[0];
        let total = 0;
        for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
        const out = new Uint8Array(total);
        let off = 0;
        for (let i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
        return out;
    }
    /// The whole body, when it is complete.
    all() {
        if (this.error !== null) return Promise.reject(this.error.reason);
        if (this.done) return Promise.resolve(this.joined());
        return new Promise((resolve, reject) => { this.waiter = [resolve, reject]; });
    }
    /// A byte stream of the pieces: those that are here, then the rest as they arrive.
    stream() {
        const self = this;
        return new (require('web/streams').ReadableStream)({
            type: 'bytes',
            start(c) {
                if (self.error !== null) { c.error(self.error.reason); return; }
                for (const chunk of self.chunks) if (chunk.length) c.enqueue(chunk);
                self.chunks = [];
                if (self.done) c.close();
                else self.controller = c;
            },
            cancel() { self.controller = null; self.exchange.cancel(); },
        });
    }
}

class BodyState {
    constructor(source) {
        this._src = source;
        this._text = null;  // a string body that nobody asked the bytes of yet (see `source`)
        this.stream = null;
        this.used = false;
    }
    /// The bytes, a Blob, a stream or null. A Response made of a string (the common answer of a server) keeps the
    /// string until its bytes are asked for: Bun.serve sends it as it is.
    get source() {
        if (this._text !== null) {
            this._src = enc(this._text);
            this._text = null;
        }
        return this._src;
    }
    set source(v) {
        this._text = null;
        this._src = v;
    }
}

const bodyMixin = {
    get body() {
        const b = this._bodyState;
        if (!b || b.source === null) return null;
        if (b.stream === null) {
            const src = b.source;
            if (isStream(src)) b.stream = src;
            else if (src instanceof IncomingBody) b.stream = src.stream();
            else {
                const bytes = src instanceof Blob ? null : src;
                let sent = false;
                b.stream = new (require('web/streams').ReadableStream)({
                    type: 'bytes',
                    async pull(c) {
                        if (!sent) {
                            sent = true;
                            const data = bytes || (await src.bytes());
                            if (data.length) c.enqueue(data);
                        }
                        c.close();
                    },
                });
            }
        }
        return b.stream;
    },
    get bodyUsed() {
        const b = this._bodyState;
        return !!b && (b.used || (b.stream !== null && require('web/streams').isDisturbed(b.stream)));
    },
};

async function consumeBody(obj) {
    const b = obj._bodyState;
    if (!b || b.source === null) return new Uint8Array(0);
    if (obj.bodyUsed) throw Object.assign(new TypeError('Body already used'), { code: 'ERR_BODY_ALREADY_USED' });
    if (b.stream !== null && b.stream.locked) throw new TypeError('ReadableStream is locked');
    b.used = true;
    if (b.stream !== null) return readAll(b.stream);
    const src = b.source;
    if (src instanceof IncomingBody) return src.all();
    if (isStream(src)) return readAll(src);
    if (src instanceof Blob) return src._bytes();
    return src;
}

function mimeOf(obj) {
    const t = obj.headers.get('content-type');
    return t === null ? '' : t;
}

/// The body of a network response with no stream made of it, as a promise of its bytes, with no async function around
/// it (the common reads of a fetch: text, json, bytes); null for any other body, which consumeBody reads.
function incomingBytes(obj) {
    const b = obj != null ? obj._bodyState : null;
    if (!b || b.used || b.stream !== null) return null;
    const src = b._src;
    if (!(src instanceof IncomingBody) || src.error !== null) return null;
    b.used = true;
    return src.done ? Promise.resolve(src.joined()) : src.all();
}
const toArrayBuffer = (b) => b.buffer.byteLength === b.byteLength && b.byteOffset === 0 ? b.buffer : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const parseJson = (b) => JSON.parse(dec(b));

function defineBody(proto) {
    Object.defineProperty(proto, 'body', Object.getOwnPropertyDescriptor(bodyMixin, 'body'));
    Object.defineProperty(proto, 'bodyUsed', Object.getOwnPropertyDescriptor(bodyMixin, 'bodyUsed'));
    proto.arrayBuffer = function arrayBuffer() {
        const p = incomingBytes(this);
        return p !== null ? p.then(toArrayBuffer) : consumeBody(this).then(toArrayBuffer);
    };
    proto.bytes = function bytes() {
        const p = incomingBytes(this);
        return p !== null ? p : consumeBody(this);
    };
    proto.text = function textBody() {
        const p = incomingBytes(this);
        return p !== null ? p.then(dec) : consumeBody(this).then(dec);
    };
    proto.json = function json() {
        const p = incomingBytes(this);
        return p !== null ? p.then(parseJson) : consumeBody(this).then(parseJson);
    };
    proto.blob = async function blob() {
        const t = mimeOf(this);
        return new Blob([await consumeBody(this)], { type: t });
    };
    proto.formData = async function formData() { return parseFormData(await consumeBody(this), mimeOf(this)); };
}

// ---- Request ----
const kMethods = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH']);
class Request {
    constructor(input, init = {}) {
        let url, base = null;
        if (input instanceof Request) {
            base = input;
            url = input.url;
        } else {
            const URLClass = require('web/url').URL;
            let parsed;
            try {
                parsed = new URLClass(String(input instanceof URLClass ? input.href : input));
            } catch {
                throw new TypeError(`Failed to parse URL from ${String(input)}`);
            }
            if (parsed.username || parsed.password) throw new TypeError('Request cannot be constructed from a URL that includes credentials');
            url = parsed.href;
            this._parsedUrl = parsed;  // for fetch, which reads its parts (a copy the program cannot change)
        }
        init = init || {};
        let method = init.method !== undefined ? String(init.method) : base ? base.method : 'GET';
        const upper = method.toUpperCase();
        if (kMethods.has(upper)) method = upper;
        if (!tokenRe.test(method)) throw new TypeError(`'${method}' is not a valid HTTP method.`);
        this._url = url;
        this._method = method;
        this._headers = new Headers(init.headers !== undefined ? init.headers : base ? base.headers : undefined);
        this._redirect = init.redirect || (base ? base.redirect : 'follow');
        // Without one given, the signal is made when first asked for (it never aborts).
        this._signal = init.signal || (base ? base._signal : null);
        this._keepalive = !!(init.keepalive !== undefined ? init.keepalive : base && base.keepalive);
        this._cache = init.cache || (base ? base.cache : 'default');
        this._credentials = init.credentials || (base ? base.credentials : 'same-origin');
        this._mode = init.mode || (base ? base.mode : 'cors');
        this._referrer = init.referrer !== undefined ? String(init.referrer) : 'about:client';
        this._integrity = init.integrity || '';
        this._duplex = init.duplex;
        this._extra = { proxy: init.proxy, tls: init.tls, unix: init.unix, verbose: init.verbose, decompress: init.decompress, timeout: init.timeout, session: init.session };
        let body = init.body !== undefined ? init.body : null;
        if (body === null && base && base._bodyState && base._bodyState.source !== null && init.body === undefined) {
            if (base.bodyUsed) throw new TypeError('Cannot construct a Request with a Request whose body was used');
            this._bodyState = base._bodyState;
            base._bodyState = new BodyState(null);
            base._bodyState.used = true;
        } else {
            if (body !== null && (method === 'GET' || method === 'HEAD')) throw new TypeError('Request with GET/HEAD method cannot have body.');
            const extracted = extractBody(body, this._keepalive);
            this._bodyState = new BodyState(extracted.source);
        this._textBody = !!extracted.text;
            if (extracted.type && !this._headers.has('content-type')) this._headers.set('content-type', extracted.type);
        }
    }
    get url() {
        if (this._url === null) {
            // A request the server made: its URL is put together when asked for, with the Host header.
            let host = 'localhost';
            if (this._headers !== null) {
                host = this._headers.get('host') || host;
            } else {
                const raw = rawHeaderList(this);
                for (let i = 0; i < raw.length; i += 2) {
                    if (raw[i].length === 4 && raw[i].toLowerCase() === 'host') { host = raw[i + 1]; break; }
                }
            }
            this._url = `${this._scheme}://${host}${this._target}`;
        }
        return this._url;
    }
    get method() { return this._method; }
    get headers() {
        if (this._headers === null) {
            // A request the server made: its headers become an object when asked for.
            const h = new Headers();
            const raw = rawHeaderList(this);
            for (let i = 0; i < raw.length; i += 2) {
                const key = raw[i].toLowerCase();
                const e = h._map.get(key);
                if (e) e[1].push(raw[i + 1]);
                else h._map.set(key, [raw[i], [raw[i + 1]]]);
            }
            this._headers = h;
            this._rawHeaders = null;
        }
        return this._headers;
    }
    get redirect() { return this._redirect; }
    get signal() {
        if (this._signal === null) {
            const controller = new (require('web/events').AbortController)();
            this._signal = controller.signal;
            // Bun.serve's request: aborted when its client goes away (bun/serve watches for it from now on).
            if (this._id !== undefined && this._served !== undefined) this._served(this, controller);
        }
        return this._signal;
    }
    get keepalive() { return this._keepalive; }
    get cache() { return this._cache; }
    get credentials() { return this._credentials; }
    get mode() { return this._mode; }
    get referrer() { return this._referrer; }
    get referrerPolicy() { return ''; }
    get integrity() { return this._integrity; }
    get destination() { return ''; }
    get duplex() { return 'half'; }
    clone() {
        if (this.bodyUsed) throw Object.assign(new TypeError('Body already used'), { code: 'ERR_BODY_ALREADY_USED' });
        const out = new Request(this, { body: null });
        out._bodyState = cloneBody(this);
        return out;
    }
    get [Symbol.toStringTag]() { return 'Request'; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        return `Request (${!this._bodyState || this._bodyState.source === null ? 0 : 'body'}) ${inspect({ method: this.method, url: this.url, headers: this.headers.toJSON() }, options)}`;
    }
}
defineBody(Request.prototype);

// What a request the server made does not set: it reads these from the prototype, so that it has few fields of its
// own to set and to free (Bun.serve makes one for each request). `_signal` is made when `signal` is read.
const kRequestDefaults = {
    _redirect: 'follow', _keepalive: false, _cache: 'default', _credentials: 'same-origin', _mode: 'cors',
    _referrer: 'about:client', _integrity: '', _duplex: undefined, _extra: undefined, _signal: null, _ip: undefined, _id: undefined, _served: undefined,
};
for (const [name, value] of Object.entries(kRequestDefaults)) Object.defineProperty(Request.prototype, name, { value, writable: true, configurable: true });
/// The header lines of a request the server made, as [name, value, name, ...]: the server gives them as that list or
/// as one string with a line feed between the items, which is split here once.
function rawHeaderList(request) {
    let raw = request._rawHeaders;
    if (typeof raw === 'string') raw = request._rawHeaders = raw === '' ? [] : raw.split('\n');
    return raw;
}
/// A Request from what the server parsed, with nothing checked or built until asked for (Bun.serve's hot path).
/// `url` is the whole URL, or null with `scheme` and `target` given: the URL is then made when `url` is read.
function requestFromServer(url, method, rawHeaders, body, scheme, target, id) {
    return new ServerRequest(url, method, rawHeaders, body, scheme, target, id);
}
// A constructor with Request's prototype: the engine sets the fields of an object it constructs three times faster
// than those of one that Object.create made. `id` is the server's number of the request (Bun.serve), or undefined.
function ServerRequest(url, method, rawHeaders, body, scheme, target, id) {
    this._url = url;
    this._scheme = scheme;
    this._target = target;
    this._method = method;
    this._headers = null;
    this._rawHeaders = rawHeaders;  // the rest: kRequestDefaults
    this._bodyState = body === null ? null : new BodyState(body);  // (no state reads as no body)
    this._id = id;
}
ServerRequest.prototype = Request.prototype;

function cloneBody(obj) {
    const b = obj._bodyState;
    if (!b || b.source === null) return new BodyState(null);
    if (isStream(b.source) || b.source instanceof IncomingBody || b.stream !== null) {
        const [a, c] = obj.body.tee();
        b.stream = a;
        b.source = a;
        return new BodyState(c);
    }
    return new BodyState(b.source);
}

// ---- Response ----
const isNullBodyStatus = (status) => status === 204 || status === 304 || status === 205 || status === 101 || status === 103;
const redirectStatus = new Set([301, 302, 303, 307, 308]);
const statusText = {
    200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 206: 'Partial Content', 301: 'Moved Permanently', 302: 'Found',
    303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized',
    403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 413: 'Payload Too Large', 415: 'Unsupported Media Type',
    429: 'Too Many Requests', 500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
};

const kNoInit = Object.freeze({});

class Response {
    constructor(body = null, init = kNoInit) {
        init = init || kNoInit;
        const status = init.status !== undefined ? Number(init.status) : 200;
        if (!(status >= 200 && status <= 599) || !Number.isInteger(status))
            throw new RangeError(`The status provided (${init.status}) is outside the range [200, 599].`);
        this._status = status;
        if (init.statusText !== undefined) this._statusText = String(init.statusText);
        // Without init.headers the Headers object is made when first asked for (most responses never are, on a server).
        this._headers = init.headers === undefined ? null : new Headers(init.headers);
        // (`_statusText`, `_rawHeaders`, `_type`, `_url`, `_redirected`, `_textBody`, `_bodyType`: kResponseDefaults.)
        if (body !== null && body !== undefined && isNullBodyStatus(status))
            throw new TypeError(`Response with null body status cannot have body`);
        if (typeof body === 'string') {
            const state = new BodyState(null);
            state._text = body;
            this._bodyState = state;
            if (body !== '') this._textBody = true;  // Bun sends no content-type for an empty string
            return;
        }
        const extracted = extractBody(body);
        this._bodyState = new BodyState(extracted.source);
        if (extracted.text) this._textBody = true;
        if (extracted.type) this._bodyType = extracted.type;
        if (this._headers !== null && extracted.type && !this._headers.has('content-type')) this._headers.set('content-type', extracted.type);
    }
    static error() {
        const r = new Response(null, { status: 200 });
        r._status = 0;
        r._type = 'error';
        r.headers._guard = 'immutable';
        return r;
    }
    static redirect(url, status = 302) {
        if (!redirectStatus.has(status)) throw new RangeError(`Invalid status code ${status}`);
        // An absolute URL is normalized; a relative one is kept as given, as Bun does (a server's own paths).
        let location = String(url);
        try { location = new (require('web/url').URL)(location).href; } catch {}
        return new Response(null, { status, headers: { location } });
    }
    static json(data, init) {
        const s = JSON.stringify(data);
        if (s === undefined) throw new TypeError('The data is not JSON serializable');
        if (!init || init.headers === undefined) {
            // No headers given: none are made until read (the server sends the type from `_bodyType`).
            const r = new Response(s, init || kNoInit);
            r._bodyType = 'application/json;charset=utf-8';
            return r;
        }
        const headers = new Headers(init.headers);
        if (!headers.has('content-type')) headers.set('content-type', 'application/json;charset=utf-8');
        return new Response(s, Object.assign({}, init, { headers }));
    }
    get type() { return this._type; }
    get url() { return this._url; }
    get redirected() { return this._redirected; }
    get status() { return this._status; }
    get ok() { return this._status >= 200 && this._status <= 299; }
    get statusText() { return this._statusText || ''; }
    get headers() {
        if (this._headers === null) {
            const h = this._headers = new Headers();
            const raw = this._rawHeaders;
            if (raw) {
                // A response from the network: its header lines as the client parsed them, [name, value, ...].
                for (let i = 0; i < raw.length; i += 2) {
                    const key = raw[i].toLowerCase();
                    const e = h._map.get(key);
                    if (e) e[1].push(raw[i + 1]);
                    else h._map.set(key, [raw[i], [raw[i + 1]]]);
                }
                this._rawHeaders = null;
            } else if (this._bodyType) {
                h.set('content-type', this._bodyType);
            }
        }
        return this._headers;
    }
    clone() {
        if (this.bodyUsed) throw Object.assign(new TypeError('Body already used'), { code: 'ERR_BODY_ALREADY_USED' });
        const out = new Response(null, { status: this._status === 0 ? 200 : this._status, statusText: this._statusText, headers: this.headers });
        out._status = this._status;
        out._type = this._type;
        out._url = this._url;
        out._redirected = this._redirected;
        out._bodyState = cloneBody(this);
        return out;
    }
    get [Symbol.toStringTag]() { return 'Response'; }
    [Symbol.for('nodejs.util.inspect.custom')](depth, options, inspect) {
        return `Response (${this._bodyState.source === null ? 0 : 'body'}) ${inspect({ ok: this.ok, url: this.url, status: this.status, statusText: this.statusText, headers: this.headers.toJSON(), redirected: this.redirected }, options)}`;
    }
}
defineBody(Response.prototype);
// What the constructor sets only when it differs (most responses of a server keep them all): read from the prototype.
const kResponseDefaults = { _statusText: '', _rawHeaders: null, _type: 'default', _url: '', _redirected: false, _textBody: false, _bodyType: null };
for (const [name, value] of Object.entries(kResponseDefaults)) Object.defineProperty(Response.prototype, name, { value, writable: true, configurable: true });

/// A Response from what the HTTP client parsed, with no Headers object and no stream until a program asks for them
/// (fetch's hot path). `body` is an IncomingBody or null.
function responseFromNetwork(status, reason, rawHeaders, body, url, redirected) {
    return new NetworkResponse(status, reason, rawHeaders, body, url, redirected);
}
// (A constructor with Response's prototype, as ServerRequest. `_type`, `_textBody`, `_bodyType`: kResponseDefaults.)
function NetworkResponse(status, reason, rawHeaders, body, url, redirected) {
    this._status = status;
    this._statusText = reason;
    this._headers = null;
    this._rawHeaders = rawHeaders;
    this._url = url;
    this._redirected = redirected;
    this._bodyState = new BodyState(body);
}
NetworkResponse.prototype = Response.prototype;

module.exports = {
    Blob, File, FormData, Headers, Request, Response, requestFromServer, responseFromNetwork, IncomingBody, BodyState, extractBody,
    consumeBody, encodeMultipart,
    parseFormData, statusText,
};
