// Web Crypto (match-bun.md T4-08): getRandomValues, randomUUID, and subtle.digest so far.
'use strict';

const kNames = { 'SHA-1': 'sha1', 'SHA-256': 'sha256', 'SHA-384': 'sha384', 'SHA-512': 'sha512' };

const subtle = {
    async digest(algorithm, data) {
        const name = typeof algorithm === 'string' ? algorithm : algorithm && algorithm.name;
        const n = kNames[String(name).toUpperCase()];
        if (!n) {
            const { DOMException } = require('web/events');
            throw new DOMException('Unrecognized algorithm name', 'NotSupportedError');
        }
        const h = native.crypto.hash(n);
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        native.crypto.hashUpdate(h, bytes);
        const out = native.crypto.hashDigest(h);
        return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    },
};
for (const m of ['encrypt', 'decrypt', 'sign', 'verify', 'generateKey', 'deriveKey', 'deriveBits', 'importKey', 'exportKey', 'wrapKey', 'unwrapKey']) {
    subtle[m] = async () => { throw require('internal/errors').notImplemented(`crypto.subtle.${m}`); };
}

const crypto = {
    getRandomValues: (v) => require('node/crypto').getRandomValues(v),
    randomUUID: () => require('node/crypto').randomUUID(),
    subtle,
    get [Symbol.toStringTag]() { return 'Crypto'; },
};

module.exports = { crypto, subtle };
