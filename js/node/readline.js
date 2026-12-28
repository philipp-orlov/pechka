// node:readline (match-bun.md T5-07): Interface over any readable stream, lines split at \n, \r\n or \r; question,
// prompt, async iteration, close; the cursor helpers for terminals. A terminal's line editing (raw keys, history) is
// not done: input is read as lines, as when it is a pipe.
'use strict';

const EventEmitter = require('node/events');
const { StringDecoder } = require('node/string_decoder');

const kQuestion = Symbol('question');

class Interface extends EventEmitter {
    constructor(input, output, completer, terminal) {
        super();
        // createInterface(options) or createInterface(input, output, completer, terminal).
        const opts = input && typeof input.on === 'function' ? { input, output, completer, terminal } : (input || {});
        this.input = opts.input;
        this.output = opts.output;
        this.terminal = Boolean(opts.terminal !== undefined ? opts.terminal : this.output && this.output.isTTY);
        this.crlfDelay = Math.max(100, Number(opts.crlfDelay) || 100);
        this.historySize = opts.historySize === undefined ? 30 : opts.historySize;
        this.history = [];
        this.line = '';
        this.cursor = 0;
        this.closed = false;
        this.paused = false;
        this._prompt = opts.prompt === undefined ? '> ' : String(opts.prompt);
        this._decoder = new StringDecoder('utf8');
        this._buffer = '';
        this._sawCr = false;
        this[kQuestion] = null;
        if (opts.signal) {
            if (opts.signal.aborted) process.nextTick(() => this.close());
            else opts.signal.addEventListener('abort', () => this.close(), { once: true });
        }
        if (!this.input) throw new TypeError('The "input" argument must be a readable stream');
        this._onData = (chunk) => this._data(typeof chunk === 'string' ? chunk : this._decoder.write(chunk));
        this._onEnd = () => {
            const rest = this._buffer + (typeof this._decoder.end === 'function' ? this._decoder.end() : '');
            this._buffer = '';
            if (rest.length) this._lineOut(rest);
            this.close();
        };
        this.input.on('data', this._onData);
        this.input.on('end', this._onEnd);
        if (typeof this.input.resume === 'function') this.input.resume();
    }

    _data(text) {
        if (this.closed) return;
        let s = this._buffer + text;
        this._buffer = '';
        if (this._sawCr && s[0] === '\n') s = s.slice(1);
        this._sawCr = false;
        let start = 0;
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (c !== '\n' && c !== '\r') continue;
            const line = s.slice(start, i);
            if (c === '\r') {
                if (i + 1 < s.length && s[i + 1] === '\n') i++;
                else if (i + 1 === s.length) this._sawCr = true;
            }
            start = i + 1;
            this._lineOut(line);
            if (this.closed) return;
        }
        this._buffer = s.slice(start);
        this.line = this._buffer;
        this.cursor = this.line.length;
    }

    _lineOut(line) {
        this.line = '';
        this.cursor = 0;
        if (this.terminal && line && this.historySize > 0 && this.history[0] !== line) {
            this.history.unshift(line);
            if (this.history.length > this.historySize) this.history.pop();
        }
        const q = this[kQuestion];
        if (q) {
            this[kQuestion] = null;
            q(line);
            return;
        }
        this.emit('line', line);
    }

    setPrompt(prompt) { this._prompt = String(prompt); }
    getPrompt() { return this._prompt; }
    prompt(preserveCursor) {
        if (this.closed) throw codes('ERR_USE_AFTER_CLOSE', 'readline was closed');
        if (this.paused) this.resume();
        if (this.output && typeof this.output.write === 'function') this.output.write(this._prompt);
    }
    question(query, options, cb) {
        if (typeof options === 'function') { cb = options; options = {}; }
        if (this.closed) throw codes('ERR_USE_AFTER_CLOSE', 'readline was closed');
        if (typeof cb !== 'function') return;
        if (this[kQuestion]) {
            if (this.output && this.output.write) this.output.write(String(query));
            return;
        }
        const signal = options && options.signal;
        if (signal) {
            if (signal.aborted) return;
            signal.addEventListener('abort', () => { this[kQuestion] = null; }, { once: true });
        }
        this[kQuestion] = cb;
        if (this.paused) this.resume();
        if (this.output && typeof this.output.write === 'function') this.output.write(String(query));
    }
    write(data, key) {
        if (this.closed) throw codes('ERR_USE_AFTER_CLOSE', 'readline was closed');
        if (data === undefined || data === null) return;
        if (this.terminal && this.output && this.output.write) this.output.write(String(data));
        this._data(String(data));
    }
    pause() {
        if (this.paused || this.closed) return this;
        if (typeof this.input.pause === 'function') this.input.pause();
        this.paused = true;
        this.emit('pause');
        return this;
    }
    resume() {
        if (!this.paused || this.closed) return this;
        if (typeof this.input.resume === 'function') this.input.resume();
        this.paused = false;
        this.emit('resume');
        return this;
    }
    close() {
        if (this.closed) return;
        this.pause();
        this.closed = true;
        this.input.removeListener('data', this._onData);
        this.input.removeListener('end', this._onEnd);
        this.emit('close');
    }
    getCursorPos() { return { rows: 0, cols: this.cursor }; }
    [Symbol.asyncIterator]() {
        const queue = [];
        const waiting = [];
        let done = this.closed;
        this.on('line', (line) => {
            const w = waiting.shift();
            if (w) w.resolve({ value: line, done: false });
            else queue.push(line);
        });
        this.on('close', () => {
            done = true;
            for (const w of waiting.splice(0)) w.resolve({ value: undefined, done: true });
        });
        const self = this;
        return {
            next() {
                if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
                if (done) return Promise.resolve({ value: undefined, done: true });
                return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
            },
            return() { self.close(); return Promise.resolve({ value: undefined, done: true }); },
            [Symbol.asyncIterator]() { return this; },
        };
    }
}
Interface.prototype[Symbol.dispose] = function () { this.close(); };

