// node:util.
'use strict';

const { inspect, format, formatWithOptions } = require('internal/inspect');
const types = require('node/util_types');

const kCustomPromisify = Symbol.for('nodejs.util.promisify.custom');

function promisify(original) {
    if (typeof original !== 'function') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('original', 'function', original);
    if (original[kCustomPromisify]) {
        const fn = original[kCustomPromisify];
        return Object.defineProperty(fn, kCustomPromisify, { value: fn, enumerable: false, writable: false, configurable: true });
    }
    function fn(...args) {
        return new Promise((resolve, reject) => {
            args.push(original.__promisifyMany ? (err, ...values) => {
                if (err) return reject(err);
                resolve(values.length > 1 ? values : values[0]);
            } : (err, value = undefined) => {
                if (err) return reject(err);
                resolve(value);
            });
            Reflect.apply(original, this, args);
        });
    }
    Object.setPrototypeOf(fn, Object.getPrototypeOf(original));
    Object.defineProperty(fn, kCustomPromisify, { value: fn, enumerable: false, writable: false, configurable: true });
    return Object.defineProperties(fn, Object.getOwnPropertyDescriptors(original));
}
promisify.custom = kCustomPromisify;

function callbackify(original) {
    if (typeof original !== 'function') throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('original', 'function', original);
    return function callbackified(...args) {
        const cb = args.pop();
        original.apply(this, args).then(
            (v) => process.nextTick(cb, null, v),
            (e) => {
                if (!e) {
                    const err = new Error('Promise was rejected with a falsy value');
                    err.code = 'ERR_FALSY_VALUE_REJECTION';
                    err.reason = e;
                    e = err;
                }
                process.nextTick(cb, e);
            });
    };
}

const deprecations = new Set();
function deprecate(fn, msg, code) {
    let warned = false;
    function deprecated(...args) {
        if (!warned && !process.noDeprecation) {
            warned = true;
            if (code === undefined || !deprecations.has(code)) {
                if (code !== undefined) deprecations.add(code);
                process.emitWarning(msg, 'DeprecationWarning', code);
            }
        }
        return new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args);
    }
    Object.setPrototypeOf(deprecated, fn);
    if (fn.prototype) deprecated.prototype = fn.prototype;
    return deprecated;
}

function inherits(ctor, superCtor) {
    if (superCtor === undefined || superCtor === null) throw require('internal/errors').codes.ERR_INVALID_ARG_TYPE('superCtor', 'function', superCtor);
    Object.defineProperty(ctor, 'super_', { value: superCtor, writable: true, configurable: true });
    Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
}

function isDeepStrictEqual(a, b) { return require('internal/deep_equal').deepEqual(a, b, true); }

const debugEnv = (process.env.NODE_DEBUG || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
function debuglog(set, cb) {
    const name = String(set).toUpperCase();
    const enabled = debugEnv.some((p) => p === name || (p.endsWith('*') && name.startsWith(p.slice(0, -1))));
    const logger = enabled ? (...args) => process.stderr.write(`${name} ${process.pid}: ${format(...args)}\n`) : () => {};
    logger.enabled = enabled;
    if (cb) cb(logger);
    return logger;
}

function stripVTControlCharacters(s) {
    return String(s).replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g, '');
}

const styleCodes = inspect.colors;
function styleText(format, text) {
    const list = Array.isArray(format) ? format : [format];
    let out = String(text);
    for (const f of list) {
        const c = styleCodes[f];
        if (!c) throw require('internal/errors').codes.ERR_INVALID_ARG_VALUE('format', f);
        out = `\x1b[${c[0]}m${out}\x1b[${c[1]}m`;
    }
    return out;
}

