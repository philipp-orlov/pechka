// The first code that runs: the internal module system, the globals, `process`, and the hooks the C++ runtime calls.
// It runs as the body of a function of `native` (the C++ functions) and returns the hooks.
'use strict';

const internalCache = new Map();

// The internal modules (js/**.js) are CommonJS with more parameters: `native`, `internal` (this object) and the timers.
const internal = {
    native,
    require: internalRequire,
    /// What the module exports when something has loaded it: before that no value is of a class of it.
    loaded(id) { const m = internalCache.get(id); return m === undefined ? undefined : m.exports; },
    // Set below and by the modules that own them.
    process: null,
    onUncaught: null,
};

const { queueMicrotask } = globalThis;
let timers = {};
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
    fn.call(m.exports, m.exports, internalRequire, m, native, internal, timers.setTimeout, timers.clearTimeout,
        timers.setInterval, timers.clearInterval, timers.setImmediate, timers.clearImmediate, queueMicrotask);
    m.loaded = true;
    return m.exports;
}

// ---- globals: each made on first use, then a plain property ----
function setGlobal(to, name, value, enumerable) {  // (an object that inherits from the global gets a property of its own)
    if (to === undefined || to === globalThis) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable });
    else Object.defineProperty(to, name, { value, writable: true, configurable: true, enumerable: true });
}
// (The internal modules read copies of the globals, `native.keepHostGlobals`: a program that puts something else in the
// place of one changes nothing for them. This getter serves both.)
function lazyGlobal(name, make) {
    Object.defineProperty(globalThis, name, {
        configurable: true,
        enumerable: false,
        get: function get() {
            const value = make();
            native.setHostGlobal(name, value);
            if (Object.getOwnPropertyDescriptor(globalThis, name)?.get === get)
                Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
            return value;
        },
        set(value) { setGlobal(this, name, value, false); },
    });
}
function plainGlobal(name, value) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
}

plainGlobal('global', globalThis);
plainGlobal('self', globalThis);

timers = internalRequire('internal/timers');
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
for (const name of ['structuredClone', 'reportError', 'navigator'])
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
for (const name of ['MessageChannel', 'MessagePort', 'BroadcastChannel'])
    lazyGlobal(name, () => internalRequire('web/message')[name]);
for (const name of ['CompressionStream', 'DecompressionStream'])
    lazyGlobal(name, () => internalRequire('web/compression')[name]);
for (const name of ['performance', 'Performance', 'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure', 'PerformanceObserver',
    'PerformanceObserverEntryList', 'PerformanceResourceTiming', 'PerformanceServerTiming', 'PerformanceTiming'])
    lazyGlobal(name, () => internalRequire('web/performance')[name]);
