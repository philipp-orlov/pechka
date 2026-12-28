// Deep equality for assert, util.isDeepStrictEqual and Bun.deepEquals. `strict` is true (Object.is, and the same prototypes),
// false (==, as assert.deepEqual has it) or kBare, Bun.deepEquals without its third argument: Object.is, whatever the
// prototypes are, and a property that is undefined is as none.
'use strict';

const toStr = Object.prototype.toString;
const kBare = 2;
const kDepth = 16;  // the levels that are compared before the objects on the way down are kept (for a loop in the data)

function deepEqual(a, b, strict, memo) {
    if (strict !== false ? Object.is(a, b) : a === b || (a == b && (a === null || typeof a !== 'object') && (b === null || typeof b !== 'object'))) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
        if (strict === false && (typeof a !== 'object' || a === null) && (typeof b !== 'object' || b === null)) return a == b || (Number.isNaN(a) && Number.isNaN(b));
        return false;
    }
    if (strict === true && Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    const ta = toStr.call(a), tb = toStr.call(b);
    if (ta !== tb) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (strict === true && Array.isArray(a) && a.length !== b.length) return false;  // (`[1, ,]` has the keys of `[1]`)
    // Keys: the same material, and for a CryptoKey the same algorithm and rights.
    if ((ta === '[object KeyObject]' || ta === '[object CryptoKey]') && !require('node/crypto_keys').sameKey(a, b)) return false;
    if (a instanceof Date) return (strict === true ? Object.is(a.getTime(), b.getTime()) : a.getTime() === b.getTime()) && sameKeys(a, b, strict, memo);
    if (a instanceof RegExp) return String(a) === String(b) && a.lastIndex === b.lastIndex && sameKeys(a, b, strict, memo);
    if (a instanceof Error) {
        if (a.message !== b.message || a.name !== b.name) return false;
    }
    if (strict === true && (ta === '[object WeakMap]' || ta === '[object WeakSet]' || ta === '[object Promise]')) return false;
    if ((ta === '[object URL]' || ta === '[object URLSearchParams]') && String(a) !== String(b)) return false;
    if (ArrayBuffer.isView(a)) {
        const same = native.sameData(a, b, strict);
        if (same >= 0) return same === 1;
        if (a.byteLength !== b.byteLength) return false;
        if (strict !== true && !(a instanceof Uint8Array || a instanceof DataView) && a.length === b.length) {
            for (let i = 0; i < a.length; i++) if (a[i] != b[i]) return false;
        } else if (!sameBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), new Uint8Array(b.buffer, b.byteOffset, b.byteLength))) {
            return false;
        }
        return sameKeys(a, b, strict, memo, true);
    }
    if (a instanceof ArrayBuffer || a instanceof SharedArrayBuffer) return sameBytes(new Uint8Array(a), new Uint8Array(b));
    if (typeof a.valueOf === 'function' && (a instanceof Number || a instanceof String || a instanceof Boolean)) {
        if (!Object.is(a.valueOf(), b.valueOf())) return false;
    }
    memo = memo === undefined ? 1 : typeof memo === 'number' ? memo + 1 : memo;
    if (typeof memo === 'number' && memo < kDepth) {
        return sameInside(a, b, strict, memo);
    }
    if (typeof memo === 'number') memo = { a: new Map(), b: new Map() };
    const ma = memo.a.get(a), mb = memo.b.get(b);
    if (ma !== undefined && mb !== undefined) return ma === mb;
    const depth = memo.a.size;
    memo.a.set(a, depth);
    memo.b.set(b, depth);
    const result = sameInside(a, b, strict, memo);
    memo.a.delete(a);
    memo.b.delete(b);
    return result;
}

function sameInside(a, b, strict, memo) {
    if (a instanceof Map) { if (!mapEqual(a, b, strict, memo)) return false; }
    else if (a instanceof Set) { if (!setEqual(a, b, strict, memo)) return false; }
    else if (a instanceof Error && !(deepEqual(a.cause, b.cause, strict, memo) && deepEqual(a.errors, b.errors, strict, memo))) return false;
    return sameKeys(a, b, strict, memo);
}

const sameBytes = (x, y) => native.sameData(x, y, true) === 1;

function ownEnumerable(o, strict) {
    const keys = Object.keys(o);
    if (strict) for (const s of Object.getOwnPropertySymbols(o)) if (Object.prototype.propertyIsEnumerable.call(o, s)) keys.push(s);
    return keys;
}

function sameKeys(a, b, strict, memo, skipIndices) {
    let ka = ownEnumerable(a, strict), kb = ownEnumerable(b, strict);
    if (skipIndices) {
        const isIdx = (k) => typeof k === 'string' && /^\d+$/.test(k);
        ka = ka.filter((k) => !isIdx(k));
        kb = kb.filter((k) => !isIdx(k));
    }
    if (strict === kBare) {
        for (const k of kb) if (b[k] !== undefined && !Object.prototype.propertyIsEnumerable.call(a, k)) return false;
        ka = ka.filter((k) => a[k] !== undefined);
    } else if (ka.length !== kb.length) return false;
    for (const k of ka) {
        if (!Object.prototype.propertyIsEnumerable.call(b, k)) return false;
        if (!deepEqual(a[k], b[k], strict, memo)) return false;
    }
    // (The cause of an error is no enumerable property.)
    if (a instanceof Error && !ka.includes('cause')) return (strict !== true || Object.hasOwn(a, 'cause') === Object.hasOwn(b, 'cause')) && deepEqual(a.cause, b.cause, strict, memo);
    return true;
}

function setEqual(a, b, strict, memo) {
    if (a.size !== b.size) return false;
    let rest = null;
    for (const v of a) {
        if (typeof v === 'object' && v !== null) (rest || (rest = [])).push(v);
        else if (!b.has(v)) {
            if (strict !== false) return false;
            if (!rest) rest = [];
            rest.push(v);
        }
    }
    if (rest) {
        const others = [];
        for (const v of b) if ((typeof v === 'object' && v !== null) || !a.has(v)) others.push(v);
        for (const v of rest) {
            const i = others.findIndex((o) => deepEqual(v, o, strict, memo));
            if (i < 0) return false;
            others.splice(i, 1);
        }
    }
    return true;
}

function mapEqual(a, b, strict, memo) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
        if (typeof k !== 'object' || k === null) {
            if (!b.has(k) || !deepEqual(v, b.get(k), strict, memo)) return false;
        } else {
            let found = false;
            for (const [k2, v2] of b) {
                if (deepEqual(k, k2, strict, memo) && deepEqual(v, v2, strict, memo)) { found = true; break; }
            }
            if (!found) return false;
        }
    }
    return true;
}

// Plain data is compared by the engine; -1 when there is something else in it.
module.exports = {
    deepEqual(a, b, strict) {
        const same = native.sameData(a, b, strict);
        return same >= 0 ? same === 1 : deepEqual(a, b, strict);
    },
};
