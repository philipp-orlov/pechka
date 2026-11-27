// Bun.CryptoHasher, Bun.SHA1 .. Bun.SHA512_256, Bun.MD4, Bun.MD5, Bun.sha, and the parts of Bun.hash whose values are
// standard (crc32, adler32), on OpenSSL through node:crypto (match-bun.md T13-06). Bun.hash itself (wyhash) and its
// other members need Bun's own outputs to check against: they throw until then.
'use strict';

const crypto = require('node/crypto');

// Bun's names to OpenSSL's.
const kNames = {
    'blake2b256': 'BLAKE2b256', 'blake2b512': 'BLAKE2b512', 'md4': 'md4', 'md5': 'md5', 'ripemd160': 'ripemd160',
    'sha1': 'sha1', 'sha224': 'sha224', 'sha256': 'sha256', 'sha384': 'sha384', 'sha512': 'sha512',
    'sha512-224': 'sha512-224', 'sha512-256': 'sha512-256', 'sha3-224': 'sha3-224', 'sha3-256': 'sha3-256',
    'sha3-384': 'sha3-384', 'sha3-512': 'sha3-512', 'shake128': 'shake128', 'shake256': 'shake256',
};

function bytesOf(data) {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (data && typeof data === 'object' && typeof data._bytes === 'function') return data._bytes();  // a Blob
    throw new TypeError('Expected a string, TypedArray, ArrayBuffer or Blob');
}

/// A digest as Bun gives it: a Buffer, an encoded string, or written into a TypedArray it was given.
function output(buffer, encodingOrTarget) {
    if (encodingOrTarget === undefined) return buffer;
    if (typeof encodingOrTarget === 'string') return buffer.toString(encodingOrTarget);
    if (ArrayBuffer.isView(encodingOrTarget)) {
        const target = new Uint8Array(encodingOrTarget.buffer, encodingOrTarget.byteOffset, encodingOrTarget.byteLength);
        if (target.length < buffer.length) throw new TypeError(`TypedArray must be at least ${buffer.length} bytes`);
        target.set(buffer);
        return encodingOrTarget;
    }
    throw new TypeError('Expected an encoding or a TypedArray');
}

class CryptoHasher {
    constructor(algorithm, hmacKey) {
        const name = kNames[String(algorithm).toLowerCase()];
        if (!name) throw new TypeError(`Unsupported algorithm "${algorithm}"`);
        this._algorithm = String(algorithm).toLowerCase();
        try {
            this._hash = hmacKey === undefined ? crypto.createHash(name) : crypto.createHmac(name, typeof hmacKey === 'string' ? hmacKey : bytesOf(hmacKey));
        } catch {
            throw new TypeError(`Unsupported algorithm "${algorithm}"`);
        }
        this._hmac = hmacKey !== undefined;
    }
    static get algorithms() { return Object.keys(kNames); }
    static hash(algorithm, data, encodingOrTarget) { return new CryptoHasher(algorithm).update(data).digest(encodingOrTarget); }
    get algorithm() { return this._algorithm; }
    get byteLength() {
        if (this._length === undefined) this._length = crypto.createHash(kNames[this._algorithm]).digest().length;
        return this._length;
    }
    update(data, encoding) {
        if (!this._hash) throw new Error('CryptoHasher was already digested');
        this._hash.update(typeof data === 'string' ? Buffer.from(data, encoding || 'utf8') : bytesOf(data));
        return this;
    }
    digest(encodingOrTarget) {
        if (!this._hash) throw new Error('CryptoHasher was already digested');
        const d = this._hash.digest();
        this._hash = null;
        return output(d, encodingOrTarget);
    }
    copy() {
        if (this._hmac) throw new Error('HMAC CryptoHasher cannot be copied');
        if (!this._hash) throw new Error('CryptoHasher was already digested');
        const c = Object.create(CryptoHasher.prototype);
        c._algorithm = this._algorithm;
        c._hash = this._hash.copy();
        c._hmac = false;
        return c;
    }
}

/// Bun.SHA256 and the like: a hasher of one algorithm, with a static hash.
function fixed(algorithm, label) {
    const C = class {
        constructor() { this._h = new CryptoHasher(algorithm); }
        static hash(data, encodingOrTarget) { return CryptoHasher.hash(algorithm, data, encodingOrTarget); }
        static get byteLength() { return crypto.createHash(kNames[algorithm]).digest().length; }
        get byteLength() { return this._h.byteLength; }
        update(data, encoding) { this._h.update(data, encoding); return this; }
        digest(encodingOrTarget) { return this._h.digest(encodingOrTarget); }
    };
    Object.defineProperty(C, 'name', { value: label });
    return C;
}

function adler32(data) {
    const bytes = typeof data === 'string' ? Buffer.from(data) : bytesOf(data);
    let a = 1, b = 0;
    for (let i = 0; i < bytes.length;) {
        // 5552: the most bytes before the sums could pass 2^32 (zlib's NMAX).
        const end = Math.min(bytes.length, i + 5552);
        for (; i < end; i++) { a += bytes[i]; b += a; }
        a %= 65521;
        b %= 65521;
    }
    return ((b << 16) | a) >>> 0;
}
function crc32(data, seed = 0) {
    const bytes = typeof data === 'string' ? Buffer.from(data) : bytesOf(data);
    return native.zip.crc32(bytes, seed >>> 0);
}

function notYet(name) {
    return () => { throw require('internal/errors').notImplemented(`Bun.hash${name ? '.' + name : ''} (its values are checked against Bun first)`); };
}
const hash = notYet('');
hash.crc32 = crc32;
hash.adler32 = adler32;
for (const name of ['wyhash', 'cityHash32', 'cityHash64', 'xxHash32', 'xxHash64', 'xxHash3', 'murmur32v3', 'murmur32v2', 'murmur64v2', 'rapidhash'])
    hash[name] = notYet(name);

module.exports = {
    CryptoHasher,
    SHA1: fixed('sha1', 'SHA1'), SHA224: fixed('sha224', 'SHA224'), SHA256: fixed('sha256', 'SHA256'),
    SHA384: fixed('sha384', 'SHA384'), SHA512: fixed('sha512', 'SHA512'), SHA512_256: fixed('sha512-256', 'SHA512_256'),
    MD4: fixed('md4', 'MD4'), MD5: fixed('md5', 'MD5'),
    sha: (data, encodingOrTarget) => CryptoHasher.hash('sha512-256', data, encodingOrTarget),
    hash,
};
