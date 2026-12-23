// The DOM of test files: a window of the project's happy-dom or jsdom, whose names are globals while a file runs.
'use strict';

const path = require('node/path');

const windows = new Map();  // environment and options → { window, names }
// (What stays pechka's own: Vitest keeps these too.)
const kOwn = new Set(['undefined', 'NaN', 'Infinity', 'globalThis', 'global', 'console', 'process', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
    'queueMicrotask', 'structuredClone', 'fetch', 'Request', 'Response', 'Headers', 'FormData', 'AbortController', 'AbortSignal', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'WebSocket',
    'crypto', 'Crypto', 'CryptoKey', 'SubtleCrypto', 'ReadableStream', 'WritableStream', 'TransformStream', 'Buffer', 'eval', 'constructor', 'require', 'module', 'exports']);

/// What a file's comments ask for: { name, options }.
function asked(source) {
    const top = /^\s*\/\*\*([^]*?)\*\//.exec(source);
    const read = (what) => (new RegExp(`(?://|\\*)[^\\n]*?@vitest-environment${what}`).exec(source) || (top !== null && new RegExp(`@jest-environment${what}`).exec(top[1])) || [])[1];
    const options = read('-options\\s+(\\{[^\\n]*\\})');
    return { name: read('\\s+([\\w./@-]+)'), options: options === undefined ? undefined : JSON.parse(options) };
}

function makeWindow(name, options) {
    const loader = require('internal/loader');
    const require_ = loader.makeRequire(new loader.Module(path.join(process.cwd(), '[test]'), null));
    const url = 'http://localhost:3000';
    if (name === 'happy-dom') {
        const { Window, GlobalWindow } = require_('happy-dom');
        return { window: new (GlobalWindow || Window)({ url, ...options, console: globalThis.console }), extra: {} };
    }
    const { JSDOM, VirtualConsole } = require_('jsdom');
    const virtualConsole = new VirtualConsole();
    (virtualConsole.forwardTo || virtualConsole.sendTo).call(virtualConsole, globalThis.console, { jsdomErrors: 'none', omitJSDOMErrors: true });
    const jsdom = new JSDOM('<!DOCTYPE html>', { pretendToBeVisual: true, runScripts: 'dangerously', url, virtualConsole, ...options });
    // An error in a listener or a timer of the window is the test's, unless the program listens for it.
    const { window } = jsdom;
    let listeners = 0;
    for (const [method, by] of [['addEventListener', 1], ['removeEventListener', -1]]) {
        const original = window[method];
        window[method] = function (type, ...rest) { if (type === 'error') listeners += by; return original.call(this, type, ...rest); };
    }
    window.EventTarget.prototype.addEventListener.call(window, 'error', (e) => { if (listeners === 0 && e.error !== undefined && e.error !== null) internal.onUncaught(e.error); });
    return { window, extra: { jsdom } };
}

/// Sets up what the project (`environment`) or the file asks for: undefined, or what takes it away.
async function enter(environment, source, warn) {
    const { name = environment, options } = asked(source);
    if (name === undefined || name === 'node') return undefined;
    const byComment = asked(source).name !== undefined;
    const key = name + JSON.stringify(options);
    let dom = windows.get(key);
    if (dom === undefined) {
        try {
            if (name !== 'happy-dom' && name !== 'jsdom') throw new Error(`The test environment ${JSON.stringify(name)} is not supported. Use "happy-dom", "jsdom" or "node".`);
            dom = makeWindow(name, options);
        } catch (e) {
            const missing = /Cannot find (?:module|package)/.test(String(e && e.message));
            const message = missing ? `The test environment "${name}" needs the package ${name}. Run "bun add -d ${name}".` : String(e && e.message);
            if (!byComment) throw missing ? new Error(message) : e;
            warn(`warn: ${message} The file runs without a DOM.`);
            return undefined;
        }
        windows.set(key, dom);
    }
    const { window, extra } = dom;
    const names = new Set();
    for (let o = window; o !== null && o !== Object.prototype && o.constructor !== Object; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) names.add(k);
    const saved = new Map();
    const put = (k, d) => {
        const own = Object.getOwnPropertyDescriptor(globalThis, k);
        if (own !== undefined && !own.configurable) return;
        saved.set(k, own);
        Object.defineProperty(globalThis, k, { configurable: true, ...d });
    };
    for (const k of names) {
        // (The language's own objects are pechka's; the rest is the window's.)
        if (k.startsWith('_') || /^\d+$/.test(k) || kOwn.has(k) || (Object.hasOwn(globalThis, k) && kLanguage.has(k))) continue;
        let value, changed = false;
        const bound = () => {
            if (changed) return value;
            const v = window[k];
            return typeof v === 'function' && !/^[A-Z]/.test(k) ? (value = v.bind(window), changed = true, value) : v;
        };
        put(k, { get: bound, set(v) { value = v; changed = true; }, enumerable: true });
    }
    for (const k of ['window', 'self', 'top', 'parent']) put(k, { value: globalThis, writable: true, enumerable: true });
    for (const [k, value] of Object.entries(extra)) put(k, { value, writable: true, enumerable: false });
    return () => { for (const [k, own] of saved) if (own === undefined) delete globalThis[k]; else Object.defineProperty(globalThis, k, own); };
}
const kLanguage = new Set(['Object', 'Function', 'Array', 'Number', 'parseFloat', 'parseInt', 'Boolean', 'String', 'Symbol', 'Date', 'Promise', 'RegExp', 'Error', 'AggregateError', 'EvalError', 'RangeError',
    'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'JSON', 'Math', 'Intl', 'ArrayBuffer', 'Atomics', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float16Array',
    'Float32Array', 'Float64Array', 'Uint8ClampedArray', 'BigUint64Array', 'BigInt64Array', 'DataView', 'Map', 'BigInt', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Proxy', 'Reflect', 'FinalizationRegistry',
    'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape', 'isFinite', 'isNaN', 'SharedArrayBuffer', 'WebAssembly', 'Iterator', 'Temporal']);

module.exports = { enter };
