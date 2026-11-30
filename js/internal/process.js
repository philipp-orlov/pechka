// `process`: an EventEmitter with Node's fields, the nextTick queue, and what happens to errors nothing caught.
'use strict';

const asyncContext = require('internal/async_context');

const EventEmitter = require('node/events');
const timers = require('internal/timers');

const flags = new Int32Array(native.flags.buffer);  // [0]: nextTick callbacks are queued (read by C++ after each callback)

const process = new EventEmitter();
Object.defineProperty(process, Symbol.toStringTag, { value: 'process', configurable: true });

// ---- fields ----
const kVersion = 'v26.3.0';  // the Node version Bun 1.4.5 reports
process.title = 'pechka';
process.version = kVersion;
process.versions = {
    node: kVersion.slice(1), bun: '1.4.5', pechka: '0.1.0', libscript: '0.1.0',
    uv: '1.48.0', modules: '137', napi: '10',
};
process.arch = native.arch;
process.platform = native.platform;
process.release = { name: 'node', sourceUrl: '', headersUrl: '' };
process.config = { variables: {} };
process.features = { inspector: false, debug: false, uv: true, ipv6: true, tls_alpn: true, tls_sni: true, tls_ocsp: true, tls: true, cached_builtins: true, typescript: 'transform' };
process.pid = native.pid;
process.ppid = native.ppid;
process.execPath = native.execPath;
process.execArgv = [];
process.argv0 = native.argv[0];
// A standalone executable's argv starts as Bun's: "bun", then the program's name under /$bunfs/root/.
process.argv = [native.standalone ? 'bun' : native.execPath, ...native.argv.slice(1)];
process.exitCode = undefined;
process.isBun = true;
process.browser = false;
process.revision = '';

process.env = new Proxy({}, {
    get(_, key) {
        if (typeof key !== 'string') return undefined;
        return native.getenv(key);
    },
    set(_, key, value) {
        if (typeof key === 'string') native.setenv(key, String(value));
        return true;
    },
    has(_, key) { return typeof key === 'string' && native.getenv(key) !== undefined; },
    deleteProperty(_, key) {
        if (typeof key === 'string') native.unsetenv(key);
        return true;
    },
    ownKeys() { return native.envKeys(); },
    getOwnPropertyDescriptor(_, key) {
        if (typeof key !== 'string') return undefined;
        const value = native.getenv(key);
        return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
    },
    defineProperty(_, key, desc) {
        if (typeof key === 'string' && 'value' in desc) native.setenv(key, String(desc.value));
        return true;
    },
});

process.cwd = function cwd() { return native.cwd(); };
process.chdir = function chdir(dir) {
    const r = native.chdir(String(dir));
    if (r < 0) throw require('internal/errors').uvException(r, 'chdir', String(dir));
};
process.umask = function umask(mask) { return native.umask(mask === undefined ? undefined : typeof mask === 'string' ? parseInt(mask, 8) : mask); };
process.uptime = function uptime() { return native.now() / 1000; };
process.hrtime = function hrtime(prev) {
    const ns = native.now() * 1e6 + kHrBase;
    let s = Math.floor(ns / 1e9), n = Math.floor(ns - s * 1e9);
    if (prev) {
        s -= prev[0]; n -= prev[1];
        if (n < 0) { s--; n += 1e9; }
    }
    return [s, n];
};
const kHrBase = 1e12;
process.hrtime.bigint = function bigint() { return BigInt(Math.floor(native.now() * 1e6 + kHrBase)); };
process.memoryUsage = function memoryUsage() {
    const m = native.memoryUsage();
    // `external`: the bytes in use in the C++ side's allocator.
    return { rss: m.rss, heapTotal: m.heapTotal, heapUsed: m.heapUsed, external: m.mallocUsed, arrayBuffers: 0 };
};
process.memoryUsage.rss = function rss() { return native.memoryUsage().rss; };
process.cpuUsage = function cpuUsage(prev) {
    const r = native.resourceUsage();
    const out = { user: r[0], system: r[1] };
    if (prev) { out.user -= prev.user; out.system -= prev.system; }
    return out;
};
process.resourceUsage = function resourceUsage() {
    const r = native.resourceUsage();
    return { userCPUTime: r[0], systemCPUTime: r[1], maxRSS: r[2] };
};
const ids = native.ids();
process.getuid = () => ids[0];
process.geteuid = () => ids[1];
process.getgid = () => ids[2];
process.getegid = () => ids[3];
process.getgroups = () => [ids[2]];
process.kill = function kill(pid, signal = 'SIGTERM') {
    const os = require('node/os');
    const sig = typeof signal === 'number' ? signal : os.constants.signals[signal];
    if (sig === undefined) {
        const e = new TypeError(`Unknown signal: ${signal}`);
        e.code = 'ERR_UNKNOWN_SIGNAL';
        throw e;
    }
    const r = native.kill(pid, sig);
    if (r < 0) throw require('internal/errors').uvException(r, 'kill');
    return true;
};
process.binding = function binding(name) { throw new Error(`No such module: ${name}`); };
process.emitWarning = function emitWarning(warning, type, code) {
    if (typeof type === 'object' && type) { code = type.code; type = type.type; }
    const w = typeof warning === 'string' ? new Error(warning) : warning;
    w.name = type || w.name || 'Warning';
    if (code) w.code = code;
    if (process.listenerCount('warning')) {
        process.emit('warning', w);
        return;
    }
    native.write(2, `(pechka:${process.pid}) ${code ? `[${code}] ` : ''}${w.name}: ${w.message}\n`);
};
process.abort = function abort() { native.exit(134); };
process.reallyExit = function reallyExit(code) { native.exit(code | 0); };
process.exit = function exit(code) {
    if (code !== undefined) process.exitCode = code;
    if (!exiting) {
        exiting = true;
        try { process.emit('exit', process.exitCode | 0); } catch (e) { reportError(e); process.exitCode = 7; }
    }
    native.exit(process.exitCode | 0);
};
let exiting = false;

