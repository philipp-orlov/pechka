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
/// The text of a body: a byte order mark at its start is not part of it.
const dec = (b) => text.decodeUtf8(b, b.length > 2 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0, b.length, false, false);
/// What `dec` gives for the bytes of this string.
const plain = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s).toWellFormed();
const codeError = (message, code) => Object.assign(new TypeError(message), { code });
const missing = () => codeError('Not enough arguments', 'ERR_MISSING_ARGS');
/// A promise of what `make(value)` gives or throws.
function settled(make, value) {
    try { return Promise.resolve(make(value)); } catch (e) { return Promise.reject(e); }
}

// ---- Blob and File ----
const kParts = Symbol('parts'), kText = Symbol('text');
function bytesOfPart(part) {
    if (typeof part === 'string') return enc(part);
    if (part instanceof Uint8Array) return new Uint8Array(part);
    if (part instanceof ArrayBuffer) return new Uint8Array(new Uint8Array(part));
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
    if (typeof type !== 'string' || type === '') return '';
    return kCanonicalType[type] || (/[^\x20-\x7e]/.test(type) ? '' : type.toLowerCase());
}

const copyOf = (b) => new Uint8Array(b);
/// A Blob of bytes that nobody else has.
function blobOwning(bytes) {
    const out = Object.create(Blob.prototype);
    out[kParts] = [bytes];
    out._size = bytes.length;
    out._type = '';
    return out;
}
const parseJson = (b) => JSON.parse(dec(b));

