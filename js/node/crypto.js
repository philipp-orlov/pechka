// node:crypto on OpenSSL (native.crypto): hashes, HMAC, random values, PBKDF2, scrypt, ciphers, and webcrypto.
'use strict';

const nc = native.crypto;
const { codes } = require('internal/errors');

function toBytes(data, encoding) {
    if (typeof data === 'string') return Buffer.from(data, encoding || 'utf8');
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (data && data._isKeyObject) return data._key;
    throw codes.ERR_INVALID_ARG_TYPE('data', 'string or an instance of Buffer, TypedArray, or DataView', data);
}
function encodeOut(u8, encoding) {
    const b = Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
    return encoding && encoding !== 'buffer' ? b.toString(encoding) : b;
}

let Transform;
function transformBase() { return Transform || (Transform = require('node/stream').Transform); }

class Hash {
    constructor(handle, algorithm, options) {
        this._handle = handle;
        this._algorithm = algorithm;
        this._done = false;
        this._outputLength = options && options.outputLength;
    }
    update(data, encoding) {
        if (this._done) { const e = new Error('Digest already called'); e.code = 'ERR_CRYPTO_HASH_FINALIZED'; throw e; }
        nc.hashUpdate(this._handle, typeof data === 'string' && (encoding === undefined || encoding === 'utf8' || encoding === 'utf-8') ? data : toBytes(data, encoding));
        return this;
    }
    digest(encoding) {
        if (this._done) { const e = new Error('Digest already called'); e.code = 'ERR_CRYPTO_HASH_FINALIZED'; throw e; }
        this._done = true;
        // Hex and base64 text come straight from the digest, with no Buffer between.
        if (encoding === 'hex') return nc.hashDigest(this._handle, this._outputLength, 1);
        if (encoding === 'base64') return nc.hashDigest(this._handle, this._outputLength, 2);
        return encodeOut(nc.hashDigest(this._handle, this._outputLength), encoding);
    }
    copy() {
        if (this._done) { const e = new Error('Digest already called'); e.code = 'ERR_CRYPTO_HASH_FINALIZED'; throw e; }
        return new Hash(nc.hashCopy(this._handle), this._algorithm);
    }
    // A Hash is a Transform stream when used as one.
    _transform(chunk, enc, cb) { this.update(chunk, enc); cb(); }
    _flush(cb) { this.push(this.digest()); cb(); }
    write(chunk, enc, cb) { this.update(chunk, enc); if (typeof cb === 'function') cb(); return true; }
    end(chunk, enc, cb) { if (chunk) this.update(chunk, enc); this._streamDigest = this.digest(); if (typeof cb === 'function') cb(); return this; }
    read() { const d = this._streamDigest; this._streamDigest = null; return d === undefined ? null : d; }
    on(ev, fn) { if (ev === 'readable' || ev === 'finish' || ev === 'end') process.nextTick(fn.bind(this)); return this; }
    once(ev, fn) { return this.on(ev, fn); }
}

function createHash(algorithm, options) {
    const h = nc.hash(String(algorithm));
    if (h === null) { const e = new Error('Digest method not supported'); e.code = 'ERR_OSSL_EVP_UNSUPPORTED'; throw e; }
    return new Hash(h, algorithm, options);
}
function createHmac(algorithm, key) {
    const k = typeof key === 'string' ? key : toBytes(key);
    const h = nc.hmac(String(algorithm), k);
    if (h === null) { const e = new Error(`Invalid digest: ${algorithm}`); e.code = 'ERR_CRYPTO_INVALID_DIGEST'; throw e; }
    const hash = new Hash(h, algorithm);
    hash.copy = undefined;
    return hash;
}
function hash(algorithm, data, outputEncoding = 'hex') {
    return createHash(algorithm).update(data).digest(outputEncoding);
}

