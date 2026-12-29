// What the engine does not have and programs expect (compat/results/engine.md lists the gaps).
'use strict';

// A number's toLocaleString on a system with no ICU: the engine gives the plain digits there, and programs expect the
// groups of en-US. (With ICU, the engine's Intl does all the locale methods.)
{
    const numberLocale = Number.prototype.toLocaleString;
    const numberValue = Number.prototype.valueOf;
    const enNumberToLocale = (n, options) => {
        if (!Number.isFinite(n)) return String(n);
        const max = options && options.maximumFractionDigits !== undefined ? options.maximumFractionDigits : 3;
        const min = options && options.minimumFractionDigits !== undefined ? options.minimumFractionDigits : 0;
        const s = Math.abs(n).toFixed(Math.max(min, max));
        let [int, frac = ''] = s.split('.');
        frac = frac.replace(/0+$/, '');
        while (frac.length < min) frac += '0';
        int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        return (n < 0 ? '-' : '') + int + (frac ? '.' + frac : '');
    };
    Object.defineProperty(Number.prototype, 'toLocaleString', { value: { toLocaleString(locales = undefined, options = undefined) {
        return typeof Intl === 'object' ? numberLocale.call(this, locales, options) : enNumberToLocale(numberValue.call(this), options);
    } }.toLocaleString, writable: true, configurable: true, enumerable: false });
}

// Atomics.waitAsync: the engine settles the promises of the waits when its host asks (native.settleAsyncWaits). A
// timer asks each millisecond while a wait is left, and holds the loop open that long.
{
    const waitAsync = Atomics.waitAsync;
    let timer = null;
    Object.defineProperty(Atomics, 'waitAsync', { value: { waitAsync(typedArray, index, value, timeout) {
        const result = waitAsync(typedArray, index, value, timeout);
        if (result.async && timer === null) {
            timer = setInterval(() => {
                if (native.settleAsyncWaits() < 0) { clearInterval(timer); timer = null; }
            }, 1);
        }
        return result;
    } }.waitAsync, writable: true, configurable: true, enumerable: false });
}

// Error.prepareStackTrace (match-bun.md T0-06 step 4): the engine gives a stack as text; its lines become V8-style
// CallSite objects for a program's prepareStackTrace (depd, callsites), at the first read of an error's stack, or when a
// stack is captured for an object that is no error.
{
    const capture = Error.captureStackTrace, { isError } = Error;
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
    let busy = false;  // an error made in prepareStackTrace keeps its text
    const prepared = (target) => {
        const prepare = busy ? undefined : Error.prepareStackTrace;
        if (typeof prepare !== 'function') return;
        busy = true;
        try {
            const lines = String(target.stack).split('\n');
            const sites = [];
            for (const l of lines.slice(1)) {
                const m = frameRe.exec(l);
                if (!m) continue;
                if (m[2].startsWith('pechka:internal/')) continue;
                sites.push(new CallSite(m[1] || '<anonymous>', m[2], Number(m[3]), m[4] === undefined ? 1 : Number(m[4])));
            }
            const value = Reflect.apply(prepare, Error, [target, sites]);
            Object.defineProperty(target, 'stack', { value, writable: true, configurable: true, enumerable: false });
        } finally {
            busy = false;
        }
    };
    native.onErrorMade(prepared);
    Object.defineProperty(Error, 'captureStackTrace', {
        value: function captureStackTrace(target, constructorOpt) {
            capture(target, constructorOpt || captureStackTrace);
            if (!isError(target)) prepared(target);
        },
        writable: true, configurable: true, enumerable: false,
    });
}
