// Bun.$ (match-bun.md T13-04): a shell in JavaScript over Bun.spawn. Words, quotes ('...' as written, "..." with $VAR),
// $VAR and ${VAR}, $(...), simple globs (* ? in one directory), NAME=value before a command, | && || ; and newlines,
// redirects (< > >> 2> 2>> &> 2>&1 1>&2) to files or from and to Buffers, and the builtins echo, cd, pwd, true, false,
// exit, export, which. An interpolated value is one word, never expanded; an array is several; { raw } goes in as text.
// A pipeline's commands are connected through buffers (not streamed). Output prints unless the command is quiet, and is
// kept for the result either way.
'use strict';

const path = require('node/path');
const fs = require('node/fs');

const kRaw = Symbol('raw');           // a raw piece of the template, to tokenize
const kValue = Symbol('value');       // an interpolated value: one word (or several for an array)

class ShellError extends Error {
    constructor(output) {
        super(`Failed with exit code ${output.exitCode}`);
        this.name = 'ShellError';
        this.exitCode = output.exitCode;
        this.stdout = output.stdout;
        this.stderr = output.stderr;
    }
    text(encoding) { return this.stdout.toString(encoding); }
    json() { return JSON.parse(this.stdout.toString()); }
    bytes() { return new Uint8Array(this.stdout); }
}
Object.defineProperty(ShellError.prototype, Symbol.toStringTag, { value: 'ShellError' });