function randomFillSync(buf, offset = 0, size) {
    const view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const end = size === undefined ? view.length : offset + size;
    nc.random(view.subarray(offset, end));
    return buf;
}
function randomFill(buf, offset, size, cb) {
    if (typeof offset === 'function') { cb = offset; offset = 0; size = undefined; }
    else if (typeof size === 'function') { cb = size; size = undefined; }
    randomFillSync(buf, offset, size);
    process.nextTick(cb, null, buf);
}
function randomBytes(size, cb) {
    if (typeof size !== 'number' || size < 0 || size > 2 ** 31 - 1) throw codes.ERR_OUT_OF_RANGE('size', '>= 0 && <= 2147483647', size);
    const b = Buffer.allocUnsafeSlow(size);
    nc.random(b);
    if (typeof cb === 'function') { process.nextTick(cb, null, b); return undefined; }
    return b;
}
function randomUUID() { return nc.randomUUID(); }
function randomInt(min, max, cb) {
    if (max === undefined || typeof max === 'function') { cb = max; max = min; min = 0; }
    const range = max - min;
    if (!(range > 0 && range <= 2 ** 48)) throw codes.ERR_OUT_OF_RANGE('max', `> ${min} and <= ${min + 2 ** 48}`, max);
    const limit = 2 ** 48 - (2 ** 48 % range);
    let x;
    do {
        const b = new Uint8Array(6);
        nc.random(b);
        x = b[0] * 2 ** 40 + b[1] * 2 ** 32 + b[2] * 2 ** 24 + b[3] * 2 ** 16 + b[4] * 2 ** 8 + b[5];
    } while (x >= limit);
    const r = min + (x % range);
    if (typeof cb === 'function') { process.nextTick(cb, null, r); return undefined; }
    return r;
}
function getRandomValues(view) {
    if (!ArrayBuffer.isView(view) || view instanceof Float32Array || view instanceof Float64Array || view instanceof DataView) {
        const { DOMException } = require('web/events');
        throw new DOMException('The data argument must be an integer-type TypedArray', 'TypeMismatchError');
    }
    if (view.byteLength > 65536) {
        const { DOMException } = require('web/events');
        throw new DOMException(`The ArrayBufferView's byte length (${view.byteLength}) exceeds the number of bytes of entropy available via this API (65536)`, 'QuotaExceededError');
    }
    nc.random(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return view;
}

function pbkdf2Sync(password, salt, iterations, keylen, digest) {
    const r = nc.pbkdf2(toBytes(password), toBytes(salt), iterations, keylen, digest);
    if (r === null) { const e = new TypeError(`Invalid digest: ${digest}`); e.code = 'ERR_CRYPTO_INVALID_DIGEST'; throw e; }
    return encodeOut(r);
}
function pbkdf2(password, salt, iterations, keylen, digest, cb) {
    let r, err = null;
    try { r = pbkdf2Sync(password, salt, iterations, keylen, digest); } catch (e) { err = e; }
    process.nextTick(cb, err, r);
}
function scryptSync(password, salt, keylen, options = {}) {
    const N = options.N || options.cost || 16384, r = options.r || options.blockSize || 8, p = options.p || options.parallelization || 1;
    const maxmem = options.maxmem || 32 * 1024 * 1024;
    const out = nc.scrypt(toBytes(password), toBytes(salt), keylen, N, r, p, maxmem);
    if (out === null) { const e = new RangeError('Invalid scrypt params'); e.code = 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS'; throw e; }
    return encodeOut(out);
}
function scrypt(password, salt, keylen, options, cb) {
    if (typeof options === 'function') { cb = options; options = {}; }
    let r, err = null;
    try { r = scryptSync(password, salt, keylen, options); } catch (e) { err = e; }
    process.nextTick(cb, err, r);
}

class Cipheriv {
    constructor(algorithm, key, iv, decrypt, options) {
        const handle = nc.cipher(String(algorithm), toBytes(key), iv === null || iv === undefined ? null : toBytes(iv), decrypt);
        if (handle === null) { const e = new TypeError('Invalid cipher'); e.code = 'ERR_CRYPTO_UNKNOWN_CIPHER'; throw e; }
        this._handle = handle;
        this._decrypt = decrypt;
        this._authTagLength = options && options.authTagLength;
        this._tag = null;
    }
    update(data, inputEncoding, outputEncoding) {
        const out = nc.cipherUpdate(this._handle, toBytes(data, inputEncoding));
        return encodeOut(out, outputEncoding);
    }
    final(outputEncoding) {
        const out = nc.cipherFinal(this._handle);
        if (out === null) {
            const e = new Error(this._decrypt ? 'Unsupported state or unable to authenticate data' : 'error:cipher final failed');
            e.code = 'ERR_CRYPTO_INVALID_STATE';
            throw e;
        }
        if (!this._decrypt) this._tag = nc.cipherGetTag(this._handle, this._authTagLength || 16);
        return encodeOut(out, outputEncoding);
    }
    setAAD(data) { nc.cipherSetAAD(this._handle, toBytes(data)); return this; }
    getAuthTag() { return this._tag === null ? undefined : Buffer.from(this._tag); }
    setAuthTag(tag) { nc.cipherSetTag(this._handle, toBytes(tag)); return this; }
    setAutoPadding(on = true) { nc.cipherSetPadding(this._handle, on); return this; }
}
const createCipheriv = (alg, key, iv, options) => new Cipheriv(alg, key, iv, false, options);
const createDecipheriv = (alg, key, iv, options) => new Cipheriv(alg, key, iv, true, options);

function timingSafeEqual(a, b) {
    a = toBytes(a); b = toBytes(b);
    if (a.byteLength !== b.byteLength) {
        const e = new RangeError('Input buffers must have the same byte length');
        e.code = 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH';
        throw e;
    }
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
}

class KeyObject {
    constructor(type, key) { this.type = type; this._key = key; this._isKeyObject = true; }
    get symmetricKeySize() { return this.type === 'secret' ? this._key.length : undefined; }
    export() { return Buffer.from(this._key); }
    equals(o) { return o instanceof KeyObject && timingSafeEqual(this._key, o._key); }
}
function createSecretKey(key, encoding) { return new KeyObject('secret', toBytes(key, encoding)); }

const webcrypto = require('web/crypto').crypto;

module.exports = {
    createHash, createHmac, hash, Hash, Hmac: Hash, randomBytes, randomFillSync, randomFill, randomUUID, randomInt,
    getRandomValues, pbkdf2, pbkdf2Sync, scrypt, scryptSync, createCipheriv, createDecipheriv, Cipheriv, Decipheriv: Cipheriv,
    timingSafeEqual, KeyObject, createSecretKey, webcrypto, subtle: webcrypto.subtle,
    getHashes: () => nc.digestNames(), getCiphers: () => nc.cipherNames(), getCurves: () => [],
    constants: {}, prng: randomBytes, pseudoRandomBytes: randomBytes, rng: randomBytes,
    getFips: () => 0, setFips: () => {},
    createSign() { throw require('internal/errors').notImplemented('crypto.createSign'); },
    createVerify() { throw require('internal/errors').notImplemented('crypto.createVerify'); },
    generateKeyPairSync() { throw require('internal/errors').notImplemented('crypto.generateKeyPairSync'); },
    createPrivateKey() { throw require('internal/errors').notImplemented('crypto.createPrivateKey'); },
    createPublicKey() { throw require('internal/errors').notImplemented('crypto.createPublicKey'); },
};
