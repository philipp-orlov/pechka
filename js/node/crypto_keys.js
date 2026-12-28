// node:crypto's keys: KeyObject, the one-call sign and verify, RSA encryption, key generation, diffieHellman and
// HKDF. The work is OpenSSL's (native.pkey); this file reads the options as Node does and makes Node's errors.
'use strict';

const nc = native.crypto;
const pk = native.pkey;
const { codes, makeError, describe } = require('internal/errors');

const kToken = {};  // marks a handle that this module made
const kCurves = { 'P-256': 'prime256v1', 'P-384': 'secp384r1', 'P-521': 'secp521r1' };
const kNist = { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' };

function platform() {
    if (!pk) throw makeError(Error, 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', 'Asymmetric keys are not supported on this platform');
    return pk;
}
/// The error OpenSSL left, as Node gives it.
function opensslError(fallback = 'The operation failed') {
    const last = pk.lastError();
    return last === null ? makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', fallback) : makeError(Error, last[0], last[1]);
}
const shown = (v) => (typeof v === 'string' ? `'${v}'` : String(v));
/// ERR_INVALID_ARG_VALUE as Node words it: a name with a dot is a property.
function invalidValue(name, value, reason = 'is invalid') {
    return makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' ${reason}. Received ${shown(value)}`);
}
/// ERR_INVALID_ARG_TYPE with the whole phrase after "must be".
function invalidType(name, phrase, value) {
    return makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${name.includes('.') ? 'property' : 'argument'} must be ${phrase}. Received ${describe(value)}`);
}
const kBufferPhrase = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
function view(v) {
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    return undefined;
}
function bytesOf(v, encoding, name) {
    if (typeof v === 'string') return Buffer.from(v, encoding);
    const b = view(v);
    if (!b) throw invalidType(name, kBufferPhrase, v);
    return b;
}
const b64 = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64url');
const isCryptoKey = (v) => Object.prototype.toString.call(v) === '[object CryptoKey]' && require('web/subtle').fields(v) !== undefined;
const adopt = require('internal/adopt');

// ---- KeyObject ----
let dataOf;  // (KeyObject) => the bytes of a secret key or the native key
class KeyObject {
    #type;
    #data;
    constructor(type, handle) {
        if (type !== 'secret' && type !== 'public' && type !== 'private') throw invalidValue('type', type);
        if (handle === null || typeof handle !== 'object' || handle.token !== kToken) throw codes.ERR_INVALID_ARG_TYPE('handle', 'object', handle);
        this.#type = type;
        this.#data = handle.data;
    }
    equals(otherKeyObject) {
        if (!(otherKeyObject instanceof KeyObject)) throw invalidType('otherKeyObject', 'an instance of KeyObject', otherKeyObject);
        if (this.#type !== otherKeyObject.#type) return false;
        let a = this.#data, b = otherKeyObject.#data;
        if (this.#type !== 'secret') {
            const kind = this.#type === 'public' ? 0 : 4;
            a = pk.export(a, kind);
            b = pk.export(b, kind);
            if (a === null || b === null) return false;
        }
        if (a.length !== b.length) return false;
        let d = 0;
        for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
        return d === 0;
    }
    get type() { return this.#type; }
    get [Symbol.toStringTag]() { return 'KeyObject'; }
    static from(key) {
        const f = key !== null && typeof key === 'object' && isCryptoKey(key) ? require('web/subtle').fields(key) : undefined;
        if (!f) throw invalidType('key', 'an instance of CryptoKey', key);
        return wrap(f.type, f.data);
    }
    static { dataOf = (k) => k.#data; }
}
// The members in Node's order: the constructor last.
delete KeyObject.prototype.constructor;
Object.defineProperty(KeyObject.prototype, 'constructor', { value: KeyObject, writable: true, configurable: true });

class SecretKeyObject extends KeyObject {
    constructor(handle) { super('secret', handle); }
    export(options) {
        const bytes = dataOf(this);
        if (options !== undefined && options !== null) {
            if (typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
            if (options.format === 'jwk') return { kty: 'oct', k: b64(bytes) };
            if (options.format !== undefined && options.format !== 'buffer') throw invalidValue('options.format', options.format);
        }
        return Buffer.from(bytes);
    }
    get symmetricKeySize() { return dataOf(this).length; }
    toCryptoKey(algorithm, extractable, keyUsages) {
        return require('web/subtle').importAny('raw', dataOf(this), algorithm, extractable, keyUsages);
    }
}
class AsymmetricKeyObject extends KeyObject {
    #details;
    get asymmetricKeyType() { return pk.info(dataOf(this)).type; }
    get asymmetricKeyDetails() {
        if (this.#details) return this.#details;
        const info = pk.info(dataOf(this));
        let details = {};
        if (info.type === 'rsa' || info.type === 'rsa-pss') {
            details = { modulusLength: info.bits, publicExponent: BigInt('0x' + Buffer.from(pk.params(dataOf(this)).e).toString('hex')) };
        } else if (info.type === 'ec') {
            details = { namedCurve: info.curve };
        } else if (info.type === 'dsa') {
            const p = pk.params(dataOf(this));
            details = { modulusLength: info.bits, divisorLength: p.q.length * 8 };
        }
        return (this.#details = details);
    }
}
/// The JWK of a native key, with the members in Node's order.
const kJwkKinds = ['', 'Ed25519', 'X25519', 'P-256', 'P-384', 'P-521'];
function toJwk(handle, priv) {
    const v = pk.jwk(handle, priv);
    if (v !== null) {
        const kind = v[0], crv = kJwkKinds[kind];
        if (kind >= 3) return priv ? { kty: 'EC', x: v[1], y: v[2], crv, d: v[3] } : { kty: 'EC', x: v[1], y: v[2], crv };
        if (kind > 0) return priv ? { kty: 'OKP', crv, x: v[1], d: v[2] } : { kty: 'OKP', crv, x: v[1] };
        return priv ? { kty: 'RSA', n: v[1], e: v[2], d: v[3], p: v[4], q: v[5], dp: v[6], dq: v[7], qi: v[8] } : { kty: 'RSA', n: v[1], e: v[2] };
    }
    const info = pk.info(handle), p = pk.params(handle);
    if (info.type === 'rsa') {
        const jwk = { kty: 'RSA', n: b64(p.n), e: b64(p.e) };
        if (priv) for (const m of ['d', 'p', 'q', 'dp', 'dq', 'qi']) jwk[m] = b64(p[m]);
        return jwk;
    }
    if (info.type === 'ec') {
        const jwk = { kty: 'EC', x: b64(p.x), y: b64(p.y), crv: kNist[info.curve] || info.curve };
        if (priv) jwk.d = b64(p.d);
        return jwk;
    }
    if (info.type === 'ed25519' || info.type === 'x25519' || info.type === 'ed448' || info.type === 'x448') {
        const crv = info.type[0].toUpperCase() + info.type.slice(1);
        return priv ? { kty: 'OKP', crv, x: b64(p.pub), d: b64(p.priv) } : { kty: 'OKP', crv, x: b64(p.pub) };
    }
    throw makeError(Error, 'ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE', 'Unsupported JWK Key Type.');
}
/// A native key in the encoding that the options name: PEM text, DER bytes or a JWK.
function encode(handle, priv, options, name = 'options') {
    if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE(name, 'object', options);
    const { format, type, cipher, passphrase } = options;
    if (format === 'jwk') return toJwk(handle, priv);
    if (format !== 'pem' && format !== 'der') throw invalidValue(name + '.format', format);
    const keyType = pk.info(handle).type;
    const pem = format === 'pem' ? 1 : 0;
    let kind;
    if (type === 'pkcs1') {
        if (keyType !== 'rsa') throw makeError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS', 'The selected key encoding pkcs1 can only be used for RSA keys.');
        kind = (priv ? 6 : 2) + pem;
    } else if (type === 'spki' && !priv) {
        kind = pem;
    } else if (type === 'pkcs8' && priv) {
        kind = 4 + pem;
    } else if (type === 'sec1' && priv) {
        if (keyType !== 'ec') throw makeError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS', 'The selected key encoding sec1 can only be used for EC keys.');
        kind = 6 + pem;
    } else {
        throw invalidValue(name + '.type', type);
    }
    let pass;
    if (priv && cipher !== undefined && cipher !== null) {
        if (typeof cipher !== 'string') throw invalidType(name + '.cipher', 'of type string', cipher);
        if (kind === 6) throw makeError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS', `The selected key encoding ${type} does not support encryption.`);
        pass = bytesOf(passphrase, undefined, name + '.passphrase');
    }
    const out = pk.export(handle, kind, pass ? cipher : undefined, pass);
    if (out === null) throw opensslError();
    return pem ? out : adopt(out);
}
class PublicKeyObject extends AsymmetricKeyObject {
    constructor(handle) { super('public', handle); }
    export(options) { return encode(dataOf(this), false, options); }
    toCryptoKey(algorithm, extractable, keyUsages) {
        return require('web/subtle').importAny('spki', pk.export(dataOf(this), 0), algorithm, extractable, keyUsages);
    }
}
let publicOf;  // (PrivateKeyObject) => its native public key, made once
class PrivateKeyObject extends AsymmetricKeyObject {
    #public;
    constructor(handle) { super('private', handle); }
    static { publicOf = (k) => k.#public ??= pk.publicOf(dataOf(k)); }
    export(options) { return encode(dataOf(this), true, options); }
    toCryptoKey(algorithm, extractable, keyUsages) {
        return require('web/subtle').importAny('pkcs8', pk.export(dataOf(this), 4), algorithm, extractable, keyUsages);
    }
}
function wrap(type, data) {
    const handle = { token: kToken, data };
    return type === 'secret' ? new SecretKeyObject(handle) : type === 'public' ? new PublicKeyObject(handle) : new PrivateKeyObject(handle);
}
/// For deep equality: whether two keys are the same key; true for objects that only have the tag of a key.
function sameKey(a, b) {
    if (a instanceof KeyObject && b instanceof KeyObject) return a.equals(b);
    if (!isCryptoKey(a) || !isCryptoKey(b)) return true;
    const { fields } = require('web/subtle'), x = fields(a), y = fields(b);
    return x.extractable === y.extractable && x.mask === y.mask
        && require('internal/deep_equal').deepEqual(x.algorithm, y.algorithm, true) && wrap(x.type, x.data).equals(wrap(y.type, y.data));
}
/// The bytes of a secret KeyObject or CryptoKey; undefined for another value.
function secretOf(v) {
    if (v instanceof KeyObject) {
        if (v.type !== 'secret') throw makeError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${v.type}, expected secret.`);
        return dataOf(v);
    }
    if (isCryptoKey(v)) {
        const f = require('web/subtle').fields(v);
        if (f.type === 'secret') return f.data;
    }
    return undefined;
}

