// node:child_process on libsys sys/child.hpp: spawn with pipes on the loop, the sync forms run to the end.
'use strict';

const EventEmitter = require('node/events');
const { FdReadable, FdWritable } = require('internal/pipe_stream');
const { uvException, codes } = require('internal/errors');
const diagnostics = require('internal/diagnostics');
const io = native.io;

function signalNumber(sig) {
    if (sig === undefined || sig === null) return 15;
    if (typeof sig === 'number') return sig;
    const n = require('node/os').constants.signals[sig];
    if (n === undefined) {
        const e = new TypeError(`Unknown signal: ${sig}`);
        e.code = 'ERR_UNKNOWN_SIGNAL';
        throw e;
    }
    return n;
}
function signalName(n) {
    const signals = require('node/os').constants.signals;
    for (const k of Object.keys(signals)) if (signals[k] === n) return k;
    return null;
}

const kStdio = { inherit: 0, pipe: 1, ignore: 2, overlapped: 1 };

/// The native options for a command and Node's options.
function nativeOptions(file, args, options) {
    const stdio = [1, 1, 1];
    const fds = [-1, -1, -1];
    let s = options.stdio;
    if (typeof s === 'string') s = [s, s, s];
    if (Array.isArray(s)) {
        for (let i = 0; i < 3; i++) {
            const v = s[i];
            if (v === undefined || v === null) continue;
            if (typeof v === 'number') { stdio[i] = 3; fds[i] = v; }
            else if (v === process.stdin || v === process.stdout || v === process.stderr) { stdio[i] = 3; fds[i] = v.fd; }
            else if (typeof v === 'object' && typeof v.fd === 'number') { stdio[i] = 3; fds[i] = v.fd; }
            else stdio[i] = kStdio[v] === undefined ? 1 : kStdio[v];
        }
    }
    let env;
    let inheritEnv = true;
    if (options.env) {
        inheritEnv = false;
        env = [];
        for (const k of Object.keys(options.env)) if (options.env[k] !== undefined) env.push(`${k}=${options.env[k]}`);
    }
    const argv0 = options.argv0 !== undefined ? options.argv0 : file;
    return {
        argv: [argv0, ...args.map(String)], file, env, inheritEnv,
        cwd: options.cwd === undefined ? undefined : String(options.cwd instanceof URL ? require('node/url').fileURLToPath(options.cwd) : options.cwd),
        stdio, fds, detached: !!options.detached, uid: options.uid, gid: options.gid,
        input: options.input, timeout: options.timeout, maxBuffer: options.maxBuffer,
        killSignal: options.killSignal === undefined ? undefined : signalNumber(options.killSignal),
        verbatim: !!options.windowsVerbatimArguments,
    };
}

/// The shell that runs `command` and its arguments: /bin/sh -c, or on Windows %ComSpec% /d /s /c "command" with the
/// line as it is (Node's windowsVerbatimArguments).
function shellOf(shellOption, command) {
    if (process.platform === 'win32') {
        const shell = typeof shellOption === 'string' ? shellOption : process.env.ComSpec || 'cmd.exe';
        if (/(^|[\\/])cmd(\.exe)?$/i.test(shell)) return { file: shell, args: ['/d', '/s', '/c', `"${command}"`], verbatim: true };
        return { file: shell, args: ['-c', command], verbatim: false };
    }
    return { file: typeof shellOption === 'string' ? shellOption : '/bin/sh', args: ['-c', command], verbatim: false };
}

function normalizeSpawnArguments(file, args, options) {
    if (typeof file !== 'string' || file.length === 0) throw codes.ERR_INVALID_ARG_TYPE('file', 'string', file);
    if (!Array.isArray(args)) { options = args; args = []; }
    options = Object.assign({}, options);
    if (options.shell) {
        const sh = shellOf(options.shell, [file, ...args].join(' '));
        file = sh.file;
        args = sh.args;
        if (sh.verbatim) options.windowsVerbatimArguments = true;
    }
    return { file, args, options };
}