class ShellOutput {
    constructor(stdout, stderr, exitCode) {
        this.stdout = stdout;
        this.stderr = stderr;
        this.exitCode = exitCode;
    }
    text(encoding) { return this.stdout.toString(encoding); }
    json() { return JSON.parse(this.stdout.toString()); }
    bytes() { return new Uint8Array(this.stdout); }
    arrayBuffer() { const b = this.stdout; return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
    blob() { return new Blob([this.stdout]); }
}

// ---- tokens ----
// A word is a list of parts: { text, quoted } and { value }; an operator is { op }.
function tokenize(pieces) {
    const tokens = [];
    let word = null;
    const push = (part) => { if (!word) word = []; word.push(part); };
    const end = () => { if (word) { tokens.push({ word }); word = null; } };
    for (const piece of pieces) {
        if (piece.kind === kValue) {
            const v = piece.value;
            if (Array.isArray(v)) {
                v.forEach((x, i) => { if (i) end(); push({ value: x }); });
            } else {
                push({ value: v });
            }
            continue;
        }
        const s = piece.text;
        for (let i = 0; i < s.length;) {
            const c = s[i];
            if (c === ' ' || c === '\t') { end(); i++; continue; }
            if (c === '\n' || c === ';') { end(); tokens.push({ op: ';' }); i++; continue; }
            if (c === '\\' && i + 1 < s.length) { push({ text: s[i + 1], quoted: true }); i += 2; continue; }
            if (c === "'") {
                const close = s.indexOf("'", i + 1);
                if (close < 0) throw new Error('bun: unterminated single quote');
                push({ text: s.slice(i + 1, close), quoted: true });
                i = close + 1;
                continue;
            }
            if (c === '"') {
                let j = i + 1, text = '';
                const parts = [];
                for (; j < s.length && s[j] !== '"'; j++) {
                    if (s[j] === '\\' && '"\\$`'.includes(s[j + 1])) { text += s[++j]; continue; }
                    if (s[j] === '$' && /[A-Za-z_{(]/.test(s[j + 1] || '')) {
                        if (text) parts.push({ text, quoted: true }), (text = '');
                        const [v, len] = readVariable(s, j);
                        parts.push(v);
                        j += len - 1;
                        continue;
                    }
                    text += s[j];
                }
                if (j >= s.length) throw new Error('bun: unterminated double quote');
                parts.push({ text, quoted: true });
                for (const p of parts) push(p);
                i = j + 1;
                continue;
            }
            const two = s.slice(i, i + 2), three = s.slice(i, i + 3), four = s.slice(i, i + 4);
            if (four === '2>&1' || four === '1>&2') { end(); tokens.push({ op: four }); i += 4; continue; }
            if (three === '2>>') { end(); tokens.push({ op: '2>>' }); i += 3; continue; }
            if (two === '&&' || two === '||' || two === '>>' || two === '2>' || two === '&>' || two === '1>') {
                end(); tokens.push({ op: two === '1>' ? '>' : two }); i += 2; continue;
            }
            if (c === '|' || c === '>' || c === '<') { end(); tokens.push({ op: c }); i++; continue; }
            if (c === '$' && /[A-Za-z_{(?]/.test(s[i + 1] || '')) {
                const [v, len] = readVariable(s, i);
                push(v);
                i += len;
                continue;
            }
            let j = i;
            while (j < s.length && !' \t\n;\\\'"|&<>$'.includes(s[j])) j++;
            if (j === i) { push({ text: c, quoted: false }); i++; continue; }
            push({ text: s.slice(i, j), quoted: false });
            i = j;
        }
    }
    end();
    return tokens;
}

/// $NAME, ${NAME}, $? or $(command) at `i`: a part and its length.
function readVariable(s, i) {
    if (s[i + 1] === '(') {
        let depth = 0, j = i + 1;
        for (; j < s.length; j++) {
            if (s[j] === '(') depth++;
            else if (s[j] === ')' && --depth === 0) break;
        }
        return [{ command: s.slice(i + 2, j) }, j - i + 1];
    }
    if (s[i + 1] === '{') {
        const close = s.indexOf('}', i);
        return [{ variable: s.slice(i + 2, close) }, close - i + 1];
    }
    if (s[i + 1] === '?') return [{ variable: '?' }, 2];
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i + 1));
    return [{ variable: m[0] }, m[0].length + 1];
}

// ---- the tree: a list of [pipeline, connector] where a pipeline is a list of commands ----
function parse(tokens) {
    const list = [];
    let pipeline = [];
    let cmd = { words: [], assigns: [], redirects: [] };
    const finishCommand = () => {
        if (cmd.words.length || cmd.assigns.length || cmd.redirects.length) pipeline.push(cmd);
        cmd = { words: [], assigns: [], redirects: [] };
    };
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.word) {
            // NAME=value before the command's first word.
            const first = t.word[0];
            if (!cmd.words.length && first.text !== undefined && !first.quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(first.text)) {
                const eq = first.text.indexOf('=');
                const rest = [{ text: first.text.slice(eq + 1), quoted: false }, ...t.word.slice(1)];
                cmd.assigns.push([first.text.slice(0, eq), rest]);
                continue;
            }
            cmd.words.push(t.word);
            continue;
        }
        const op = t.op;
        if (op === '|') { finishCommand(); continue; }
        if (op === '&&' || op === '||' || op === ';') {
            finishCommand();
            if (pipeline.length) list.push([pipeline, op]);
            pipeline = [];
            continue;
        }
        if (op === '2>&1' || op === '1>&2') { cmd.redirects.push({ op }); continue; }
        const target = tokens[++i];
        if (!target || !target.word) throw new Error(`bun: expected a file after ${op}`);
        cmd.redirects.push({ op, target: target.word });
    }
    finishCommand();
    if (pipeline.length) list.push([pipeline, ';']);
    return list;
}

// ---- running ----
function asBuffer(v) {
    if (v === undefined || v === null) return Buffer.alloc(0);
    if (Buffer.isBuffer(v)) return v;
    if (typeof v === 'string') return Buffer.from(v);
    if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    if (v instanceof ArrayBuffer) return Buffer.from(v);
    return Buffer.from(String(v));
}

class Shell {
    constructor(options) {
        this.cwd = options.cwd || process.cwd();
        this.env = { ...(options.env || process.env) };
        this.lastStatus = 0;
    }

    /// A word's text, or several for a glob that matched files.
    async expand(word) {
        let text = '';
        let glob = false;
        for (const p of word) {
            if (p.value !== undefined) {
                const v = p.value;
                text += v !== null && typeof v === 'object' && v.raw !== undefined ? String(v.raw) : typeof v === 'object' && v !== null && !Array.isArray(v) && !(ArrayBuffer.isView(v)) ? String(v) : String(v);
                continue;
            }
            if (p.variable !== undefined) { text += p.variable === '?' ? String(this.lastStatus) : (this.env[p.variable] ?? ''); continue; }
            if (p.command !== undefined) {
                const out = await this.runScript(p.command, null, true);
                text += out.stdout.toString().replace(/\n+$/, '');
                continue;
            }
            if (!p.quoted && /[*?]/.test(p.text)) glob = true;
            text += p.text;
        }
        if (glob) {
            const matched = this.glob(text);
            if (matched.length) return matched;
        }
        return [text];
    }

