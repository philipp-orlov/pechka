// Smaller members of Bun (match-bun.md T13-09): the readableStreamTo* readers, ArrayBufferSink, concatArrayBuffers,
// allocUnsafe, deepMatch, indexOfLine, mmap, randomUUIDv5, Bun.dns, and a few constants.
'use strict';

const chunksOf = async (stream) => require('web/streams').chunksOf(stream);
const isBytes = (c) => ArrayBuffer.isView(c) || c instanceof ArrayBuffer || c instanceof SharedArrayBuffer;
const bytesOf = (c) => (typeof c === 'string' ? Buffer.from(c) : c instanceof ArrayBuffer || c instanceof SharedArrayBuffer ? new Uint8Array(c)
    : ArrayBuffer.isView(c) ? new Uint8Array(c.buffer, c.byteOffset, c.byteLength) : Buffer.from(String(c)));

function concatArrayBuffers(parts, maxLength, asUint8Array) {
    if (parts !== null && !Array.isArray(parts)) throw new TypeError('Bun.concatArrayBuffers() expects an array of ArrayBuffers and typed arrays');
    const most = typeof maxLength === 'number' ? maxLength : Infinity;
    if (!(most >= 0)) throw new RangeError('Bun.concatArrayBuffers() expects maxLength to be a number >= 0');
    parts ??= [];
    for (let i = 0; i < parts.length; i++) if (!isBytes(parts[i])) throw new TypeError('Expected an ArrayBuffer or a typed array');
    return concat(parts, most, Boolean(asUint8Array));
}

function concat(parts, maxLength = Infinity, asUint8Array = false) {
    const list = [];
    for (let i = 0; i < parts.length; i++) list.push(parts[i] instanceof Uint8Array ? parts[i] : bytesOf(parts[i]));
    let total = 0;
    for (const p of list) total += p.length;
    total = Math.min(total, maxLength);
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of list) {
        if (at >= total) break;
        const take = Math.min(p.length, total - at);
        out.set(take === p.length ? p : p.subarray(0, take), at);
        at += take;
    }
    return asUint8Array ? out : out.buffer;
}

const readableStreamToArray = (s) => chunksOf(s);
const readableStreamToBytes = async (s) => concat(await chunksOf(s), Infinity, true);
const readableStreamToArrayBuffer = async (s) => concat(await chunksOf(s));
const readableStreamToText = async (s) => {
    const chunks = await chunksOf(s);
    if (chunks.every((c) => typeof c === 'string')) return chunks.join('');
    return new TextDecoder().decode(concat(chunks, Infinity, true));
};
const readableStreamToJSON = async (s) => JSON.parse(await readableStreamToText(s));
const readableStreamToBlob = async (s) => new Blob(await chunksOf(s));
const readableStreamToFormData = (s, boundary) => new Response(s, {
    headers: { 'content-type': boundary ? `multipart/form-data; boundary=${boundary}` : 'application/x-www-form-urlencoded' },
}).formData();

class ArrayBufferSink {
    constructor() {
        this._chunks = [];
        this._asUint8Array = false;
        this._stream = false;
    }
    start(options = {}) {
        this._asUint8Array = Boolean(options.asUint8Array);
        this._stream = Boolean(options.stream);
        this._chunks = [];
    }
    write(chunk) {
        const b = bytesOf(chunk);
        this._chunks.push(Uint8Array.from(b));
        return b.length;
    }
    _take() {
        const out = concat(this._chunks, Infinity, this._asUint8Array);
        this._chunks = [];
        return out;
    }
    flush() { return this._stream ? this._take() : this._chunks.reduce((n, c) => n + c.length, 0); }
    end() { return this._take(); }
}

function deepMatch(subset, object) {
    if (subset === null || typeof subset !== 'object' || object === null || typeof object !== 'object')
        throw new TypeError('Expected 2 objects to match');
    const match = (a, b) => {
        if (Object.is(a, b)) return true;
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
        if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
        if (a instanceof RegExp || b instanceof RegExp) return String(a) === String(b);
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => match(x, b[i]));
        for (const k of Object.keys(a)) if (!(k in b) || !match(a[k], b[k])) return false;
        return true;
    };
    return match(subset, object);
}