class ChildProcess extends EventEmitter {
    constructor() {
        super();
        this.pid = undefined;
        this.exitCode = null;
        this.signalCode = null;
        this.killed = false;
        this.connected = false;
        this.stdin = null;
        this.stdout = null;
        this.stderr = null;
        this.stdio = [null, null, null];
        this.spawnfile = '';
        this.spawnargs = [];
        this._closesNeeded = 1;
        this._closesGot = 0;
        this._refed = true;
        diagnostics.publish('child_process', { process: this });
    }
    spawn(options) {
        const n = nativeOptions(options.file, options.args, options);
        const tracing = diagnostics.tracing('child_process.spawn');
        if (tracing === null) return this._spawn(options, n);
        const seen = { stdio: 'pipe', ...options, args: n.argv, envPairs: n.env || Object.entries(process.env).map(([k, v]) => `${k}=${v}`), cwd: n.cwd,
            detached: n.detached, windowsHide: !!options.windowsHide, windowsVerbatimArguments: n.verbatim };
        const scope = tracing.start.withStoreScope({ process: this, options: seen });
        try {
            // A subscriber can have changed the options.
            options = { ...options, file: seen.file, args: seen.args.slice(1) };
            const error = this._spawn(options, { ...n, file: seen.file, argv: seen.args.map(String), env: seen.envPairs, inheritEnv: false, cwd: seen.cwd, detached: !!seen.detached });
            if (error === undefined) tracing.end.publish({ process: this });
            else tracing.error.publish({ process: this, error });
            return error;
        } finally {
            scope[Symbol.dispose]();
        }
    }
    _spawn(options, n) {
        if (Array.isArray(options.stdio) && options.stdio.includes('ipc')) {
            if (!n.env) n.env = [];
            this._channel = require('internal/ipc').serve(this, n.env);
        }
        this.spawnfile = options.file;
        this.spawnargs = [n.argv[0], ...options.args];
        const r = io.spawn(n, (code, signal) => this._onExit(code, signal));
        if (typeof r === 'number') {
            const err = uvException(r, `spawn ${options.file}`, options.file);
            err.spawnargs = options.args;
            process.nextTick(() => {
                this.emit('error', err);
                this.emit('close', -2, null);
            });
            return err;
        }
        this.pid = r.pid;
        if (r.stdin >= 0) this.stdin = new FdWritable(r.stdin);
        if (r.stdout >= 0) this.stdout = new FdReadable(r.stdout);
        if (r.stderr >= 0) this.stderr = new FdReadable(r.stderr);
        this.stdio = [this.stdin, this.stdout, this.stderr];
        if (this._channel) this.stdio.push(null);
        // Node reads a child's pipes from the start; 'close' comes once the child exited and each pipe reached its
        // end (or closed), read or not.
        for (const s of [this.stdout, this.stderr]) {
            if (!s) continue;
            this._closesNeeded++;
            let counted = false;
            const once = () => { if (!counted) { counted = true; this._maybeClose(); } };
            s.on('_eof', once);
            s.on('close', once);
            s.read(0);
        }
        if (this.stdin) this.stdin.on('error', () => {});  // EPIPE when the child does not read
        process.nextTick(() => this.emit('spawn'));
        return undefined;
    }
    _onExit(code, signal) {
        this.exitCode = code;
        this.signalCode = signal === null ? null : signalName(signal);
        if (this.stdin) this.stdin.destroy();
        this.emit('exit', this.exitCode, this.signalCode);
        this._maybeClose();
    }
    _maybeClose() {
        if (++this._closesGot === this._closesNeeded) this.emit('close', this.exitCode, this.signalCode);
    }
    kill(sig) {
        if (this.pid === undefined || this.exitCode !== null || this.signalCode !== null) return false;
        const r = io.kill(this.pid, signalNumber(sig));
        if (r < 0) {
            if (r === -3) return false;  // ESRCH
            this.emit('error', uvException(r, 'kill'));
            return false;
        }
        this.killed = true;
        return true;
    }
    ref() { if (!this._refed && this.pid !== undefined) { this._refed = true; io.childRef(this.pid, true); } }
    unref() { if (this._refed && this.pid !== undefined) { this._refed = false; io.childRef(this.pid, false); } }
    disconnect() {
        if (!this._channel || !this.connected) return this.emit('error', makeIpcError('ERR_IPC_DISCONNECTED', 'IPC channel is already disconnected'));
        this._channel.disconnect();
    }
    send(message, handle, options, callback) {
        const cb = [handle, options, callback].find((a) => typeof a === 'function');
        if (!this._channel) {
            const e = makeIpcError('ERR_IPC_CHANNEL_CLOSED', 'Channel closed');
            if (cb) process.nextTick(cb, e); else process.nextTick(() => this.emit('error', e));
            return false;
        }
        return this._channel.send(message, cb);
    }
    [Symbol.dispose]() { if (!this.killed) this.kill(); }
}

