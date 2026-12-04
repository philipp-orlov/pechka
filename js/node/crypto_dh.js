// node:crypto's Diffie-Hellman: DiffieHellman and its groups by modular powers (native.pkey.modPow), ECDH on OpenSSL's
// keys, and the prime functions.
'use strict';

const nc = native.crypto;
const pk = native.pkey;  // absent on Windows
const { codes, makeError } = require('internal/errors');
const keys = require('node/crypto_keys');
const adopt = require('internal/adopt');

const kState = Symbol('kState');
const hidden = (object, state) => Object.defineProperty(object, kState, { value: state });
const encoded = (bytes, encoding) => {
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return encoding && encoding !== 'buffer' ? b.toString(encoding) : b;
};
const toBigInt = (bytes) => (bytes.length ? BigInt('0x' + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')) : 0n);
function padded(bytes, size) {
    if (bytes.length >= size) return bytes;
    const out = new Uint8Array(size);
    out.set(bytes, size - bytes.length);
    return out;
}

// ---- DiffieHellman ----
/// What DH_check says of a prime and a generator; the primes of the groups are known to be safe.
function verifyError(state) {
    const p = toBigInt(state.prime), g = toBigInt(state.generator);
    let codes = 0;
    if (!state.group) {
        if (!pk.checkPrime(state.prime, 0)) codes |= 1;
        else if (!checkPrimeSync((p - 1n) / 2n)) codes |= 2;
    }
    if (g === 2n) { if (p % 24n !== 11n) codes |= 8; }
    else if (g === 5n) { if (p % 10n !== 3n && p % 10n !== 7n) codes |= 8; }
    else codes |= 4;
    return codes;
}
function dhInit(self, prime, generator, group) {
    const state = { prime, generator, group, priv: null, pub: null, error: undefined };
    hidden(self, state);
    Object.defineProperty(self, 'verifyError', {
        enumerable: true, configurable: true,
        get() { return state.error === undefined ? (state.error = verifyError(state)) : state.error; },
    });
}
const dhMethods = {
    generateKeys(encoding = undefined) {
        const s = this[kState];
        if (s.priv === null) {
            // A private number below the prime: one bit shorter.
            const priv = new Uint8Array(s.prime.length);
            nc.random(priv);
            let bits = 0;
            for (let v = s.prime[0]; v; v >>= 1) bits++;
            priv[0] &= (1 << (bits - 1)) - 1;
            s.priv = priv;
            s.pub = null;
        }
        if (s.pub === null) s.pub = pk.modPow(s.generator, s.priv, s.prime);
        return encoded(s.pub, encoding);
    },
    computeSecret(key, inputEncoding = undefined, outputEncoding = undefined) {
        const s = this[kState];
        const other = keys.bytesOf(key, inputEncoding, 'key');
        // The other side's number is between 1 and the prime less 1.
        const v = toBigInt(other);
        if (v <= 1n || v >= toBigInt(s.prime) - 1n) throw makeError(RangeError, 'ERR_CRYPTO_INVALID_KEYTYPE', 'Supplied key is invalid');
        if (s.priv === null) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to compute shared secret');
        return encoded(padded(pk.modPow(other, s.priv, s.prime), s.prime.length), outputEncoding);
    },
    getPrime(encoding = undefined) { return encoded(this[kState].prime, encoding); },
    getGenerator(encoding = undefined) { return encoded(this[kState].generator, encoding); },
    getPublicKey(encoding = undefined) {
        const s = this[kState];
        if (s.pub === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'No public key - did you forget to generate one?');
        return encoded(s.pub, encoding);
    },
    getPrivateKey(encoding = undefined) {
        const s = this[kState];
        if (s.priv === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'No private key - did you forget to generate one?');
        return encoded(s.priv, encoding);
    },
    setPublicKey(key, encoding = undefined) {
        this[kState].pub = new Uint8Array(keys.bytesOf(key, encoding, 'key'));
        return this;
    },
    setPrivateKey(key, encoding = undefined) {
        const s = this[kState];
        s.priv = new Uint8Array(keys.bytesOf(key, encoding, 'key'));
        s.pub = null;
        return this;
    },
};
/// A prototype with the methods in the order given and the constructor last, as Node's classes have them.
function methods(Class, list, names) {
    for (const name of names) Object.defineProperty(Class.prototype, name, { value: list[name], writable: true, configurable: true });
    delete Class.prototype.constructor;
    Object.defineProperty(Class.prototype, 'constructor', { value: Class, writable: true, configurable: true });
}

function DiffieHellman(sizeOrKey, keyEncoding, generator = undefined, genEncoding = undefined) {
    if (!(this instanceof DiffieHellman)) return new DiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding);
    keys.platform();
    if (typeof sizeOrKey !== 'number' && typeof sizeOrKey !== 'string' && !keys.view(sizeOrKey))
        throw keys.invalidType('sizeOrKey', 'of type number, string, ArrayBuffer, Buffer, TypedArray, or DataView', sizeOrKey);
    // createDiffieHellman(prime, generator): the second argument is not an encoding.
    if (keyEncoding !== undefined && keyEncoding !== null && (typeof keyEncoding !== 'string' || !Buffer.isEncoding(keyEncoding))) {
        genEncoding = generator;
        generator = keyEncoding;
        keyEncoding = undefined;
    }
    let g;
    if (generator === undefined || generator === null) g = new Uint8Array([2]);
    else if (typeof generator === 'number') {
        let hex = generator.toString(16);
        if (hex.length % 2) hex = '0' + hex;
        g = new Uint8Array(Buffer.from(hex, 'hex'));
    } else g = new Uint8Array(keys.bytesOf(generator, genEncoding, 'generator'));
    let prime;
    if (typeof sizeOrKey === 'number') {
        // A safe prime that the generator suits, as OpenSSL chooses it.
        const small = g.length === 1 ? g[0] : 0;
        const [add, rem] = small === 2 ? [24, 11] : small === 5 ? [10, 3] : [2, 1];
        prime = pk.generatePrime(sizeOrKey, true, new Uint8Array([add]), new Uint8Array([rem]));
        if (prime === null) throw keys.opensslError('Failed to generate the prime');
    } else {
        prime = new Uint8Array(keys.bytesOf(sizeOrKey, keyEncoding, 'sizeOrKey'));
    }
    dhInit(this, prime, g, false);
}
methods(DiffieHellman, dhMethods, ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey', 'setPublicKey', 'setPrivateKey']);

function DiffieHellmanGroup(name) {
    if (!(this instanceof DiffieHellmanGroup)) return new DiffieHellmanGroup(name);
    keys.platform();
    const prime = typeof name === 'string' && /^modp(5|1[4-8])$/.test(name) ? pk.dhGroup(name) : null;
    if (prime === null) throw makeError(Error, 'ERR_CRYPTO_UNKNOWN_DH_GROUP', 'Unknown DH group');
    dhInit(this, prime, new Uint8Array([2]), true);
}
methods(DiffieHellmanGroup, dhMethods, ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey']);

// ---- ECDH ----
const kCurves = { 'P-256': 'prime256v1', 'P-384': 'secp384r1', 'P-521': 'secp521r1' };
const kForms = { compressed: 2, uncompressed: 4, hybrid: 6 };
function formOf(format) {
    if (format === undefined || format === null) return 4;
    const form = kForms[format];
    if (!form) throw makeError(TypeError, 'ERR_CRYPTO_ECDH_INVALID_FORMAT', `Invalid ECDH format: ${format}`);
    return form;
}
function curveOf(curve) {
    if (typeof curve !== 'string') throw codes.ERR_INVALID_ARG_TYPE('curve', 'string', curve);
    const name = kCurves[curve] || curve;
    // (The point at infinity is one zero byte on every curve that OpenSSL knows.)
    if (keys.platform().ecConvert(name, new Uint8Array(1), 4) === null) throw makeError(TypeError, 'ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name');
    return name;
}
function ECDH(curve, options) {
    if (!(this instanceof ECDH)) return new ECDH(curve, options);
    hidden(this, { curve: curveOf(curve), handle: null, priv: null, pub: null });
}
/// Take the numbers of a native key into the state.
function ecKeep(s, handle) {
    const p = pk.params(handle);
    s.handle = handle;
    s.priv = p.d;
    s.pub = new Uint8Array(1 + p.x.length * 2);
    s.pub[0] = 4;
    s.pub.set(p.x, 1);
    s.pub.set(p.y, 1 + p.x.length);
}
methods(ECDH, {
    getPublicKey(encoding, format) {
        const s = this[kState];
        const form = formOf(format);
        if (s.pub === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Failed to get ECDH public key');
        return encoded(form === 4 ? s.pub : pk.ecConvert(s.curve, s.pub, form), encoding);
    },
    getPrivateKey(encoding) {
        const s = this[kState];
        if (s.priv === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Failed to get ECDH private key');
        return encoded(s.priv, encoding);
    },
    setPublicKey(key, encoding) {
        const s = this[kState];
        const pub = pk.ecConvert(s.curve, keys.bytesOf(key, encoding, 'key'), 4);
        if (pub === null) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to convert Buffer to EC_POINT');
        s.pub = pub;
        return this;
    },
    setPrivateKey(key, encoding) {
        const s = this[kState];
        const handle = pk.fromParams('ec', { curve: s.curve, d: keys.bytesOf(key, encoding, 'key') });
        if (handle === null) throw makeError(RangeError, 'ERR_CRYPTO_INVALID_KEYTYPE', 'Private key is not valid for specified curve');
        ecKeep(s, handle);
        return this;
    },
    generateKeys(encoding = undefined, format = undefined) {
        const s = this[kState];
        const handle = pk.generate('ec', s.curve);
        if (handle === null) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to create key using named curve');
        ecKeep(s, handle);
        return this.getPublicKey(encoding, format);
    },
    computeSecret(key, inputEncoding, outputEncoding) {
        const s = this[kState];
        const other = pk.fromParams('ec', { curve: s.curve, pub: keys.bytesOf(key, inputEncoding, 'key') });
        if (other === null) throw makeError(Error, 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY', 'Public key is not valid for specified curve');
        const out = s.handle === null ? null : pk.derive(s.handle, other);
        if (out === null) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to compute ECDH key');
        return encoded(out, outputEncoding);
    },
}, ['getPublicKey', 'getPrivateKey', 'setPublicKey', 'setPrivateKey', 'generateKeys', 'computeSecret']);
ECDH.convertKey = function convertKey(key, curve, inputEncoding = undefined, outputEncoding = undefined, format = undefined) {
    const name = curveOf(curve);
    const out = pk.ecConvert(name, keys.bytesOf(key, inputEncoding, 'key'), formOf(format));
    if (out === null) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to convert Buffer to EC_POINT');
    return encoded(out, outputEncoding);
};

function getDiffieHellman(name) { return new DiffieHellmanGroup(name); }
function createDiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding) { return new DiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding); }
function createECDH(curve) { return new ECDH(curve); }

// ---- primes ----
/// A number given as a bigint or as bytes, as the bytes OpenSSL takes.
function numberBytes(value, name) {
    if (typeof value === 'bigint') {
        if (value < 0n) throw codes.ERR_OUT_OF_RANGE(name, '>= 0', value);
        let hex = value.toString(16);
        if (hex.length % 2) hex = '0' + hex;
        return new Uint8Array(Buffer.from(hex, 'hex'));
    }
    const b = keys.view(value);
    if (!b) throw keys.invalidType(name, 'of type ArrayBuffer, TypedArray, Buffer, DataView, or bigint', value);
    return b;
}
function primeJob(size, options) {
    keys.platform();
    if (typeof size !== 'number') throw codes.ERR_INVALID_ARG_TYPE('size', 'number', size);
    if (!Number.isInteger(size) || size < 1 || size > 2147483647) throw codes.ERR_OUT_OF_RANGE('size', '>= 1 && <= 2147483647', size);
    if (options !== undefined && (options === null || typeof options !== 'object')) throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    const { safe = false, bigint = false, add, rem } = options || {};
    const addBytes = add === undefined ? undefined : numberBytes(add, 'options.add');
    const remBytes = rem === undefined ? undefined : numberBytes(rem, 'options.rem');
    if (addBytes) {
        const a = toBigInt(addBytes);
        if (a.toString(2).length > size) throw makeError(RangeError, 'ERR_OUT_OF_RANGE', 'invalid options.add');
        if (remBytes && a <= toBigInt(remBytes)) throw makeError(RangeError, 'ERR_OUT_OF_RANGE', 'invalid options.rem');
    }
    const finish = (bytes) => {
        if (bytes === null) throw keys.opensslError('Failed to generate the prime');
        return bigint ? toBigInt(bytes) : bytes.buffer;
    };
    return { args: [size, !!safe, addBytes, remBytes], finish };
}
function generatePrimeSync(size, options) {
    const job = primeJob(size, options);
    return job.finish(pk.generatePrime(...job.args));
}
function generatePrime(size, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const job = primeJob(size, options);
    pk.generatePrime(...job.args, (bytes) => {
        let out;
        try { out = job.finish(bytes); } catch (e) { callback(e); return; }
        callback(undefined, out);
    });
}
function checkPrimeSync(candidate, options) {
    const bytes = numberBytes(candidate, 'candidate');
    if (options !== undefined && (options === null || typeof options !== 'object')) throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    return keys.platform().checkPrime(bytes, 0);
}
function checkPrime(candidate, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const bytes = numberBytes(candidate, 'candidate');
    keys.platform().checkPrime(bytes, 0, (ok) => callback(undefined, ok));
}

module.exports = {
    DiffieHellman, DiffieHellmanGroup, ECDH, createDiffieHellman, createDiffieHellmanGroup: getDiffieHellman, getDiffieHellman, createECDH,
    generatePrime, generatePrimeSync, checkPrime, checkPrimeSync,
};