function createSecretKey(key, encoding) {
    if (typeof key === 'string') return wrap('secret', new Uint8Array(Buffer.from(key, encoding)));
    const b = key instanceof Uint8Array ? key : view(key);
    if (!b) throw invalidType('key', 'an instance of ArrayBuffer, Buffer, TypedArray, or DataView', key);
    return wrap('secret', new Uint8Array(b));
}

function fromJwk(jwk, wantPrivate) {
    if (jwk === null || typeof jwk !== 'object') throw invalidType('key.key', 'of type object', jwk);
    const un = (name) => {
        if (typeof jwk[name] !== 'string') throw invalidType('key.' + name, 'of type string', jwk[name]);
        return Buffer.from(jwk[name], 'base64url');
    };
    const priv = wantPrivate && jwk.d !== undefined;
    if (wantPrivate && !priv) throw invalidType('key.d', 'of type string', jwk.d);
    let handle;
    if (jwk.kty === 'RSA') {
        const o = { n: un('n'), e: un('e') };
        if (priv) for (const m of ['d', 'p', 'q', 'dp', 'dq', 'qi']) o[m] = un(m);
        handle = pk.fromParams('rsa', o);
    } else if (jwk.kty === 'EC') {
        const curve = kCurves[jwk.crv] || jwk.crv;
        const x = un('x'), y = un('y');
        const pub = new Uint8Array(1 + x.length + y.length);
        pub[0] = 4;
        pub.set(x, 1);
        pub.set(y, 1 + x.length);
        handle = pk.fromParams('ec', priv ? { curve, pub, d: un('d') } : { curve, pub });
    } else if (jwk.kty === 'OKP') {
        const type = String(jwk.crv).toLowerCase();
        handle = pk.fromParams(type, priv ? { priv: un('d') } : { pub: un('x') });
    } else {
        throw invalidValue('key.kty', jwk.kty, "must be one of: 'RSA', 'EC', 'OKP'");
    }
    if (handle === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_JWK', 'Invalid JWK data');
    return handle;
}
/// The native key of what a caller gave as a key: a KeyObject, a CryptoKey, PEM text or bytes, or an object with
/// "key" and how to read it. A public key is also read from a private key or a certificate.
function nativeKey(input, wantPrivate, allowed = wantPrivate ? 'private' : 'private or public') {
    platform();
    let key = input, format = 'pem', type, passphrase, encoding;
    if (input !== null && typeof input === 'object' && !view(input) && !(input instanceof KeyObject) && !isCryptoKey(input)) {
        key = input.key;
        if (input.format !== undefined) format = input.format;
        type = input.type;
        passphrase = input.passphrase;
        encoding = input.encoding;
    }
    if (key instanceof KeyObject) {
        if (key.type === 'secret' || (wantPrivate && key.type !== 'private'))
            throw makeError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${key.type}, expected ${allowed}.`);
        return dataOf(key);
    }
    if (key !== null && typeof key === 'object' && isCryptoKey(key)) {
        const f = require('web/subtle').fields(key);
        if (f.type === 'secret' || (wantPrivate && f.type !== 'private'))
            throw makeError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${f.type}, expected ${allowed}.`);
        return f.data;
    }
    if (format === 'jwk') return fromJwk(key, wantPrivate);
    const whole = typeof key === 'string' && encoding === undefined;
    const bytes = whole ? key : bytesOf(key, encoding, 'key');
    const pass = passphrase === undefined || passphrase === null ? undefined : bytesOf(passphrase, undefined, 'key.passphrase');
    let handle;
    if (format === 'pem') {
        const text = typeof key === 'string' ? key : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
        // A public key is taken from a private key's text too.
        handle = wantPrivate || text.includes('PRIVATE KEY-----') ? pk.parse(bytes, 0, pass) : pk.parse(bytes, 1);
    } else if (format === 'der') {
        const kind = type === 'pkcs8' ? 2 : type === 'pkcs1' ? (wantPrivate ? 3 : 6) : type === 'sec1' ? 4 : type === 'spki' && !wantPrivate ? 5 : -1;
        if (kind < 0) throw invalidValue('options.type', type);
        handle = pk.parse(bytes, kind, pass);
        // (A private key in DER gives its public key when the type says it is one.)
        if (handle === null && !wantPrivate && type === 'pkcs1') handle = pk.parse(bytes, 3);
    } else {
        throw invalidValue('options.format', format);
    }
    if (handle === false) throw makeError(TypeError, 'ERR_MISSING_PASSPHRASE', 'Passphrase required for encrypted key');
    if (handle === null) throw opensslError('Failed to read the key');
    return handle;
}
function createPrivateKey(key) {
    return wrap('private', nativeKey(key, true));
}
function createPublicKey(key) {
    const source = key !== null && typeof key === 'object' && !view(key) && key.key instanceof KeyObject ? key.key : key;
    if (source instanceof KeyObject && source.type !== 'private')
        throw makeError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${source.type}, expected private.`);
    if (source instanceof PrivateKeyObject) return new PublicKeyObject({ token: kToken, data: publicOf(source) });
    return wrap('public', pk.publicOf(nativeKey(key, false)));
}

// ---- sign and verify ----
/// The options of a signature that come with the key: [padding, saltLength, p1363].
function signOptions(key) {
    let padding = 0, saltLength, p1363 = false;
    if (key !== null && typeof key === 'object' && !view(key) && !(key instanceof KeyObject)) {
        if (key.padding !== undefined) {
            if (!Number.isInteger(key.padding)) throw invalidType('key.padding', 'of type number', key.padding);
            padding = key.padding;
        }
        if (key.saltLength !== undefined) {
            if (!Number.isInteger(key.saltLength)) throw invalidType('key.saltLength', 'of type number', key.saltLength);
            saltLength = key.saltLength;
        }
        if (key.dsaEncoding !== undefined) {
            if (key.dsaEncoding !== 'der' && key.dsaEncoding !== 'ieee-p1363') throw invalidValue('key.dsaEncoding', key.dsaEncoding);
            p1363 = key.dsaEncoding === 'ieee-p1363';
        }
    }
    // (Node signs with the longest salt and verifies with the salt the signature has: both are -2 in OpenSSL.)
    if (padding === 6 && saltLength === undefined) saltLength = -2;
    return [padding, saltLength, p1363];
}
function digestOf(algorithm) {
    if (algorithm === null || algorithm === undefined) return null;
    if (typeof algorithm !== 'string') throw codes.ERR_INVALID_ARG_TYPE('algorithm', 'string', algorithm);
    const name = algorithm.toLowerCase().replace(/^rsa-/, '');
    if (nc.hash(name) === null) throw makeError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${algorithm}`);
    return name;
}
function signWith(digest, data, key) {
    if (key === undefined || key === null) throw makeError(Error, 'ERR_CRYPTO_SIGN_KEY_REQUIRED', 'No key provided to sign');
    const handle = nativeKey(key, true);
    const [padding, saltLength, p1363] = signOptions(key);
    const out = pk.sign(handle, digest, data, padding, saltLength, p1363);
    if (out === null) throw opensslError('Failed to sign');
    return adopt(out);
}
function verifyWith(digest, data, key, signature) {
    const handle = nativeKey(key, false);
    const [padding, saltLength, p1363] = signOptions(key);
    const ok = pk.verify(handle, digest, data, signature, padding, saltLength, p1363);
    if (ok === null) throw opensslError('Failed to verify');
    return ok;
}
function sign(algorithm, data, key, callback) {
    const digest = digestOf(algorithm);
    const bytes = bytesOf(data, undefined, 'data');
    if (typeof callback !== 'function') return signWith(digest, bytes, key);
    let out, err = null;
    try { out = signWith(digest, bytes, key); } catch (e) { err = e; }
    process.nextTick(callback, err, out);
    return undefined;
}
function verify(algorithm, data, key, signature, callback) {
    const digest = digestOf(algorithm);
    const bytes = bytesOf(data, undefined, 'data');
    const sig = view(signature);
    if (!sig) throw invalidType('signature', 'an instance of Buffer, TypedArray, or DataView', signature);
    if (typeof callback !== 'function') return verifyWith(digest, bytes, key, sig);
    let out, err = null;
    try { out = verifyWith(digest, bytes, key, sig); } catch (e) { err = e; }
    process.nextTick(callback, err, out);
    return undefined;
}