function codes(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
}

function createInterface(input, output, completer, terminal) { return new Interface(input, output, completer, terminal); }

// Cursor and screen helpers: ANSI sequences written to a stream.
function done(stream, text, cb) {
    const r = stream && typeof stream.write === 'function' ? stream.write(text) : true;
    if (typeof cb === 'function') process.nextTick(cb);
    return r;
}
function cursorTo(stream, x, y, cb) {
    if (typeof y === 'function') { cb = y; y = undefined; }
    if (typeof x !== 'number' || Number.isNaN(x)) { if (typeof cb === 'function') process.nextTick(cb); return true; }
    return done(stream, typeof y !== 'number' ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`, cb);
}
function moveCursor(stream, dx, dy, cb) {
    let s = '';
    if (dx < 0) s += `\x1b[${-dx}D`; else if (dx > 0) s += `\x1b[${dx}C`;
    if (dy < 0) s += `\x1b[${-dy}A`; else if (dy > 0) s += `\x1b[${dy}B`;
    return done(stream, s, cb);
}
function clearLine(stream, dir, cb) {
    return done(stream, dir < 0 ? '\x1b[1K' : dir > 0 ? '\x1b[0K' : '\x1b[2K', cb);
}
function clearScreenDown(stream, cb) { return done(stream, '\x1b[0J', cb); }
function emitKeypressEvents(stream) {
    if (!stream || stream._keypressEvents) return;
    stream._keypressEvents = true;
    const decoder = new StringDecoder('utf8');
    stream.on('data', (chunk) => {
        const s = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        for (const ch of s) {
            const key = { sequence: ch, name: ch === '\r' ? 'return' : ch === '\n' ? 'enter' : ch === '\t' ? 'tab' : ch === '\x7f' ? 'backspace' : ch === '\x1b' ? 'escape' : ch === ' ' ? 'space' : ch.toLowerCase(), ctrl: ch < ' ' && !'\r\n\t\x1b'.includes(ch), meta: false, shift: ch !== ch.toLowerCase() };
            if (key.ctrl) key.name = String.fromCharCode(ch.charCodeAt(0) + 96);
            stream.emit('keypress', ch, key);
        }
    });
}

class Readline {
    constructor(stream, options) { this._stream = stream; this._autoCommit = Boolean(options && options.autoCommit); this._todo = []; }
    _add(s) { if (this._autoCommit) this._stream.write(s); else this._todo.push(s); return this; }
    clearLine(dir) { return this._add(dir < 0 ? '\x1b[1K' : dir > 0 ? '\x1b[0K' : '\x1b[2K'); }
    clearScreenDown() { return this._add('\x1b[0J'); }
    cursorTo(x, y) { return this._add(typeof y !== 'number' ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`); }
    moveCursor(dx, dy) {
        let s = '';
        if (dx < 0) s += `\x1b[${-dx}D`; else if (dx > 0) s += `\x1b[${dx}C`;
        if (dy < 0) s += `\x1b[${-dy}A`; else if (dy > 0) s += `\x1b[${dy}B`;
        return this._add(s);
    }
    commit() { const s = this._todo.join(''); this._todo = []; return new Promise((r) => this._stream.write(s, () => r())); }
    rollback() { this._todo = []; return this; }
}

native.kinds.callable(Interface);  // `Interface.call(this)` and `Interface()`, as in Node

module.exports = {
    Interface, createInterface, cursorTo, moveCursor, clearLine, clearScreenDown, emitKeypressEvents,
    get promises() { return require('node/readline_promises'); },
};
// For node:readline/promises and node:repl: not names of Node's, so not listed.
Object.defineProperty(module.exports, 'Readline', { value: Readline });
Object.defineProperty(module.exports, 'kQuestion', { value: kQuestion });
