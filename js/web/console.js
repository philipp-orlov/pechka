// console: writes go to stdout and stderr at once (as in Bun). The global console formats as Bun does
// (internal/bun_inspect); a Console made with streams (node:console) formats as node's util.format.
'use strict';

// The formatters load on first use: a program that logs only strings never compiles them.
let nodeInspect, bunInspect;
const diagnostics = require('internal/diagnostics');
const inspect = (...a) => (nodeInspect || (nodeInspect = require('internal/inspect'))).inspect(...a);
const formatWithOptions = (...a) => (nodeInspect || (nodeInspect = require('internal/inspect'))).formatWithOptions(...a);
const bunFormat = () => bunInspect || (bunInspect = require('internal/bun_inspect'));

/// Only strings, and no format directives in the first: the strings joined by spaces, as both formatters give.
function plainStrings(args) {
    for (let i = 0; i < args.length; i++) if (typeof args[i] !== 'string') return false;
    return args.length < 2 || !args[0].includes('%');
}

function colorsFor(fd) {
    const env = process.env;
    if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0' && env.FORCE_COLOR !== 'false') return true;
    if (env.NO_COLOR !== undefined) return false;
    return native.isatty(fd);
}

class Console {
    constructor(stdout, stderr, ignoreErrors) {
        if (stdout && typeof stdout.write !== 'function' && typeof stdout === 'object') {
            ({ stdout, stderr } = stdout);
        }
        this._out = stdout;
        this._err = stderr || stdout;
        this._groupIndent = '';
        this._counts = new Map();
        this._timers = new Map();
        // Methods work when taken off the object: `const { log } = console`.
        for (const k of Object.getOwnPropertyNames(Console.prototype))
            if (k !== 'constructor' && typeof this[k] === 'function') this[k] = this[k].bind(this);
    }
    _write(toErr, text) {
        if (this._groupIndent) text = this._groupIndent + text.replace(/\n/g, '\n' + this._groupIndent);
        text += '\n';
        const stream = toErr ? this._err : this._out;
        if (stream) stream.write(text);
        else native.write(toErr ? 2 : 1, text);
    }
    _format(fd, args) {
        if (plainStrings(args)) {
            let text = args.length ? args[0] : '';  // (not `join`, which a program can change)
            for (let i = 1; i < args.length; i++) text += ' ' + args[i];
            return text;
        }
        return this._out ? formatWithOptions({ colors: false }, ...args) : bunFormat().formatArgs(args);
    }
    // (A subscriber can change the arguments.)
    log(...args) { diagnostics.publish('console.log', args); this._write(false, this._format(1, args)); }
    info(...args) { diagnostics.publish('console.info', args); this._write(false, this._format(1, args)); }
    debug(...args) { diagnostics.publish('console.debug', args); this._write(false, this._format(1, args)); }
    warn(...args) { diagnostics.publish('console.warn', args); this._write(true, this._format(2, args)); }
    error(...args) { diagnostics.publish('console.error', args); this._write(true, this._format(2, args)); }
    trace(...args) {
        const e = new Error(this._format(2, args));
        e.name = 'Trace';
        Error.captureStackTrace(e, this.trace);
        this._write(true, e.stack);
    }
    dir(value, options) {
        this._write(false, this._out ? inspect(value, Object.assign({ colors: false }, options)) : bunFormat().inspect(value));
    }
    dirxml(...args) { this.log(...args); }
    assert(condition, ...args) {
        if (!condition) {
            if (typeof args[0] === 'string') args[0] = `Assertion failed: ${args[0]}`;
            else args.unshift('Assertion failed');
            this.warn(...args);
        }
    }
    count(label = 'default') {
        label = String(label);
        const n = (this._counts.get(label) || 0) + 1;
        this._counts.set(label, n);
        this.log(`${label}: ${n}`);
    }
    countReset(label = 'default') { this._counts.delete(String(label)); }
    group(...args) {
        if (args.length) this.log(...args);
        this._groupIndent += '  ';
    }
    groupCollapsed(...args) { this.group(...args); }
    groupEnd() { this._groupIndent = this._groupIndent.slice(0, -2); }
    time(label = 'default') {
        label = String(label);
        if (this._timers.has(label)) {
            process.emitWarning(`Label '${label}' already exists for console.time()`);
            return;
        }
        this._timers.set(label, native.now());
    }
    timeEnd(label = 'default') {
        label = String(label);
        const start = this._timers.get(label);
        if (start === undefined) return;
        this._timers.delete(label);
        this.log(`[${elapsed(start)}] ${label}`);
    }
    timeLog(label = 'default', ...data) {
        label = String(label);
        const start = this._timers.get(label);
        if (start === undefined) return;
        this.log(`[${elapsed(start)}] ${label}`, ...data);
    }
    table(data, properties) {
        if (data === null || typeof data !== 'object') return this.log(data);
        this.log(renderTable(data, properties));
    }
    clear() { if (native.isatty(1)) native.write(1, '\x1b[1;1H\x1b[0J'); }
    profile() {}
    profileEnd() {}
    timeStamp() {}
}

