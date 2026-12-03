// Web Crypto (match-bun.md T4-08): the crypto object. SubtleCrypto and CryptoKey are in web/subtle, loaded at the first
// use of crypto.subtle.
'use strict';

const kToken = {};

function invalidThis(self) {
    const e = new TypeError(`Expected this to be instanceof Crypto, but received ${self === undefined || self === null ? String(self) : 'an instance of ' + (self.constructor ? self.constructor.name : 'Object')}`);
    e.code = 'ERR_INVALID_THIS';
    return e;
}

class Crypto {
    constructor() {
        if (arguments[0] !== kToken) throw new TypeError('Illegal constructor');
    }
    getRandomValues(typedArray) {
        if (!(this instanceof Crypto)) throw invalidThis(this);
        return require('node/crypto').getRandomValues(typedArray);
    }
    randomUUID() {
        if (!(this instanceof Crypto)) throw invalidThis(this);
        return native.crypto.randomUUID();
    }
    timingSafeEqual(a, b) {
        return require('node/crypto').timingSafeEqual(a, b);
    }
    get [Symbol.toStringTag]() { return 'Crypto'; }
}
// The members in WebKit's order: the constructor after the methods, then subtle.
delete Crypto.prototype.constructor;
Object.defineProperty(Crypto.prototype, 'constructor', { value: Crypto, writable: true, configurable: true });
Object.defineProperty(Crypto.prototype, 'subtle', { get() { return require('web/subtle').subtle; }, configurable: true });

const crypto = new Crypto(kToken);

module.exports = {
    crypto, Crypto,
    get subtle() { return crypto.subtle; },
    get SubtleCrypto() { return require('web/subtle').SubtleCrypto; },
    get CryptoKey() { return require('web/subtle').CryptoKey; },
};