// ---- RSA encryption ----
function rsaCrypt(op, defaultPadding, wantPrivate) {
    return (key, buffer) => {
        const handle = nativeKey(key, wantPrivate);
        let padding = defaultPadding, oaepHash, oaepLabel, encoding;
        if (key !== null && typeof key === 'object' && !view(key) && !(key instanceof KeyObject)) {
            if (key.padding !== undefined) padding = key.padding;
            if (key.oaepHash !== undefined) {
                if (typeof key.oaepHash !== 'string') throw invalidType('key.oaepHash', 'of type string', key.oaepHash);
                oaepHash = digestOf(key.oaepHash);
            }
            if (key.oaepLabel !== undefined) oaepLabel = bytesOf(key.oaepLabel, undefined, 'key.oaepLabel');
            encoding = key.encoding;
        }
        const out = pk.rsaCrypt(handle, op, bytesOf(buffer, encoding, 'buffer'), padding, oaepHash, oaepLabel);
        if (out === null) throw opensslError();
        return adopt(out);
    };
}
const publicEncrypt = rsaCrypt(0, 4, false);
const privateDecrypt = rsaCrypt(1, 4, true);
const privateEncrypt = rsaCrypt(2, 1, true);
const publicDecrypt = rsaCrypt(3, 1, false);

