// Bun.CryptoHasher, Bun.SHA1 .. Bun.SHA512_256, Bun.MD4, Bun.MD5 and Bun.sha on OpenSSL through node:crypto; Bun.hash
// and its members on libcore's libhash (the same values as Bun 1.4.5) (match-bun.md T13-06).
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
    if (typeof data === 'string' || data instanceof Uint8Array) return data;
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
        this._hash.update(typeof data === 'string' ? data : bytesOf(data), encoding);
        return this;
    }
    digest(encodingOrTarget) {
        if (!this._hash) throw new Error('CryptoHasher was already digested');
        const text = encodingOrTarget === 'hex' || encodingOrTarget === 'base64';
        const d = this._hash.digest(text ? encodingOrTarget : undefined);
        this._hash = null;
        return text ? d : output(d, encodingOrTarget);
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

/// A seed as Bun 1.4.5 reads it, as two 32-bit halves: a BigInt's low 64 bits; a number cut toward zero, a negative
/// one wrapped, 2^64 and above the largest, NaN and below -2^63 zero; anything else 0. xxHash3 keeps the low 32 bits.
const kNoSeed = [0, 0];
function seedHalves(seed, bits) {
    if (seed === undefined) return kNoSeed;  // the common case, without BigInt arithmetic
    let big = 0n;
    if (typeof seed === 'bigint') big = BigInt.asUintN(64, seed);
    else if (typeof seed === 'number' && seed === seed) {
        if (seed >= 18446744073709551616) big = 0xffffffffffffffffn;
        else if (seed >= -9223372036854775808) big = BigInt.asUintN(64, BigInt(Math.trunc(seed)));
    }
    if (bits === 32) big &= 0xffffffffn;
    return [Number(big & 0xffffffffn), Number(big >> 32n)];
}
function hashFn(kind, name, seedBits) {
    const f = function (data, seed) {
        const halves = seedHalves(seed, seedBits);
        return native.hash(kind, typeof data === 'string' || ArrayBuffer.isView(data) ? data : bytesOf(data), halves[0], halves[1]);  // the native reads a view in place
    };
    Object.defineProperty(f, 'name', { value: name });
    Object.defineProperty(f, 'length', { value: 1 });
    return f;
}

// As Bun 1.4.5: crc32 goes on from a seed (the crc of what came before); adler32 and cityHash32 take none.
const crc32 = (data, seed = undefined) => native.zip.crc32(typeof data === 'string' ? data : bytesOf(data), seedHalves(seed, 32)[0]);

const wyhash = hashFn(0, 'wyhash');
const hash = function hash(data, seed) { return wyhash(data, seed); };
hash.wyhash = wyhash;
hash.xxHash32 = hashFn(1, 'xxHash32');
hash.xxHash64 = hashFn(2, 'xxHash64');
hash.xxHash3 = hashFn(3, 'xxHash3', 32);
hash.murmur32v3 = hashFn(4, 'murmur32v3');
hash.murmur32v2 = hashFn(5, 'murmur32v2');
hash.murmur64v2 = hashFn(6, 'murmur64v2');
hash.cityHash32 = hashFn(7, 'cityHash32');
hash.cityHash64 = hashFn(8, 'cityHash64');
hash.rapidhash = hashFn(9, 'rapidhash');
hash.crc32 = crc32;
hash.adler32 = adler32;

module.exports = {
    CryptoHasher,
    SHA1: fixed('sha1', 'SHA1'), SHA224: fixed('sha224', 'SHA224'), SHA256: fixed('sha256', 'SHA256'),
    SHA384: fixed('sha384', 'SHA384'), SHA512: fixed('sha512', 'SHA512'), SHA512_256: fixed('sha512-256', 'SHA512_256'),
    MD4: fixed('md4', 'MD4'), MD5: fixed('md5', 'MD5'),
    sha: (data, encodingOrTarget) => CryptoHasher.hash('sha512-256', data, encodingOrTarget),
    hash,
};