    glob(pattern) {
        const dir = path.dirname(pattern);
        const base = path.basename(pattern);
        const re = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
        let names;
        try { names = fs.readdirSync(path.resolve(this.cwd, dir)); } catch { return []; }
        return names.filter((n) => re.test(n) && (base.startsWith('.') || !n.startsWith('.'))).sort()
            .map((n) => (dir === '.' && !pattern.startsWith('./') ? n : path.join(dir, n)));
    }

    async runScript(text, stdin, quiet) {
        const tokens = tokenize([{ kind: kRaw, text }]);
        return this.runList(parse(tokens), stdin, quiet);
    }

    /// A list of pipelines joined by && || ;. The output of all of them, and the last status.
    async runList(list, stdin, quiet) {
        const out = [], err = [];
        let status = 0;
        let skip = false;
        for (const [pipeline, connector] of list) {
            if (!skip) {
                const r = await this.runPipeline(pipeline, stdin, quiet);
                out.push(r.stdout);
                err.push(r.stderr);
                status = r.exitCode;
                this.lastStatus = status;
                if (r.exit) break;
            }
            skip = connector === '&&' ? status !== 0 : connector === '||' ? status === 0 : false;
        }
        return new ShellOutput(Buffer.concat(out), Buffer.concat(err), status);
    }

    async runPipeline(pipeline, stdin, quiet) {
        if (pipeline.length > 1 && pipeline.every(external)) return this.streamPipeline(pipeline, stdin, quiet);
        // With a builtin in it: one command after the other, each one's output the next one's input.
        let input = stdin;
        let result = null;
        for (let i = 0; i < pipeline.length; i++) {
            const last = i === pipeline.length - 1;
            result = await this.runCommand(pipeline[i], input, quiet || !last);
            input = result.stdout;
            if (result.exit) break;
        }
        return result;
    }

    /// Processes only: all at once, joined by OS pipes, so the data streams through and is never all in memory.
    async streamPipeline(pipeline, stdin, quiet) {
        const pipes = [];
        for (let i = 0; i < pipeline.length - 1; i++) {
            const p = native.io.pipe();
            if (typeof p === 'number') {
                for (const [r, w] of pipes) { native.io.close(r); native.io.close(w); }
                throw require('internal/errors').uvException(p, 'pipe');
            }
            pipes.push(p);
        }
        const results = await Promise.all(pipeline.map((cmd, i) => this.runCommand(cmd, i === 0 ? stdin : null, quiet, {
            in: i > 0 ? pipes[i - 1][0] : undefined,
            out: i < pipeline.length - 1 ? pipes[i][1] : undefined,
        })));
        const last = results[results.length - 1];
        const out = new ShellOutput(last.stdout, Buffer.concat(results.map((r) => r.stderr)), last.exitCode);
        out.exit = last.exit;
        return out;
    }

