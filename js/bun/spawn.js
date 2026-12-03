// Bun.spawn and Bun.spawnSync (match-bun.md T13-04) on libsys sys/child.hpp: stdout and stderr as ReadableStreams,
// stdin as a FileSink-like writer or fed from a value.
'use strict';

const { ReadableStream } = require('web/streams');
const { uvException } = require('internal/errors');
const io = native.io;

function signalNumber(sig) {
    if (sig === undefined || sig === null) return 15;
    if (typeof sig === 'number') return sig;
    const n = require('node/os').constants.signals[sig];
    if (n === undefined) throw new TypeError(`Unknown signal: ${sig}`);
    return n;
}
function signalName(n) {
    const s = require('node/os').constants.signals;
    for (const k of Object.keys(s)) if (s[k] === n) return k;
    return null;
}

/// 0 inherit, 1 pipe, 2 ignore, 3 a descriptor; and what to feed a piped stdin.
function stdioOf(value, fallback) {
    if (value === undefined) value = fallback;
    if (value === null || value === 'ignore') return { kind: 2 };
    if (value === 'inherit') return { kind: 0 };
    if (value === 'pipe') return { kind: 1 };
    if (typeof value === 'number') return { kind: 3, fd: value };
    if (value && typeof value === 'object' && value._fd !== undefined && value._fd !== null && typeof value._fd === 'number') return { kind: 3, fd: value._fd };
    if (value && typeof value === 'object' && typeof value._path === 'string') return { kind: 1, feed: value };
    return { kind: 1, feed: value };
}

function nativeOptions(cmd, options) {
    if (!Array.isArray(cmd) || cmd.length === 0) throw new TypeError('Bun.spawn needs a command: an array with the program first');
    const env = options.env ? Object.keys(options.env).filter((k) => options.env[k] !== undefined).map((k) => `${k}=${options.env[k]}`) : undefined;
    const s = [stdioOf(options.stdin, options._stdinDefault), stdioOf(options.stdout, 'pipe'), stdioOf(options.stderr, options._stderrDefault)];
    if (Array.isArray(options.stdio)) for (let i = 0; i < 3; i++) if (options.stdio[i] !== undefined) s[i] = stdioOf(options.stdio[i]);
    return {
        n: {
            argv: [options.argv0 !== undefined ? String(options.argv0) : String(cmd[0]), ...cmd.slice(1).map(String)],
            file: String(cmd[0]), env, inheritEnv: !env, cwd: options.cwd, stdio: s.map((x) => x.kind), fds: s.map((x) => (x.fd === undefined ? -1 : x.fd)),
            detached: !!options.detached, ctty: false, timeout: options.timeout, maxBuffer: options.maxBuffer,
            killSignal: options.killSignal === undefined ? undefined : signalNumber(options.killSignal),
        },
        stdio: s,
    };
}

function fdStream(fd) {
    let finished = false;
    let controller;
    const onData = (chunk) => {
        if (chunk === null) {
            finished = true;
            io.close(fd);
            try { controller.close(); } catch {}
            return;
        }
        if (typeof chunk === 'number') {
            finished = true;
            io.close(fd);
            controller.error(uvException(chunk, 'read'));
            return;
        }
        controller.enqueue(chunk);
        if (controller.desiredSize !== null && controller.desiredSize <= 0) io.readStop(fd);
    };
    const resume = () => io.readStart(fd, onData);
    return new ReadableStream({
        type: 'bytes',
        start(c) {
            controller = c;
            resume();
        },
        pull() { if (!finished) resume(); },
        cancel() { finished = true; io.close(fd); },
    }, { highWaterMark: 64 * 1024 });
}

/// Feeds `bytes` to a child's stdin a piece at a time, each when the one before has gone out: a large input is never
/// copied whole into the write queue.
function feedPieces(w, bytes) {
    const piece = 64 * 1024;
    let at = 0;
    let inWrite = false, again = false;
    const next = () => {
        // A write that went out at once calls back before io.write returns: loop here instead of nesting.
        if (inWrite) { again = true; return; }
        do {
            again = false;
            if (w._closed) return;
            if (at >= bytes.length) { w.end(); return; }
            const from = at;
            at = Math.min(at + piece, bytes.length);
            inWrite = true;
            io.write(w._fd, bytes.subarray(from, at), next);
            inWrite = false;
        } while (again);
    };
    next();
}

class Writer {
    constructor(fd) { this._fd = fd; this._closed = false; this._pending = 0; }
    write(chunk) {
        if (this._closed) throw new TypeError('stdin is closed');
        const bytes = typeof chunk === 'string' ? native.text.encodeUtf8(chunk) : chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        this._pending++;
        io.write(this._fd, bytes, () => { this._pending--; });  // the native write copies at once
        return bytes.length;
    }
    flush() { return 0; }
    end() {
        if (!this._closed) {
            this._closed = true;
            // Close once what was written went out.
            io.write(this._fd, new Uint8Array(0), () => io.close(this._fd));
        }
        return 0;
    }
    ref() {}
    unref() {}
}

