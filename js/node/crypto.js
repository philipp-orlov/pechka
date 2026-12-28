// node:crypto on OpenSSL (native.crypto): hashes, HMAC, random values, PBKDF2, scrypt, ciphers, and webcrypto. The
// keys of two parts, signatures, Diffie-Hellman and certificates are in crypto_keys, crypto_sign, crypto_dh and
// crypto_x509, each loaded at its first use.
'use strict';

const adopt = require('internal/adopt');

const nc = native.crypto;
const { codes, makeError } = require('internal/errors');

let hashNames;
let keysModule;
const keys = () => keysModule || (keysModule = require('node/crypto_keys'));
const dh = () => require('node/crypto_dh');

function toBytes(data, encoding) {
    if (typeof data === 'string') return Buffer.from(data, encoding || 'utf8');
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw codes.ERR_INVALID_ARG_TYPE('data', 'string or an instance of Buffer, TypedArray, or DataView', data);
}
/// The bytes of a key: text, bytes, a secret KeyObject or a secret CryptoKey.
function keyBytes(key) {
    if (typeof key === 'string' || key instanceof Uint8Array) return key;
    if (key instanceof ArrayBuffer) return new Uint8Array(key);
    if (ArrayBuffer.isView(key)) return new Uint8Array(key.buffer, key.byteOffset, key.byteLength);
    // (A KeyObject exists only when its module is loaded; a CryptoKey names itself.)
    const secret = key !== null && typeof key === 'object' && (keysModule !== undefined || Object.prototype.toString.call(key) === '[object CryptoKey]') ? keys().secretOf(key) : undefined;
    if (secret === undefined) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "key" argument must be of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey. Received ${require('internal/errors').describe(key)}`);
    return secret;
}
/// How a native is to give its bytes: 1 as hex text, 2 as base64 text, both with no Buffer between, and 0 as they are.
function formOf(encoding) { return encoding === 'hex' ? 1 : encoding === 'base64' ? 2 : 0; }
/// What it gave: that text, or bytes for a Buffer or a text of another encoding.
function textOrBuffer(out, encoding) { return typeof out === 'string' ? out : encodeOut(out, encoding); }
function encodeOut(u8, encoding) {
    const b = adopt(u8);
    return encoding && encoding !== 'buffer' ? b.toString(encoding) : b;
}

// ---- a Transform stream that is made when it is first used as one ----
// Hash, Hmac and the ciphers are streams, but most of them are never used as one: node:stream is loaded, and the
// stream's state made, at the first use of a stream member.
function LazyTransform(options) { this._options = options; }
const kStreamMembers = ['on', 'once', 'addListener', 'prependListener', 'prependOnceListener', 'off', 'removeListener', 'removeAllListeners', 'emit',
    'listeners', 'listenerCount', 'eventNames', 'setMaxListeners', 'pipe', 'unpipe', 'write', 'end', 'read', 'push', 'unshift', 'destroy', 'cork',
    'uncork', 'pause', 'resume', 'setEncoding', 'setDefaultEncoding', 'readable', 'writable', 'destroyed', Symbol.asyncIterator];
let Transform;
function linkStream() {
    if (Transform) return;
    Transform = require('node/stream').Transform;
    for (const name of kStreamMembers) delete LazyTransform.prototype[name];
    Object.setPrototypeOf(LazyTransform.prototype, Transform.prototype);
    Object.setPrototypeOf(LazyTransform, Transform);
}
for (const name of kStreamMembers) {
    Object.defineProperty(LazyTransform.prototype, name, {
        configurable: true,
        get() { linkStream(); return this[name]; },
        set(value) { linkStream(); this[name] = value; },
    });
}
for (const name of ['_readableState', '_writableState']) {
    Object.defineProperty(LazyTransform.prototype, name, {
        configurable: true, enumerable: true,
        get() {
            linkStream();
            Transform.call(this, this._options);
            this._writableState.decodeStrings = false;
            return this[name];
        },
        set(value) { Object.defineProperty(this, name, { value, enumerable: true, configurable: true, writable: true }); },
    });
}

// ---- Hash and Hmac ----
const kCopy = {};  // new Hash(kCopy, handle): the copy of a hash
let spare, spareHmac;  // a handle whose digest was given, for the next hash; the same of an HMAC
/// A new hash, or null.
function handleOf(algorithm) {
    const h = nc.hash(algorithm, spare);
    if (h === spare) spare = undefined;
    return h;
}
function digestOf(h, length, encoding) { return textOrBuffer(nc.hashDigest(h, length, formOf(encoding), Buffer.prototype), encoding); }
/// The digests whose names, as they are here, give a number to `nc.hashOnce` and `nc.macOnce`: a hash or an HMAC of one text
/// is made, fed and read by one native when its digest is asked for. It gets its handle when more is done with it.
const kOnce = { __proto__: null, ...(nc.hashOnce && { md5: 1, sha1: 2, sha224: 3, sha256: 4, sha384: 5, sha512: 6 }) };
function handle(self) {
    if (self._handle === undefined) {
        const key = self._key;
        self._handle = key === undefined ? handleOf(self._name) : macOf(self._name, key);
        if (self._text !== undefined) nc.hashUpdate(self._handle, self._text);
        self._once = 0;
        self._text = self._key = undefined;
    }
    return self._handle;
}
function finalized() { return makeError(Error, 'ERR_CRYPTO_HASH_FINALIZED', 'Digest already called'); }

function Hash(algorithm, options) {
    if (!(this instanceof Hash)) return new Hash(algorithm, options);
    if (algorithm === kCopy) {
        this._handle = options;
        this._once = 0;
    } else {
        if (typeof algorithm !== 'string') throw codes.ERR_INVALID_ARG_TYPE('algorithm', 'string', algorithm);
        this._name = algorithm;
        this._once = kOnce[algorithm] ?? 0;
        if (this._once === 0) {
            const h = handleOf(algorithm);
            if (h === null) throw new Error('Digest method not supported');
            this._handle = h;
        } else {
            this._handle = this._text = this._key = undefined;
        }
        this._outputLength = options && options.outputLength;
    }
    this._done = false;
}
Object.setPrototypeOf(Hash.prototype, LazyTransform.prototype);
Object.setPrototypeOf(Hash, LazyTransform);
Hash.prototype.copy = function copy(options) {
    if (this._done) throw finalized();
    const h = new Hash(kCopy, nc.hashCopy(handle(this)));
    h._outputLength = options && options.outputLength !== undefined ? options.outputLength : this._outputLength;
    return h;
};
Hash.prototype._transform = function _transform(chunk, encoding, callback) {
    this.update(chunk, encoding);
    callback();
};
Hash.prototype._flush = function _flush(callback) {
    this.push(this.digest());
    callback();
};
Hash.prototype.update = function update(data, encoding) {
    if (this._done) throw finalized();
    const plain = typeof data === 'string' && (encoding === undefined || encoding === 'utf8' || encoding === 'utf-8');
    if (plain && this._once !== 0 && this._text === undefined) {
        this._text = data;
        return this;
    }
    const bytes = plain ? data : toBytes(data, encoding);
    nc.hashUpdate(handle(this), bytes);
    return this;
};
Hash.prototype.digest = function digest(encoding) {
    if (this._done) throw finalized();
    this._done = true;
    if (this._once !== 0) return textOrBuffer(nc.hashOnce(this._once, this._text, formOf(encoding), Buffer.prototype), encoding);
    const h = this._handle, out = digestOf(h, this._outputLength, encoding);
    this._handle = undefined;
    spare = h;
    return out;
};

function Hmac(hmac, key, options) {
    if (!(this instanceof Hmac)) return new Hmac(hmac, key, options);
    if (typeof hmac !== 'string') throw codes.ERR_INVALID_ARG_TYPE('hmac', 'string', hmac);
    this._name = hmac;
    // (The bytes of a key may change before the digest is asked for: they are copied.)
    const bytes = keyBytes(key), once = kOnce[hmac] ?? 0;
    this._once = once;
    if (once === 0) {
        this._handle = macOf(hmac, bytes);
    } else {
        this._handle = this._text = undefined;
        this._key = typeof bytes === 'string' ? bytes : Buffer.from(bytes);
    }
    this._done = false;
}
/// A new HMAC.
function macOf(name, key) {
    const h = nc.hmac(name, key, spareHmac);
    if (h === spareHmac) spareHmac = undefined;
    if (h === null) throw makeError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${name}`);
    return h;
}
Object.setPrototypeOf(Hmac.prototype, LazyTransform.prototype);
Object.setPrototypeOf(Hmac, LazyTransform);
Hmac.prototype.update = Hash.prototype.update;
Hmac.prototype.digest = function digest(encoding) {
    // A second digest is empty, as Node gives it.
    if (this._done) return encodeOut(new Uint8Array(0), encoding);
    this._done = true;
    if (this._once !== 0) {
        const key = this._key;
        this._key = undefined;
        return textOrBuffer(nc.macOnce(this._once, key, this._text, formOf(encoding), Buffer.prototype), encoding);
    }
    const h = this._handle, out = digestOf(h, undefined, encoding);
    this._handle = undefined;
    spareHmac = h;
    return out;
};
Hmac.prototype._transform = Hash.prototype._transform;
Hmac.prototype._flush = Hash.prototype._flush;