// ---- key generation ----
/// The checked options of a key pair: what the native takes, and how to give the keys back.
function pairJob(type, options) {
    platform();
    if (typeof type !== 'string') throw codes.ERR_INVALID_ARG_TYPE('type', 'string', type);
    const known = ['rsa', 'rsa-pss', 'dsa', 'ec', 'ed25519', 'ed448', 'x25519', 'x448', 'dh'];
    if (!known.includes(type)) throw invalidValue('type', type, 'must be a supported key type');
    const simple = type.startsWith('ed') || type.startsWith('x');
    if (!simple || options !== undefined) {
        if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    }
    const o = options || {};
    let a, b;
    if (type === 'rsa' || type === 'rsa-pss' || type === 'dsa') {
        if (typeof o.modulusLength !== 'number') throw invalidType('options.modulusLength', 'of type number', o.modulusLength);
        a = o.modulusLength;
        if (type === 'dsa') {
            if (o.divisorLength !== undefined && typeof o.divisorLength !== 'number') throw invalidType('options.divisorLength', 'of type number', o.divisorLength);
            b = o.divisorLength === undefined ? 0 : o.divisorLength;
        } else if (o.publicExponent !== undefined) {
            if (typeof o.publicExponent !== 'number') throw invalidType('options.publicExponent', 'of type number', o.publicExponent);
            let hex = o.publicExponent.toString(16);
            if (hex.length % 2) hex = '0' + hex;
            b = Buffer.from(hex, 'hex');
        }
    } else if (type === 'ec') {
        if (typeof o.namedCurve !== 'string') throw invalidType('options.namedCurve', 'of type string', o.namedCurve);
        a = kCurves[o.namedCurve] || o.namedCurve;
        // (The point at infinity is one zero byte on every curve that OpenSSL knows.)
        if (pk.ecConvert(a, new Uint8Array(1), 4) === null)
            throw makeError(TypeError, 'ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name');
    } else if (type === 'dh') {
        if (typeof o.group !== 'string') throw invalidType('options.group', 'of type string', o.group);
        const bits = { modp5: 1536, modp14: 2048, modp15: 3072, modp16: 4096, modp17: 6144, modp18: 8192 }[o.group];
        if (!bits) throw makeError(Error, 'ERR_CRYPTO_UNKNOWN_DH_GROUP', 'Unknown DH group');
        a = 'modp_' + bits;
    }
    for (const which of ['publicKeyEncoding', 'privateKeyEncoding'])
        if (o[which] !== undefined && (o[which] === null || typeof o[which] !== 'object')) throw codes.ERR_INVALID_ARG_TYPE('options.' + which, 'object', o[which]);
    const finish = (handle) => {
        if (handle === null) throw opensslError('Key generation failed');
        const pub = pk.publicOf(handle);
        return {
            publicKey: o.publicKeyEncoding ? encode(pub, false, o.publicKeyEncoding, 'options.publicKeyEncoding') : wrap('public', pub),
            privateKey: o.privateKeyEncoding ? encode(handle, true, o.privateKeyEncoding, 'options.privateKeyEncoding') : wrap('private', handle),
        };
    };
    return { args: [type, a, b], finish };
}
function generateKeyPairSync(type, options) {
    const job = pairJob(type, options);
    return job.finish(pk.generate(job.args[0], job.args[1], job.args[2]));
}
function generateKeyPair(type, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = undefined;
    }
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const job = pairJob(type, options);
    pk.generate(job.args[0], job.args[1], job.args[2], (handle) => {
        let pair;
        try { pair = job.finish(handle); } catch (e) { callback(e); return; }
        callback(null, pair.publicKey, pair.privateKey);
    });
}
function generateKeySync(type, options) {
    if (typeof type !== 'string') throw codes.ERR_INVALID_ARG_TYPE('type', 'string', type);
    if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    const { length } = options;
    if (type !== 'aes' && type !== 'hmac') throw invalidValue('type', type, 'must be a supported key type');
    if (typeof length !== 'number') throw invalidType('options.length', 'of type number', length);
    if (type === 'aes') {
        if (length !== 128 && length !== 192 && length !== 256) throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', "The property 'options.length' must be one of: 128, 192, 256");
    } else if (!(length >= 8 && length <= 2147483647)) {
        throw codes.ERR_OUT_OF_RANGE('options.length', '>= 8 && <= 2147483647', length);
    }
    const bytes = new Uint8Array(Math.floor(length / 8));
    nc.random(bytes);
    return wrap('secret', bytes);
}
function generateKey(type, options, callback) {
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const key = generateKeySync(type, options);
    process.nextTick(callback, null, key);
}