function parseArgs(config = {}) {
    const args = config.args !== undefined ? config.args : process.argv.slice(2);
    const options = config.options || {};
    const strict = config.strict !== false;
    const allowPositionals = config.allowPositionals !== undefined ? config.allowPositionals : !strict;
    const values = Object.create(null);
    const positionals = [];
    const tokens = [];
    const byShort = {};
    for (const [name, o] of Object.entries(options)) if (o.short) byShort[o.short] = name;
    const store = (name, value, raw, index) => {
        const o = options[name];
        if (!o) {
            if (strict) {
                const e = new TypeError(`Unknown option '${raw}'`);
                e.code = 'ERR_PARSE_ARGS_UNKNOWN_OPTION';
                throw e;
            }
            values[name] = value === undefined ? true : value;
            return;
        }
        if (o.type === 'string' && value === undefined) {
            const e = new TypeError(`Option '${raw} <value>' argument missing`);
            e.code = 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE';
            throw e;
        }
        const v = o.type === 'boolean' ? (value === undefined ? true : value) : value;
        if (o.multiple) (values[name] || (values[name] = [])).push(v);
        else values[name] = v;
        tokens.push({ kind: 'option', name, rawName: raw, value: v, index, inlineValue: false });
    };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            for (const p of args.slice(i + 1)) positionals.push(p);
            break;
        }
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
            let value = eq < 0 ? undefined : a.slice(eq + 1);
            if (value === undefined && options[name] && options[name].type === 'string' && i + 1 < args.length) value = args[++i];
            store(name, value, `--${name}`, i);
        } else if (a.startsWith('-') && a.length > 1) {
            for (let k = 1; k < a.length; k++) {
                const name = byShort[a[k]] || a[k];
                if (options[name] && options[name].type === 'string') {
                    const value = k + 1 < a.length ? a.slice(k + 1) : args[++i];
                    store(name, value, `-${a[k]}`, i);
                    break;
                }
                store(name, undefined, `-${a[k]}`, i);
            }
        } else {
            if (!allowPositionals) {
                const e = new TypeError(`Unexpected argument '${a}'. This command does not take positional arguments`);
                e.code = 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL';
                throw e;
            }
            positionals.push(a);
        }
    }
    for (const [name, o] of Object.entries(options)) if (values[name] === undefined && o.default !== undefined) values[name] = o.default;
    const out = { values, positionals };
    if (config.tokens) out.tokens = tokens;
    return out;
}

const systemErrorNames = new Map();
function getSystemErrorName(err) {
    let name = systemErrorNames.get(err);
    if (name !== undefined) return name;
    const { codes } = require('internal/errors');
    if (typeof err !== 'number') throw codes.ERR_INVALID_ARG_TYPE('err', 'number', err);
    if (!(err < 0 && Number.isInteger(err))) throw codes.ERR_OUT_OF_RANGE('err', 'a negative integer', err);
    [name] = native.fs.errname(err);
    if (name === 'UNKNOWN') return `Unknown system error ${err}`;
    systemErrorNames.set(err, name);
    return name;
}
function getSystemErrorMap() {
    const m = new Map();
    for (let e = 1; e < 134; e++) {
        const [name, text] = native.fs.errname(-e);
        if (name !== 'UNKNOWN') m.set(-e, [name, text]);
    }
    return m;
}

function aborted(signal, resource) {
    return new Promise((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', () => resolve(), { once: true });
    });
}

function toUSVString(s) { return String(s).toWellFormed(); }

module.exports = {
    inspect, format, formatWithOptions, types, promisify, callbackify, deprecate, inherits, isDeepStrictEqual, debuglog,
    debug: debuglog, stripVTControlCharacters, styleText, parseArgs, getSystemErrorName, getSystemErrorMap, aborted, toUSVString,
    get MIMEType() { return require('internal/util_extra').MIMEType; },
    get MIMEParams() { return require('internal/util_extra').MIMEParams; },
    get _errnoException() { return require('internal/util_extra')._errnoException; },
    get getSystemErrorMessage() { return require('internal/util_extra').getSystemErrorMessage; },
    get convertProcessSignalToExitCode() { return require('internal/util_extra').convertProcessSignalToExitCode; },
    get getCallSites() { return require('internal/util_extra').getCallSites; },
    get parseEnv() { return require('internal/util_extra').parseEnv; },
    get setTraceSigInt() { return require('internal/util_extra').setTraceSigInt; },
    get log() { return require('internal/util_extra').log; },
    get TextEncoder() { return require('web/encoding').TextEncoder; },
    get TextDecoder() { return require('web/encoding').TextDecoder; },
    isArray: Array.isArray,
    isBoolean: (v) => typeof v === 'boolean',
    isBuffer: (v) => v instanceof Buffer,
    isDate: types.isDate,
    isError: (v) => v instanceof Error,
    isFunction: (v) => typeof v === 'function',
    isNull: (v) => v === null,
    isNullOrUndefined: (v) => v === null || v === undefined,
    isNumber: (v) => typeof v === 'number',
    isObject: (v) => v !== null && typeof v === 'object',
    isPrimitive: (v) => v === null || (typeof v !== 'object' && typeof v !== 'function'),
    isRegExp: types.isRegExp,
    isString: (v) => typeof v === 'string',
    isSymbol: (v) => typeof v === 'symbol',
    isUndefined: (v) => v === undefined,
    _extend(target, source) { return Object.assign(target, source); },
};
