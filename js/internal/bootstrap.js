// The first code that runs: the internal module system, the globals, `process`, and the hooks the C++ runtime calls.
// It runs as the body of a function of `native` (the C++ functions) and returns the hooks.
'use strict';

const internalCache = new Map();

// The internal modules (js/**.js) are CommonJS with two more parameters: `native` and `internal` (this object).
const internal = {
    native,
    require: internalRequire,
    // Set below and by the modules that own them.
    process: null,
    onUncaught: null,
};

function internalRequire(id) {
    let m = internalCache.get(id);
    if (m) return m.exports;
    // 'node:fs' is 'node/fs' here: a module written against the public names loads as an internal one.
    if (id.charCodeAt(4) === 58 && id.startsWith('node:')) return internalRequire('node/' + id.slice(5));
    const file = id.endsWith('.js') ? id : id + '.js';
    // The function of the source, from its image in the binary (no parse) or compiled.
    const fn = native.sourceFunction(file);
    if (fn === undefined) throw new Error(`pechka: no internal module '${id}'`);
    m = { id, exports: {}, loaded: false };
    internalCache.set(id, m);
    fn.call(m.exports, m.exports, internalRequire, m, native, internal);
    m.loaded = true;
    return m.exports;
}

// ---- globals: each made on first use, then a plain property ----
function lazyGlobal(name, make) {
    Object.defineProperty(globalThis, name, {
        configurable: true,
        enumerable: false,
        get() {
            const value = make();
            Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
            return value;
        },
        set(value) {
            Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
        },
    });
}
function plainGlobal(name, value) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
}

plainGlobal('global', globalThis);
plainGlobal('self', globalThis);

const timers = internalRequire('internal/timers');
for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'])
    plainGlobal(name, timers[name]);

const processModule = internalRequire('internal/process');
const process = processModule.process;
internal.process = process;
plainGlobal('process', process);

lazyGlobal('console', () => internalRequire('web/console').console);
lazyGlobal('Buffer', () => internalRequire('node/buffer').Buffer);
for (const name of ['TextEncoder', 'TextDecoder', 'atob', 'btoa'])
    lazyGlobal(name, () => internalRequire('web/encoding')[name]);
for (const name of ['URL', 'URLSearchParams'])
    lazyGlobal(name, () => internalRequire('web/url')[name]);
for (const name of ['Event', 'EventTarget', 'CustomEvent', 'AbortController', 'AbortSignal', 'DOMException'])
    lazyGlobal(name, () => internalRequire('web/events')[name]);
for (const name of ['performance', 'structuredClone', 'reportError', 'navigator'])
    lazyGlobal(name, () => internalRequire('web/misc')[name]);
for (const name of ['ReadableStream', 'ReadableStreamDefaultReader', 'ReadableStreamBYOBReader', 'ReadableStreamDefaultController',
    'ReadableByteStreamController', 'ReadableStreamBYOBRequest', 'WritableStream', 'WritableStreamDefaultWriter',
    'WritableStreamDefaultController', 'TransformStream', 'TransformStreamDefaultController', 'CountQueuingStrategy',
    'ByteLengthQueuingStrategy', 'TextEncoderStream', 'TextDecoderStream'])
    lazyGlobal(name, () => internalRequire('web/streams')[name]);
for (const name of ['Blob', 'File', 'FormData', 'Headers', 'Request', 'Response'])
    lazyGlobal(name, () => internalRequire('web/fetch_types')[name]);
lazyGlobal('crypto', () => internalRequire('web/crypto').crypto);
for (const name of ['Crypto', 'SubtleCrypto', 'CryptoKey'])
    lazyGlobal(name, () => internalRequire('web/crypto')[name]);
lazyGlobal('fetch', () => internalRequire('web/fetch').fetch);
for (const name of ['WebSocket', 'MessageEvent', 'CloseEvent', 'ErrorEvent'])
    lazyGlobal(name, () => internalRequire('web/websocket')[name]);
lazyGlobal('Bun', () => internalRequire('bun/bun').Bun);
lazyGlobal('Worker', () => internalRequire('web/worker').Worker);
for (const name of ['DisposableStack', 'AsyncDisposableStack', 'SuppressedError'])
    lazyGlobal(name, () => internalRequire('web/disposable')[name]);
for (const name of ['MessageChannel', 'MessagePort', 'BroadcastChannel'])
    lazyGlobal(name, () => internalRequire('web/message')[name]);
for (const name of ['CompressionStream', 'DecompressionStream'])
    lazyGlobal(name, () => internalRequire('web/compression')[name]);
// (performance was of web/misc: this takes the place of the getter made above.)
for (const name of ['performance', 'Performance', 'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure', 'PerformanceObserver',
    'PerformanceObserverEntryList', 'PerformanceResourceTiming', 'PerformanceServerTiming', 'PerformanceTiming'])
    lazyGlobal(name, () => internalRequire('web/performance')[name]);
