// node:crypto's Sign and Verify: writable streams that keep what they are given and sign or verify it in one call.
'use strict';

const { Writable } = require('node/stream');
const { codes, makeError } = require('internal/errors');
const keys = require('node/crypto_keys');

const kState = Symbol('kState');

function start(self, algorithm, options) {
    if (typeof algorithm !== 'string') throw codes.ERR_INVALID_ARG_TYPE('algorithm', 'string', algorithm);
    Object.defineProperty(self, kState, { value: { digest: keys.digestOf(algorithm), chunks: [] }, writable: true });
    Writable.call(self, options);
}
function add(self, data, encoding) {
    const state = self[kState];
    if (state === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Invalid state for operation update');
    if (typeof data === 'string') state.chunks.push(Buffer.from(data, encoding));
    else if (ArrayBuffer.isView(data)) state.chunks.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    else throw keys.invalidType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data);
    return self;
}
/// The data given so far; the object takes no more after this.
function take(self, operation) {
    const state = self[kState];
    if (state === null) throw makeError(Error, 'ERR_CRYPTO_INVALID_STATE', `Invalid state for operation ${operation}`);
    self[kState] = null;
    return [state.digest, state.chunks.length === 1 ? state.chunks[0] : Buffer.concat(state.chunks)];
}

function Sign(algorithm, options) {
    if (!(this instanceof Sign)) return new Sign(algorithm, options);
    start(this, algorithm, options);
}
Object.setPrototypeOf(Sign.prototype, Writable.prototype);
Object.setPrototypeOf(Sign, Writable);
Sign.prototype._write = function _write(chunk, encoding, callback) {
    add(this, chunk, encoding);
    callback();
};
Sign.prototype.update = function update(data, encoding) { return add(this, data, encoding); };
Sign.prototype.sign = function sign(options, encoding) {
    if (options === undefined || options === null) throw makeError(Error, 'ERR_CRYPTO_SIGN_KEY_REQUIRED', 'No key provided to sign');
    const [digest, data] = take(this, 'sign');
    const out = keys.sign(digest, data, options);
    return encoding && encoding !== 'buffer' ? out.toString(encoding) : out;
};

function Verify(algorithm, options) {
    if (!(this instanceof Verify)) return new Verify(algorithm, options);
    start(this, algorithm, options);
}
Object.setPrototypeOf(Verify.prototype, Writable.prototype);
Object.setPrototypeOf(Verify, Writable);
Verify.prototype._write = Sign.prototype._write;
Verify.prototype.update = Sign.prototype.update;
Verify.prototype.verify = function verify(options, signature, sigEncoding) {
    const sig = typeof signature === 'string' ? Buffer.from(signature, sigEncoding) : signature;
    const [digest, data] = take(this, 'verify');
    return keys.verify(digest, data, options, sig);
};

module.exports = { Sign, Verify };