function indexOfLine(buffer, offset = 0) {
    const b = buffer instanceof Uint8Array ? buffer : isBytes(buffer) ? bytesOf(buffer) : undefined;
    if (b === undefined) throw require('internal/errors').makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'buffer must be an ArrayBuffer or ArrayBufferView');
    const from = Math.max(0, Math.trunc(offset) || 0);
    return from < b.length ? Uint8Array.prototype.indexOf.call(b, 10, from) : -1;
}

/// Bun.mmap: the file itself as bytes; what is written to them goes to the file, unless `shared` is false.
function mmap(path, options) {
    const bad = (message) => require('internal/errors').makeError(TypeError, 'ERR_INVALID_ARG_TYPE', message);
    if (typeof path !== 'string') throw bad('path must be a string');
    if (options !== undefined && options !== null && typeof options !== 'object') throw bad('MMapOptions must be an object');
    const { shared = true, sync = false, offset = 0, size } = options || {};
    for (const [name, n] of [['offset', offset], ['size', size === undefined || size === null ? 0 : size]])
        if (typeof n !== 'number' || !(n >= 0) || !Number.isSafeInteger(Math.trunc(n))) throw bad(`${name} must be a non-negative integer`);
    const made = native.fs.mmap(path, Boolean(shared), Boolean(sync), Math.trunc(offset), size);
    if (made instanceof Uint8Array) return made;
    const opening = typeof made === 'number';
    throw require('internal/errors').uvException(opening ? made : made[0], opening ? 'open' : 'mmap', opening ? path : undefined);
}

const kNamespaces = {
    dns: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', url: '6ba7b811-9dad-11d1-80b4-00c04fd430c8',
    oid: '6ba7b812-9dad-11d1-80b4-00c04fd430c8', x500: '6ba7b814-9dad-11d1-80b4-00c04fd430c8',
};
function randomUUIDv5(name, namespace, encoding) {
    const ns = kNamespaces[namespace] || namespace;
    let nsBytes;
    if (typeof ns === 'string') {
        const hex = ns.replace(/-/g, '');
        if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new TypeError('Invalid namespace UUID');
        nsBytes = Buffer.from(hex, 'hex');
    } else {
        nsBytes = bytesOf(ns);
    }
    const hash = require('node/crypto').createHash('sha1').update(nsBytes).update(bytesOf(name)).digest();
    const b = Buffer.from(hash.subarray(0, 16));
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;
    if (encoding === 'buffer') return b;
    if (encoding === 'base64' || encoding === 'base64url') return b.toString(encoding);
    const h = b.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let bunDns = null;
function dnsObject() {
    if (bunDns) return bunDns;
    const nodeDns = require('node/dns');
    const p = nodeDns.promises;
    bunDns = {
        ADDRCONFIG: nodeDns.ADDRCONFIG, ALL: nodeDns.ALL, V4MAPPED: nodeDns.V4MAPPED,
        lookup: async (hostname, options = {}) => (await p.lookup(hostname, { family: options.family, all: true }))
            .map((a) => ({ address: a.address, family: a.family, ttl: 0 })),
        lookupService: p.lookupService, getServers: nodeDns.getServers, setServers: nodeDns.setServers,
        prefetch() {},
        getCacheStats: () => ({ cacheHitsCompleted: 0, cacheHitsInflight: 0, cacheMisses: 0, size: 0, errors: 0, totalCount: 0 }),
    };
    for (const k of ['resolve', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr',
        'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse']) bunDns[k] = p[k] || (() => Promise.reject(new Error(`${k} is not supported`)));
    return bunDns;
}

module.exports = {
    readableStreamToArray, readableStreamToBytes, readableStreamToArrayBuffer, readableStreamToText, readableStreamToJSON,
    readableStreamToBlob, readableStreamToFormData, ArrayBufferSink, concatArrayBuffers,
    allocUnsafe: (n) => native.allocUnsafe(n), deepMatch, indexOfLine, mmap, randomUUIDv5, dnsObject,
};
