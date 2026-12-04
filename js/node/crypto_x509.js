// node:crypto's X509Certificate and Certificate (SPKAC) on OpenSSL's X509 (native.pkey).
'use strict';

const pk = native.pkey;  // absent on Windows
const { codes, makeError } = require('internal/errors');
const keys = require('node/crypto_keys');
const adopt = require('internal/adopt');

const kCert = Symbol('kCert');
const kNist = { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' };

/// The native certificate and what was read from it so far.
function state(self) {
    const s = self !== null && typeof self === 'object' ? self[kCert] : undefined;
    if (!s) throw makeError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type X509Certificate');
    return s;
}
const info = (self) => { const s = state(self); return s.info || (s.info = pk.x509Info(s.handle)); };
/// A name of several lines ("C=US\nO=Example") as an object; an attribute given twice is a list.
function nameObject(text) {
    const out = Object.create(null);
    for (const line of text.split('\n')) {
        const at = line.indexOf('=');
        if (at < 0) continue;
        const key = line.slice(0, at), value = line.slice(at + 1);
        if (key in out) out[key] = [].concat(out[key], value);
        else out[key] = value;
    }
    return out;
}
function hostFlags(options) {
    if (options === undefined) return 0;
    if (options === null || typeof options !== 'object') throw codes.ERR_INVALID_ARG_TYPE('options', 'object', options);
    let flags = 0;
    const { subject = 'default', wildcards = true, partialWildcards = true, multiLabelWildcards = false, singleLabelSubdomains = false } = options;
    if (subject === 'always') flags |= 0x1;
    else if (subject === 'never') flags |= 0x20;
    else if (subject !== 'default') throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', "subject must be 'always' or 'never'");
    if (!wildcards) flags |= 0x2;
    if (!partialWildcards) flags |= 0x4;
    if (multiLabelWildcards) flags |= 0x8;
    if (singleLabelSubdomains) flags |= 0x10;
    return flags;
}

function X509Certificate(buffer) {
    if (!new.target) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', "X509Certificate constructor cannot be invoked without 'new'");
    keys.platform();
    const bytes = typeof buffer === 'string' ? buffer : keys.view(buffer);
    if (bytes === undefined) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'X509Certificate constructor argument must be a Buffer, TypedArray, or string');
    const handle = pk.x509Parse(bytes);
    if (handle === null) {
        const e = keys.opensslError('Failed to parse the certificate');
        e.code = 'ERR_CRYPTO_INVALID_STATE';
        throw e;
    }
    Object.defineProperty(this, kCert, { value: { handle, info: undefined, publicKey: undefined } });
}
const members = {
    get ca() { return info(this).ca; },
    checkEmail(email, options) {
        if (typeof email !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'email must be a string');
        return pk.x509Check(state(this).handle, 1, email, hostFlags(options));
    },
    checkHost(name, options) {
        if (typeof name !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'host must be a string');
        return pk.x509Check(state(this).handle, 0, name, hostFlags(options));
    },
    checkIP(ip) {
        if (typeof ip !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'ip must be a string');
        return pk.x509Check(state(this).handle, 2, ip, 0);
    },
    checkIssued(otherCert) {
        if (!(otherCert instanceof X509Certificate)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'issuer must be a JSX509Certificate');
        return pk.x509CheckIssued(state(this).handle, state(otherCert).handle);
    },
    checkPrivateKey(pkey) {
        if (!(pkey instanceof keys.KeyObject)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "pkey" argument must be of type KeyObject. Received ${require('internal/errors').describe(pkey)}`);  // Bun's words
        if (pkey.type !== 'private') throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'pkey' is invalid. Received ${require('node/util').inspect(pkey)}`);
        return pk.x509CheckPrivateKey(state(this).handle, keys.dataOf(pkey));
    },
    get fingerprint() { return info(this).fingerprint; },
    get fingerprint256() { return info(this).fingerprint256; },
    get fingerprint512() { return info(this).fingerprint512; },
    get infoAccess() {
        const text = info(this).infoAccess;
        return text === undefined || text.endsWith('\n') ? text : text + '\n';
    },
    get issuer() { return info(this).issuer; },
    get issuerCertificate() { return undefined; },
    get keyUsage() { return info(this).keyUsage; },
    get publicKey() {
        const s = state(this);
        return s.publicKey || (s.publicKey = keys.wrap('public', pk.x509PublicKey(s.handle)));
    },
    get raw() { return Buffer.from(info(this).raw); },
    get serialNumber() { return info(this).serialNumber; },
    get signatureAlgorithm() { return info(this).signatureAlgorithm; },
    get signatureAlgorithmOid() { return info(this).signatureAlgorithmOid; },
    get subject() { return info(this).subject; },
    get subjectAltName() { return info(this).subjectAltName; },
    toJSON() { return info(this).pem; },
    toLegacyObject() {
        const i = info(this);
        const handle = keys.dataOf(this.publicKey);
        const key = pk.info(handle), p = pk.params(handle);
        const out = { subject: nameObject(i.subject), issuer: nameObject(i.issuer), subjectaltname: i.subjectAltName, infoAccess: undefined };
        if (this.infoAccess !== undefined) {
            // "OCSP - URI:http://..." on each line: the text before the first colon names a list.
            const access = Object.create(null);
            for (const line of i.infoAccess.split('\n')) {
                const at = line.indexOf(':');
                if (at < 0) continue;
                (access[line.slice(0, at)] || (access[line.slice(0, at)] = [])).push(line.slice(at + 1));
            }
            out.infoAccess = access;
        }
        if (key.type === 'rsa') {
            out.modulus = Buffer.from(p.n).toString('hex').toUpperCase();
            out.exponent = '0x' + BigInt('0x' + Buffer.from(p.e).toString('hex')).toString(16);
            out.bits = key.bits;
            out.pubkey = adopt(pk.export(handle, 0));
        } else if (key.type === 'ec') {
            out.bits = key.bits;
            out.pubkey = Buffer.concat([Buffer.from([4]), p.x, p.y]);
            out.asn1Curve = key.curve;
            out.nistCurve = kNist[key.curve];
        }
        out.valid_from = i.validFrom;
        out.valid_to = i.validTo;
        out.fingerprint = i.fingerprint;
        out.fingerprint256 = i.fingerprint256;
        out.fingerprint512 = i.fingerprint512;
        out.ext_key_usage = i.keyUsage;
        out.serialNumber = i.serialNumber;
        out.raw = Buffer.from(i.raw);
        out.ca = i.ca;
        return out;
    },
    toString() { return info(this).pem; },
    get validFrom() { return info(this).validFrom; },
    get validFromDate() { return new Date(info(this).validFromMs); },
    get validTo() { return info(this).validTo; },
    get validToDate() { return new Date(info(this).validToMs); },
    verify(pkey) {
        if (!(pkey instanceof keys.KeyObject)) throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "pkey" argument must be of type KeyObject. Received ${require('internal/errors').describe(pkey)}`);  // Bun's words
        if (pkey.type !== 'public') throw makeError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'pkey' is invalid. Received ${require('node/util').inspect(pkey)}`);
        return pk.x509Verify(state(this).handle, keys.dataOf(pkey));
    },
};
// The members by name and then the constructor, as Node has them; none is enumerable.
delete X509Certificate.prototype.constructor;
for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(members))) Object.defineProperty(X509Certificate.prototype, name, { ...d, enumerable: false });
Object.defineProperty(X509Certificate.prototype, 'constructor', { value: X509Certificate, writable: true, configurable: true });
Object.defineProperty(X509Certificate.prototype, Symbol.toStringTag, { value: 'X509Certificate', configurable: true });

// ---- SPKAC ----
function verifySpkac(spkac, encoding) {
    return keys.platform().spkac(0, keys.bytesOf(spkac, encoding, 'spkac'));
}
function exportPublicKey(spkac, encoding) {
    const out = keys.platform().spkac(1, keys.bytesOf(spkac, encoding, 'spkac'));
    return out === null ? '' : Buffer.from(out);
}
function exportChallenge(spkac, encoding) {
    const out = keys.platform().spkac(2, keys.bytesOf(spkac, encoding, 'spkac'));
    return out === null ? '' : adopt(out);
}
function Certificate() {
    if (!(this instanceof Certificate)) return new Certificate();
    this.verifySpkac = verifySpkac;
    this.exportPublicKey = exportPublicKey;
    this.exportChallenge = exportChallenge;
}
delete Certificate.prototype.constructor;  // (Node's has no members at all)
Certificate.verifySpkac = verifySpkac;
Certificate.exportPublicKey = exportPublicKey;
Certificate.exportChallenge = exportChallenge;

module.exports = { X509Certificate, Certificate };
