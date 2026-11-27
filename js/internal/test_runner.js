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

function parseArgs(args) {
    const o = { filters: [], namePattern: null, timeout: null, bail: 0, only: false, todo: false };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
        const value = () => (inline !== undefined ? inline : args[++i]);
        if (flag === '-t' || flag === '--test-name-pattern') o.namePattern = new RegExp(value());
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

function errorText(e) {
    if (e instanceof bunTest.ExpectError) return e.message;
    if (e instanceof Error) return (e.stack && e.stack.includes(e.message) ? e.stack : `${e.name}: ${e.message}`);
    return 'error: ' + inspect(e);
}

class Run {
    constructor(opts) {
        this.opts = opts;
        this.counts = { pass: 0, fail: 0, skip: 0, todo: 0 };
        this.failures = [];
        this.expects = 0;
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
        if (mode === 'skip') { this.counts.skip++; out(`${yellow('»')} ${dim(name)}`); return; }
        if (mode === 'todo') {
            if (this.opts.todo && typeof t.fn === 'function') { /* --todo runs them as tests that should fail */ } else {
                this.counts.todo++; out(`${dim('✎')} ${dim(name)}`); return;
            }
        }
        const st = bunTest._state;
        st.expectCalls = 0;
        st.assertionsExpected = null;
        st.hasAssertions = false;
        st.finishedHooks = [];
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
        const inverted = mode === 'failing' || mode === 'todo';
        if (inverted) {
            if (error) { this.counts.pass++; out(`${green('✓')} ${name} ${dim(ms(time))}`); return; }
            error = new Error(mode === 'todo' ? 'this todo test passes: remove .todo' : 'this test is marked as failing but it passed. Remove `.failing` if it is meant to pass.');
        }
        if (!error) {
            this.counts.pass++;
            out(`${green('✓')} ${name} ${dim(ms(time))}`);
            return;
        }
        this.counts.fail++;
        out('');
        out(errorText(error));
        out('');
        out(`${red('✗')} ${name} ${dim(ms(time))}`);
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
                    out('');
                    out(errorText(setupError));
                    out(`${red('✗')} ${this.fullName(c)}`);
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

    async runFile(file) {
        this.file = path.relative(process.cwd(), file);
        out('');
        out(this.file + ':');
        bunTest._resetFile();
        try {
            const r = require('internal/loader').loadFile(file);
            if (r && typeof r.then === 'function') await r;
        } catch (e) {
            this.counts.fail++;
            out(errorText(e));
            out(`${red('✗')} (the file did not load)`);
            this.failures.push({ file: this.file, name: '(load)' });
            return;
        }
        this.onlyActive = bunTest._state.onlyUsed;
        this.timeout = this.opts.timeout || bunTest._state.defaultTimeout;
        await this.runSuite(bunTest._state.root);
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
    if (run.failures.length > 1) {
        out(`${run.failures.length} tests failed:`);
        for (const f of run.failures) out(`${red('✗')} ${f.name} ${dim('(' + f.file + ')')}`);
        out('');
    }
    const c = run.counts;
    out(` ${green(c.pass + ' pass')}`);
    if (c.skip) out(` ${yellow(c.skip + ' skip')}`);
    if (c.todo) out(` ${dim(c.todo + ' todo')}`);
    out(` ${c.fail ? red(c.fail + ' fail') : dim(c.fail + ' fail')}`);
    if (run.expects) out(` ${run.expects} expect() calls`);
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
