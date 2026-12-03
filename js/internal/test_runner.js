// `pechka test` (match-bun.md T14-04): finds the test files, runs each with bun:test, prints what passed and what
// failed as Bun does, and exits with 1 when a test failed.
//   pechka test [filters...] [-t pattern] [--timeout ms] [--bail[=n]] [--only] [--todo]
'use strict';

const fs = require('node/fs');
const path = require('node/path');
const bunTest = require('bun/test');
const { inspect } = require('internal/inspect');

const kTestFile = /(\.|_)(test|spec)\.(c|m)?(j|t)sx?$/;
const tty = !!(native.isatty && native.isatty(2)) && !process.env.NO_COLOR;
const color = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = color('32'), red = color('31'), dim = color('2'), yellow = color('33');
const out = (s) => process.stderr.write(s + '\n');
// As bun test: on a terminal every test gets a line; otherwise (CI, a pipe) only the failures, each file's name
// before its first one.
const quiet = !tty;

function parseArgs(args) {
    const o = { filters: [], namePattern: null, timeout: null, bail: 0, only: false, todo: false, update: false };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
        const value = () => (inline !== undefined ? inline : args[++i]);
        if (flag === '-t' || flag === '--test-name-pattern') o.namePattern = new RegExp(value());
        else if (flag === '-u' || flag === '--update-snapshots') o.update = true;
        else if (flag === '--timeout') o.timeout = Number(value());
        else if (flag === '--bail') o.bail = inline !== undefined ? Number(inline) : 1;
        else if (flag === '--only') o.only = true;
        else if (flag === '--todo') o.todo = true;
        else if (a.startsWith('-')) throw new Error(`pechka test: unknown option ${a}`);
        else o.filters.push(a);
    }
    return o;
}

function findFiles(dir, outList) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) findFiles(p, outList);
        else if (kTestFile.test(e.name)) outList.push(p);
    }
}

