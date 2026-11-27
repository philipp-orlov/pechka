// Bun.password (match-bun.md T13-06): hash and verify with Argon2 (argon2id by default: 64 MiB, 2 passes) or bcrypt
// (cost 10), on libcore's libpass. The promise forms hash on the pool.
'use strict';

const np = native.pass;
const kAlgorithms = { bcrypt: 0, argon2d: 1, argon2i: 2, argon2id: 3 };

function optionsOf(algorithm) {
    const o = typeof algorithm === 'string' ? { algorithm } : algorithm || {};
    const name = o.algorithm === undefined ? 'argon2id' : String(o.algorithm);
    const id = kAlgorithms[name];
    if (id === undefined) throw new TypeError(`Invalid algorithm "${name}"`);
    if (id === 0) {
        const cost = o.cost === undefined ? 10 : o.cost;
        if (!(cost >= 4 && cost <= 31)) throw new RangeError('cost must be between 4 and 31');
        return [id, undefined, undefined, cost];
    }
    const memoryCost = o.memoryCost === undefined ? 65536 : o.memoryCost;
    const timeCost = o.timeCost === undefined ? 2 : o.timeCost;
    if (!(memoryCost >= 8)) throw new RangeError('memoryCost must be at least 8');
    if (!(timeCost >= 1)) throw new RangeError('timeCost must be at least 1');
    return [id, memoryCost, timeCost, undefined];
}
function passwordOf(password) {
    if (typeof password === 'string') {
        if (password.length === 0) throw new Error('password must not be empty');
        return password;
    }
    if (password instanceof ArrayBuffer) password = new Uint8Array(password);
    if (ArrayBuffer.isView(password)) {
        if (password.byteLength === 0) throw new Error('password must not be empty');
        return new Uint8Array(password.buffer, password.byteOffset, password.byteLength);
    }
    throw new TypeError('password must be a string or a TypedArray');
}

const password = {
    hash(pw, algorithm) {
        return new Promise((resolve, reject) => {
            const [id, memoryCost, timeCost, cost] = optionsOf(algorithm);
            np.hash(passwordOf(pw), id, memoryCost, timeCost, cost, (err, hash) => (err ? reject(new Error(err)) : resolve(hash)));
        });
    },
    hashSync(pw, algorithm) {
        const [id, memoryCost, timeCost, cost] = optionsOf(algorithm);
        return np.hash(passwordOf(pw), id, memoryCost, timeCost, cost);
    },
    verify(pw, hash, algorithm) {
        return new Promise((resolve, reject) => {
            const p = passwordOf(pw);
            if (typeof hash !== 'string' || hash.length === 0) throw new TypeError('hash must be a non-empty string');
            np.verify(p, hash, (err, ok) => (err ? reject(new Error(err)) : resolve(ok)));
        });
    },
    verifySync(pw, hash, algorithm) {
        const p = passwordOf(pw);
        if (typeof hash !== 'string' || hash.length === 0) throw new TypeError('hash must be a non-empty string');
        return np.verify(p, hash);
    },
};

module.exports = { password };