class Subprocess {
    constructor(r, options) {
        this.pid = r.pid;
        this._exitCode = null;
        this._signalCode = null;
        this.killed = false;
        this._resourceUsage = undefined;
        let resolve;
        this.exited = new Promise((res) => { resolve = res; });
        this._resolveExited = resolve;
        this.stdin = r.stdin >= 0 ? new Writer(r.stdin) : undefined;
        this.stdout = r.stdout >= 0 ? fdStream(r.stdout) : undefined;
        this.stderr = r.stderr >= 0 ? fdStream(r.stderr) : undefined;
        this._onExit = options.onExit;
        this._refed = true;
        this.terminal = undefined;
    }
    get exitCode() { return this._exitCode; }
    get signalCode() { return this._signalCode; }
    get readable() { return this.stdout; }
    kill(sig) {
        if (this._exitCode !== null || this._signalCode !== null) return;
        if (io.kill(this.pid, signalNumber(sig)) === 0) this.killed = true;
    }
    ref() { if (!this._refed) { this._refed = true; io.childRef(this.pid, true); } }
    unref() { if (this._refed) { this._refed = false; io.childRef(this.pid, false); } }
    resourceUsage() { return this._resourceUsage; }
    send() { throw require('internal/errors').notImplemented('Subprocess.send (IPC)'); }
    disconnect() {}
    [Symbol.asyncDispose]() { this.kill(); return this.exited; }
    _exited(code, signal) {
        this._exitCode = code;
        this._signalCode = signal === null ? null : signalName(signal);
        this._resolveExited(code === null ? 128 + signal : code);
        // As Bun: what waits for `exited` goes first.
        if (this._onExit) {
            queueMicrotask(() => {
                try { this._onExit(this, code, signal, undefined); } catch (e) { internal.onUncaught(e); }
            });
        }
    }
}

function spawn(cmd, options) {
    if (cmd && !Array.isArray(cmd) && typeof cmd === 'object') { options = cmd; cmd = cmd.cmd; }
    options = Object.assign({ _stdinDefault: null, _stderrDefault: 'inherit' }, options);
    const { n, stdio } = nativeOptions(cmd, options);
    // A terminal is the child's stdin, stdout and stderr, and the terminal of its own session.
    let pty;
    if (options.terminal !== undefined && options.terminal !== null) {
        pty = require('bun/terminal').forSpawn(options.terminal);
        n.stdio = [3, 3, 3];
        n.fds = [pty.slave, pty.slave, pty.slave];
        // (As Bun: only a terminal made for this child becomes the terminal of the child's session.)
        n.detached = n.ctty = pty.own;
        stdio[0] = { kind: 3 };
    }
    let proc;
    const r = io.spawn(n, (code, signal) => proc._exited(code, signal));
    if (pty !== undefined) pty.release();
    if (typeof r === 'number') {
        const e = uvException(r, 'posix_spawn', String(cmd[0]));
        e.message = `Executable not found in $PATH: "${cmd[0]}"`;
        throw e;
    }
    proc = new Subprocess(r, options);
    if (pty !== undefined) {
        proc.terminal = pty.terminal;
        proc.stdin = proc.stdout = proc.stderr = null;
    }
    const feed = stdio[0].feed;
    if (feed !== undefined && proc.stdin) {
        const w = proc.stdin;
        proc.stdin = undefined;
        require('bun/file').bytesOfData(feed).then((bytes) => feedPieces(w, bytes), () => w.end());
    }
    if (options.signal) {
        const onAbort = () => proc.kill(options.killSignal);
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener('abort', onAbort, { once: true });
    }
    if (options.timeout > 0) {
        const t = setTimeout(() => proc.kill(options.killSignal), options.timeout);
        t.unref();
        proc.exited.then(() => clearTimeout(t));
    }
    return proc;
}

function spawnSync(cmd, options) {
    if (cmd && !Array.isArray(cmd) && typeof cmd === 'object') { options = cmd; cmd = cmd.cmd; }
    options = Object.assign({ _stdinDefault: null, _stderrDefault: 'pipe' }, options);
    if (options.terminal !== undefined && options.terminal !== null) {
        throw require('internal/errors').makeError(TypeError, 'ERR_INVALID_ARG_TYPE', 'terminal option is only supported for Bun.spawn, not Bun.spawnSync');
    }
    const { n, stdio } = nativeOptions(cmd, options);
    const feed = stdio[0].feed;
    if (feed !== undefined) {
        if (typeof feed === 'string') n.input = feed;
        else if (ArrayBuffer.isView(feed) || feed instanceof ArrayBuffer) n.input = feed instanceof ArrayBuffer ? new Uint8Array(feed) : feed;
        else if (feed && typeof feed._bytes === 'function') n.input = feed._bytes();
        else throw new TypeError('Bun.spawnSync: stdin must be a string, a Blob or bytes');
    }
    const r = io.spawnSync(n);
    if (typeof r === 'number') {
        const e = uvException(r, 'posix_spawn', String(cmd[0]));
        e.message = `Executable not found in $PATH: "${cmd[0]}"`;
        throw e;
    }
    const toBuf = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
    return {
        pid: 0,
        stdout: stdio[1].kind === 1 ? toBuf(r.stdout) : undefined,
        stderr: stdio[2].kind === 1 ? toBuf(r.stderr) : undefined,
        exitCode: r.status,
        signalCode: r.signal === null ? undefined : signalName(r.signal),
        success: r.status === 0,
        exitedDueToTimeout: r.timedOut || undefined,
        exitedDueToMaxBuffer: r.overflow || undefined,
        resourceUsage: undefined,
    };
}

module.exports = { spawn, spawnSync, Subprocess };