function spawn(file, args, options) {
    ({ file, args, options } = normalizeSpawnArguments(file, args, options));
    const child = new ChildProcess();
    options.file = file;
    options.args = args;
    child.spawn(options);
    if (options.signal) {
        const onAbort = () => { child.kill(options.killSignal); child.emit('error', require('node/events').once ? abortError(options.signal) : new Error('aborted')); };
        if (options.signal.aborted) process.nextTick(onAbort);
        else options.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (options.timeout > 0) {
        const t = setTimeout(() => child.kill(options.killSignal), options.timeout);
        child.once('exit', () => clearTimeout(t));
    }
    return child;
}
function abortError(signal) {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    e.code = 'ABORT_ERR';
    if (signal.reason !== undefined) e.cause = signal.reason;
    return e;
}

function execFile(file, args, options, callback) {
    if (typeof args === 'function') { callback = args; args = []; options = {}; }
    else if (!Array.isArray(args)) { callback = options; options = args; args = []; }
    if (typeof options === 'function') { callback = options; options = {}; }
    options = Object.assign({ encoding: 'utf8', maxBuffer: 1024 * 1024, killSignal: 'SIGTERM', timeout: 0 }, options);
    const child = spawn(file, args, options);
    const out = [], err = [];
    let outLen = 0, errLen = 0, ex = null, done = false;
    const finish = (code, signal) => {
        if (done) return;
        done = true;
        const enc = options.encoding;
        let stdout = Buffer.concat(out), stderr = Buffer.concat(err);
        if (enc && enc !== 'buffer') { stdout = stdout.toString(enc); stderr = stderr.toString(enc); }
        const cmd = [file, ...args].join(' ');
        if (!ex && (code !== 0 || signal)) {
            ex = new Error(`Command failed: ${cmd}\n${stderr}`);
            ex.code = code === null ? null : code;
            ex.killed = child.killed;
            ex.signal = signal;
        }
        if (ex) { ex.cmd = cmd; ex.stdout = stdout; ex.stderr = stderr; }
        if (callback) callback(ex, stdout, stderr);
    };
    const collect = (list, which) => (chunk) => {
        if (which === 0) outLen += chunk.length; else errLen += chunk.length;
        list.push(chunk);
        if (options.maxBuffer && (outLen > options.maxBuffer || errLen > options.maxBuffer)) {
            ex = new RangeError(`${which === 0 ? 'stdout' : 'stderr'} maxBuffer length exceeded`);
            ex.code = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
            child.kill(options.killSignal);
        }
    };
    if (child.stdout) child.stdout.on('data', collect(out, 0));
    if (child.stderr) child.stderr.on('data', collect(err, 1));
    child.on('close', finish);
    child.on('error', (e) => { ex = e; finish(null, null); });
    return child;
}

function exec(command, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    options = Object.assign({}, options);
    const sh = shellOf(options.shell, command);
    delete options.shell;
    if (sh.verbatim) options.windowsVerbatimArguments = true;
    return execFile(sh.file, sh.args, options, callback);
}

function spawnSync(file, args, options) {
    ({ file, args, options } = normalizeSpawnArguments(file, args, options));
    const n = nativeOptions(file, args, Object.assign({}, options));
    if (options.stdio === undefined && options.input === undefined) n.stdio[0] = 1;
    const r = io.spawnSync(n);
    const enc = options.encoding && options.encoding !== 'buffer' ? options.encoding : null;
    if (typeof r === 'number') {
        const error = uvException(r, `spawnSync ${file}`, file);
        error.spawnargs = args;
        return { pid: 0, output: null, stdout: null, stderr: null, status: null, signal: null, error };
    }
    let stdout = Buffer.from(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength);
    let stderr = Buffer.from(r.stderr.buffer, r.stderr.byteOffset, r.stderr.byteLength);
    if (enc) { stdout = stdout.toString(enc); stderr = stderr.toString(enc); }
    const out = { pid: 0, output: [null, stdout, stderr], stdout, stderr, status: r.status, signal: r.signal === null ? null : signalName(r.signal) };
    if (r.timedOut) { out.error = uvException(-110, `spawnSync ${file}`); out.error.code = 'ETIMEDOUT'; }
    if (r.overflow) { out.error = new RangeError('stdout maxBuffer length exceeded'); out.error.code = 'ENOBUFS'; }
    return out;
}

function checkSync(r, cmd, options) {
    if (r.error) { r.error.stdout = r.stdout; r.error.stderr = r.stderr; throw r.error; }
    if (r.status !== 0) {
        const msg = `Command failed: ${cmd}` + (r.stderr && r.stderr.length ? `\n${r.stderr.toString()}` : '');
        const e = new Error(msg);
        Object.assign(e, { status: r.status, signal: r.signal, output: r.output, stdout: r.stdout, stderr: r.stderr, pid: r.pid });
        throw e;
    }
    return r.stdout;
}

function execFileSync(file, args, options) {
    if (!Array.isArray(args)) { options = args; args = []; }
    options = Object.assign({ stdio: [options && options.input !== undefined ? 'pipe' : 'inherit', 'pipe', 'inherit'] }, options);
    const r = spawnSync(file, args, options);
    if (options.stdio && options.stdio[2] === 'inherit' && r.stderr && r.stderr.length) process.stderr.write(r.stderr);
    return checkSync(r, [file, ...args].join(' '), options);
}

function execSync(command, options) {
    options = Object.assign({ stdio: [options && options.input !== undefined ? 'pipe' : 'inherit', 'pipe', 'inherit'] }, options);
    const sh = shellOf(options.shell, command);
    const r = spawnSync(sh.file, sh.args, Object.assign({}, options, { shell: false, windowsVerbatimArguments: sh.verbatim || options.windowsVerbatimArguments }));
    return checkSync(r, command, options);
}

function makeIpcError(code, message) { return require('internal/errors').makeError(Error, code, message); }

/// A child that runs a module with this program, joined to the parent by an IPC channel.
function fork(modulePath, args, options) {
    if (modulePath instanceof URL) modulePath = require('node/url').fileURLToPath(modulePath);
    if (!Array.isArray(args)) { options = args; args = []; }
    options = Object.assign({}, options);
    if (typeof options.stdio === 'string') options.stdio = [options.stdio, options.stdio, options.stdio, 'ipc'];
    else if (!Array.isArray(options.stdio)) options.stdio = options.silent ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['inherit', 'inherit', 'inherit', 'ipc'];
    else if (!options.stdio.includes('ipc')) throw makeIpcError('ERR_CHILD_PROCESS_IPC_REQUIRED', "Forked processes must have an IPC channel, missing value 'ipc' in options.stdio");
    // (As Node: the child runs its module, not the code of -e again. It is in this working directory already.)
    const execArgv = options.execArgv || process.execArgv.filter((a, i, all) => !/^(-e|--eval|-p|--print|--cwd)(=|$)/.test(a) && !/^(-e|--eval|-p|--print|--cwd)$/.test(all[i - 1]));
    return spawn(options.execPath || process.execPath, [...execArgv, modulePath, ...args], options);
}

const { promisify } = require('node/util');
Object.defineProperty(exec, promisify.custom, {
    value: (command, options) => new Promise((resolve, reject) => {
        exec(command, options, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
    }),
});
Object.defineProperty(execFile, promisify.custom, {
    value: (file, args, options) => new Promise((resolve, reject) => {
        execFile(file, args, options, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
    }),
});

module.exports = { ChildProcess, spawn, exec, execFile, spawnSync, execSync, execFileSync, fork };
// Node's own name, which Bun does not list.
Object.defineProperty(module.exports, '_forkChild', { value() {} });
// For the script runners (internal/scripts.js, internal/install.js): not one of Node's names, so not enumerable.
Object.defineProperty(module.exports, 'shellOf', { value: shellOf });
