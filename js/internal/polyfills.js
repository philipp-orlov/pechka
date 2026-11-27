// What the engine does not have yet and programs expect (compat/results/engine.md lists the gaps).
'use strict';

function define(target, name, value) {
    if (!Object.prototype.hasOwnProperty.call(target, name))
        Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

if (typeof Symbol.dispose !== 'symbol') Object.defineProperty(Symbol, 'dispose', { value: Symbol('Symbol.dispose') });
if (typeof Symbol.asyncDispose !== 'symbol') Object.defineProperty(Symbol, 'asyncDispose', { value: Symbol('Symbol.asyncDispose') });

define(Array, 'fromAsync', async function fromAsync(items, mapFn, thisArg) {
    const out = [];
    let i = 0;
    if (items != null && typeof items[Symbol.asyncIterator] === 'function') {
        for await (const v of items) out.push(mapFn ? await mapFn.call(thisArg, v, i++) : v);
    } else if (items != null && typeof items[Symbol.iterator] === 'function') {
        for (const x of items) {
            const v = await x;
            out.push(mapFn ? await mapFn.call(thisArg, v, i++) : v);
        }
    } else {
        const o = Object(items);
        const n = o.length >>> 0;
        for (; i < n; i++) {
            const v = await o[i];
            out.push(mapFn ? await mapFn.call(thisArg, v, i) : v);
        }
    }
    return out;
});

// Set methods (ES2025).
function setRecord(other) {
    if (other === null || typeof other !== 'object') throw new TypeError('The argument must be a set-like object');
    const size = Number(other.size);
    if (Number.isNaN(size)) throw new TypeError("The argument's size is not a number");
    if (typeof other.has !== 'function' || typeof other.keys !== 'function') throw new TypeError('The argument is not set-like');
    return other;
}
const SP = Set.prototype;
define(SP, 'union', function union(other) {
    setRecord(other);
    const out = new Set(this);
    for (const v of other.keys()) out.add(v);
    return out;
});
define(SP, 'intersection', function intersection(other) {
    setRecord(other);
    const out = new Set();
    for (const v of this) if (other.has(v)) out.add(v);
    return out;
});
define(SP, 'difference', function difference(other) {
    setRecord(other);
    const out = new Set(this);
    for (const v of this) if (other.has(v)) out.delete(v);
    return out;
});
define(SP, 'symmetricDifference', function symmetricDifference(other) {
    setRecord(other);
    const out = new Set(this);
    for (const v of other.keys()) {
        if (this.has(v)) out.delete(v);
        else out.add(v);
    }
    return out;
});
define(SP, 'isSubsetOf', function isSubsetOf(other) {
    setRecord(other);
    for (const v of this) if (!other.has(v)) return false;
    return true;
});
define(SP, 'isSupersetOf', function isSupersetOf(other) {
    setRecord(other);
    for (const v of other.keys()) if (!this.has(v)) return false;
    return true;
});
define(SP, 'isDisjointFrom', function isDisjointFrom(other) {
    setRecord(other);
    for (const v of this) if (other.has(v)) return false;
    return true;
});

// Number#toLocaleString and friends: en-US until Intl exists (match-bun.md T4-12).
const plainToLocale = Number.prototype.toLocaleString;
Object.defineProperty(Number.prototype, 'toLocaleString', {
    value: function toLocaleString(locales, options) {
        const n = Number(this);
        if (!Number.isFinite(n)) return plainToLocale.call(n);
        const max = options && options.maximumFractionDigits !== undefined ? options.maximumFractionDigits : 3;
        const min = options && options.minimumFractionDigits !== undefined ? options.minimumFractionDigits : 0;
        let s = Math.abs(n).toFixed(Math.max(min, max));
        let [int, frac = ''] = s.split('.');
        frac = frac.replace(/0+$/, '');
        while (frac.length < min) frac += '0';
        int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        return (n < 0 ? '-' : '') + int + (frac ? '.' + frac : '');
    },
    writable: true, configurable: true, enumerable: false,
});