function elapsed(start) {
    const ms = native.now() - start;
    if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
    return `${ms.toFixed(2)}ms`;
}

/// console.table as Bun 1.4 draws it: cells on one line, text from the left, widths by display columns; a Map has
/// the columns Key and Values under row numbers, a Set and plain values the column Values.
function renderTable(data, properties) {
    const rows = [];
    const columns = [];
    let hasValues = false, hasKeys = false;
    const show = (v) => typeof v === 'string' ? v : inspect(v, { depth: 8, breakLength: Infinity });
    let entries;
    if (data instanceof Map) {
        hasKeys = true;
        entries = [...data.entries()].map(([k, v], i) => [i, v, k]);
    } else if (data instanceof Set) entries = [...data].map((v, i) => [i, v]);
    else if (Array.isArray(data)) entries = data.map((v, i) => [i, v]);
    else entries = Object.entries(data);
    for (const [k, v, mapKey] of entries) {
        const row = { key: String(k), cells: new Map() };
        if (hasKeys) {
            row.mapKey = show(mapKey);
            hasValues = true;
            row.value = show(v);
        } else if (v !== null && typeof v === 'object') {
            for (const c of properties || Object.keys(v)) {
                if (!columns.includes(c)) columns.push(c);
                if (c in v) row.cells.set(c, show(v[c]));
            }
        } else {
            hasValues = true;
            row.value = show(v);
        }
        rows.push(row);
    }
    const head = ['', ...columns.map(String)];
    if (hasKeys) head.push('Key');
    if (hasValues) head.push('Values');
    const body = rows.map((r) => {
        const line = [r.key, ...columns.map((c) => r.cells.get(c) || '')];
        if (hasKeys) line.push(r.mapKey);
        if (hasValues) line.push(r.value === undefined ? '' : r.value);
        return line;
    });
    const wide = (s) => Bun.stringWidth(s);
    const widths = head.map((h, i) => Math.max(wide(h), i === 0 ? 1 : 0, ...body.map((b) => wide(b[i]))) + 2);
    const cell = (s, w) => ' ' + s + ' '.repeat(w - wide(s) - 1);
    const line = (l, m, r) => l + widths.map((w) => '─'.repeat(w)).join(m) + r;
    const out = [line('┌', '┬', '┐'), '│' + head.map((h, i) => cell(h, widths[i])).join('│') + '│', line('├', '┼', '┤')];
    for (const b of body) out.push('│' + b.map((s, i) => cell(s, widths[i])).join('│') + '│');
    out.push(line('└', '┴', '┘'));
    return out.join('\n');
}

const console = new Console(null, null);
console.Console = Console;

native.kinds.callable(Console);  // `Console(out)`, as in Node

module.exports = { console, Console };