function createHash(algorithm, options) { return new Hash(algorithm, options); }
function createHmac(hmac, key, options) { return new Hmac(hmac, key, options); }
function hash(algorithm, input, outputEncoding = 'hex') {
    if (typeof algorithm !== 'string') throw codes.ERR_INVALID_ARG_TYPE('algorithm', 'string', algorithm);
    if (typeof input !== 'string' && !ArrayBuffer.isView(input) && !(input instanceof ArrayBuffer))
        throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'input must be a string, ArrayBuffer, ArrayBufferView or Blob');
    if (outputEncoding !== 'buffer' && !Buffer.isEncoding(outputEncoding)) throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `Unknown encoding: ${outputEncoding}`);
    const once = kOnce[algorithm];
    if (once !== undefined) return textOrBuffer(nc.hashOnce(once, typeof input === 'string' ? input : toBytes(input), formOf(outputEncoding), Buffer.prototype), outputEncoding);
    const h = handleOf(algorithm);
    if (h === null) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `Unsupported algorithm "${algorithm}"`);
    nc.hashUpdate(h, typeof input === 'string' ? input : toBytes(input));
    const out = digestOf(h, undefined, outputEncoding);
    spare = h;
    return out;
}

// ---- random values ----
function randomFillSync(buf, offset = 0, size) {
    if (!ArrayBuffer.isView(buf) && !(buf instanceof ArrayBuffer)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "buf" argument must be of type ArrayBuffer or ArrayBufferView. Received ${require('internal/errors').describe(buf)}`);  // Bun's words
    const view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    // The offset and the size count elements of the array given.
    const element = buf.BYTES_PER_ELEMENT || 1;
    if (typeof offset !== 'number') throw codes.ERR_INVALID_ARG_TYPE('offset', 'number', offset);
    offset *= element;
    if (!(offset >= 0 && offset <= view.length)) throw codes.ERR_OUT_OF_RANGE('offset', `>= 0 && <= ${view.length}`, offset);
    if (size === undefined) size = view.length - offset;
    else {
        if (typeof size !== 'number') throw codes.ERR_INVALID_ARG_TYPE('size', 'number', size);
        size *= element;
        if (!(size >= 0 && size <= 2147483647)) throw codes.ERR_OUT_OF_RANGE('size', '>= 0 && <= 2147483647', size);
        if (size + offset > view.length) throw codes.ERR_OUT_OF_RANGE('size + offset', `<= ${view.length}`, size + offset);
    }
    nc.random(view.subarray(offset, offset + size));
    return buf;
}
function randomFill(buf, offset, size, callback) {
    if (typeof offset === 'function') { callback = offset; offset = 0; size = undefined; }
    else if (typeof size === 'function') { callback = size; size = undefined; }
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    randomFillSync(buf, offset, size);
    process.nextTick(callback, null, buf);
}
function randomBytes(size, callback) {
    if (typeof size !== 'number') throw codes.ERR_INVALID_ARG_TYPE('size', 'number', size);
    if (!(size >= 0 && size <= 2 ** 31 - 1)) throw codes.ERR_OUT_OF_RANGE('size', '>= 0 && <= 2147483647', size);
    const b = Buffer.allocUnsafeSlow(size);
    nc.random(b);
    if (typeof callback === 'function') { process.nextTick(callback, null, b); return undefined; }
    return b;
}
function randomUUID(options) {
    if (options !== undefined && (options === null || typeof options !== 'object'))
        throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options" property must be of type object, got ${typeof options}`);
    return nc.randomUUID();
}
function randomUUIDv7(encoding, timestamp) { return Bun.randomUUIDv7(encoding, timestamp); }
// Six random bytes as a whole number, from some that were made at once. They are gone from there when they are used.
const sixes = new Uint8Array(252);
let sixAt = sixes.length;
function random48() {
    const b = sixes;
    if (sixAt === b.length) { nc.random(b); sixAt = 0; }
    const at = sixAt;
    sixAt = at + 6;
    const x = b[at] * 2 ** 40 + b[at + 1] * 2 ** 32 + b[at + 2] * 2 ** 24 + b[at + 3] * 2 ** 16 + b[at + 4] * 2 ** 8 + b[at + 5];
    b.fill(0, at, at + 6);
    return x;
}
function randomInt(min, max, callback) {
    if (max === undefined || typeof max === 'function') { callback = max; max = min; min = 0; }
    if (!Number.isSafeInteger(min)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "min" argument must be a safe integer. Received ${require('internal/errors').describe(min)}`);
    if (!Number.isSafeInteger(max)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "max" argument must be a safe integer. Received ${require('internal/errors').describe(max)}`);
    if (max <= min) throw codes.ERR_OUT_OF_RANGE('max', `greater than the value of "min" (${min})`, max);
    const range = max - min;
    if (!(range <= 2 ** 48 - 1)) throw codes.ERR_OUT_OF_RANGE('max - min', `<= ${2 ** 48 - 1}`, range);
    const limit = 2 ** 48 - (2 ** 48 % range);
    let x;
    do x = random48(); while (x >= limit);
    const r = min + (x % range);
    if (typeof callback === 'function') { process.nextTick(callback, undefined, r); return undefined; }
    return r;
}
function getRandomValues(view) {
    if (!(view instanceof Uint8Array) && (!ArrayBuffer.isView(view) || view instanceof Float32Array || view instanceof Float64Array || view instanceof DataView)) {
        const { DOMException } = require('web/events');
        throw new DOMException('The data argument must be an integer-type TypedArray', 'TypeMismatchError');
    }
    nc.random(view);
    return view;
}
// (Node's older names for randomBytes are functions of their own.)
function pseudoRandomBytes(size, callback) { return randomBytes(size, callback); }
function prng(size, callback) { return randomBytes(size, callback); }
function rng(size, callback) { return randomBytes(size, callback); }