class Blob {
    constructor(parts, options) {
        if (parts === null || parts === undefined) parts = [];
        if (typeof parts !== 'object' || typeof parts[Symbol.iterator] !== 'function') throw codeError('new Blob() expects an Array', 'ERR_INVALID_ARG_TYPE');
        if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string') {
            // The common one of a single text, which is made into bytes when they are asked for.
            this[kParts] = null;
            this[kText] = parts[0];
            this._size = native.few.size(parts[0]) ?? enc(parts[0]).length;
            this._type = options === undefined || options === null ? '' : blobType(options.type);
            return;
        }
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
        this[kText] = '';
        this._size = size;
        this._type = options === undefined || options === null ? '' : blobType(options.type);
    }
    _bytesList() {
        if (this[kParts] === null) this[kParts] = [enc(this[kText])];
        return this[kParts];
    }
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
    text() { return this[kParts] === null ? Promise.resolve(plain(this[kText])) : settled(dec, this._bytes()); }
    image() { return new (require('bun/image').Image)(this, arguments[0]); }
    arrayBuffer() { return Promise.resolve(copyOf(this._bytes()).buffer); }
    bytes() { return Promise.resolve(copyOf(this._bytes())); }
    json() { return settled(parseJson, this._bytes()); }
    formData() { return settled((b) => parseFormData(b, this.type), this._bytes()); }
    stream() {
        const bytes = this._bytes();
        let sent = false;
        return new (require('web/streams').ReadableStream)({
            type: 'bytes',
            pull(c) {
                if (!sent && bytes.length) c._enqueue(bytes.slice());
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
        if (arguments.length < 2) throw codeError('new File(bits, name) expects at least 2 arguments', 'ERR_INVALID_ARG_TYPE');
        super(parts, options);
        this._name = String(name);
        this._lastModified = options && options.lastModified !== undefined ? Number(options.lastModified) || 0 : Date.now();
    }
    get name() { return this._name; }
    get lastModified() { return this._lastModified; }
    get [Symbol.toStringTag]() { return 'File'; }
}

// ---- FormData ----
/// The iterators of FormData and Headers: what is there when each is asked for. `next` of a kind gives the index of the next pair in `list()`.
function pairIterator(tag, listOf) {
    class PairIterator {
        #of;
        #kind;
        #at = 0;
        constructor(of, kind) {
            this.#of = of;
            this.#kind = kind;
        }
        next() {
            const list = listOf(this.#of), i = this.#at;
            if (i >= list.length) return { value: undefined, done: true };
            this.#at = i + 2;
            const kind = this.#kind;
            return { value: kind === 'entries' ? [list[i], list[i + 1]] : kind === 'keys' ? list[i] : list[i + 1], done: false };
        }
    }
    delete PairIterator.prototype.constructor;
    Object.setPrototypeOf(PairIterator.prototype, Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())));
    Object.defineProperty(PairIterator.prototype, Symbol.toStringTag, { value: tag, configurable: true });
    return PairIterator;
}

class FormData {
    constructor() {
        this._list = [];  // name, value, name, ...
    }
    _add(name, value, filename, count) {
        if (value instanceof Blob) {
            if (!(value instanceof File) || filename !== undefined)
                value = new File([value], filename !== undefined ? String(filename) : value instanceof File ? value.name : 'blob', { type: value.type });
        } else {
            if (count > 2 && filename !== undefined) throw new TypeError('Expected argument to be a Blob.');
            value = String(value);
        }
        this._list.push(name, value);
    }
    append(name, value, filename) {
        if (arguments.length < 2) throw missing();
        this._add(String(name), value, filename, arguments.length);
    }
    set(name, value, filename) {
        if (arguments.length < 2) throw missing();
        name = String(name);
        const list = this._list, i = this._find(name);
        this._add(name, value, filename, arguments.length);
        if (i < 0) return;
        const last = list.pop();
        list.pop();
        list[i + 1] = last;
        this._remove(name, i + 2);
    }
    _find(name) {
        const list = this._list;
        for (let i = 0; i < list.length; i += 2) if (list[i] === name) return i;
        return -1;
    }
    _remove(name, from) {
        const list = this._list;
        let to = from;
        for (let i = from; i < list.length; i += 2) {
            if (list[i] === name) continue;
            list[to] = list[i];
            list[to + 1] = list[i + 1];
            to += 2;
        }
        list.length = to;
    }
    get(name) {
        if (arguments.length === 0) throw missing();
        const i = this._find(String(name));
        return i < 0 ? null : this._list[i + 1];
    }
    getAll(name) {
        if (arguments.length === 0) throw missing();
        name = String(name);
        const list = this._list, out = [];
        for (let i = 0; i < list.length; i += 2) if (list[i] === name) out.push(list[i + 1]);
        return out;
    }
    has(name) {
        if (arguments.length === 0) throw missing();
        return this._find(String(name)) >= 0;
    }
    delete(name) {
        if (arguments.length === 0) throw missing();
        this._remove(String(name), 0);
    }
    get length() { return this._list.length / 2; }
    forEach(cb, thisArg) {
        if (typeof cb !== 'function') throw codeError('Cannot call callback on a non-function', 'ERR_INVALID_ARG_TYPE');
        const list = this._list;
        for (let i = 0; i < list.length; i += 2) cb.call(thisArg, list[i + 1], list[i], this);
    }
    keys() { return new FormDataIterator(this, 'keys'); }
    values() { return new FormDataIterator(this, 'values'); }
    entries() { return new FormDataIterator(this, 'entries'); }
    /// The values by name: an array where a name has several.
    toJSON() {
        const out = {}, list = this._list;
        for (let i = 0; i < list.length; i += 2) {
            const name = list[i], value = list[i + 1];
            if (!Object.hasOwn(out, name)) Object.defineProperty(out, name, { value, writable: true, enumerable: true, configurable: true });
            else if (Array.isArray(out[name])) out[name].push(value);
            else out[name] = [out[name], value];
        }
        return out;
    }
    static from(value) {
        const form = new FormData();
        addPairs(form, typeof value === 'string' ? value : dec(value instanceof Blob ? value._bytes() : bytesOfPart(value)));
        return form;
    }
    get [Symbol.toStringTag]() { return 'FormData'; }
}
Object.defineProperty(FormData.prototype, Symbol.iterator, { value: FormData.prototype.entries, writable: true, configurable: true });
const FormDataIterator = pairIterator('FormData Iterator', (form) => form._list);

const escaped = (s) => (/[\n\r"]/.test(s) ? s.replace(/\n/g, '%0A').replace(/\r/g, '%0D').replace(/"/g, '%22') : s);
function encodeMultipart(form) {
    const boundary = '----pechkaFormBoundary' + native.crypto.randomUUID();
    const list = form._list, parts = [];
    let s = '';  // the text since the last file
    for (let i = 0; i < list.length; i += 2) {
        const value = list[i + 1];
        s += `--${boundary}\r\nContent-Disposition: form-data; name="${escaped(list[i])}"`;
        if (typeof value === 'string') {
            s += '\r\n\r\n' + (/[\n\r]/.test(value) ? value.replace(/\r\n?|\n/g, '\r\n') : value) + '\r\n';
        } else {
            s += `; filename="${escaped(value.name)}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`;
            parts.push(enc(s), value._bytes());
            s = '\r\n';
        }
    }
    parts.push(enc(s + `--${boundary}--\r\n`));
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    return { bytes: concat(parts, total), type: `multipart/form-data; boundary=${boundary}` };
}

function addPairs(form, body) {
    const list = text.formPairs(body);
    for (let i = 0; i < list.length; i++) form._list.push(list[i]);
}
const notForm = () => codeError("Can't decode form data from body because of incorrect MIME type/boundary", 'ERR_FORMDATA_PARSE_ERROR');
function parseFormData(bytes, contentType) {
    const type = contentType || '';
    const form = new FormData();
    if (/^application\/x-www-form-urlencoded/i.test(type)) {
        addPairs(form, dec(bytes));
        return form;
    }
    const m = /^multipart\/form-data.*?boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
    if (m === null) throw notForm();
    // name, value (a string, or where the bytes of the file are), file name, type, name, ...
    const list = text.parseMultipart(bytes, m[1] || m[2].trim());
    if (typeof list === 'string') throw codeError('FormData parse error ' + list, 'ERR_FORMDATA_PARSE_ERROR');
    for (let i = 0; i < list.length; i += 5) {
        const name = list[i], start = list[i + 1], file = list[i + 3];
        if (file === null) { form._list.push(name, start); continue; }
        const f = new File([], file, { type: '' });
        const part = bytes.slice(start, list[i + 2]);
        f[kParts] = [part];
        f._size = part.length;
        // The type it came with; the one of its extension where that says nothing.
        const type = /[^\x20-\x7e]/.test(list[i + 4]) ? '' : list[i + 4].toLowerCase();
        const byName = type === '' || type.startsWith('application/octet-stream') ? require('bun/mime').mimeOf(file) : 'application/octet-stream';
        f._type = byName === 'application/octet-stream' ? type : byName;
        form._list.push(name, f);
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
    if (!tokenRe.test(name)) throw new TypeError(`Invalid header name: '${name}'`);
}
function checkValue(name, value) {
    if (/[\0\r\n\u0100-\uffff]/.test(value)) throw new TypeError(`Header '${name}' has invalid value`);
}

class Headers {
    constructor(init) {
        this._map = new Map();  // lower-case name -> value; `set-cookie` -> its values
        this._sorted = null;    // name, value, name, ... as an iteration gives them, until a change
        this._guard = 'none';
        if (init === undefined) return;
        if (init instanceof Headers) {
            for (const [k, v] of init._map) this._map.set(k, typeof v === 'string' ? v : v.slice());
        } else if (typeof init === 'object' && init !== null) {
            if (typeof init[Symbol.iterator] === 'function') {
                for (const pair of init) {
                    if (typeof pair !== 'object' || pair === null) throw codeError('Value is not a sequence', 'ERR_INVALID_ARG_TYPE');
                    const p = Array.from(pair);
                    if (p.length !== 2) throw new TypeError('Header sub-sequence must contain exactly two items');
                    this.append(p[0], p[1]);
                }
            } else {
                for (const k of Object.keys(init)) this.append(k, init[k]);
            }
        } else {
            const { codes } = require('internal/errors');
            throw codes.ERR_INVALID_ARG_TYPE('init', ['Headers', 'Array', 'Object'], init);
        }
    }
    _change() {
        if (this._guard === 'immutable') throw new TypeError('Headers are immutable');
        this._sorted = null;
    }
    append(name, value) {
        if (arguments.length < 2) throw missing();
        if (typeof name !== 'string') name = String(name);
        value = normalizeValue(value);
        const key = keyOf(name);
        checkValue(name, value);
        this._change();
        this._add(key, value);
    }
    /// A line more, its name in lower case and checked.
    _add(key, value) {
        const map = this._map, old = map.get(key);
        if (key === 'set-cookie') {
            if (old === undefined) map.set(key, [value]);
            else old.push(value);
        } else {
            map.set(key, old === undefined ? value : old + (key === 'cookie' ? '; ' : ', ') + value);
        }
    }
    set(name, value) {
        if (arguments.length < 2) throw missing();
        if (typeof name !== 'string') name = String(name);
        value = normalizeValue(value);
        const key = keyOf(name);
        checkValue(name, value);
        this._change();
        this._map.set(key, key === 'set-cookie' ? [value] : value);
    }
    delete(name) {
        if (arguments.length === 0) throw missing();
        const key = keyOf(typeof name === 'string' ? name : String(name));
        this._change();
        this._map.delete(key);
    }
    get(name) {
        if (arguments.length === 0) throw missing();
        const value = this._map.get(keyOf(typeof name === 'string' ? name : String(name)));
        return value === undefined ? null : typeof value === 'string' ? value : value.join(', ');
    }
    getSetCookie() { const e = this._map.get('set-cookie'); return e ? e.slice() : []; }
    getAll(name) {
        if (arguments.length === 0) throw missing();
        if (String(name).toLowerCase() !== 'set-cookie') throw new TypeError('Only "set-cookie" is supported.');
        return this.getSetCookie();
    }
    has(name) {
        if (arguments.length === 0) throw missing();
        return this._map.has(keyOf(typeof name === 'string' ? name : String(name)));
    }
    get count() {
        const cookies = this._map.get('set-cookie');
        return this._map.size + (cookies === undefined ? 0 : cookies.length - 1);
    }
    /// The lines sorted by name, as Bun; its set-cookie lines come last.
    _lines() {
        if (this._sorted !== null) return this._sorted;
        const map = this._map, keys = [...map.keys()], out = [];
        if (keys.length > 1) keys.sort();
        for (let i = 0; i < keys.length; i++) if (keys[i] !== 'set-cookie') out.push(keys[i], map.get(keys[i]));
        const cookies = map.get('set-cookie');
        if (cookies !== undefined) for (let i = 0; i < cookies.length; i++) out.push('set-cookie', cookies[i]);
        return this._sorted = out;
    }
    entries() { return new HeadersIterator(this, 'entries'); }
    keys() { return new HeadersIterator(this, 'keys'); }
    values() { return new HeadersIterator(this, 'values'); }
    forEach(cb, thisArg) {
        if (typeof cb !== 'function') throw codeError('Cannot call callback on a non-function', 'ERR_INVALID_ARG_TYPE');
        for (let i = 0, list; i < (list = this._lines()).length; i += 2) cb.call(thisArg, list[i + 1], list[i], this);
    }
    toJSON() {
        const o = {}, list = this._lines();
        for (let i = 0; i < list.length; i += 2) {
            const k = list[i], v = list[i + 1];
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
Object.defineProperty(Headers.prototype, Symbol.iterator, { value: Headers.prototype.entries, writable: true, configurable: true });
const HeadersIterator = pairIterator('Headers Iterator', (headers) => headers._lines());
/// Headers of the lines that a parser made: name, value, name, ...
function headersOfLines(raw) {
    const h = new Headers();
    for (let i = 0; i < raw.length; i += 2) h._add(raw[i].toLowerCase(), raw[i + 1]);
    return h;
}

// ---- the body ----
/// What a body is made of, from what a program gave: { source, type, length } with source a Uint8Array, a Blob or a
/// ReadableStream (or null).
function extractBody(init, keepalive) {
    if (init === null || init === undefined) return { source: null, type: null };
    // A string gets no content-type in Bun's headers (Bun.serve sends text/plain;charset=utf-8 for it): `text`.
    if (typeof init === 'string') return { source: enc(init), type: null, text: true };
    if (init instanceof URLSearchParamsClass()) return { source: enc(init.toString()), type: 'application/x-www-form-urlencoded;charset=UTF-8' };
    if (init instanceof ArrayBuffer || ArrayBuffer.isView(init)) return { source: bytesOfPart(init), type: null };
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
    // An array is taken as the parts of a Blob, as in Bun.
    if (Array.isArray(init)) return { source: new Blob(init), type: null };
    return { source: enc(init + ''), type: null, text: true };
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
                for (const chunk of self.chunks) if (chunk.length) c._enqueue(chunk);
                self.chunks = [];
                if (self.done) c.close();
                else self.controller = c;
            },
            cancel() { self.controller = null; self.exchange.cancel(); },
        });
    }
}

/// What extractBody gives for a string, which a BodyState keeps as it is.
const kTextBody = { source: null, type: null, text: true };
class BodyState {
    constructor(source) {
        this._src = source;
        this._text = null;  // a string body that nobody asked the bytes of yet (see `source`)
        this.stream = null;
        this.used = false;
        this.shared = false;  // a clone has the same bytes
        this.type = null;     // of what the bytes were made from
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
                            if (data.length) c._enqueue(bytes === null ? data : data.slice());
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

const kNoBytes = new Uint8Array(0);
/// The bytes of a body that is here, or a promise of them; `obj` is a body from now on that was used.
function takeBody(obj) {
    const b = obj != null ? obj._bodyState : null;
    if (!b || (b._text === null && b._src === null)) return kNoBytes;
    if (b.used || (b.stream !== null && require('web/streams').isDisturbed(b.stream))) throw codeError('Body already used', 'ERR_BODY_ALREADY_USED');
    if (b.stream !== null && b.stream.locked) throw codeError('Invalid state: ReadableStream is locked', 'ERR_INVALID_STATE');
    const src = b.source;
    b.used = true;
    if (src instanceof IncomingBody && b.stream === null) return src.done ? src.joined() : src.all();
    if (b.stream !== null || isStream(src)) {
        if (!(src instanceof Uint8Array || src instanceof Blob)) return readAll(b.stream !== null ? b.stream : src);
        require('web/streams').finish(b.stream);  // (made for `body`, and nobody read it)
    }
    // The bytes go to the program: those that a blob or a clone has too are copied.
    return src instanceof Blob ? copyOf(src._bytes()) : b.shared ? copyOf(src) : src;
}
/// A promise of what `make` gives of the bytes of a body.
function readBody(obj, make) {
    try {
        const bytes = takeBody(obj);
        return bytes instanceof Uint8Array ? Promise.resolve(make(bytes)) : bytes.then(make);
    } catch (e) {
        return Promise.reject(e);
    }
}
/// The text of a body that is a string nobody asked the bytes of: undefined for any other. It was used then.
function takeText(obj) {
    const b = obj != null ? obj._bodyState : null;
    if (!b || b._text === null || b.used || b.stream !== null) return undefined;
    b.used = true;
    return plain(b._text);
}
const consumeBody = (obj) => readBody(obj, (b) => b);

function mimeOf(obj) {
    const t = obj.headers.get('content-type');
    return t === null ? '' : t;
}

const toArrayBuffer = (b) => b.buffer.byteLength === b.byteLength && b.byteOffset === 0 ? b.buffer : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

function defineBody(proto) {
    Object.defineProperty(proto, 'body', Object.getOwnPropertyDescriptor(bodyMixin, 'body'));
    Object.defineProperty(proto, 'bodyUsed', Object.getOwnPropertyDescriptor(bodyMixin, 'bodyUsed'));
    const methods = {
        arrayBuffer() { return readBody(this, toArrayBuffer); },
        bytes() { return readBody(this, (b) => b); },
        text() {
            const s = takeText(this);
            return s !== undefined ? Promise.resolve(s) : readBody(this, dec);
        },
        json() {
            const s = takeText(this);
            return s !== undefined ? settled(JSON.parse, s) : readBody(this, parseJson);
        },
        blob() {
            const b = this._bodyState, stream = !b || isStream(b.source);
            return readBody(this, (bytes) => {
                // (With no type of its own, a body that is no stream is text for Bun.)
                const type = mimeOf(this) || (stream || bytes.length === 0 ? '' : 'text/plain;charset=utf-8');
                const blob = new Blob([], { type });
                blob[kParts] = [bytes];
                blob._size = bytes.length;
                return blob;
            });
        },
        formData() { return readBody(this, (b) => parseFormData(b, mimeOf(this))); },
    };
    for (const name of Object.keys(methods)) Object.defineProperty(proto, name, { value: methods[name], writable: true, enumerable: true, configurable: true });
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
            let given = input;
            if (typeof input === 'object' && input !== null && !(input instanceof URLClass)) {
                // An object with what `init` has and a `url`, as in Bun.
                if (input.url !== undefined || input.toString === Object.prototype.toString) {
                    if (!input.url) throw new TypeError("Failed to construct 'Request': url is required.");
                    given = input.url;
                    init = init ? Object.assign({}, input, init) : input;
                }
            } else if (typeof input !== 'string' && !(input instanceof URLClass)) {
                throw new TypeError(`Failed to construct 'Request': expected non-empty string or object, got ${typeof input}`);
            }
            given = given instanceof URLClass ? given.href : String(given);
            if (given === '') throw new TypeError("Failed to construct 'Request': url is required.");
            let parsed;
            try {
                parsed = new URLClass(given);
            } catch {
                throw codeError(`Failed to construct 'Request': Invalid URL "${given}"`, 'ERR_INVALID_URL');
            }
            url = parsed.href;
            this._parsedUrl = parsed;  // for fetch, which reads its parts (a copy the program cannot change)
        }
        init = init || {};
        let method = init.method !== undefined && init.method !== null ? String(init.method) : base ? base.method : 'GET';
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
        this._credentials = init.credentials || (base ? base.credentials : 'include');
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
            const isText = typeof body === 'string', extracted = isText ? kTextBody : extractBody(body, this._keepalive);
            this._bodyState = new BodyState(extracted.source);
            if (isText) this._bodyState._text = body;
            this._bodyState.type = extracted.type;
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
                host = rawHost(this._rawHeaders) ?? host;
            }
            this._url = `${this._scheme}://${host}${this._target}`;
        }
        return this._url;
    }
    get method() { return this._method; }
    get headers() {
        if (this._headers === null) {
            // A request the server made: its headers become an object when asked for.
            this._headers = headersOfLines(rawHeaderList(this));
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
        if (this.bodyUsed || (this._bodyState && this._bodyState.stream !== null && this._bodyState.stream.locked)) throw codeError('Body is disturbed or locked', 'ERR_BODY_ALREADY_USED');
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
    _redirect: 'follow', _keepalive: false, _cache: 'default', _credentials: 'include', _mode: 'cors',
    _referrer: 'about:client', _integrity: '', _duplex: undefined, _extra: undefined, _signal: null, _ip: undefined, _id: undefined, _served: undefined,
};
for (const [name, value] of Object.entries(kRequestDefaults)) Object.defineProperty(Request.prototype, name, { value, writable: true, configurable: true });
/// The Host header in the lines of a request the server made (no list of them is made for it).
function rawHost(raw) {
    if (typeof raw !== 'string') {
        for (let i = 0; i < raw.length; i += 2) if (raw[i].length === 4 && raw[i].toLowerCase() === 'host') return raw[i + 1];
        return undefined;
    }
    for (let at = 0; ;) {
        const name = raw.indexOf('\n', at);
        if (name < 0) return undefined;
        const end = raw.indexOf('\n', name + 1);
        if (name - at === 4 && raw.slice(at, name).toLowerCase() === 'host') return raw.slice(name + 1, end < 0 ? raw.length : end);
        if (end < 0) return undefined;
        at = end + 1;
    }
}
/// The header lines of a request the server made, as [name, value, name, ...]: the server gives them as that list or
/// as one string with a line feed between the items, which is split here once.
function rawHeaderList(request) {
    let raw = request._rawHeaders;
    if (typeof raw === 'string') raw = request._rawHeaders = raw === '' ? [] : raw.split('\n');
    return raw;
}
/// A Request from what the server parsed, with nothing checked or built until asked for (Bun.serve's hot path).
/// `url` is the whole URL, or null with `scheme` and `target` given: the URL is then made when `url` is read.
function requestFromServer(url, method, rawHeaders, body, scheme, target, id, params) {
    if (params !== undefined) return new RouteRequest(url, method, rawHeaders, body, scheme, target, id, params);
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
/// The request of a route of Bun.serve, with the parts of its path and its cookies.
function RouteRequest(url, method, rawHeaders, body, scheme, target, id, params) {
    this._url = url;
    this._scheme = scheme;
    this._target = target;
    this._method = method;
    this._headers = null;
    this._rawHeaders = rawHeaders;
    this._bodyState = body === null ? null : new BodyState(body);
    this._id = id;
    this._params = params;
    this._cookies = null;  // a CookieMap, once the handler asked for it: the answer sends what changed in it
}
RouteRequest.prototype = Object.create(Request.prototype, {
    params: { get() { return this._params; }, enumerable: true, configurable: true },
    cookies: {
        get() { return this._cookies !== null ? this._cookies : (this._cookies = new (require('bun/cookie').CookieMap)(this.headers.get('cookie'))); },
        enumerable: true, configurable: true,
    },
    [Symbol.toStringTag]: { value: 'BunRequest', configurable: true },
});

function cloneBody(obj) {
    const b = obj._bodyState;
    if (!b || b.source === null) return new BodyState(null);
    if (isStream(b.source) || b.source instanceof IncomingBody || b.stream !== null) {
        const [a, c] = obj.body.tee();
        b.stream = a;
        b.source = a;
        return new BodyState(c);
    }
    const out = new BodyState(b._src);
    out._text = b._text;
    out.shared = b.shared = true;
    return out;
}

// ---- Response ----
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
        const status = init.status !== undefined ? Math.trunc(Number(init.status)) || 0 : 200;
        if ((status < 200 || status > 599) && status !== 101)
            throw new RangeError(`The status provided (${status}) must be 101 or in the range of [200, 599]`);
        this._status = status;
        if (init.statusText !== undefined) this._statusText = String(init.statusText);
        // Without init.headers the Headers object is made when first asked for (most responses never are, on a server).
        this._headers = init.headers === undefined ? null : new Headers(init.headers);
        // (`_statusText`, `_rawHeaders`, `_type`, `_url`, `_redirected`, `_textBody`, `_bodyType`: kResponseDefaults.)
        if (typeof body === 'string') {
            const state = new BodyState(null);
            state._text = body;
            this._bodyState = state;
            if (body !== '') this._textBody = true;  // Bun sends no content-type for an empty string
            return;
        }
        const extracted = extractBody(body);
        this._bodyState = new BodyState(extracted.source);
        this._bodyState.type = extracted.type;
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
    static redirect(url, init) {
        // (A status, or what the constructor takes: a wrong status in it is 302, as in Bun.)
        const whole = typeof init === 'object' && init !== null;
        let status = whole ? init.status : init ?? 302;
        if (!redirectStatus.has(Number(status))) {
            if (!whole) throw new RangeError("Failed to execute 'redirect' on 'Response': Invalid status code");
            status = 302;
        }
        // An absolute URL is normalized; a relative one is kept as given, as Bun does (a server's own paths).
        let location = String(url);
        try { location = new (require('web/url').URL)(location).href; } catch {}
        const headers = new Headers(whole ? init.headers : undefined);
        headers.set('location', location);
        return new Response(null, { status: Number(status), statusText: whole ? init.statusText : undefined, headers });
    }
    static json(data, init) {
        const s = JSON.stringify(data);
        if (s === undefined) throw new TypeError('Value is not JSON serializable');
        if (typeof init === 'number') init = { status: init };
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
            const raw = this._rawHeaders;
            // A response from the network: its header lines as the client parsed them, [name, value, ...].
            this._headers = headersOfLines(raw || []);
            this._rawHeaders = null;
            if (!raw && this._bodyType) this._headers.set('content-type', this._bodyType);
        }
        return this._headers;
    }
    clone() {
        if (this.bodyUsed || (this._bodyState && this._bodyState.stream !== null && this._bodyState.stream.locked)) throw codeError('Body is disturbed or locked', 'ERR_BODY_ALREADY_USED');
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
    parseFormData, statusText, toArrayBuffer, blobOwning,
};
