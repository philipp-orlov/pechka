// The TLS options of node:tls, fetch, WebSocket, Bun.serve, Bun.connect and Bun.listen made into the settings of the native
// side (include/pechka/native/tls_options.hpp): { cert, key, passphrase, ca, extraCa, ciphers, groups, protocols, min, max,
// verify }. The default authorities (tls.setDefaultCACertificates, NODE_EXTRA_CA_CERTS) come in here.
'use strict';

const { codes, makeError } = require('internal/errors');

const kVersions = { TLSv1: 0x301, 'TLSv1.1': 0x302, 'TLSv1.2': 0x303, 'TLSv1.3': 0x304 };
const kVerify = { none: 0, report: 1, require: 2 };
const kMethods = { TLS_method: [], TLSv1_method: ['TLSv1', 'TLSv1'], TLSv1_1_method: ['TLSv1.1', 'TLSv1.1'], TLSv1_2_method: ['TLSv1.2', 'TLSv1.2'], SSLv23_method: [] };

let defaults = null;    // the text of the authorities given to setDefaultCACertificates, or null
let extra;              // NODE_EXTRA_CA_CERTS, read once

const isBytes = (v) => ArrayBuffer.isView(v) || v instanceof ArrayBuffer;
const isFile = (v) => v instanceof Blob && typeof v.name === 'string';

