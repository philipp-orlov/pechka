// What the engine does not have yet and programs expect (compat/results/engine.md lists the gaps).
'use strict';

function define(target, name, value) {
    if (!Object.prototype.hasOwnProperty.call(target, name))
        Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

if (typeof Symbol.dispose !== 'symbol') Object.defineProperty(Symbol, 'dispose', { value: Symbol('Symbol.dispose') });
if (typeof Symbol.asyncDispose !== 'symbol') Object.defineProperty(Symbol, 'asyncDispose', { value: Symbol('Symbol.asyncDispose') });
// An iterator is disposed by its return().
define(Iterator.prototype, Symbol.dispose, {
    [Symbol.dispose]() {
        const end = this.return;
        if (end !== undefined) end.call(this);
    },
}[Symbol.dispose]);
define(Object.getPrototypeOf(Object.getPrototypeOf((async function* () {}).prototype)), Symbol.asyncDispose, {
    async [Symbol.asyncDispose]() {
        const end = this.return;
        if (end !== undefined) await end.call(this);
    },
}[Symbol.asyncDispose]);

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

// The locale methods of the built-ins: Intl's (js/web/intl.js), loaded at the first call, when the system has ICU. With
// no ICU, numbers keep this en-US text and the rest the engine's.
function enNumberToLocale(n, options) {
    if (!Number.isFinite(n)) return String(n);
    const max = options && options.maximumFractionDigits !== undefined ? options.maximumFractionDigits : 3;
    const min = options && options.minimumFractionDigits !== undefined ? options.minimumFractionDigits : 0;
    let s = Math.abs(n).toFixed(Math.max(min, max));
    let [int, frac = ''] = s.split('.');
    frac = frac.replace(/0+$/, '');
    while (frac.length < min) frac += '0';
    int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + int + (frac ? '.' + frac : '');
}
{
    let intl;
    const I = () => {
        if (intl === undefined) intl = require('web/intl');
        return intl.Intl === undefined ? null : intl;
    };
    const replace = (target, name, fn) => Object.defineProperty(target, name, { value: fn, writable: true, configurable: true, enumerable: false });
    const numberValue = Number.prototype.valueOf;
    const bigintValue = BigInt.prototype.valueOf;
    const dateTime = Date.prototype.getTime;
    const original = {
        bigint: BigInt.prototype.toLocaleString,
        date: Date.prototype.toLocaleString,
        dateDate: Date.prototype.toLocaleDateString,
        dateTime: Date.prototype.toLocaleTimeString,
        compare: String.prototype.localeCompare,
        upper: String.prototype.toLocaleUpperCase,
        lower: String.prototype.toLocaleLowerCase,
    };
    const text = (self, name) => {
        if (self === null || self === undefined) throw new TypeError('String.prototype.' + name + ' called on null or undefined');
        return `${self}`;
    };
    replace(Number.prototype, 'toLocaleString', { toLocaleString(locales = undefined, options = undefined) {
        const n = numberValue.call(this);
        const i = I();
        return i !== null ? i.numberToLocaleString(n, locales, options) : enNumberToLocale(n, options);
    } }.toLocaleString);
    replace(BigInt.prototype, 'toLocaleString', { toLocaleString(locales = undefined, options = undefined) {
        const n = bigintValue.call(this);
        const i = I();
        return i !== null ? i.numberToLocaleString(n.toString(), locales, options) : original.bigint.call(n);
    } }.toLocaleString);
    replace(Date.prototype, 'toLocaleString', { toLocaleString(locales = undefined, options = undefined) {
        const t = dateTime.call(this);
        const i = I();
        return i !== null ? i.dateToLocaleString(t, locales, options, 'any', 'all') : original.date.call(this);
    } }.toLocaleString);
    replace(Date.prototype, 'toLocaleDateString', { toLocaleDateString(locales = undefined, options = undefined) {
        const t = dateTime.call(this);
        const i = I();
        return i !== null ? i.dateToLocaleString(t, locales, options, 'date', 'date') : original.dateDate.call(this);
    } }.toLocaleDateString);
    replace(Date.prototype, 'toLocaleTimeString', { toLocaleTimeString(locales = undefined, options = undefined) {
        const t = dateTime.call(this);
        const i = I();
        return i !== null ? i.dateToLocaleString(t, locales, options, 'time', 'time') : original.dateTime.call(this);
    } }.toLocaleTimeString);
    // ECMA-402: each element's toLocaleString gets the locales and the options. (The engine's methods call it with none.)
    const arrayLocale = Array.prototype.toLocaleString;
    const TypedArrayPrototype = Object.getPrototypeOf(Int8Array.prototype);
    const typedLocale = TypedArrayPrototype.toLocaleString;
    const typedLength = Object.getOwnPropertyDescriptor(TypedArrayPrototype, 'length').get;
    const typedBuffer = Object.getOwnPropertyDescriptor(TypedArrayPrototype, 'buffer').get;
    const detached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached').get;
    const typedEntries = TypedArrayPrototype.entries;
    const joinLocale = (o, len, locales, options) => {
        let out = '';
        for (let k = 0; k < len; k++) {
            if (k > 0) out += ',';
            const e = o[k];
            if (e !== undefined && e !== null) out += String(e.toLocaleString(locales, options));
        }
        return out;
    };
    replace(Array.prototype, 'toLocaleString', { toLocaleString(locales = undefined, options = undefined) {
        if (I() === null) return arrayLocale.call(this);
        if (this === null || this === undefined) throw new TypeError('Array.prototype.toLocaleString called on null or undefined');
        const o = Object(this);
        const n = Math.trunc(Number(o.length));
        return joinLocale(o, n > 0 ? Math.min(n, Number.MAX_SAFE_INTEGER) : 0, locales, options);
    } }.toLocaleString);
    replace(TypedArrayPrototype, 'toLocaleString', { toLocaleString(locales = undefined, options = undefined) {
        if (I() === null) return typedLocale.call(this);
        const len = typedLength.call(this);
        const buffer = typedBuffer.call(this);
        if (buffer instanceof ArrayBuffer && detached.call(buffer)) throw new TypeError('Underlying ArrayBuffer has been detached from the view or out-of-bounds');
        typedEntries.call(this);  // (the TypeError for a view out of the bounds of its buffer)
        return joinLocale(this, len, locales, options);
    } }.toLocaleString);
    replace(String.prototype, 'localeCompare', { localeCompare(that, locales = undefined, options = undefined) {
        const s = text(this, 'localeCompare');
        const t = `${that}`;
        const i = I();
        return i !== null ? i.localeCompare(s, t, locales, options) : original.compare.call(s, t);
    } }.localeCompare);
    replace(String.prototype, 'toLocaleUpperCase', { toLocaleUpperCase(locales = undefined) {
        const s = text(this, 'toLocaleUpperCase');
        const i = I();
        return i !== null ? i.toLocaleCase(s, locales, true) : original.upper.call(s);
    } }.toLocaleUpperCase);
    replace(String.prototype, 'toLocaleLowerCase', { toLocaleLowerCase(locales = undefined) {
        const s = text(this, 'toLocaleLowerCase');
        const i = I();
        return i !== null ? i.toLocaleCase(s, locales, false) : original.lower.call(s);
    } }.toLocaleLowerCase);
    const forms = ['NFC', 'NFD', 'NFKC', 'NFKD'];
    replace(String.prototype, 'normalize', { normalize(form = undefined) {
        const s = text(this, 'normalize');
        const f = form === undefined ? 'NFC' : `${form}`;
        if (!forms.includes(f)) throw new RangeError('argument does not match any normalization form');
        // ASCII text is the same in every form.
        if (/^[\x00-\x7f]*$/.test(s)) return s;
        const n = native.intl;
        return n.available() ? n.normalize(s, f) : s;
    } }.normalize);
}

// Error.prepareStackTrace for Error.captureStackTrace (match-bun.md T0-06 step 4): the engine gives a stack as text;
// its lines become V8-style CallSite objects for a program's prepareStackTrace (depd, callsites). `new Error().stack`
// does not go through it yet (an engine card).
{
    const capture = Error.captureStackTrace;
    const frameRe = /^\s*at (?:(.*?) \()?(.*?):(\d+)(?::(\d+))?\)?$/;
    class CallSite {
        constructor(name, file, line, column) { this._name = name; this._file = file; this._line = line; this._column = column; }
        getThis() { return undefined; }
        getTypeName() { return null; }
        getFunction() { return undefined; }
        getFunctionName() { return this._name === '<anonymous>' || this._name === '<program>' ? null : this._name; }
        getMethodName() { const n = this.getFunctionName(); return n && n.includes('.') ? n.slice(n.lastIndexOf('.') + 1) : n; }
        getFileName() { return this._file; }
        getLineNumber() { return this._line; }
        getColumnNumber() { return this._column; }
        getEvalOrigin() { return undefined; }
        getScriptNameOrSourceURL() { return this._file; }
        isToplevel() { return this._name === '<program>' || this._name === '<anonymous>'; }
        isEval() { return this._file === '<eval>'; }
        isNative() { return false; }
        isConstructor() { return false; }
        isAsync() { return false; }
        isPromiseAll() { return false; }
        getPromiseIndex() { return null; }
        toString() { return `${this._name} (${this._file}:${this._line}:${this._column})`; }
    }
    Object.defineProperty(Error, 'captureStackTrace', {
        value: function captureStackTrace(target, constructorOpt) {
            capture(target, constructorOpt || captureStackTrace);
            const prepare = Error.prepareStackTrace;
            if (typeof prepare !== 'function') return;
            const lines = String(target.stack).split('\n');
            const sites = [];
            for (const l of lines.slice(1)) {
                const m = frameRe.exec(l);
                if (!m) continue;
                if (m[2].startsWith('pechka:internal/')) continue;
                sites.push(new CallSite(m[1] || '<anonymous>', m[2], Number(m[3]), m[4] === undefined ? 1 : Number(m[4])));
            }
            const value = prepare(target, sites);
            Object.defineProperty(target, 'stack', { value, writable: true, configurable: true, enumerable: false });
        },
        writable: true, configurable: true, enumerable: false,
    });
}
