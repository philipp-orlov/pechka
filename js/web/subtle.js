// Web Crypto: SubtleCrypto and CryptoKey, as Bun has them (the errors are WebKit's). The rules of each algorithm are
// here; the work is OpenSSL's, one native for each operation (native.crypto for digests and ciphers, native.pkey for
// keys of two parts). An operation runs at once and its promise is settled when it returns; only RSA keys are made on
// the pool.
'use strict';

const nc = native.crypto;
const pk = native.pkey;

const kToken = {};  // what the constructors take from this module only
const kUsages = ['encrypt', 'decrypt', 'sign', 'verify', 'deriveKey', 'deriveBits', 'wrapKey', 'unwrapKey'];
const ENCRYPT = 1, DECRYPT = 2, SIGN = 4, VERIFY = 8, DERIVE_KEY = 16, DERIVE_BITS = 32, WRAP = 64, UNWRAP = 128;

// The digests: OpenSSL's name and the block size in bits (the length of an HMAC key made with no length given).
const kHashes = {
    'SHA-1': ['sha1', 512], 'SHA-224': ['sha224', 512], 'SHA-256': ['sha256', 512], 'SHA-384': ['sha384', 1024],
    'SHA-512': ['sha512', 1024], 'SHA3-256': ['sha3-256', 1088], 'SHA3-384': ['sha3-384', 832], 'SHA3-512': ['sha3-512', 576],
};
const kCurves = { 'P-256': 'prime256v1', 'P-384': 'secp384r1', 'P-521': 'secp521r1' };
const kNames = {};
for (const n of ['AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW', 'HMAC', 'RSASSA-PKCS1-v1_5', 'RSA-PSS', 'RSA-OAEP', 'ECDSA', 'ECDH', 'Ed25519',
    'X25519', 'HKDF', 'PBKDF2', ...Object.keys(kHashes)]) kNames[n.toUpperCase()] = n;
// The algorithms each operation takes.
const kFor = {
    digest: Object.keys(kHashes),
    crypt: ['AES-CBC', 'AES-CTR', 'AES-GCM', 'RSA-OAEP'],
    sign: ['HMAC', 'RSASSA-PKCS1-v1_5', 'RSA-PSS', 'ECDSA', 'Ed25519'],
    generate: ['AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW', 'HMAC', 'RSASSA-PKCS1-v1_5', 'RSA-PSS', 'RSA-OAEP', 'ECDSA', 'ECDH', 'Ed25519', 'X25519'],
    import: ['AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW', 'HMAC', 'RSASSA-PKCS1-v1_5', 'RSA-PSS', 'RSA-OAEP', 'ECDSA', 'ECDH', 'Ed25519', 'X25519', 'HKDF', 'PBKDF2'],
    derive: ['ECDH', 'X25519', 'HKDF', 'PBKDF2'],
    length: ['AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW', 'HMAC', 'HKDF', 'PBKDF2'],
    wrap: ['AES-KW', 'AES-CBC', 'AES-CTR', 'AES-GCM', 'RSA-OAEP'],
};

let DOMException;
function dom(name, message) {
    if (!DOMException) DOMException = require('web/events').DOMException;
    return new DOMException(message, name);
}
const operationError = (message = 'The operation failed for an operation-specific reason') => dom('OperationError', message);
const dataError = (message = 'Data provided to an operation does not meet requirements') => dom('DataError', message);
const notSupported = (message = 'The algorithm is not supported') => dom('NotSupportedError', message);
const invalidAccess = (message) => dom('InvalidAccessError', message);
function typeError(code, message) {
    const e = new TypeError(message);
    e.code = code;
    return e;
}
const missing = (dict, member, type) => typeError('ERR_MISSING_OPTION', `Member ${dict}.${member} is required and must be an instance of ${type}`);
function enough(args, count) {
    if (args.length < count) throw typeError('ERR_MISSING_ARGS', 'Not enough arguments');
}
function platform() {
    if (!pk) throw notSupported('Keys of two parts are not supported on this platform');
    return pk;
}

/// The canonical name of an algorithm that the operation takes.
function nameOf(algorithm, op) {
    const name = typeof algorithm === 'string' ? algorithm : algorithm !== null && typeof algorithm === 'object' ? algorithm.name : undefined;
    const n = typeof name === 'string' ? kNames[name.toUpperCase()] : undefined;
    if (n === undefined || !kFor[op].includes(n)) throw notSupported('Unrecognized algorithm name');
    return n;
}
function hashOf(params, dict) {
    const h = typeof params === 'object' && params !== null ? params.hash : undefined;
    if (h === undefined || h === null) throw missing(dict, 'hash', '(object or DOMString)');
    return nameOf(h, 'digest');
}
function view(v) {
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    return undefined;
}
function bufferMember(params, dict, name) {
    const b = view(params !== null && typeof params === 'object' ? params[name] : undefined);
    if (!b) throw missing(dict, name, '(ArrayBufferView or ArrayBuffer)');
    return b;
}
function numberMember(params, dict, name, type) {
    const v = params !== null && typeof params === 'object' ? params[name] : undefined;
    if (v === undefined) throw missing(dict, name, type);
    return Number(v);
}
function dataOf(data, method, position) {
    const b = view(data);
    if (!b) throw typeError('ERR_INVALID_ARG_TYPE', `Failed to execute '${method}' on 'SubtleCrypto': ${position} argument is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.`);
    return b;
}
/// The ArrayBuffer of bytes a native made (its own buffer), or a copy.
function bufferOf(u8) {
    return u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}