/// One certificate, key or authority, or a list of them, as PEM text. `fail(value)` makes the error for another value.
function pemText(v, fail) {
    if (v === undefined || v === null || v === false) return '';
    if (Array.isArray(v)) return v.map((x) => pemText(x !== null && typeof x === 'object' && !isBytes(x) && x.pem !== undefined ? x.pem : x, fail)).join('\n');
    if (typeof v === 'string') return v;
    if (isBytes(v)) return Buffer.from(ArrayBuffer.isView(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v).toString('latin1');
    if (isFile(v)) return require('node/fs').readFileSync(v.name, 'latin1');
    throw fail(v);
}

function versionOf(name, which) {
    if (name === undefined || name === null) return 0;
    if (!Object.hasOwn(kVersions, name)) {
        throw makeError(TypeError, 'ERR_TLS_INVALID_PROTOCOL_VERSION', `${JSON.stringify(name)} is not a valid ${which} TLS protocol version`);
    }
    return kVersions[name];
}

function protocolsOf(list) {
    if (list === undefined || list === null) return undefined;
    if (Array.isArray(list)) return list.map((p) => (typeof p === 'string' ? p : Buffer.from(p).toString('latin1')));
    // The form of the wire: a length before each name.
    const bytes = typeof list === 'string' ? null : Buffer.from(list.buffer || list, list.byteOffset || 0, list.byteLength);
    if (bytes === null) return list.split(',').map((s) => s.trim());
    const out = [];
    for (let at = 0; at < bytes.length; at += 1 + bytes[at]) out.push(bytes.toString('latin1', at + 1, at + 1 + bytes[at]));
    return out;
}

/// OpenSSL's "error:0A0000B9:SSL routines::no cipher match" as an error with Node's code.
function opensslError(text) {
    const m = /^error:[0-9A-F]+:([^:]*):[^:]*:(.*)$/i.exec(text);
    if (m === null) return makeError(Error, 'ERR_BORINGSSL', text);
    const reason = m[2].toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    const lib = m[1] === 'SSL routines' ? 'SSL' : m[1] === 'PEM routines' ? 'OSSL_PEM' : m[1] === 'x509 certificate routines' ? 'OSSL_X509' : 'OSSL';
    return makeError(Error, `ERR_${lib}_${reason}`, text);
}

/// The settings of node:tls's options (checked with Node's errors). Not in them: `verify`, and the default authorities.
/// `keysLater`: the caller checks that the key belongs to the certificate (checkKeys).
function nodeSettings(options, keysLater) {
    const wrong = (name) => (v) => makeError(TypeError, 'ERR_INVALID_ARG_TYPE',
        `The "options.${name}" property must be of type string or an instance of Buffer, TypedArray, or DataView. Received ${require('internal/errors').describe(v)}`);
    for (const name of ['passphrase', 'ciphers']) {
        if (options[name] !== undefined && options[name] !== null && typeof options[name] !== 'string') throw codes.ERR_INVALID_ARG_TYPE(`options.${name}`, 'string', options[name]);
    }
    const s = {
        cert: pemText(options.cert, wrong('cert')), key: pemText(options.key, wrong('key')), ca: pemText(options.ca, wrong('ca')),
        passphrase: options.passphrase || '', ciphers: options.ciphers || '',
        groups: options.ecdhCurve && options.ecdhCurve !== 'auto' ? String(options.ecdhCurve) : '',
    };
    if (options.secureProtocol) {
        const method = kMethods[String(options.secureProtocol).replace(/_(client|server)_method$/, '_method')];
        if (method === undefined) throw makeError(TypeError, 'ERR_TLS_INVALID_PROTOCOL_METHOD', `Unknown method: ${options.secureProtocol}`);
        s.min = versionOf(method[0], 'minimum');
        s.max = versionOf(method[1], 'maximum');
    } else {
        const tls = require('node/tls');
        s.min = versionOf(options.minVersion === undefined || options.minVersion === null ? tls.DEFAULT_MIN_VERSION : options.minVersion, 'minimum');
        s.max = versionOf(options.maxVersion === undefined || options.maxVersion === null ? tls.DEFAULT_MAX_VERSION : options.maxVersion, 'maximum');
    }
    if (options.pfx) readPfx(options, s);
    if (options.ca && !s.ca.includes('-----BEGIN ')) throw makeError(Error, 'ERR_BORINGSSL', 'Invalid CA');
    if (keysLater !== true) checkKeys(s);
    if (s.ciphers !== '' || s.groups !== '') {
        const why = native.net.tlsCheck({ ciphers: s.ciphers, groups: s.groups }, true);
        if (why.startsWith('Failed')) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', why);
        if (why !== '') throw opensslError(why);
    }
    return s;
}
function readPfx(options, s) {
    for (const one of [].concat(options.pfx)) {
        const boxed = one !== null && typeof one === 'object' && !isBytes(one) && one.buf !== undefined;
        const bytes = boxed ? one.buf : one;
        const parts = native.net.readPfx(typeof bytes === 'string' ? Buffer.from(bytes, 'latin1') : bytes, (boxed && one.passphrase) || s.passphrase);
        if (parts === null) throw new Error('Unable to load PFX certificate');
        s.cert = parts[0] + parts[2];
        s.key = parts[1];
        // The certificates in the file are trusted beside the others, as in Node.
        s.extraCa = parts[2];
    }
}
/// Throws for a certificate or a key that cannot be read, or that do not belong together.
function checkKeys(s) {
    if (s.cert === '' && s.key === '') return;
    const { X509Certificate, createPrivateKey } = require('node/crypto');
    for (const text of [s.cert, s.key]) {
        if (text !== '' && !text.includes('-----BEGIN ')) throw makeError(Error, 'ERR_OSSL_PEM_NO_START_LINE', 'error:0900006e:PEM routines:OPENSSL_internal:NO_START_LINE');
    }
    const cert = s.cert !== '' && new X509Certificate(s.cert);
    const key = s.key !== '' && createPrivateKey({ key: s.key, passphrase: s.passphrase });
    if (cert && key && !cert.checkPrivateKey(key)) {
        throw makeError(Error, 'ERR_OSSL_X509_KEY_VALUES_MISMATCH', 'error:0b000074:X.509 certificate routines:OPENSSL_internal:KEY_VALUES_MISMATCH');
    }
}

/// The settings of a Bun.TLSOptions object, checked with Bun's errors. Certificates and keys can be BunFiles.
function bunSettings(tls) {
    const wrong = (name) => () => makeError(TypeError, 'ERR_INVALID_ARG_TYPE',
        `TLSOptions.${name} must be of type string, ArrayBuffer, Blob, array of <string, ArrayBuffer, or Blob>, or null`);
    if (tls.rejectUnauthorized !== undefined && tls.rejectUnauthorized !== null && typeof tls.rejectUnauthorized !== 'boolean')
        throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'TLSOptions.rejectUnauthorized must be a boolean');
    const name = tls.serverName === undefined || tls.serverName === null ? tls.servername : tls.serverName;
    if (name !== undefined && name !== null && typeof name !== 'string') throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'TLSOptions.serverName must be a string');
    if (tls.checkServerIdentity !== undefined && typeof tls.checkServerIdentity !== 'function')
        throw makeError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "tls.checkServerIdentity" property must be of type function. Received ${typeof tls.checkServerIdentity}`);
    const s = {
        cert: pemText(tls.cert, wrong('cert')), key: pemText(tls.key, wrong('key')), ca: pemText(tls.ca, wrong('ca')),
        passphrase: tls.passphrase ? String(tls.passphrase) : '', ciphers: tls.ciphers ? String(tls.ciphers) : '',
        min: versionOf(tls.minVersion, 'minimum'), max: versionOf(tls.maxVersion, 'maximum'),
    };
    if (name) s.serverName = name;
    if (tls.ALPNProtocols) s.protocols = protocolsOf(tls.ALPNProtocols);
    return s;
}

/// A client's settings with the default authorities where it names none.
function clientSettings(s) {
    if (s.ca === '' || s.ca === undefined) {
        if (defaults !== null) s.ca = defaults;
        else {
            if (extra === undefined) {
                extra = '';
                const file = process.env.NODE_EXTRA_CA_CERTS;
                if (file) { try { extra = require('node/fs').readFileSync(file, 'latin1'); } catch (e) { process.emitWarning(`Ignoring extra certs from \`${file}\`, load failed: ${e.message}`); } }
            }
            if (extra !== '') s.extraCa = (s.extraCa || '') + extra;
        }
    }
    return s;
}