lazyGlobal('URLPattern', () => internalRequire('web/urlpattern').URLPattern);
lazyGlobal('WebAssembly', () => internalRequire('web/webassembly').WebAssembly);
// (Bun lists HTMLRewriter among the global's own keys.)
Object.defineProperty(globalThis, 'HTMLRewriter', {
    configurable: true,
    enumerable: true,
    get() {
        const value = internalRequire('web/html_rewriter').HTMLRewriter;
        Object.defineProperty(globalThis, 'HTMLRewriter', { value, writable: true, configurable: true, enumerable: true });
        return value;
    },
    set(value) { setGlobal(this, 'HTMLRewriter', value, true); },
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

// (Loaded by what runs modules: `pechka check`, `pm` and an install with nothing to do need none of it.)
const loader = () => internalRequire('internal/loader');

const kStartFiles = ['bunfig.toml', '.env', '.env.local', ...['development', 'production', 'test'].flatMap((m) => ['.env.' + m, `.env.${m}.local`])];
const kNoOptions = { preload: [], filters: [] };
/// `run()` when the modules of `list` have run (--preload).
function after(list, run) {
    const waits = list.length !== 0 ? loader().preload(list) : undefined;
    if (waits !== undefined) waits.then(run).catch((e) => internal.onUncaught(e)); else run();
}

native.keepHostGlobals();

// ---- the hooks ----
return {
    runMain() {
        // A worker sets up its side (parentPort, self.onmessage) before its program runs.
        if (native.worker.isWorker) {
            internalRequire('internal/worker_scope');
            native.keepHostGlobals();
        }
        if (native.watch || (native.command === 'test' && native.argv.some((a) => a === '--watch' || a === '--hot'))) {
            const watch = internalRequire('internal/watch');
            const reporter = watch.reporter();
            if (reporter === undefined) return watch.supervise();
            loader().watchReads(reporter);
            internalRequire('internal/check').watchReads(reporter);
        }
        // (Most programs start with no option and none of these files.)
        const options = native.runOptions.length !== 0 || kStartFiles.some((f) => native.fs.kind(f) === 1) ? internalRequire('internal/options').start() : kNoOptions;
        if (native.standalone !== undefined) {
            loader().runStandalone(native.standalone);
            return;
        }
        if (native.command === 'repl') {
            internalRequire('node/repl').start({ prompt: '> ', useGlobal: true });
            return;
        }
        if (native.command === 'exec') {
            const script = native.argv.slice(1).join(' ');
            if (script === '') {
                native.write(2, 'Usage: pechka exec <script>\n\nRuns a script with the shell of Bun.$.\n');
                process.exitCode = 1;
                return;
            }
            internalRequire('bun/shell').$(Object.assign([script], { raw: [script] })).nothrow().then((r) => { process.exitCode = r.exitCode; }, (e) => internal.onUncaught(e));
            return;
        }
        if (native.command === 'test') {
            internalRequire('internal/test_runner').run(native.argv.slice(1));
            return;
        }
        if (native.command === 'check') {
            process.exitCode = internalRequire('internal/check').command(native.argv.slice(1));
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
        if (native.command === 'why' || native.command === 'link' || native.command === 'unlink') {
            internalRequire('internal/package_tools').cli(native.command, native.argv.slice(1)).then((code) => {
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
        // --check: a type error, and nothing runs.
        const many = native.evalSource === undefined && (options.filters.length !== 0 || options.workspaces || options.parallel || options.sequential);
        const several = many ? internalRequire('internal/scripts').runSeveral(native.argv.slice(1), options) : undefined;
        if (several !== undefined) {
            several.then((code) => { process.exitCode = code; }, (e) => internal.onUncaught(e));
            return;
        }
        const passes = (request) => !native.check || internalRequire('internal/check').passes(request) || (process.exitCode = 1, false);
        if (native.evalSource !== undefined) {
            if (!passes({ entries: [native.evalName], sources: [native.evalName, native.evalSource] })) return;
            const run = () => {
                const value = loader().runEval(native.evalSource, native.evalName, native.printResult);
                if (native.printResult) Promise.resolve(value).then((v) => console.log(v));
            };
            after(options.preload, run);
            return;
        }
        if (/\.html?$/i.test(native.argv[1] || '')) {
            // "pechka page.html": the dev server for the pages named.
            if (!passes({ entries: native.argv.slice(1).filter((a) => !a.startsWith('-')) })) return;
            internalRequire('bun/html_bundle').cli(native.argv.slice(1));
            return;
        }
        // "pechka run build" and "pechka build-docs": a script of package.json when no file has that name, as Bun.
        const name = native.argv[1];
        if ((name && native.fs.kind(name) === 1) || internalRequire('internal/scripts').isFile(name)) {
            if (!passes(native.argv[1].endsWith('.sh') ? { wholeProject: true } : { entries: [native.argv[1]] })) return;
        } else {
            if (!passes({ wholeProject: true })) return;
            const code = internalRequire('internal/scripts').runScript(native.argv[1], native.argv.slice(2), options);
            if (code !== undefined) {
                process.exitCode = code;
                return;
            }
            if (options.ifPresent) return;
            // A bare name (no directory, no extension) that is neither a file nor a script: Bun's words for it.
            if (native.argv[1] && !/[\/.]/.test(native.argv[1])) {
                native.write(2, `error: Script not found "${native.argv[1]}"\n`);
                process.exitCode = 1;
                return;
            }
        }
        // A child started with an IPC channel (child_process.fork): process.send and the 'message' event.
        if (native.getenv('PECHKA_IPC_PATH') !== undefined) internalRequire('internal/ipc').connectParent();
        after(options.preload, () => loader().runMain(native.argv[1]));
    },
    runTicks: processModule.runTicks,
    onTimer: timers.onTimer,
    onImmediate: timers.onImmediate,
    onUncaught: processModule.onUncaught,
    onUnhandledRejection: processModule.onUnhandledRejection,
    beforeExit: processModule.beforeExit,
    exit: processModule.onExit,
};