function concat(a, b, c) {
    const out = new Uint8Array(a.length + b.length + (c === undefined ? 0 : c.length));
    out.set(a);
    out.set(b, a.length);
    if (c !== undefined) out.set(c, a.length + b.length);
    return out;
}
function usageMask(usages) {
    if (usages === null || typeof usages !== 'object' || typeof usages[Symbol.iterator] !== 'function') throw typeError('ERR_INVALID_ARG_TYPE', 'Value is not a sequence');
    let mask = 0;
    for (const u of usages) {
        const i = kUsages.indexOf(u);
        if (i < 0) throw new TypeError('value must be enumeration (string)');
        mask |= 1 << i;
    }
    return mask;
}
function formatOf(format, method) {
    if (format !== 'raw' && format !== 'pkcs8' && format !== 'spki' && format !== 'jwk')
        throw typeError('ERR_INVALID_ARG_VALUE', `Failed to execute '${method}' on 'SubtleCrypto': 1st argument '${format}' is not a valid enum value of type KeyFormat.`);
    return format;
}

let fields;  // the private part of a key, for this module and node:crypto
class CryptoKey {
    #f;
    constructor() {
        if (arguments[0] !== kToken) throw new TypeError('Illegal constructor');
        this.#f = arguments[1];
    }
    get type() { return this.#f.type; }
    get extractable() { return this.#f.extractable; }
    get algorithm() { return this.#f.algorithm; }
    get usages() {
        const f = this.#f;
        return f.usages || (f.usages = kUsages.filter((u, i) => f.mask & (1 << i)));
    }
    get [Symbol.toStringTag]() { return 'CryptoKey'; }
    [Symbol.for('nodejs.util.inspect.custom')]() {
        const { type, extractable, algorithm, usages } = this;
        return 'CryptoKey ' + require('node/util').inspect({ type, extractable, algorithm, usages }, { depth: 1 });
    }
    static { fields = (k) => (#f in k ? k.#f : undefined); }
}
/// data: the bytes of a secret key, or the native key.
function makeKey(type, extractable, algorithm, mask, data) {
    return new CryptoKey(kToken, { type, extractable, algorithm, mask, usages: undefined, data });
}
function keyOf(key, position, name, method) {
    const f = key !== null && typeof key === 'object' ? fields(key) : undefined;
    if (!f) throw typeError('ERR_INVALID_ARG_TYPE', `Argument ${position} ('${name}') to SubtleCrypto.${method} must be an instance of CryptoKey`);
    return f;
}
/// The key's fields when it is of the algorithm and has the usage.
function keyFor(key, position, name, method, algorithm, usage) {
    const f = keyOf(key, position, name, method);
    if (f.algorithm.name !== algorithm) throw invalidAccess('Key algorithm mismatch');
    if (!(f.mask & usage)) throw invalidAccess(`Unable to use this key to ${method}`);
    return f;
}

// ---- the operations on bytes ----
function digestBytes(hash, data) {
    const h = nc.hash(kHashes[hash][0]);
    nc.hashUpdate(h, data);
    return nc.hashDigest(h);
}
function hmacBytes(hash, key, data) {
    const h = nc.hmac(kHashes[hash][0], key);
    nc.hashUpdate(h, data);
    return nc.hashDigest(h);
}
function equalBytes(a, b) {
    if (a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
}
/// One whole run of a cipher; null when the final block or the tag is wrong.
function cipherRun(name, key, iv, decrypt, data) {
    const c = nc.cipher(name, key, iv, decrypt);
    if (c === null) return null;
    let a;
    // (A key wrap fails in its update.)
    try { a = nc.cipherUpdate(c, data); } catch { return null; }
    const b = nc.cipherFinal(c);
    if (b === null) return null;
    return b.length ? concat(a, b) : a;
}

const kGcmTags = [32, 64, 96, 104, 112, 120, 128];
/// The parameters of encrypt and decrypt, checked: [name, ...values].
function cryptParams(algorithm, op = 'crypt') {
    const name = nameOf(algorithm, op);
    if (name === 'AES-CBC') return [name, bufferMember(algorithm, 'AesCbcCfbParams', 'iv')];
    if (name === 'AES-CTR') return [name, bufferMember(algorithm, 'AesCtrParams', 'counter'), numberMember(algorithm, 'AesCtrParams', 'length', 'octet')];
    if (name === 'AES-GCM') {
        const iv = bufferMember(algorithm, 'AesGcmParams', 'iv');
        const aad = algorithm.additionalData === undefined ? undefined : view(algorithm.additionalData);
        return [name, iv, aad, algorithm.tagLength === undefined ? 128 : Number(algorithm.tagLength)];
    }
    if (name === 'RSA-OAEP') return [name, algorithm !== null && typeof algorithm === 'object' && algorithm.label !== undefined ? view(algorithm.label) : undefined];
    return [name];
}
function aesCtr(key, counter, bits, data, decrypt) {
    if (counter.length !== 16 || !(bits >= 1 && bits <= 128)) throw operationError();
    const name = `aes-${key.length * 8}-ctr`;
    const blocks = Math.ceil(data.length / 16);
    if (bits < 128) {
        // Only the low bits of the block count; they start again at zero while the other bits stay. OpenSSL counts
        // with the whole block, so the data that passes the end goes in a second run.
        let low = 0n;
        for (let i = 0; i < 16; i++) low = (low << 8n) | BigInt(counter[i]);
        const size = 1n << BigInt(bits);
        low &= size - 1n;
        if (BigInt(blocks) > size) throw operationError();
        const first = Number(size - low);
        if (blocks > first) {
            const start = new Uint8Array(counter);
            for (let i = 15, left = bits; left > 0; i--, left -= 8) start[i] = left >= 8 ? 0 : start[i] & (0xff << left);
            const a = cipherRun(name, key, counter, decrypt, data.subarray(0, first * 16));
            const b = cipherRun(name, key, start, decrypt, data.subarray(first * 16));
            return concat(a, b);
        }
    }
    return cipherRun(name, key, counter, decrypt, data);
}
const kWrapIv = new Uint8Array(8).fill(0xa6);
function aesKw(key, data, decrypt) {
    if (data.length % 8 !== 0 || data.length < (decrypt ? 24 : 16)) throw operationError();
    const out = cipherRun(`aes${key.length * 8}-wrap`, key, kWrapIv, decrypt, data);
    if (out === null) throw operationError();
    return out;
}
/// Encrypt or decrypt with a key's fields and checked parameters.
function crypt(p, f, data, decrypt) {
    const name = p[0];
    if (name === 'AES-CBC') {
        if (p[1].length !== 16) throw operationError('algorithm.iv must contain exactly 16 bytes');
        const out = cipherRun(`aes-${f.data.length * 8}-cbc`, f.data, p[1], decrypt, data);
        if (out === null) throw operationError();
        return out;
    }
    if (name === 'AES-CTR') return aesCtr(f.data, p[1], p[2], data, decrypt);
    if (name === 'AES-GCM') {
        const [, iv, aad, tagBits] = p;
        if (!kGcmTags.includes(tagBits)) throw operationError(`${tagBits} is not a valid AES-GCM tag length`);
        const tag = tagBits / 8;
        if (iv.length === 0 || (decrypt && data.length < tag)) throw operationError();
        const c = nc.cipher(`aes-${f.data.length * 8}-gcm`, f.data, iv, decrypt);
        if (c === null) throw operationError();
        if (aad && aad.length) nc.cipherSetAAD(c, aad);
        // (The final call can give bytes too: CNG keeps back what is short of a block.)
        if (decrypt) {
            nc.cipherSetTag(c, data.subarray(data.length - tag));
            const out = nc.cipherUpdate(c, data.subarray(0, data.length - tag));
            const last = nc.cipherFinal(c);
            if (last === null) throw operationError();
            return last.length ? concat(out, last) : out;
        }
        const out = nc.cipherUpdate(c, data);
        return concat(out, nc.cipherFinal(c), nc.cipherGetTag(c, tag));
    }
    if (name === 'AES-KW') return aesKw(f.data, data, decrypt);
    // RSA-OAEP
    if (f.type !== (decrypt ? 'private' : 'public')) throw invalidAccess(`Unable to use this key to ${decrypt ? 'decrypt' : 'encrypt'}`);
    const out = pk.rsaCrypt(f.data, decrypt ? 1 : 0, data, 4, kHashes[f.algorithm.hash.name][0], p[1]);
    if (out === null) throw operationError();
    return out;
}

function signParams(algorithm) {
    const name = nameOf(algorithm, 'sign');
    if (name === 'RSA-PSS') return [name, numberMember(algorithm, 'RsaPssParams', 'saltLength', 'unsigned long')];
    if (name === 'ECDSA') return [name, hashOf(algorithm, 'EcdsaParams')];
    return [name];
}
function signBytes(p, f, data) {
    const name = p[0];
    if (name === 'HMAC') return hmacBytes(f.algorithm.hash.name, f.data, data);
    let out;
    if (name === 'RSASSA-PKCS1-v1_5') out = pk.sign(f.data, kHashes[f.algorithm.hash.name][0], data, 1, undefined, false);
    else if (name === 'RSA-PSS') out = pk.sign(f.data, kHashes[f.algorithm.hash.name][0], data, 6, p[1], false);
    else if (name === 'ECDSA') out = pk.sign(f.data, kHashes[p[1]][0], data, 0, undefined, true);
    else out = pk.sign(f.data, null, data, 0, undefined, false);
    if (out === null) throw operationError();
    return out;
}
function verifyBytes(p, f, signature, data) {
    const name = p[0];
    if (name === 'HMAC') return equalBytes(hmacBytes(f.algorithm.hash.name, f.data, data), signature);
    if (name === 'RSASSA-PKCS1-v1_5') return pk.verify(f.data, kHashes[f.algorithm.hash.name][0], data, signature, 1, undefined, false) === true;
    if (name === 'RSA-PSS') return pk.verify(f.data, kHashes[f.algorithm.hash.name][0], data, signature, 6, p[1], false) === true;
    if (name === 'ECDSA') return pk.verify(f.data, kHashes[p[1]][0], data, signature, 0, undefined, true) === true;
    return pk.verify(f.data, null, data, signature, 0, undefined, false) === true;
}

// ---- keys ----
const kAesUsages = ENCRYPT | DECRYPT | WRAP | UNWRAP;
const isAes = (name) => name.startsWith('AES-');
const isRsa = (name) => name.startsWith('RSA');
const isEc = (name) => name === 'ECDSA' || name === 'ECDH';
const signs = (name) => name === 'RSASSA-PKCS1-v1_5' || name === 'RSA-PSS' || name === 'ECDSA' || name === 'Ed25519';
/// The usages a public and a private key of the algorithm can have.
const publicUsages = (name) => (signs(name) ? VERIFY : name === 'RSA-OAEP' ? ENCRYPT | WRAP : 0);
const privateUsages = (name) => (signs(name) ? SIGN : name === 'RSA-OAEP' ? DECRYPT | UNWRAP : DERIVE_KEY | DERIVE_BITS);

function curveOf(algorithm) {
    const curve = algorithm !== null && typeof algorithm === 'object' ? algorithm.namedCurve : undefined;
    if (curve === undefined) throw missing('EcKeyParams', 'namedCurve', 'DOMString');
    if (!kCurves[curve]) throw notSupported();
    return String(curve);
}
/// The algorithm object of a key of two parts, read from the native key.
function pairAlgorithm(name, handle, hash, curve) {
    if (isRsa(name)) return { name, modulusLength: pk.info(handle).bits, publicExponent: pk.params(handle).e, hash: { name: hash } };
    if (isEc(name)) return { name, namedCurve: curve };
    return { name };
}
/// A native key that is of the algorithm, or a DataError.
function checked(handle, name, curve) {
    if (handle === null || handle === false) throw dataError('Invalid keyData');
    const info = pk.info(handle);
    const want = isRsa(name) ? 'rsa' : isEc(name) ? 'ec' : name.toLowerCase();
    if (info.type !== want) throw dataError('Invalid key type');
    if (want === 'ec' && info.curve !== kCurves[curve]) throw dataError('Named curve mismatch');
    return handle;
}

function generateSecret(name, algorithm, extractable, mask) {
    if (isAes(name)) {
        const length = numberMember(algorithm, 'AesKeyParams', 'length', 'unsigned short');
        if (mask & ~(name === 'AES-KW' ? WRAP | UNWRAP : kAesUsages)) throw new SyntaxError('Unsupported key usage for an AES key');
        if (!mask) throw new SyntaxError('Usages cannot be empty when creating a key.');
        if (length !== 128 && length !== 192 && length !== 256) throw operationError();
        const bytes = new Uint8Array(length / 8);
        nc.random(bytes);
        return makeKey('secret', extractable, { name, length }, mask, bytes);
    }
    const hash = hashOf(algorithm, 'HmacKeyParams');
    if (mask & ~(SIGN | VERIFY)) throw new SyntaxError('Unsupported key usage for an HMAC key');
    if (!mask) throw new SyntaxError('Usages cannot be empty when creating a key.');
    const length = algorithm.length === undefined ? kHashes[hash][1] : Number(algorithm.length);
    if (!(length > 0) || length % 8 !== 0) throw operationError();
    const bytes = new Uint8Array(length / 8);
    nc.random(bytes);
    return makeKey('secret', extractable, { name, hash: { name: hash }, length }, mask, bytes);
}
function pairOf(name, handle, hash, curve, extractable, mask) {
    const algorithm = pairAlgorithm(name, handle, hash, curve);
    return {
        privateKey: makeKey('private', extractable, algorithm, mask & privateUsages(name), handle),
        publicKey: makeKey('public', true, algorithm, mask & publicUsages(name), pk.publicOf(handle)),
    };
}
function generatePair(name, algorithm, extractable, mask) {
    platform();
    let hash, curve, bits, exponent;
    if (isRsa(name)) {
        bits = numberMember(algorithm, 'RsaHashedKeyGenParams', 'modulusLength', 'unsigned long');
        exponent = algorithm.publicExponent;
        if (!(exponent instanceof Uint8Array)) throw missing('RsaHashedKeyGenParams', 'publicExponent', 'Uint8Array');
        hash = hashOf(algorithm, 'RsaHashedKeyGenParams');
    } else if (isEc(name)) {
        curve = curveOf(algorithm);
    }
    if (mask & ~(publicUsages(name) | privateUsages(name)))
        throw new SyntaxError(isRsa(name) ? 'Unsupported key usage for a RSA key' : 'A required parameter was missing or out-of-range');
    if (!(mask & privateUsages(name))) throw new SyntaxError('Usages cannot be empty when creating a key.');
    if (isRsa(name)) {
        // The primes of an RSA key take long to find: on the pool.
        return new Promise((resolve, reject) => {
            pk.generate('rsa', bits, exponent, (handle) => {
                if (handle === null) reject(operationError());
                else resolve(pairOf(name, handle, hash, curve, extractable, mask));
            });
        });
    }
    const handle = pk.generate(isEc(name) ? 'ec' : name.toLowerCase(), isEc(name) ? kCurves[curve] : undefined);
    if (handle === null) throw operationError();
    return pairOf(name, handle, hash, curve, extractable, mask);
}

const b64 = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64url');
function unb64(text) {
    if (typeof text !== 'string') throw dataError('Invalid keyData');
    return Buffer.from(text, 'base64url');
}
const kJwkHash = { 'SHA-1': '1', 'SHA-224': '224', 'SHA-256': '256', 'SHA-384': '384', 'SHA-512': '512' };
/// The "alg" of a key in a JWK, or undefined when it has none.
function jwkAlg(algorithm) {
    const name = algorithm.name;
    if (isAes(name)) return `A${algorithm.length}${name.slice(4)}`;
    if (name === 'Ed25519') return 'Ed25519';
    const digits = algorithm.hash && kJwkHash[algorithm.hash.name];
    if (!digits) return undefined;
    if (name === 'HMAC') return 'HS' + digits;
    if (name === 'RSASSA-PKCS1-v1_5') return 'RS' + digits;
    if (name === 'RSA-PSS') return 'PS' + digits;
    if (name === 'RSA-OAEP') return digits === '1' ? 'RSA-OAEP' : 'RSA-OAEP-' + digits;
    return undefined;
}
/// The members of a JWK that every kind of key has, checked against what was asked. `alg`: what "alg" may be.
function jwkCheck(jwk, kty, alg, extractable, mask, use, pair) {
    const invalid = pair ? 'Invalid keyData' : undefined;
    if (jwk.kty !== kty) throw dataError(invalid);
    if (mask && jwk.use !== undefined && jwk.use !== use) throw dataError(pair ? 'Invalid JWK "use" Parameter' : undefined);
    if (jwk.key_ops !== undefined) {
        if (!Array.isArray(jwk.key_ops)) throw dataError(invalid);
        for (let i = 0; i < kUsages.length; i++)
            if ((mask & (1 << i)) && !jwk.key_ops.includes(kUsages[i])) throw dataError(invalid);
    }
    if (jwk.ext === false && extractable) throw dataError(invalid);
    if (jwk.alg !== undefined && alg !== undefined && jwk.alg !== alg && !(alg === 'Ed25519' && jwk.alg === 'EdDSA'))
        throw dataError(alg.startsWith('A') ? undefined : 'JWK "alg" does not match the requested algorithm');
}

function importSecret(name, format, keyData, algorithm, extractable, mask) {
    if (name === 'HKDF' || name === 'PBKDF2') {
        if (format !== 'raw') throw notSupported();
        const bytes = dataOf(keyData, 'importKey', '2nd');
        if (mask & ~(DERIVE_KEY | DERIVE_BITS)) throw new SyntaxError(`Unsupported key usage for a ${name} key`);
        if (extractable) throw new SyntaxError(`${name} keys are not extractable`);
        if (!mask) throw new SyntaxError('Usages cannot be empty when importing a secret key.');
        return makeKey('secret', false, { name }, mask, bytes.slice());
    }
    const hash = name === 'HMAC' ? hashOf(algorithm, 'HmacKeyParams') : undefined;
    if (format !== 'raw' && format !== 'jwk') throw notSupported();
    if (mask & ~(name === 'HMAC' ? SIGN | VERIFY : name === 'AES-KW' ? WRAP | UNWRAP : kAesUsages))
        throw new SyntaxError(name === 'HMAC' ? 'Unsupported key usage for HMAC key' : 'Unsupported key usage for an AES key');
    if (!mask) throw new SyntaxError('Usages cannot be empty when importing a secret key.');
    let bytes;
    if (format === 'jwk') {
        if (keyData === null || typeof keyData !== 'object' || view(keyData)) throw new TypeError('Type error');
        if (typeof keyData.k !== 'string') throw dataError();
        bytes = unb64(keyData.k);
        jwkCheck(keyData, 'oct', jwkAlg(name === 'HMAC' ? { name, hash: { name: hash } } : { name, length: bytes.length * 8 }), extractable, mask, name === 'HMAC' ? 'sig' : 'enc', false);
    } else {
        bytes = dataOf(keyData, 'importKey', '2nd').slice();
    }
    if (name === 'HMAC') {
        if (bytes.length === 0) throw dataError('Zero-length key is not supported');
        const length = algorithm.length === undefined ? bytes.length * 8 : Number(algorithm.length);
        if (length !== bytes.length * 8) throw notSupported('Unsupported HmacImportParams.length');
        return makeKey('secret', extractable, { name, hash: { name: hash }, length }, mask, bytes);
    }
    if (bytes.length !== 16 && bytes.length !== 24 && bytes.length !== 32) throw dataError();
    return makeKey('secret', extractable, { name, length: bytes.length * 8 }, mask, bytes);
}
function importPair(name, format, keyData, algorithm, extractable, mask) {
    platform();
    const hash = isRsa(name) ? hashOf(algorithm, 'RsaHashedImportParams') : undefined;
    const curve = isEc(name) ? curveOf(algorithm) : undefined;
    if (format === 'raw' && isRsa(name)) throw notSupported(`Unable to import ${name} using raw format`);
    if (format === 'jwk' && (keyData === null || typeof keyData !== 'object' || view(keyData))) throw new TypeError('Type error');
    const priv = format === 'pkcs8' || (format === 'jwk' && keyData.d !== undefined);
    if (mask & ~(priv ? privateUsages(name) : publicUsages(name))) throw new SyntaxError(`Unsupported key usage for an ${name} key`);
    if (priv && !mask) throw new SyntaxError('Usages cannot be empty when importing a private key.');
    let handle;
    if (format === 'raw') {
        const bytes = dataOf(keyData, 'importKey', '2nd');
        handle = isEc(name) ? pk.fromParams('ec', { curve: kCurves[curve], pub: bytes }) : bytes.length === 32 ? pk.fromParams(name.toLowerCase(), { pub: bytes }) : null;
    } else if (format === 'jwk') {
        if (!isRsa(name) && !isEc(name) && keyData.crv !== name) throw dataError('JWK "crv" Parameter and algorithm name mismatch');
        const alg = isRsa(name) ? jwkAlg({ name, hash: { name: hash } }) : name === 'ECDSA' ? 'ES' + (curve === 'P-521' ? '512' : curve.slice(2)) : name === 'Ed25519' ? name : undefined;
        jwkCheck(keyData, isRsa(name) ? 'RSA' : isEc(name) ? 'EC' : 'OKP', alg, extractable, mask, name === 'RSA-OAEP' || name === 'ECDH' || name === 'X25519' ? 'enc' : 'sig', true);
        if (isRsa(name)) {
            const o = { n: unb64(keyData.n), e: unb64(keyData.e) };
            // A private key has all the numbers of its two primes.
            if (priv) for (const m of ['d', 'p', 'q', 'dp', 'dq', 'qi']) o[m] = unb64(keyData[m]);
            handle = pk.fromParams('rsa', o);
        } else if (isEc(name)) {
            if (keyData.crv !== curve) throw dataError('JWK "crv" does not match the requested algorithm');
            const x = unb64(keyData.x), y = unb64(keyData.y);
            const size = curve === 'P-256' ? 32 : curve === 'P-384' ? 48 : 66;
            if (x.length !== size || y.length !== size) throw dataError('Invalid keyData');
            const pub = new Uint8Array(1 + size * 2);
            pub[0] = 4;
            pub.set(x, 1);
            pub.set(y, 1 + size);
            handle = pk.fromParams('ec', priv ? { curve: kCurves[curve], pub, d: unb64(keyData.d) } : { curve: kCurves[curve], pub });
        } else {
            const raw = unb64(priv ? keyData.d : keyData.x);
            handle = raw.length === 32 ? pk.fromParams(name.toLowerCase(), priv ? { priv: raw } : { pub: raw }) : null;
        }
    } else {
        handle = pk.parse(dataOf(keyData, 'importKey', '2nd'), priv ? 2 : 5);
    }
    checked(handle, name, curve);
    return makeKey(priv ? 'private' : 'public', extractable, pairAlgorithm(name, handle, hash, curve), mask, handle);
}
function importAny(format, keyData, algorithm, extractable, usages) {
    const name = nameOf(algorithm, 'import');
    const mask = usageMask(usages);
    return isAes(name) || name === 'HMAC' || name === 'HKDF' || name === 'PBKDF2'
        ? importSecret(name, format, keyData, algorithm, !!extractable, mask) : importPair(name, format, keyData, algorithm, !!extractable, mask);
}

/// A JWK with its members in the order of their names, as WebKit gives them.
function sorted(o) {
    const out = {};
    for (const k of Object.keys(o).sort()) if (o[k] !== undefined) out[k] = o[k];
    return out;
}
function exportAny(format, f) {
    const { algorithm, data } = f;
    const name = algorithm.name;
    if (f.type === 'secret') {
        if (format === 'raw') return data.slice().buffer;
        if (format !== 'jwk') throw notSupported();
        return sorted({ kty: 'oct', k: b64(data), alg: jwkAlg(algorithm), ext: f.extractable, key_ops: kUsages.filter((u, i) => f.mask & (1 << i)) });
    }
    if (format === 'spki' || format === 'pkcs8') {
        if (f.type !== (format === 'spki' ? 'public' : 'private')) throw invalidAccess('The requested operation is not valid for the provided key');
        const der = pk.export(data, format === 'spki' ? 0 : 4);
        if (der === null) throw operationError();
        return bufferOf(der);
    }
    const p = pk.params(data);
    if (format === 'raw') {
        if (isRsa(name)) throw notSupported();
        if (f.type !== 'public') throw invalidAccess('The requested operation is not valid for the provided key');
        if (!isEc(name)) return bufferOf(p.pub);
        const out = new Uint8Array(1 + p.x.length * 2);
        out[0] = 4;
        out.set(p.x, 1);
        out.set(p.y, 1 + p.x.length);
        return out.buffer;
    }
    const jwk = { ext: f.extractable, key_ops: kUsages.filter((u, i) => f.mask & (1 << i)), alg: jwkAlg(algorithm) };
    if (isRsa(name)) {
        jwk.kty = 'RSA';
        for (const m of Object.keys(p)) jwk[m] = b64(p[m]);
    } else if (isEc(name)) {
        jwk.kty = 'EC';
        jwk.crv = algorithm.namedCurve;
        jwk.x = b64(p.x);
        jwk.y = b64(p.y);
        if (p.d) jwk.d = b64(p.d);
    } else {
        jwk.kty = 'OKP';
        jwk.crv = name;
        jwk.x = b64(p.pub);
        if (p.priv) jwk.d = b64(p.priv);
    }
    return sorted(jwk);
}

// ---- derivation ----
/// The parameters of deriveBits and deriveKey, checked.
function deriveParams(algorithm) {
    const name = nameOf(algorithm, 'derive');
    if (name === 'ECDH' || name === 'X25519') {
        const dict = name === 'ECDH' ? 'EcdhKeyDeriveParams' : 'X25519Params';
        const pub = algorithm !== null && typeof algorithm === 'object' ? algorithm.public : undefined;
        if (pub === undefined) throw missing(dict, 'publicKey', 'CryptoKey');
        const f = pub !== null && typeof pub === 'object' ? fields(pub) : undefined;
        if (!f) throw typeError('ERR_INVALID_ARG_TYPE', `Member ${dict}.publicKey must be an instance of CryptoKey`);
        return [name, f];
    }
    if (name === 'HKDF') return [name, hashOf(algorithm, 'HkdfParams'), bufferMember(algorithm, 'HkdfParams', 'salt'), bufferMember(algorithm, 'HkdfParams', 'info')];
    return [name, hashOf(algorithm, 'Pbkdf2Params'), bufferMember(algorithm, 'Pbkdf2Params', 'salt'), numberMember(algorithm, 'Pbkdf2Params', 'iterations', 'unsigned long')];
}
/// The bytes, or a promise of them. length: bits, or null for all that the algorithm gives.
function deriveBytes(p, f, length) {
    const name = p[0];
    if (name === 'ECDH' || name === 'X25519') {
        const pub = p[1];
        if (pub.type !== 'public') throw invalidAccess('The requested operation is not valid for the provided key');
        if (pub.algorithm.name !== name) throw invalidAccess('key algorithm mismatch');
        if (pub.algorithm.namedCurve !== f.algorithm.namedCurve) throw invalidAccess('Named curve mismatch');
        const out = platform().derive(f.data, pub.data);
        if (out === null) throw operationError();
        if (length === null) return out;
        if (length > out.length * 8) throw operationError('derived bit length is too small');
        return out.subarray(0, Math.ceil(length / 8));
    }
    if (length === null) throw operationError('length cannot be null');
    if (length % 8 !== 0) throw operationError('length must be a multiple of 8');
    if (length === 0) return new Uint8Array(0);
    let out;
    if (name === 'HKDF') {
        out = platform().hkdf(kHashes[p[1]][0], f.data, p[2], p[3], length / 8);
    } else {
        if (!(p[3] > 0)) throw operationError();
        // (On a thread of the pool; the native on Windows gives the key at once.)
        const { promise, resolve } = Promise.withResolvers();
        out = nc.pbkdf2(f.data, p[2], p[3], length / 8, kHashes[p[1]][0], resolve);
        if (out === undefined) return promise;
    }
    if (!out) throw operationError();
    return out;
}
/// The bits a key of the algorithm takes from a derivation; null for all of them.
function keyLength(algorithm) {
    const name = nameOf(algorithm, 'length');
    if (isAes(name)) {
        const length = numberMember(algorithm, 'AesKeyParams', 'length', 'unsigned short');
        if (length !== 128 && length !== 192 && length !== 256) throw operationError('Cannot get key length from derivedKeyType');
        return length;
    }
    if (name === 'HMAC') {
        const hash = hashOf(algorithm, 'HmacKeyParams');
        return algorithm.length === undefined ? kHashes[hash][1] : Number(algorithm.length);
    }
    return null;
}

/// The bytes of a key in a format, as wrapKey encrypts them.
function exportBytes(format, f) {
    const out = exportAny(format, f);
    return format === 'jwk' ? new TextEncoder().encode(JSON.stringify(out)) : new Uint8Array(out);
}

class SubtleCrypto {
    constructor() {
        if (arguments[0] !== kToken) throw new TypeError('Illegal constructor');
    }
    async encrypt(algorithm, key, data) {
        enough(arguments, 3);
        const p = cryptParams(algorithm);
        const bytes = dataOf(data, 'encrypt', '3rd');
        return bufferOf(crypt(p, keyFor(key, 2, 'key', 'encrypt', p[0], ENCRYPT), bytes, false));
    }
    async decrypt(algorithm, key, data) {
        enough(arguments, 3);
        const p = cryptParams(algorithm);
        const bytes = dataOf(data, 'decrypt', '3rd');
        return bufferOf(crypt(p, keyFor(key, 2, 'key', 'decrypt', p[0], DECRYPT), bytes, true));
    }
    async sign(algorithm, key, data) {
        enough(arguments, 3);
        const p = signParams(algorithm);
        const bytes = dataOf(data, 'sign', '3rd');
        return bufferOf(signBytes(p, keyFor(key, 2, 'key', 'sign', p[0], SIGN), bytes));
    }
    async verify(algorithm, key, signature, data) {
        enough(arguments, 4);
        const p = signParams(algorithm);
        const sig = dataOf(signature, 'verify', '3rd'), bytes = dataOf(data, 'verify', '4th');
        return verifyBytes(p, keyFor(key, 2, 'key', 'verify', p[0], VERIFY), sig, bytes);
    }
    async digest(algorithm, data) {
        enough(arguments, 2);
        const name = nameOf(algorithm, 'digest');
        const bytes = view(data);
        if (!bytes) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('data', 'ArrayBuffer, Buffer, TypedArray, or DataView', data);
        return bufferOf(digestBytes(name, bytes));
    }
    async generateKey(algorithm, extractable, keyUsages) {
        enough(arguments, 3);
        const name = nameOf(algorithm, 'generate');
        const mask = usageMask(keyUsages);
        return isAes(name) || name === 'HMAC' ? generateSecret(name, algorithm, !!extractable, mask) : generatePair(name, algorithm, !!extractable, mask);
    }
    async deriveKey(algorithm, baseKey, derivedKeyType, extractable, keyUsages) {
        enough(arguments, 5);
        const p = deriveParams(algorithm);
        const length = keyLength(derivedKeyType);
        const f = keyOf(baseKey, 2, 'baseKey', 'deriveKey');
        if (f.algorithm.name !== p[0]) throw invalidAccess('Key algorithm mismatch');
        if (!(f.mask & DERIVE_KEY)) throw invalidAccess('baseKey does not have deriveKey usage');
        return importAny('raw', await deriveBytes(p, f, length), derivedKeyType, extractable, keyUsages);
    }
    async deriveBits(algorithm, baseKey, length) {
        enough(arguments, 2);
        const p = deriveParams(algorithm);
        const f = keyOf(baseKey, 2, 'baseKey', 'deriveBits');
        if (f.algorithm.name !== p[0]) throw invalidAccess('Key algorithm mismatch');
        if (!(f.mask & DERIVE_BITS)) throw invalidAccess('baseKey does not have deriveBits usage');
        const out = await deriveBytes(p, f, length === undefined || length === null ? null : Number(length));
        return out.slice().buffer;
    }
    async importKey(format, keyData, algorithm, extractable, keyUsages) {
        enough(arguments, 5);
        return importAny(formatOf(format, 'importKey'), keyData, algorithm, extractable, keyUsages);
    }
    async exportKey(format, key) {
        enough(arguments, 2);
        formatOf(format, 'exportKey');
        const f = keyOf(key, 2, 'key', 'exportKey');
        if (f.algorithm.name === 'HKDF' || f.algorithm.name === 'PBKDF2') throw notSupported('The operation is not supported.');
        if (!f.extractable) throw invalidAccess('key is not extractable');
        return exportAny(format, f);
    }
    async wrapKey(format, key, wrappingKey, wrapAlgorithm) {
        enough(arguments, 4);
        formatOf(format, 'wrapKey');
        const p = cryptParams(wrapAlgorithm, 'wrap');
        const f = keyOf(key, 2, 'key', 'wrapKey');
        const w = keyFor(wrappingKey, 3, 'wrappingKey', 'wrapKey', p[0], WRAP);
        if (!f.extractable) throw invalidAccess('key is not extractable');
        let bytes = exportBytes(format, f);
        // AES-KW takes whole blocks of eight bytes: the text of a JWK is filled with spaces.
        if (p[0] === 'AES-KW' && format === 'jwk' && bytes.length % 8) bytes = concat(bytes, new Uint8Array(8 - bytes.length % 8).fill(32));
        return bufferOf(crypt(p, w, bytes, false));
    }
    async unwrapKey(format, wrappedKey, unwrappingKey, unwrapAlgorithm, unwrappedKeyAlgorithm, extractable, keyUsages) {
        enough(arguments, 7);
        formatOf(format, 'unwrapKey');
        const bytes = dataOf(wrappedKey, 'unwrapKey', '2nd');
        const p = cryptParams(unwrapAlgorithm, 'wrap');
        nameOf(unwrappedKeyAlgorithm, 'import');
        const w = keyFor(unwrappingKey, 3, 'unwrappingKey', 'unwrapKey', p[0], UNWRAP);
        let keyData = crypt(p, w, bytes, true);
        if (format === 'jwk') {
            try { keyData = JSON.parse(new TextDecoder().decode(keyData)); } catch { throw dataError('WrappedKey cannot be converted to a JSON object'); }
        }
        return importAny(format, keyData, unwrappedKeyAlgorithm, extractable, keyUsages);
    }
    async getPublicKey(key, keyUsages) {
        enough(arguments, 2);
        const f = keyOf(key, 1, 'key', 'getPublicKey');
        if (f.type !== 'private') throw dom(f.type === 'public' ? 'InvalidAccessError' : 'NotSupportedError', 'key must be a private key');
        const mask = usageMask(keyUsages);
        const name = f.algorithm.name;
        if (mask & ~publicUsages(name)) throw new SyntaxError(`Unsupported key usage for an ${name} key`);
        return makeKey('public', true, f.algorithm, mask, pk.publicOf(f.data));
    }
    // ML-KEM is not in the OpenSSL that pechka is built on.
    async encapsulateBits(encapsulationAlgorithm, encapsulationKey) { enough(arguments, 2); throw notSupported('Unrecognized algorithm name'); }
    async encapsulateKey(encapsulationAlgorithm, encapsulationKey, sharedKeyAlgorithm, extractable, keyUsages) { enough(arguments, 5); throw notSupported('Unrecognized algorithm name'); }
    async decapsulateBits(decapsulationAlgorithm, decapsulationKey, ciphertext) { enough(arguments, 3); throw notSupported('Unrecognized algorithm name'); }
    async decapsulateKey(decapsulationAlgorithm, decapsulationKey, ciphertext, sharedKeyAlgorithm, extractable, keyUsages) { enough(arguments, 6); throw notSupported('Unrecognized algorithm name'); }
    get [Symbol.toStringTag]() { return 'SubtleCrypto'; }
}
// WebKit counts deriveBits' length as required.
Object.defineProperty(SubtleCrypto.prototype.deriveBits, 'length', { value: 2 });

const subtle = new SubtleCrypto(kToken);

module.exports = { SubtleCrypto, CryptoKey, subtle, fields, importAny };