function filesFor(filters) {
    const cwd = process.cwd();
    const all = [];
    const direct = [];
    for (const f of filters) {
        const p = path.resolve(f);
        let st = null;
        try { st = fs.statSync(p); } catch {}
        if (st && st.isFile()) direct.push(p);
        else if (st && st.isDirectory() && (f.startsWith('.') || f.startsWith('/'))) findFiles(p, direct);
    }
    if (direct.length && direct.length >= filters.length) return direct;
    findFiles(cwd, all);
    const named = filters.filter((f) => !direct.some((d) => d === path.resolve(f)));
    const picked = named.length ? all.filter((p) => named.some((f) => path.relative(cwd, p).includes(f.replace(/^\.\//, '')))) : all;
    return [...new Set([...direct, ...picked])];
}

const now = () => performance.now();
const ms = (t) => `[${t.toFixed(2)}ms]`;

function withTimeout(promise, timeout, what) {
    if (!timeout || !Number.isFinite(timeout)) return promise;
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${timeout}ms`)), timeout); }),
    ]).finally(() => clearTimeout(timer));
}

/// Calls a test or hook function: a promise it returns is awaited; one that takes `done` is waited for.
function call(fn, timeout, what) {
    if (typeof fn !== 'function') return Promise.resolve();
    const p = fn.length > 0
        ? new Promise((resolve, reject) => {
            const r = fn((err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve()));
            if (r && typeof r.then === 'function') r.then(resolve, reject);
        })
        : new Promise((resolve) => resolve(fn()));
    return withTimeout(p, timeout, what);
}

/// A failure as bun test shows it: "error: " and the matcher's message and a blank line; or a thrown error's message
/// line and its frames, indented by six.
function errorText(e) {
    if (e instanceof bunTest.ExpectError) {
        if (!e.withPlace) return `error: ${e.message}\n`;
        const frames = String(e.stack || '').split('\n').filter((l) => /^\s+at /.test(l) && !l.includes('(pechka:'))
            .map((l) => '      ' + l.trim());
        return require('internal/inspect').sourceExcerpt(frames) + `error: ${e.message}\n\n` + frames.join('\n');
    }
    if (e instanceof Error) {
        const stack = typeof e.stack === 'string' && e.stack.includes(e.message) ? e.stack : `${e.name}: ${e.message}`;
        const lines = stack.split('\n').filter((l) => !l.includes('(pechka:'));
        let head = lines[0];
        if ((e.name || 'Error') === 'Error' && head.startsWith('Error: ')) head = 'error: ' + head.slice(7);
        const frames = lines.slice(1).filter((l) => /^\s+at /.test(l)).map((l) => '      ' + l.trim());
        return require('internal/inspect').sourceExcerpt(frames) + [head, ...frames].join('\n');
    }
    return 'error: ' + require('internal/bun_inspect').inspect(e);
}

class Run {
    constructor(opts) {
        this.opts = opts;
        this.counts = { pass: 0, fail: 0, skip: 0, todo: 0 };
        this.failures = [];
        this.expects = 0;
        this.snap = { added: 0, updated: 0, passed: 0, failed: 0 };
        this.bailed = false;
    }

    fullName(node) {
        const parts = [];
        for (let n = node; n && n.parent; n = n.parent) parts.unshift(n.name);
        return parts.filter((x) => x !== '').join(' > ');
    }

    // Whether a test runs: only-mode, a skip or todo above it, the name pattern.
    modeOf(t) {
        let mode = t.mode;
        let onlyAbove = t.mode === 'only';
        for (let s = t.parent; s && s.parent; s = s.parent) {
            if (s.mode === 'skip' || s.mode === 'todo') mode = s.mode === 'skip' ? 'skip' : mode === 'run' ? 'todo' : mode;
            if (s.mode === 'only') onlyAbove = true;
        }
        if (mode === 'skip' || mode === 'todo') return mode;
        if ((this.onlyActive || this.opts.only) && !onlyAbove) return 'skip';
        // As Bun: a test the name pattern leaves out is neither printed nor counted.
        if (this.opts.namePattern && !this.opts.namePattern.test(this.fullName(t))) return 'filtered';
        return mode === 'only' ? 'run' : mode;
    }

    hasRunnable(suite) {
        return suite.children.some((c) => (c.kind === 'test' ? ['run', 'failing'].includes(this.modeOf(c)) : this.hasRunnable(c)));
    }

    async hooksEach(suite, kind) {
        const chain = [];
        for (let s = suite; s; s = s.parent) chain.unshift(s);
        if (kind === 'afterEach') chain.reverse();
        for (const s of chain) {
            const list = kind === 'afterEach' ? [...s[kind]].reverse() : s[kind];
            for (const h of list) await call(h.fn, h.timeout || this.timeout, kind);
        }
    }

    async runTest(t) {
        const mode = this.modeOf(t);
        const name = this.fullName(t);
        if (mode === 'filtered') return;
        if (mode === 'skip') { this.counts.skip++; if (!quiet) out(`${yellow('»')} ${dim(name)}`); return; }
        if (mode === 'todo') {
            if (this.opts.todo && typeof t.fn === 'function') { /* --todo runs them as tests that should fail */ } else {
                this.counts.todo++; if (!quiet) out(`${dim('✎')} ${dim(name)}`); return;
            }
        }
        const st = bunTest._state;
        st.expectCalls = 0;
        st.assertionsExpected = null;
        st.hasAssertions = false;
        st.finishedHooks = [];
        st.outcome = null;
        // Snapshot names: the describe blocks and the test, joined by spaces.
        st.testName = (() => { const parts = []; for (let n = t; n && n.parent; n = n.parent) parts.unshift(n.name); return parts.filter((x) => x !== '').join(' '); })();
        const start = now();
        let error = null;
        try {
            await this.hooksEach(t.parent, 'beforeEach');
            await call(t.fn, t.timeout || this.timeout, `test "${t.name}"`);
            if (st.assertionsExpected !== null && st.expectCalls !== st.assertionsExpected)
                throw new Error(`expected ${st.assertionsExpected} assertions, but test ended with ${st.expectCalls} assertions`);
            if (st.hasAssertions && st.expectCalls === 0) throw new Error('expected at least one assertion to be called but received none');
        } catch (e) {
            error = e;
        }
        try {
            await this.hooksEach(t.parent, 'afterEach');
        } catch (e) {
            if (!error) error = e;
        }
        for (const f of st.finishedHooks) {
            try { await call(f, this.timeout, 'onTestFinished'); } catch (e) { if (!error) error = e; }
        }
        st.finishedHooks = null;
        this.expects += st.expectCalls;
        const time = now() - start;
        // node:test: a test that calls t.skip() or t.todo() while it runs is counted as that.
        if (st.outcome) {
            this.counts[st.outcome]++;
            if (!quiet) out(`${st.outcome === 'skip' ? yellow('»') : dim('✎')} ${dim(name)}`);
            return;
        }
        const inverted = mode === 'failing' || mode === 'todo';
        if (inverted) {
            if (error) { this.counts.pass++; if (!quiet) out(`${green('✓')} ${name} ${dim(ms(time))}`); return; }
            error = new Error(mode === 'todo' ? 'this todo test passes: remove .todo' : 'this test is marked as failing but it passed. Remove `.failing` if it is meant to pass.');
        }
        if (!error) {
            this.counts.pass++;
            if (!quiet) out(`${green('✓')} ${name} ${dim(ms(time))}`);
            return;
        }
        this.counts.fail++;
        this.fileHeader();
        out(errorText(error));
        out(quiet ? `(fail) ${name} ${dim(ms(time))}` : `${red('✗')} ${name} ${dim(ms(time))}`);
        this.failures.push({ file: this.file, name });
        if (this.opts.bail && this.counts.fail >= this.opts.bail) this.bailed = true;
    }

    async runSuite(suite) {
        if (suite.pendingSetup) await suite.pendingSetup;
        const runnable = this.hasRunnable(suite);
        let setupError = null;
        if (runnable) {
            try {
                for (const h of suite.beforeAll) await call(h.fn, h.timeout || this.timeout, 'beforeAll');
            } catch (e) { setupError = e; }
        }
        for (const c of suite.children) {
            if (this.bailed) break;
            if (setupError) {
                if (c.kind === 'test' && this.modeOf(c) !== 'skip' && this.modeOf(c) !== 'filtered') {
                    this.counts.fail++;
                    this.fileHeader();
                    out(errorText(setupError));
                    out(quiet ? `(fail) ${this.fullName(c)}` : `${red('✗')} ${this.fullName(c)}`);
                    this.failures.push({ file: this.file, name: this.fullName(c) });
                }
                continue;
            }
            if (c.kind === 'test') await this.runTest(c);
            else await this.runSuite(c);
        }
        if (runnable) {
            for (const h of suite.afterAll) {
                try { await call(h.fn, h.timeout || this.timeout, 'afterAll'); } catch (e) {
                    this.counts.fail++;
                    out(errorText(e));
                    out(`${red('✗')} ${this.fullName(suite) || '(afterAll)'} > afterAll`);
                    this.failures.push({ file: this.file, name: 'afterAll' });
                }
            }
        }
    }

    /// The file's name before its first line (quiet: before its first failure).
    fileHeader() {
        if (this.headerShown) return;
        this.headerShown = true;
        out('');
        out(this.file + ':');
    }

    async runFile(file) {
        this.file = path.relative(process.cwd(), file);
        this.headerShown = false;
        if (!quiet) this.fileHeader();
        bunTest._resetFile();
        bunTest._state.currentFile = file;
        try {
            const r = require('internal/loader').loadFile(file);
            if (r && typeof r.then === 'function') await r;
        } catch (e) {
            this.counts.fail++;
            this.fileHeader();
            out(errorText(e));
            out(`${red('✗')} (the file did not load)`);
            this.failures.push({ file: this.file, name: '(load)' });
            return;
        }
        this.onlyActive = bunTest._state.onlyUsed;
        bunTest._state.snapshots = this.loadSnapshots(file);
        this.timeout = this.opts.timeout || bunTest._state.defaultTimeout;
        await this.runSuite(bunTest._state.root);
        this.saveSnapshots(bunTest._state.snapshots);
        bunTest._state.snapshots = null;
        bunTest._state.testName = null;
    }

    /// __snapshots__/<file>.snap: a module of `exports[...] = \`...\`;` lines, read by running it.
    loadSnapshots(file) {
        const snapFile = path.join(path.dirname(file), '__snapshots__', path.basename(file) + '.snap');
        const store = { file: snapFile, entries: new Map(), counts: new Map(), update: this.opts.update, changed: false,
            added: 0, updated: 0, passed: 0, failed: 0, inline: [] };
        let text = null;
        try { text = fs.readFileSync(snapFile, 'utf8'); } catch {}
        if (text !== null) {
            const exportsObj = {};
            try { new Function('exports', text)(exportsObj); } catch (e) { out(`error: ${snapFile} could not be read: ${e.message}`); }
            for (const k of Object.keys(exportsObj)) store.entries.set(k, exportsObj[k]);
        }
        return store;
    }
    saveSnapshots(store) {
        if (!store) return;
        this.snap.added += store.added;
        this.snap.updated += store.updated;
        this.snap.passed += store.passed;
        this.snap.failed += store.failed;
        if (store.inline.length) writeInline(store.inline);
        if (!store.changed) return;
        const esc = (t) => t.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
        let out2 = '// Bun Snapshot v1, https://bun.sh/docs/test/snapshots\n';
        for (const [k, v] of store.entries) out2 += `\nexports[\`${esc(k)}\`] = \`${esc(v)}\`;\n`;
        fs.mkdirSync(path.dirname(store.file), { recursive: true });
        fs.writeFileSync(store.file, out2);
    }
}

/// Inline snapshots into their test files, as Bun writes them: a one-line text in place; a longer one from the next line,
/// two spaces in from the call's line, the closing backtick at the call's indentation.
function writeInline(sites) {
    const esc = (t) => t.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
    const byFile = new Map();
    for (const s of sites) {
        if (!byFile.has(s.file)) byFile.set(s.file, []);
        byFile.get(s.file).push(s);
    }
    for (const [file, list] of byFile) {
        let src;
        try { src = fs.readFileSync(file, 'utf8'); } catch { continue; }
        const lineStarts = [0];
        for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
        const edits = [];
        for (const s of list) {
            const start = lineStarts[s.line - 1];
            if (start === undefined) continue;
            const lineEnd = src.indexOf('\n', start) < 0 ? src.length : src.indexOf('\n', start);
            let at = start + s.column - 1;
            if (!src.startsWith(s.name, at)) at = src.indexOf(s.name, start);  // the column should name it; else its line
            if (at < 0 || at > lineEnd) continue;
            let open = at + s.name.length;
            while (/\s/.test(src[open])) open++;
            if (src[open] !== '(') continue;
            let from = open + 1;
            while (/\s/.test(src[from])) from++;
            let to = from;
            if (src[from] === '`') {
                to = from + 1;
                while (to < src.length && src[to] !== '`') to += src[to] === '\\' ? 2 : 1;
                to++;
            } else if (src[from] !== ')') {
                continue;  // an argument that is no template: leave it
            }
            const indent = /^[ \t]*/.exec(src.slice(start, lineEnd))[0];
            const body = s.text.includes('\n')
                ? '`\n' + s.text.split('\n').map((l) => (l ? indent + '  ' + esc(l) : '')).join('\n') + '\n' + indent + '`'
                : '`' + esc(s.text) + '`';
            edits.push({ from, to, body });
        }
        edits.sort((a, b) => b.from - a.from);
        for (const e of edits) src = src.slice(0, e.from) + e.body + src.slice(e.to);
        fs.writeFileSync(file, src);
    }
}

async function main(args) {
    const opts = parseArgs(args);
    const files = filesFor(opts.filters);
    out(`pechka test v${process.versions.pechka} (bun:test)`);
    if (!files.length) {
        out(opts.filters.length ? `No test files match the filter: ${opts.filters.join(' ')}` : 'No test files found.');
        process.exitCode = 1;
        return;
    }
    const run = new Run(opts);
    const start = now();
    for (const f of files) {
        if (run.bailed) break;
        await run.runFile(f);
    }
    out('');
    if (!quiet && run.failures.length > 1) {
        out(`${run.failures.length} tests failed:`);
        for (const f of run.failures) out(`${red('✗')} ${f.name} ${dim('(' + f.file + ')')}`);
        out('');
    }
    const c = run.counts;
    out(` ${green(c.pass + ' pass')}`);
    if (c.skip) out(` ${yellow(c.skip + ' skip')}`);
    if (c.todo) out(` ${dim(c.todo + ' todo')}`);
    out(` ${c.fail ? red(c.fail + ' fail') : dim(c.fail + ' fail')}`);
    const sn = run.snap;
    // As Bun 1.3.0 counts: a snapshot -u rewrote is "added", and the "+" shows only when nothing passed.
    const added = sn.added + sn.updated;
    if (added || sn.failed) {
        const parts = [];
        if (sn.passed) parts.push(`${sn.passed} passed`);
        if (sn.failed) parts.push(`${sn.failed} failed`);
        if (added) parts.push(`${parts.length ? '' : '+'}${added} added`);
        out(`snapshots: ${parts.join(', ')}`);
    }
    if (run.expects) out(` ${!added && !sn.failed && sn.passed ? `${sn.passed} snapshots, ` : ''}${run.expects} expect() calls`);
    const total = c.pass + c.fail + c.skip + c.todo;
    out(`Ran ${total} test${total === 1 ? '' : 's'} across ${files.length} file${files.length === 1 ? '' : 's'}. ${dim(ms(now() - start))}`);
    if (run.bailed) out(`Bailed out after ${c.fail} failure${c.fail === 1 ? '' : 's'}`);
    if (c.fail) process.exitCode = 1;
}

module.exports = {
    run(args) {
        main(args).catch((e) => { out(errorText(e)); process.exitCode = 1; });
    },
};