// ---- the pools of fetch, WebSocket and node:https ----
const pools = new Map();     // the settings as text -> the native session
const checks = new WeakMap();  // a checkServerIdentity function -> its number
const refusals = new Map();  // the text a check gave the native side -> its error
let lastCheck = 0, lastRefusal = 0;
const kNoFiles = Object.freeze({});

/// The native session (a pool of connections) for a request over TLS: undefined for one with no settings of its own.
/// `tls`: Bun's options, or undefined; `scope`: { id, idle, pools } of a Bun.FetchSession; `settings`: made already
/// (node:https, which has only `checkServerIdentity` in `tls`). `insecure`: the certificate's name is not checked.
function poolFor(tls, scope, insecure, settings) {
    const fromNode = settings !== undefined;
    if (!fromNode) {
        if ((tls === undefined || tls === null || typeof tls !== 'object') && defaults === null && !process.env.NODE_EXTRA_CA_CERTS) return undefined;
        settings = bunSettings(tls !== null && typeof tls === 'object' ? tls : kNoFiles);
    }
    settings = clientSettings(settings);
    const check = tls && !insecure ? tls.checkServerIdentity : undefined;
    const own = settings.cert || settings.key || settings.ca || settings.extraCa || settings.ciphers || settings.groups || settings.min || settings.max || settings.serverName;
    if (!own && check === undefined) return undefined;
    let number = 0;
    if (check !== undefined) {
        number = checks.get(check) || ++lastCheck;
        checks.set(check, number);
        settings.check = (host, der) => {
            let error;
            try {
                error = check(host, new (require('node/crypto').X509Certificate)(Buffer.from(der)).toLegacyObject());
            } catch (e) { error = e; }
            if (!error) return '';
            const text = `checkServerIdentity ${++lastRefusal}`;
            refusals.set(text, error);
            return text;
        };
    }
    const key = JSON.stringify([scope ? scope.id : 0, number, settings.cert, settings.key, settings.passphrase, settings.ca, settings.extraCa,
        settings.ciphers, settings.groups, settings.min, settings.max, settings.serverName]);
    let id = pools.get(key);
    if (id === undefined) {
        if (fromNode) checkKeys(settings);
        if (pools.size >= 64) {
            // The oldest goes: its connections close once idle, and the next request with its settings makes it again.
            const [oldest, old] = pools.entries().next().value;
            pools.delete(oldest);
            native.client.sessionClose(old);
        }
        id = native.client.session(scope ? scope.idle * 1000 : 0, settings);
        pools.set(key, id);
        if (scope) scope.pools.push(id);
    }
    return id;
}
/// The code of a refused certificate from OpenSSL's reason, for the clients that get it as text.
function verifyCodeOf(reason) {
    return /self.signed certificate$/.test(reason) ? 'DEPTH_ZERO_SELF_SIGNED_CERT'
        : /self.signed certificate in certificate chain/.test(reason) ? 'SELF_SIGNED_CERT_IN_CHAIN'
        : /unable to get local issuer/.test(reason) ? 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
        : /hostname mismatch|IP address mismatch/.test(reason) ? 'ERR_TLS_CERT_ALTNAME_INVALID'
        : /has expired/.test(reason) ? 'CERT_HAS_EXPIRED'
        : /not yet valid/.test(reason) ? 'CERT_NOT_YET_VALID' : 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
}
/// The error a checkServerIdentity gave, from the native side's text; undefined for another text.
function refusalOf(text) {
    const error = refusals.get(text);
    if (error !== undefined) refusals.delete(text);
    return error;
}

// ---- the authorities ----
const kCertificate = /-----BEGIN (?:TRUSTED |X509 )?CERTIFICATE-----[^]*?-----END (?:TRUSTED |X509 )?CERTIFICATE-----/g;
const listOf = (text) => text.match(kCertificate) || [];

let current;  // what getCACertificates('default') gives after setDefaultCACertificates

function setDefaultCACertificates(certs) {
    if (arguments.length === 0 || !Array.isArray(certs)) throw codes.ERR_INVALID_ARG_TYPE('certs', 'Array', certs);
    const { X509Certificate } = require('node/crypto');
    const found = new Map();  // by fingerprint: one given twice counts once
    certs.forEach((cert, i) => {
        if (typeof cert !== 'string' && !ArrayBuffer.isView(cert)) throw codes.ERR_INVALID_ARG_TYPE(`certs[${i}]`, ['string', 'ArrayBufferView'], cert);
        for (const one of listOf(pemText(cert))) {
            try { const x = new X509Certificate(one); found.set(x.fingerprint256, x.toString()); } catch {}  // not a certificate
        }
    });
    if (certs.length > 0 && found.size === 0) throw makeError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'No valid certificates found in the provided array');
    current = Object.freeze([...found.values()]);
    // No authority at all: nobody is trusted (an empty text would mean the system's).
    defaults = current.length > 0 ? current.join('\n') : 'none';
}

module.exports = {
    kVerify, pemText, nodeSettings, bunSettings, clientSettings, protocolsOf, opensslError, checkKeys, poolFor, refusalOf, verifyCodeOf, setDefaultCACertificates, listOf,
    currentDefaults: () => current,
};