// ---- derivation ----
function diffieHellman(options) {
    if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    const { privateKey, publicKey } = options;
    if (!(privateKey instanceof KeyObject)) throw invalidValue('options.privateKey', privateKey);
    if (!(publicKey instanceof KeyObject)) throw invalidValue('options.publicKey', publicKey);
    if (privateKey.type !== 'private') throw makeError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${privateKey.type}, expected private.`);
    if (publicKey.type !== 'public' && publicKey.type !== 'private')
        throw makeError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${publicKey.type}, expected private or public.`);
    const type = privateKey.asymmetricKeyType;
    if (type !== publicKey.asymmetricKeyType || !['dh', 'ec', 'x448', 'x25519'].includes(type))
        throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.privateKey' must be a supported key type. Received ${require('node/util').inspect(privateKey)}`);
    const out = pk.derive(dataOf(privateKey), dataOf(publicKey));
    if (out === null) throw opensslError('diffieHellman failed');
    return adopt(out);
}
const kHkdfPhrase = 'of type string or an instance of SecretKeyObject, ArrayBuffer, TypedArray, DataView, or Buffer';
function hkdfBytes(digest, ikm, salt, info, keylen) {
    platform();
    if (typeof digest !== 'string') throw codes.ERR_INVALID_ARG_TYPE('digest', 'string', digest);
    let key = typeof ikm === 'string' ? ikm : ikm instanceof KeyObject ? secretOf(ikm) : view(ikm);
    if (key === undefined) throw invalidType('ikm', kHkdfPhrase, ikm);
    const saltBytes = bytesOf(salt, undefined, 'salt'), infoBytes = bytesOf(info, undefined, 'info');
    if (typeof keylen !== 'number') throw codes.ERR_INVALID_ARG_TYPE('length', 'number', keylen);
    if (!Number.isInteger(keylen) || keylen < 0 || keylen > 4294967296) throw codes.ERR_OUT_OF_RANGE('length', '>= 0 && <= 4294967296', keylen);
    const name = digest.toLowerCase();
    const out = pk.hkdf(name, key, saltBytes, infoBytes, keylen);
    if (out === null) throw makeError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${digest}`);
    if (out === false) throw makeError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length');
    return out.buffer;
}
function hkdfSync(digest, ikm, salt, info, keylen) {
    return hkdfBytes(digest, ikm, salt, info, keylen);
}
function hkdf(digest, ikm, salt, info, keylen, callback) {
    if (typeof callback !== 'function') throw codes.ERR_INVALID_ARG_TYPE('callback', 'function', callback);
    const out = hkdfBytes(digest, ikm, salt, info, keylen);
    process.nextTick(callback, null, out);
}

module.exports = {
    KeyObject, createSecretKey, createPrivateKey, createPublicKey, sign, verify, publicEncrypt, privateDecrypt, privateEncrypt, publicDecrypt,
    generateKeyPair, generateKeyPairSync, generateKey, generateKeySync, diffieHellman, hkdf, hkdfSync,
    // for the other files of node:crypto
    sameKey, secretOf, nativeKey, signOptions, digestOf, wrap, dataOf, opensslError, invalidValue, invalidType, bytesOf, view, platform,
};