// ---- key derivation from a password ----
/// With a callback the native derives the key on a thread of the pool and calls back later. (On Windows it gives the key.)
function pbkdf2Key(password, salt, iterations, keylen, digest, callback) {
    if (typeof digest !== 'string') throw codes.ERR_INVALID_ARG_TYPE('digest', 'string', digest);
    if (typeof iterations !== 'number') throw codes.ERR_INVALID_ARG_TYPE('iterations', 'number', iterations);
    if (!(iterations >= 1 && iterations <= 2147483647)) throw codes.ERR_OUT_OF_RANGE('iterations', '>= 1 and <= 2147483647', iterations);
    const r = nc.pbkdf2(toBytes(password), toBytes(salt), iterations, keylen, digest, callback);
    if (r === null) throw makeError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${digest}`);
    return r;
}
function pbkdf2Sync(password, salt, iterations, keylen, digest) {
    return encodeOut(pbkdf2Key(password, salt, iterations, keylen, digest));
}
function pbkdf2(password, salt, iterations, keylen, digest, callback) {
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const done = (r) => callback(null, encodeOut(r));
    const r = pbkdf2Key(password, salt, iterations, keylen, digest, done);
    if (r !== undefined) process.nextTick(done, r);
}
function scryptKey(password, salt, keylen, options, callback) {
    const N = options.N || options.cost || 16384, r = options.r || options.blockSize || 8, p = options.p || options.parallelization || 1;
    const maxmem = options.maxmem || 32 * 1024 * 1024;
    const out = nc.scrypt(toBytes(password), toBytes(salt), keylen, N, r, p, maxmem, callback);
    if (out === null) throw makeError(RangeError, 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS', 'Invalid scrypt params');
    return out;
}
function scryptSync(password, salt, keylen, options = {}) {
    return encodeOut(scryptKey(password, salt, keylen, options));
}
function scrypt(password, salt, keylen, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const done = (r) => callback(undefined, encodeOut(r));
    const r = scryptKey(password, salt, keylen, options, done);
    if (r !== undefined) process.nextTick(done, r);
}
const kArgon2 = { argon2d: 0, argon2i: 1, argon2id: 2 };
const kBytesPhrase = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
/// The checked arguments of native.pass.argon2.
function argon2Args(algorithm, parameters) {
    if (typeof algorithm !== 'string') throw codes.ERR_INVALID_ARG_TYPE('algorithm', 'string', algorithm);
    if (kArgon2[algorithm] === undefined) throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'algorithm' must be one of: 'argon2d', 'argon2i', 'argon2id'. Received '${algorithm}'`);
    if (parameters === null || typeof parameters !== 'object') throw codes.ERR_INVALID_ARG_TYPE('parameters', 'object', parameters);
    const bytes = (name, optional) => {
        const v = parameters[name];
        if (optional && v === undefined) return undefined;
        if (typeof v !== 'string' && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer)) throw keys().invalidType('parameters.' + name, kBytesPhrase, v);
        return toBytes(v);
    };
    const number = (name) => {
        const v = parameters[name];
        if (typeof v !== 'number') throw keys().invalidType('parameters.' + name, 'of type number', v);
        return v;
    };
    return [bytes('message'), bytes('nonce'), kArgon2[algorithm], number('memory'), number('passes'), number('parallelism'), number('tagLength'), bytes('secret', true), bytes('associatedData', true)];
}
function argon2Sync(algorithm, parameters) {
    return adopt(native.pass.argon2(...argon2Args(algorithm, parameters)));
}
function argon2(algorithm, parameters, callback) {
    const args = argon2Args(algorithm, parameters);
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    native.pass.argon2(...args, (error, tag) => {
        if (error) callback(makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', error));
        else callback(null, adopt(tag));
    });
}

// ---- ciphers ----
const aead = { __proto__: null };  // the names that were used, and whether they have a tag
let spareCipher;  // a handle that is done, for the next cipher of that kind
const kTagLengths = [4, 8, 12, 13, 14, 15, 16];
function cipherInit(self, algorithm, key, iv, decrypt, options) {
    if (typeof algorithm !== 'string') throw codes.ERR_INVALID_ARG_TYPE('cipher', 'string', algorithm);
    let handle;
    try {
        handle = nc.cipher(algorithm, keyBytes(key), iv === null || iv === undefined ? null : toBytes(iv), decrypt, spareCipher);
        if (handle === spareCipher) spareCipher = undefined;
    } catch (e) {
        // The native says which of the two does not fit the cipher.
        if (e.message === 'Invalid key length') e.code = 'ERR_CRYPTO_INVALID_KEYLEN';
        else if (e.message === 'Invalid initialization vector') e.code = 'ERR_CRYPTO_INVALID_IV';
        throw e;
    }
    if (handle === null) throw makeError(Error, 'ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher');
    self._handle = handle;
    self._decrypt = decrypt;
    self._aead = aead[algorithm] ??= /gcm|ccm|ocb|poly1305/i.test(algorithm);
    self._authTagLength = options && options.authTagLength;
    self._tag = null;
    self._done = false;
    LazyTransform.call(self, options);
}
function cipherUpdate(data, inputEncoding, outputEncoding) {
    if (this._done) throw new Error('Trying to add data in unsupported state');
    const plain = typeof data === 'string' && (inputEncoding === undefined || inputEncoding === 'utf8' || inputEncoding === 'utf-8');
    return textOrBuffer(nc.cipherUpdate(this._handle, plain ? data : toBytes(data, inputEncoding), formOf(outputEncoding), Buffer.prototype), outputEncoding);
}
function cipherFinal(outputEncoding) {
    if (this._done) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Invalid state');
    const out = nc.cipherFinal(this._handle, formOf(outputEncoding), Buffer.prototype);
    this._done = true;
    if (out === null) {
        if (this._decrypt && !this._aead) throw makeError(Error, 'ERR_OSSL_BAD_DECRYPT', 'error:1C800064:Provider routines::bad decrypt');
        throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', this._decrypt ? 'Unsupported state or unable to authenticate data' : 'error:cipher final failed');
    }
    if (this._aead && !this._decrypt) this._tag = nc.cipherGetTag(this._handle, this._authTagLength || 16);
    spareCipher = this._handle;
    this._handle = undefined;
    return textOrBuffer(out, outputEncoding);
}
function cipherTransform(chunk, encoding, callback) {
    this.push(this.update(chunk, encoding));
    callback();
}
function cipherFlush(callback) {
    try { this.push(this.final()); } catch (e) { callback(e); return; }
    callback();
}
function setAutoPadding(autoPadding) {
    if (this._done) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Invalid state for operation setAutoPadding');
    nc.cipherSetPadding(this._handle, autoPadding !== false);
    return this;
}
function setAAD(buffer, options) {
    if (this._done) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Invalid state for operation setAAD');
    nc.cipherSetAAD(this._handle, toBytes(buffer));
    return this;
}

function Cipheriv(cipher, key, iv, options) {
    if (!(this instanceof Cipheriv)) return new Cipheriv(cipher, key, iv, options);
    cipherInit(this, cipher, key, iv, false, options);
}
Object.setPrototypeOf(Cipheriv.prototype, LazyTransform.prototype);
Object.setPrototypeOf(Cipheriv, LazyTransform);
Cipheriv.prototype.setAutoPadding = setAutoPadding;
Cipheriv.prototype.getAuthTag = function getAuthTag() {
    if (this._tag === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Invalid state for operation getAuthTag');
    return Buffer.from(this._tag);
};
Cipheriv.prototype.setAAD = setAAD;
Cipheriv.prototype._transform = cipherTransform;
Cipheriv.prototype._flush = cipherFlush;
Cipheriv.prototype.update = cipherUpdate;
Cipheriv.prototype.final = cipherFinal;

function Decipheriv(cipher, key, iv, options) {
    if (!(this instanceof Decipheriv)) return new Decipheriv(cipher, key, iv, options);
    cipherInit(this, cipher, key, iv, true, options);
}
Object.setPrototypeOf(Decipheriv.prototype, LazyTransform.prototype);
Object.setPrototypeOf(Decipheriv, LazyTransform);
Decipheriv.prototype.setAutoPadding = setAutoPadding;
Decipheriv.prototype.setAuthTag = function setAuthTag(buffer, encoding) {
    const tag = toBytes(buffer, encoding);
    if (this._aead && !kTagLengths.includes(tag.length) && !(tag.length === this._authTagLength))
        throw makeError(TypeError, 'ERR_CRYPTO_INVALID_AUTH_TAG', `Invalid authentication tag length: ${tag.length}`);
    nc.cipherSetTag(this._handle, tag);
    return this;
};
Decipheriv.prototype.setAAD = setAAD;
Decipheriv.prototype._transform = cipherTransform;
Decipheriv.prototype._flush = cipherFlush;
Decipheriv.prototype.update = cipherUpdate;
Decipheriv.prototype.final = cipherFinal;

function createCipheriv(cipher, key, iv, options) { return new Cipheriv(cipher, key, iv, options); }
function createDecipheriv(cipher, key, iv, options) { return new Decipheriv(cipher, key, iv, options); }
function getCipherInfo(nameOrNid, options) {
    if (typeof nameOrNid !== 'string' && typeof nameOrNid !== 'number') throw codes.ERR_INVALID_ARG_TYPE('nameOrNid', 'string or number', nameOrNid);
    const info = native.pkey ? native.pkey.cipherInfo(nameOrNid) : undefined;
    if (info === undefined || options === undefined || options === null) return info;
    if (options.keyLength !== undefined && options.keyLength !== info.keyLength) return undefined;
    if (options.ivLength !== undefined && options.ivLength !== info.ivLength) {
        // Only the modes with a tag take a nonce of another length.
        if (info.mode !== 'gcm' && info.mode !== 'ccm' && info.mode !== 'ocb') return undefined;
        info.ivLength = options.ivLength;
    }
    return info;
}

function timingSafeEqual(buf1, buf2) {
    const same = native.few.same(buf1, buf2);
    if (same !== undefined) return same;
    const a = buf1 instanceof Uint8Array ? buf1 : buf1 instanceof ArrayBuffer ? new Uint8Array(buf1) : ArrayBuffer.isView(buf1) ? new Uint8Array(buf1.buffer, buf1.byteOffset, buf1.byteLength) : undefined;
    if (!a) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "buf1" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.');
    const b = buf2 instanceof Uint8Array ? buf2 : buf2 instanceof ArrayBuffer ? new Uint8Array(buf2) : ArrayBuffer.isView(buf2) ? new Uint8Array(buf2.buffer, buf2.byteOffset, buf2.byteLength) : undefined;
    if (!b) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "buf2" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.');
    if (a.length !== b.length) throw makeError(RangeError, 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH', 'Input buffers must have the same byte length');
    return nc.timingSafeEqual(a, b);
}

const kCipherList = 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:'
    + 'ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:'
    + 'ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA';
const constants = Object.assign(Object.create(null), {
    OPENSSL_VERSION_NUMBER: 269488255, SSL_OP_ALL: 4, SSL_OP_ALLOW_NO_DHE_KEX: 0, SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION: 0,
    SSL_OP_CIPHER_SERVER_PREFERENCE: 4194304, SSL_OP_CISCO_ANYCONNECT: 0, SSL_OP_COOKIE_EXCHANGE: 0, SSL_OP_CRYPTOPRO_TLSEXT_BUG: 0,
    SSL_OP_DONT_INSERT_EMPTY_FRAGMENTS: 0, SSL_OP_LEGACY_SERVER_CONNECT: 4, SSL_OP_NO_COMPRESSION: 0, SSL_OP_NO_ENCRYPT_THEN_MAC: 0,
    SSL_OP_NO_QUERY_MTU: 4096, SSL_OP_NO_RENEGOTIATION: 0, SSL_OP_NO_SESSION_RESUMPTION_ON_RENEGOTIATION: 0, SSL_OP_NO_SSLv2: 0,
    SSL_OP_NO_SSLv3: 0, SSL_OP_NO_TICKET: 16384, SSL_OP_NO_TLSv1: 67108864, SSL_OP_NO_TLSv1_1: 268435456, SSL_OP_NO_TLSv1_2: 134217728,
    SSL_OP_NO_TLSv1_3: 536870912, SSL_OP_PRIORITIZE_CHACHA: 0, SSL_OP_TLS_ROLLBACK_BUG: 0, SSL_OP_MICROSOFT_SESS_ID_BUG: 0,
    SSL_OP_NETSCAPE_CHALLENGE_BUG: 0, SSL_OP_NETSCAPE_REUSE_CIPHER_CHANGE_BUG: 0, SSL_OP_SSLREF2_REUSE_CERT_TYPE_BUG: 0,
    SSL_OP_MICROSOFT_BIG_SSLV3_BUFFER: 0, SSL_OP_MSIE_SSLV2_RSA_PADDING: 0, SSL_OP_SSLEAY_080_CLIENT_DH_BUG: 0, SSL_OP_TLS_D5_BUG: 0,
    SSL_OP_TLS_BLOCK_PADDING_BUG: 0, SSL_OP_SINGLE_ECDH_USE: 0, SSL_OP_SINGLE_DH_USE: 0, SSL_OP_EPHEMERAL_RSA: 0, SSL_OP_PKCS1_CHECK_1: 0,
    SSL_OP_PKCS1_CHECK_2: 0, SSL_OP_NETSCAPE_CA_DN_BUG: 0, SSL_OP_NETSCAPE_DEMO_CIPHER_CHANGE_BUG: 0, ENGINE_METHOD_RSA: 1,
    ENGINE_METHOD_DSA: 2, ENGINE_METHOD_DH: 4, ENGINE_METHOD_RAND: 8, ENGINE_METHOD_CIPHERS: 64, ENGINE_METHOD_DIGESTS: 128,
    ENGINE_METHOD_PKEY_METHS: 512, ENGINE_METHOD_PKEY_ASN1_METHS: 1024, ENGINE_METHOD_EC: 2048, ENGINE_METHOD_ALL: 65535,
    ENGINE_METHOD_NONE: 0, DH_CHECK_P_NOT_SAFE_PRIME: 2, DH_CHECK_P_NOT_PRIME: 1, DH_UNABLE_TO_CHECK_GENERATOR: 4,
    DH_NOT_SUITABLE_GENERATOR: 8, RSA_PKCS1_PADDING: 1, RSA_NO_PADDING: 3, RSA_PKCS1_OAEP_PADDING: 4, RSA_X931_PADDING: 5,
    RSA_PKCS1_PSS_PADDING: 6, RSA_PSS_SALTLEN_DIGEST: -1, RSA_PSS_SALTLEN_MAX_SIGN: -2, RSA_PSS_SALTLEN_AUTO: -2,
    defaultCoreCipherList: kCipherList, defaultCipherList: kCipherList, TLS1_VERSION: 769, TLS1_1_VERSION: 770, TLS1_2_VERSION: 771,
    TLS1_3_VERSION: 772, POINT_CONVERSION_COMPRESSED: 2, POINT_CONVERSION_UNCOMPRESSED: 4, POINT_CONVERSION_HYBRID: 6,
});

const webcrypto = require('web/crypto').crypto;

// The exports in Node's order. Each function of a file that is loaded later passes its call on; the classes of those
// files are read through a getter.
const lazyClass = (load, name) => ({ enumerable: true, configurable: true, get() { return load()[name]; } });
module.exports = {
    getRandomValues, constants,
    KeyObject: undefined,
    generateKey(type, options, callback) { return keys().generateKey(type, options, callback); },
    generateKeySync(type, options) { return keys().generateKeySync(type, options); },
    generateKeyPair(type, options, callback) { return keys().generateKeyPair(type, options, callback); },
    generateKeyPairSync(type, options) { return keys().generateKeyPairSync(type, options); },
    createSecretKey(key, encoding) { return keys().createSecretKey(key, encoding); },
    createPublicKey(key) { return keys().createPublicKey(key); },
    createPrivateKey(key) { return keys().createPrivateKey(key); },
    hash, pbkdf2, pbkdf2Sync,
    hkdf(digest, ikm, salt, info, keylen, callback) { return keys().hkdf(digest, ikm, salt, info, keylen, callback); },
    hkdfSync(digest, ikm, salt, info, keylen) { return keys().hkdfSync(digest, ikm, salt, info, keylen); },
    getCurves: () => ['secp224r1', 'prime256v1', 'secp384r1', 'secp521r1'],
    getCipherInfo, timingSafeEqual, webcrypto,
    get subtle() { return webcrypto.subtle; },
    X509Certificate: undefined, Certificate: undefined, Sign: undefined,
    sign(algorithm, data, key, callback) { return keys().sign(algorithm, data, key, callback); },
    createSign(algorithm, options) { return new (require('node/crypto_sign').Sign)(algorithm, options); },
    Verify: undefined,
    verify(algorithm, data, key, signature, callback) { return keys().verify(algorithm, data, key, signature, callback); },
    createVerify(algorithm, options) { return new (require('node/crypto_sign').Verify)(algorithm, options); },
    Hash, createHash, Hmac, createHmac,
    getHashes: () => (hashNames ??= nc.digestNames()).slice(),
    randomInt, randomFill, randomFillSync, randomBytes, randomUUID, randomUUIDv7, argon2, argon2Sync,
    checkPrime(candidate, options, callback) { return dh().checkPrime(candidate, options, callback); },
    checkPrimeSync(candidate, options) { return dh().checkPrimeSync(candidate, options); },
    generatePrime(size, options, callback) { return dh().generatePrime(size, options, callback); },
    generatePrimeSync(size, options) { return dh().generatePrimeSync(size, options); },
    secureHeapUsed() { return undefined; },
    setEngine(id, flags) { throw makeError(Error, 'ERR_CRYPTO_CUSTOM_ENGINE_NOT_SUPPORTED', 'Custom engines not supported by this build of OpenSSL'); },
    getFips: () => 0,
    setFips(bool) {},
    DiffieHellmanGroup: undefined,
    createDiffieHellmanGroup(name) { return dh().createDiffieHellmanGroup(name); },
    getDiffieHellman(name) { return dh().getDiffieHellman(name); },
    createDiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding) { return dh().createDiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding); },
    DiffieHellman: undefined,
    diffieHellman(options, callback) {
        if (typeof callback !== 'function') return keys().diffieHellman(options);
        let out, err = null;
        try { out = keys().diffieHellman(options); } catch (e) { err = e; }
        process.nextTick(callback, err, out);
        return undefined;
    },
    ECDH: undefined,
    createECDH(curve) { return dh().createECDH(curve); },
    Cipheriv, Decipheriv, createCipheriv, createDecipheriv,
    getCiphers: () => nc.cipherNames(),
    scrypt, scryptSync,
    publicEncrypt(key, buffer) { return keys().publicEncrypt(key, buffer); },
    publicDecrypt(key, buffer) { return keys().publicDecrypt(key, buffer); },
    privateEncrypt(key, buffer) { return keys().privateEncrypt(key, buffer); },
    privateDecrypt(key, buffer) { return keys().privateDecrypt(key, buffer); },
};
// (Node does not list the older names.)
const unlisted = (value) => ({ value, writable: true, configurable: true, enumerable: false });
Object.defineProperties(module.exports, {
    fips: { get() { return 0; }, set(value) {}, configurable: true, enumerable: false },
    pseudoRandomBytes: unlisted(pseudoRandomBytes), prng: unlisted(prng), rng: unlisted(rng),
    KeyObject: lazyClass(keys, 'KeyObject'),
    X509Certificate: lazyClass(() => require('node/crypto_x509'), 'X509Certificate'),
    Certificate: lazyClass(() => require('node/crypto_x509'), 'Certificate'),
    Sign: lazyClass(() => require('node/crypto_sign'), 'Sign'),
    Verify: lazyClass(() => require('node/crypto_sign'), 'Verify'),
    DiffieHellmanGroup: lazyClass(dh, 'DiffieHellmanGroup'),
    DiffieHellman: lazyClass(dh, 'DiffieHellman'),
    ECDH: lazyClass(dh, 'ECDH'),
});