    async runCommand(cmd, stdin, quiet, fds) {
        const env = cmd.assigns.length ? { ...this.env } : this.env;
        for (const [name, word] of cmd.assigns) env[name] = (await this.expand(word)).join(' ');
        const argv = [];
        for (const w of cmd.words) argv.push(...(await this.expand(w)));
        let input = stdin;
        let outTarget = null, errTarget = null, errToOut = false, outToErr = false;
        for (const r of cmd.redirects) {
            if (r.op === '2>&1') { errToOut = true; continue; }
            if (r.op === '1>&2') { outToErr = true; continue; }
            const t = r.target;
            const value = t.length === 1 && t[0].value !== undefined ? t[0].value : undefined;
            if (r.op === '<') {
                if (value !== undefined && typeof value !== 'string') {
                    input = value instanceof Blob || (value && typeof value.arrayBuffer === 'function' && !ArrayBuffer.isView(value))
                        ? Buffer.from(await value.arrayBuffer()) : asBuffer(value);
                } else {
                    input = fs.readFileSync(path.resolve(this.cwd, (await this.expand(t)).join(' ')));
                }
                continue;
            }
            const spec = value !== undefined && typeof value !== 'string' ? { buffer: value } : { file: path.resolve(this.cwd, (await this.expand(t)).join(' ')), append: r.op.endsWith('>>') };
            if (r.op === '&>') { outTarget = spec; errTarget = spec; } else if (r.op.startsWith('2')) errTarget = spec; else outTarget = spec;
        }
        if (cmd.assigns.length && !argv.length) {
            Object.assign(this.env, Object.fromEntries(cmd.assigns.map(([n]) => [n, env[n]])));
            return new ShellOutput(Buffer.alloc(0), Buffer.alloc(0), 0);
        }
        let r = await this.exec(argv, env, input, fds);
        let stdout = r.stdout, stderr = r.stderr;
        if (errToOut) { stdout = Buffer.concat([stdout, stderr]); stderr = Buffer.alloc(0); }
        if (outToErr) { stderr = Buffer.concat([stderr, stdout]); stdout = Buffer.alloc(0); }
        const write = (spec, data) => {
            if (spec.buffer) { asBuffer(spec.buffer).set(data.subarray(0, asBuffer(spec.buffer).length)); return; }
            if (spec.append) fs.appendFileSync(spec.file, data); else fs.writeFileSync(spec.file, data);
        };
        if (outTarget && errTarget === outTarget) { write(outTarget, Buffer.concat([stdout, stderr])); stdout = stderr = Buffer.alloc(0); }
        else {
            if (outTarget) { write(outTarget, stdout); stdout = Buffer.alloc(0); }
            if (errTarget) { write(errTarget, stderr); stderr = Buffer.alloc(0); }
        }
        if (!quiet) {
            if (stdout.length) process.stdout.write(stdout);
        }
        if (stderr.length && !quiet) process.stderr.write(stderr);
        const out = new ShellOutput(stdout, stderr, r.exitCode);
        out.exit = r.exit;
        return out;
    }

    /// `fds`: pipe ends for a process's stdin and stdout in a streamed pipeline; they are closed here once the child has
    /// them (or when no child starts), so the reader sees the end when the writer exits.
    async exec(argv, env, stdin, fds) {
        const release = () => {
            if (!fds) return;
            if (fds.in !== undefined) native.io.close(fds.in);
            if (fds.out !== undefined) native.io.close(fds.out);
            fds = null;
        };
        try {
            return await this.execCommand(argv, env, stdin, fds, release);
        } finally {
            release();
        }
    }

    async execCommand(argv, env, stdin, fds, release) {
        const empty = Buffer.alloc(0);
        const done = (stdout, stderr, exitCode, exit) => ({ stdout: asBuffer(stdout), stderr: asBuffer(stderr), exitCode, exit });
        const [name, ...args] = argv;
        if (name === undefined) return done(empty, empty, 0);
        switch (name) {
            case 'echo': {
                const n = args[0] === '-n';
                const words = n ? args.slice(1) : args;
                return done(words.join(' ') + (n ? '' : '\n'), empty, 0);
            }
            case 'cd': {
                const to = path.resolve(this.cwd, args[0] === undefined ? (env.HOME || '/') : args[0]);
                try {
                    if (!fs.statSync(to).isDirectory()) return done(empty, `bun: cd: not a directory: ${args[0]}\n`, 1);
                } catch {
                    return done(empty, `bun: cd: no such file or directory: ${args[0]}\n`, 1);
                }
                this.cwd = to;
                return done(empty, empty, 0);
            }
            case 'pwd': return done(this.cwd + '\n', empty, 0);
            case 'true': return done(empty, empty, 0);
            case 'false': return done(empty, empty, 1);
            case 'exit': return done(empty, empty, args.length ? Number(args[0]) | 0 : this.lastStatus, true);
            case 'export': {
                for (const a of args) {
                    const eq = a.indexOf('=');
                    if (eq > 0) this.env[a.slice(0, eq)] = a.slice(eq + 1);
                }
                return done(empty, empty, 0);
            }
            case 'which': {
                const found = args.map((a) => Bun.which(a, { PATH: env.PATH, cwd: this.cwd })).filter(Boolean);
                return done(found.map((f) => f + '\n').join(''), empty, found.length === args.length ? 0 : 1);
            }
        }
        const file = name.includes('/') ? path.resolve(this.cwd, name) : Bun.which(name, { PATH: env.PATH, cwd: this.cwd });
        if (!file) return done(empty, `bun: command not found: ${name}\n`, 1);
        const input = stdin && stdin.length ? stdin : fds && fds.in !== undefined ? fds.in : 'ignore';
        const proc = Bun.spawn([file, ...args], { cwd: this.cwd, env, stdin: input, stdout: fds && fds.out !== undefined ? fds.out : 'pipe', stderr: 'pipe' });
        release();
        const [out, err] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).arrayBuffer()]);
        const code = await proc.exited;
        return done(Buffer.from(out), Buffer.from(err), code);
    }
}