// stdout, stderr and stdin: writes go out at once, as in Bun.
function makeWriter(fd) {
    const w = new EventEmitter();
    w.fd = fd;
    w.isTTY = native.isatty(fd);
    w.writable = true;
    w._isStdio = true;
    w.write = function write(chunk, encoding, cb) {
        if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
        if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
            if (ArrayBuffer.isView(chunk)) chunk = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            else chunk = String(chunk);
        }
        const r = native.write(fd, chunk);
        if (r < 0 && cb) process.nextTick(cb, require('internal/errors').uvException(r, 'write'));
        else if (cb) process.nextTick(cb);
        return true;
    };
    w.end = function end(chunk, encoding, cb) {
        if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
        if (chunk != null) w.write(chunk, encoding);
        if (cb) process.nextTick(cb);
        w.emit('finish');
        return w;
    };
    w.cork = w.uncork = () => {};
    w.setDefaultEncoding = () => w;
    w.getColorDepth = () => (w.isTTY ? 8 : 1);
    w.hasColors = (count = 16) => w.isTTY && count <= 256;
    if (w.isTTY) {
        Object.defineProperty(w, 'columns', { get: () => (native.terminalSize(fd) || [80, 24])[0], enumerable: true });
        Object.defineProperty(w, 'rows', { get: () => (native.terminalSize(fd) || [80, 24])[1], enumerable: true });
        w.getWindowSize = () => native.terminalSize(fd) || [80, 24];
    }
    return w;
}
let stdout, stderr, stdin;
Object.defineProperty(process, 'stdout', { get: () => stdout || (stdout = makeWriter(1)), configurable: true, enumerable: true });
Object.defineProperty(process, 'stderr', { get: () => stderr || (stderr = makeWriter(2)), configurable: true, enumerable: true });
Object.defineProperty(process, 'stdin', {
    get: () => stdin || (stdin = require('internal/stdin').makeStdin()),
    configurable: true, enumerable: true,
});

// ---- nextTick ----
let ticks = [];
let tickHead = 0;
process.nextTick = function nextTick(callback, ...args) {
    if (typeof callback !== 'function') {
        const e = new TypeError(`The "callback" argument must be of type function. Received ${typeof callback}`);
        e.code = 'ERR_INVALID_ARG_TYPE';
        throw e;
    }
    // A bare function when there is nothing else to keep: most ticks.
    const context = asyncContext.used ? native.getAsyncContext() : undefined;
    ticks.push(args.length || context !== undefined ? { callback, args, context } : callback);
    flags[0] = 1;
};
function runTicks() {
    while (tickHead < ticks.length) {
        const t = ticks[tickHead];
        ticks[tickHead++] = undefined;
        const around = asyncContext.used ? asyncContext.enter(typeof t === 'function' ? undefined : t.context) : undefined;
        try {
            if (typeof t === 'function') t();
            else t.callback(...t.args);
        } catch (e) {
            onUncaught(e);
        }
        if (asyncContext.used) native.setAsyncContext(around);
        if (tickHead > 1024 && tickHead * 2 > ticks.length) {
            ticks = ticks.slice(tickHead);
            tickHead = 0;
        }
    }
    ticks = [];
    tickHead = 0;
    flags[0] = 0;
}
timers.setMicrotaskRunner(() => native.drainJobs());

// ---- errors nothing caught ----
function reportError(e) {
    const { formatError } = require('internal/inspect');
    native.write(2, formatError(e) + '\n');
}
function onUncaught(e) {
    if (process.listenerCount('uncaughtException') > 0) {
        process.emit('uncaughtException', e, 'uncaughtException');
        return;
    }
    if (native.worker.isWorker) {
        // A worker's error goes to the parent's 'error' event, and the worker ends with 1.
        internal.require('internal/worker_scope').reportToParent(e);
        process.exitCode = 1;
        process.exit(1);
        return;
    }
    reportError(e);
    // Bun's last line when an error ends the process.
    native.write(2, `\nBun v${process.versions.bun} (${process.platform === 'linux' ? 'Linux' : process.platform === 'darwin' ? 'macOS' : 'Windows'} ${process.arch})\n`);
    process.exitCode = 1;
    process.exit(1);
}
internal.onUncaught = onUncaught;
function onUnhandledRejection(reason) {
    const p = undefined;
    if (process.listenerCount('unhandledRejection') > 0) {
        process.emit('unhandledRejection', reason, p);
        return;
    }
    onUncaught(reason);
}
function beforeExit() {
    if (process.listenerCount('beforeExit')) process.emit('beforeExit', process.exitCode | 0);
}
function onExit() {
    if (!exiting) {
        exiting = true;
        try { process.emit('exit', process.exitCode | 0); } catch (e) { reportError(e); return 7; }
    }
    return process.exitCode | 0;
}

// Signals are not delivered to JavaScript yet: listening for one is accepted.
module.exports = { process, runTicks, onUncaught, onUnhandledRejection, beforeExit, onExit, reportError };