lazyGlobal('URLPattern', () => internalRequire('web/urlpattern').URLPattern);
lazyGlobal('WebAssembly', () => internalRequire('web/webassembly').WebAssembly);
lazyGlobal('Intl', () => internalRequire('web/intl').Intl);
// (Bun lists HTMLRewriter among the global's own keys.)
Object.defineProperty(globalThis, 'HTMLRewriter', {
    configurable: true,
    enumerable: true,
    get() {
        const value = internalRequire('web/html_rewriter').HTMLRewriter;
        Object.defineProperty(globalThis, 'HTMLRewriter', { value, writable: true, configurable: true, enumerable: true });
        return value;
    },
    set(value) { Object.defineProperty(globalThis, 'HTMLRewriter', { value, writable: true, configurable: true, enumerable: true }); },
});
// The main thread's scope (a worker's is set up by internal/worker_scope).
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent', 'postMessage', 'alert', 'confirm', 'prompt'])
    lazyGlobal(name, () => internalRequire('web/scope')[name]);
for (const name of ['BuildMessage', 'ResolveMessage']) lazyGlobal(name, () => internalRequire('internal/messages')[name]);
// (Bun's older names of the two.)
lazyGlobal('BuildError', () => internalRequire('internal/messages').BuildMessage);
lazyGlobal('ResolveError', () => internalRequire('internal/messages').ResolveMessage);
for (const name of ['onerror', 'onmessage']) {
    Object.defineProperty(globalThis, name, {
        configurable: true,
        enumerable: true,
        get() { return internalRequire('web/scope').handler(name); },
        set(fn) { internalRequire('web/scope').setHandler(name, fn); },
    });
}
internalRequire('internal/polyfills');

const loader = internalRequire('internal/loader');

// ---- the hooks ----
return {
    runMain() {
        // A worker sets up its side (parentPort, self.onmessage) before its program runs.
        if (native.worker.isWorker) internalRequire('internal/worker_scope');
        if (native.standalone !== undefined) {
            loader.runStandalone(native.standalone);
            return;
        }
        if (native.command === 'test') {
            internalRequire('internal/test_runner').run(native.argv.slice(1));
            return;
        }
        if (native.command === 'cron') {
            internalRequire('bun/cron_csrf').runScheduled(native.argv.slice(1));
            return;
        }
        if (native.command === 'build') {
            const code = internalRequire('bun/build').cli(native.argv.slice(1));
            if (code) process.exitCode = code;
            return;
        }
        if (native.command === 'install' || native.command === 'add' || native.command === 'remove') {
            // Most runs of `install` find nothing to do: that is seen without the package manager.
            if (native.command === 'install' && internalRequire('internal/install_check').nothingToDo(process.cwd(), native.argv.slice(1), native.now())) return;
            internalRequire('internal/install').cli(native.command, native.argv.slice(1)).then((code) => {
                if (code) process.exitCode = code;
            }, (e) => internal.onUncaught(e));
            return;
        }
        if (native.command === 'outdated' || native.command === 'pm') {
            const pm = internalRequire('internal/pm');
            Promise.resolve(native.command === 'pm' ? pm.pm(native.argv.slice(1)) : pm.outdated()).then((code) => {
                if (code) process.exitCode = code;
            }, (e) => internal.onUncaught(e));
            return;
        }
        if (native.command === 'update') {
            // Every package again from the registry within the ranges of package.json (the lockfile is not followed).
            internalRequire('internal/install').cli('update', ['--force', ...native.argv.slice(1).filter((a) => a.startsWith('-'))]).then((code) => {
                if (code) process.exitCode = code;
            }, (e) => internal.onUncaught(e));
            return;
        }
        if (native.command === 'init') {
            internalRequire('internal/init').cli(native.argv.slice(1)).then((code) => {
                if (code) process.exitCode = code;
            }, (e) => internal.onUncaught(e));
            return;
        }
        if (native.command === 'x') {
            internalRequire('internal/scripts').runBinary(native.argv.slice(1)).then((code) => {
                if (code) process.exitCode = code;
            }, (e) => internal.onUncaught(e));
            return;
        }
        if (native.evalSource !== undefined) {
            const value = loader.runEval(native.evalSource);
            if (native.printResult) {
                const { inspect } = internalRequire('internal/inspect');
                Promise.resolve(value).then((v) => native.write(1, (typeof v === 'string' ? v : inspect(v)) + '\n'));
            }
            return;
        }
        if (/\.html?$/i.test(native.argv[1] || '')) {
            // "pechka page.html": the dev server for the pages named.
            internalRequire('bun/html_bundle').cli(native.argv.slice(1));
            return;
        }
        // "pechka run build" and "pechka build-docs": a script of package.json when no file has that name, as Bun.
        const scripts = internalRequire('internal/scripts');
        if (!scripts.isFile(native.argv[1])) {
            const code = scripts.runScript(native.argv[1], native.argv.slice(2));
            if (code !== undefined) {
                process.exitCode = code;
                return;
            }
            // A bare name (no directory, no extension) that is neither a file nor a script: Bun's words for it.
            if (native.argv[1] && !/[\/.]/.test(native.argv[1])) {
                native.write(2, `error: Script not found "${native.argv[1]}"\n`);
                process.exitCode = 1;
                return;
            }
        }
        // A child started with an IPC channel (child_process.fork): process.send and the 'message' event.
        if (native.getenv('PECHKA_IPC_PATH') !== undefined) internalRequire('internal/ipc').connectParent();
        loader.runMain(native.argv[1]);
    },
    runTicks: processModule.runTicks,
    onTimer: timers.onTimer,
    onImmediate: timers.onImmediate,
    onUncaught: processModule.onUncaught,
    onUnhandledRejection: processModule.onUnhandledRejection,
    beforeExit: processModule.beforeExit,
    exit: processModule.onExit,
};