const builtins = new Set(['echo', 'cd', 'pwd', 'true', 'false', 'exit', 'export', 'which']);
/// A command that surely runs as a process: its name is written out and is no builtin, and it sets no variables.
function external(cmd) {
    const name = cmd.words[0];
    return !cmd.assigns.length && name !== undefined && name.every((p) => p.text !== undefined) && !builtins.has(name.map((p) => p.text).join(''));
}

// ---- the promise a template makes ----
const defaults = { cwd: undefined, env: undefined, throws: true };

/// A command runs when it is awaited (or one of its result methods is called), not before: as Bun.
class ShellPromise extends Promise {
    // Promise's own methods (then, finally) make plain promises.
    static get [Symbol.species]() { return Promise; }
    constructor(executor) { super(executor); }
    then(onFulfilled, onRejected) {
        if (this._start) this._start();
        return super.then(onFulfilled, onRejected);
    }
}

function makeShellPromise(pieces) {
    const opts = { quiet: false, throws: defaults.throws, cwd: defaults.cwd, env: defaults.env };
    let started = null;
    const start = () => {
        if (started) return started;
        started = new Promise((resolve, reject) => {
            // Runs after the methods chained this turn (quiet, cwd, env, ...) have set the options.
            queueMicrotask(async () => {
                try {
                    const shell = new Shell({ cwd: opts.cwd, env: opts.env ? Object.assign({}, process.env, opts.env) : undefined });
                    const out = await shell.runList(parse(tokenize(pieces)), null, opts.quiet);
                    if (out.exitCode !== 0 && opts.throws) reject(new ShellError(out));
                    else resolve(out);
                } catch (e) {
                    reject(e);
                }
            });
        });
        return started;
    };
    let settle;
    const p = new ShellPromise((resolve, reject) => { settle = { resolve, reject }; });
    p._start = () => { p._start = null; start().then(settle.resolve, settle.reject); };
    p.quiet = () => { opts.quiet = true; return p; };
    p.nothrow = () => { opts.throws = false; return p; };
    p.throws = (on) => { opts.throws = on !== false; return p; };
    p.cwd = (dir) => { opts.cwd = dir; return p; };
    p.env = (env) => { opts.env = env; return p; };
    const captured = () => { opts.quiet = true; if (p._start) p._start(); return start(); };
    p.text = async (encoding) => (await captured()).text(encoding);
    p.json = async () => (await captured()).json();
    p.bytes = async () => (await captured()).bytes();
    p.arrayBuffer = async () => (await captured()).arrayBuffer();
    p.blob = async () => (await captured()).blob();
    p.lines = async function* lines() {
        const text = (await captured()).text();
        for (const l of text.split('\n')) yield l;
    };
    return p;
}

/// Bun.$`...`.
function $(strings, ...values) {
    if (!Array.isArray(strings) || !Array.isArray(strings.raw)) throw new TypeError('Bun.$ is a tagged template: $`command`');
    const pieces = [];
    strings.forEach((s, i) => {
        pieces.push({ kind: kRaw, text: strings.raw[i] });
        if (i < values.length) pieces.push({ kind: kValue, value: values[i] });
    });
    return makeShellPromise(pieces);
}
/// A string as one shell word: as it is when it is plain; else in double quotes with " \ $ ` escaped.
$.escape = (s) => {
    s = String(s);
    if (/^[A-Za-z0-9_\-+=.,/:@%]+$/.test(s)) return s;
    return '"' + s.replace(/["\\$`]/g, '\\$&') + '"';
};
$.cwd = (dir) => { defaults.cwd = dir; return $; };
$.env = (env) => { defaults.env = env; return $; };
$.nothrow = () => { defaults.throws = false; return $; };
$.throws = (on) => { defaults.throws = on !== false; return $; };
$.ShellError = ShellError;
$.ShellPromise = ShellPromise;
$.braces = (pattern) => {
    const m = /^(.*?)\{([^{}]*)\}(.*)$/.exec(pattern);
    if (!m) return [pattern];
    return m[2].split(',').flatMap((x) => $.braces(m[1] + x + m[3]));
};

module.exports = { $, ShellError, ShellOutput };
