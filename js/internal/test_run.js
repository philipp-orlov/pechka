// Runs the tree of one test file: hooks, fixtures, retries, tests at the same time, timeouts, and the errors that nothing
// catches. What it finds goes to a reporter (internal/test_report).
'use strict';

const state = require('internal/test_state');
const { Scope, wantedBy, makeContext, suiteTask, testTask, namesOf, SkipError } = require('internal/test_fixtures');
const mocks = require('internal/test_mocks');

const now = () => native.now();
const sleep = setTimeout, wake = clearTimeout;
/// One turn of the event loop: an error in a microtask that nothing caught is known then.
const turn = () => new Promise((resolve) => setImmediate(resolve));
const isThenable = (v) => v !== null && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';

class TimedOut extends Error {
    constructor(ms) { super(`timed out after ${ms}ms`); this.ms = ms; }
}
/// What stops a test from outside: an error that nothing caught, or an event loop with nothing left to do.
class Interrupt { constructor(error) { this.error = error; } }

const limitOf = (ms) => (ms > 0 && Number.isFinite(ms) ? ms : 0);
/// A sequence of numbers from a seed, for --randomize.
function randomOf(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function shuffled(list, random) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

class FileRun {
    /// `run`: { opts, report, global } of the whole run; `global` holds the hooks of the preload scripts.
    constructor(run, file) {
        this.run = run;
        this.opts = run.opts;
        this.report = run.report;
        this.global = run.global;
        this.file = file;
        this.shared = new Scope(null, {});
        this.waiting = new Set();   // what an interrupt ends: { stop, rec }
        this.free = 0;
        this.queue = [];
        this.random = randomOf(this.opts.seed);
        internal.uncaughtCapture = (e) => this.uncaught(e);
    }

    // ---- calls ----
    /// Calls a test or a hook: the promise it returns is awaited, and `done` when it takes one. An interrupt ends the wait.
    async call(fn, args, { takes = 'nothing', limit = 0, rec = null } = {}) {
        const start = now();
        let result;
        if (takes === 'done' && fn.length > args.length) {
            const finished = new Promise((resolve, reject) => {
                let calls = 0;
                const done = (err) => { if (calls++ === 0) { if (err === undefined || err === null) resolve(); else reject(err); } };
                done.fail = (err) => done(err === undefined ? new Error('done.fail() was called') : err);
                result = fn(...args, done);
            });
            result = native.promiseState(result) === undefined ? finished : Promise.race([finished.then(() => result), result]);
        } else result = fn(...args);
        if (isThenable(result)) result = await this.wait(result, limit, rec);
        if (limit !== 0 && now() - start > limit + 1) throw new TimedOut(limit);
        return result;
    }
    async wait(promise, limit, rec) {
        const entry = { rec };
        let timer;
        try {
            return await new Promise((resolve, reject) => {
                entry.stop = reject;
                this.waiting.add(entry);
                if (limit !== 0) timer = sleep(() => reject(new TimedOut(limit)), limit);
                Promise.resolve(promise).then(resolve, reject);
            });
        } finally {
            this.waiting.delete(entry);
            if (timer !== undefined) wake(timer);
        }
    }

    /// An error that nothing caught: of the test that runs, or between tests.
    uncaught(error) {
        const rec = state.running();
        if (rec.task === null || rec.over || rec.expectsFailure) {
            this.report.unhandled(error);
            return;
        }
        rec.errors.push({ error, uncaught: true });
        if (!rec.quiet) this.report.error(error);
        for (const w of this.waiting) if (w.rec === rec) w.stop(new Interrupt());
    }
    /// The event loop has nothing left, and something still waits: it never ends.
    idle() {
        if (this.waiting.size === 0) return false;
        for (const w of [...this.waiting]) w.stop(w.rec === null ? this.neverLoaded() : new Error('the event loop is empty, so nothing can end this test anymore'));
        return true;
    }
    neverLoaded() {
        const name = JSON.stringify(this.file);
        const e = new Error(`${name} never finished loading\nnote: the event loop is empty, so nothing can settle it anymore\nnote: unsettled top-level await in ${name}`);
        e.stack = `Error: ${e.message}`;
        return e;
    }

    // ---- loading ----
    /// Runs the file's code, then the describe callbacks in their order.
    async load(load) {
        try {
            const r = load();
            if (isThenable(r)) await this.wait(r, 0, null);
            const before = this.report.counts.errors;
            await turn();
            if (this.report.counts.errors !== before) return false;
        } catch (e) {
            this.report.unhandled(e, true);
            return false;
        }
        await this.collect(state.root);
        await this.settle(state.outside, (e) => this.report.unhandled(e));
        return true;
    }
    async collect(suite) {
        for (const c of suite.children) {
            if (c.kind !== 'describe') continue;
            state.current = c;
            try {
                if (c.fn !== undefined) {
                    const r = c.fn();
                    if (isThenable(r)) await this.wait(r, 0, null);
                }
            } catch (e) { this.report.unhandled(e); c.children = []; }
            await this.collect(c);
        }
        state.current = suite.parent || suite;
    }
    /// The matchers whose promise the program did not await.
    async settle(rec, fail) {
        for (const p of rec.pending) {
            rec.pending.delete(p);
            try { await this.wait(p.promise, 0, rec.task === null ? null : rec); } catch (e) { fail(e); }
        }
    }

    // ---- which tests run ----
    modeOf(t) {
        let { skip, todo, only } = t.flags;
        let nearest = only ? t : null;
        for (let s = t.parent; s.parent !== null; s = s.parent) {
            skip = skip || s.mode.skip;
            todo = todo || s.mode.todo;
            if (nearest === null && s.mode.only) nearest = s;
        }
        if (this.opts.namePattern !== null && !this.opts.namePattern.test(namesOf(t).join(' '))) return 'filtered';
        if ((state.onlyUsed || this.opts.only) && (nearest === null || (nearest !== t && this.hasOnly(nearest)))) return 'filtered';
        if (skip) return 'skip';
        if (todo) return this.opts.todo && t.fn !== undefined ? 'todo-run' : 'todo';
        return 'run';
    }
    hasOnly(suite) { return suite.children.some((c) => (c.kind === 'test' ? c.flags.only : c.mode.only || this.hasOnly(c))); }
    counts(suite, ...modes) { return suite.children.some((c) => (c.kind === 'test' ? modes.includes(this.modeOf(c)) : this.counts(c, ...modes))); }
    /// Whether a hook of the block runs: vitest's only for tests that run, Bun's for skipped ones too.
    applies(hook, suite) { return this.counts(suite, 'run', 'todo-run') || (!hook.vitest && !suite.mode.skip && !suite.mode.todo && this.counts(suite, 'skip', 'todo')); }

    /// An option of a test: its own, or that of a vitest block around it.
    optionOf(t, name) {
        if (t[name] !== undefined) return t[name];
        for (let s = t.parent; s !== null; s = s.parent) if (s.options[name] !== undefined) return s.options[name];
        return undefined;
    }
    concurrent(node) {
        for (let n = node; n.parent !== null; n = n.parent) {
            const c = (n.kind === 'test' ? n.flags : n.mode).concurrent;
            if (c !== undefined) return c;
        }
        return this.opts.concurrent;
    }
    timeoutOf(t) { const own = this.optionOf(t, 'timeout'); return limitOf(own === undefined ? state.config.testTimeout : own); }
    hookTimeout(hook) {
        if (hook.timeout !== undefined) return limitOf(hook.timeout);
        if (state.config.hookTimeout !== undefined) return limitOf(state.config.hookTimeout);
        return hook.vitest ? Math.max(10_000, this.opts.timeout || 0) : limitOf(state.config.testTimeout);
    }

    // ---- hooks ----
    /// Calls the around hooks, the first one outermost, and `inner` where they call runTest() or runSuite().
    async around(hooks, i, inner, rec, argsOf, fail) {
        if (i === hooks.length) return inner();
        const hook = hooks[i], limit = this.hookTimeout(hook);
        let ran = null, over = false;
        const what = hook.kind === 'aroundEach' ? 'runTest' : 'runSuite';
        let startAfter;
        const after = new Promise((resolve) => { startAfter = resolve; });
        const next = () => {
            if (ran !== null) return Promise.reject(new Error(`${what}() was called more than once in ${hook.kind}()`));
            if (over) return Promise.reject(new Error(`${what}() was called after the ${hook.kind}() hook ended`));
            ran = this.around(hooks, i + 1, inner, rec, argsOf, fail);
            return ran.then(() => { startAfter(); });
        };
        try {
            const work = Promise.resolve((async () => hook.fn(next, ...(await argsOf(hook))))());
            // The time before the call of runTest() counts, and the time after it ended.
            await this.wait(Promise.race([work, (async () => {
                if (limit === 0) return work;
                await Promise.race([work.catch(() => {}), new Promise((resolve) => { sleep(resolve, limit); })]);
                if (native.promiseState(work)[0] !== 0) return work;
                if (ran === null) throw new TimedOut(limit);
                await after;
                return this.wait(work, limit, rec);
            })()]), 0, rec);
            if (ran === null) throw new Error(`The ${hook.kind}() hook did not call ${what}()`);
        } catch (e) { fail(e, hook.kind); }
        over = true;
        if (ran !== null) await ran;
    }
    /// The blocks around a node, the outermost first.
    chain(suite) {
        const out = [];
        for (let s = suite; s !== null; s = s.parent) out.unshift(s);
        return [this.global, ...out];
    }
    /// The hooks of one block that run after: Bun's in their order, vitest's in reverse.
    after(suite, kind) {
        const list = suite[kind];
        return [...list.filter((h) => !h.vitest), ...list.filter((h) => h.vitest).reverse()];
    }

    // ---- blocks ----
    async root(suite) {
        state.current = null;
        this.free = state.config.maxConcurrency;
        await this.runSuite(suite, 0);
        try { await this.shared.tearDown(); } catch (e) { this.report.unhandled(e); }
    }
    async runSuite(suite, level) {
        const wrap = suite.aroundAll.filter((h) => this.counts(suite, 'run', 'todo-run'));
        const failed = (error, kind) => this.report.hookFailed(suite, error, kind);
        const args = (hook) => this.suiteArgs(hook, suite);
        if (wrap.length === 0) return this.runBlock(suite, level, args, failed);
        await this.around(wrap, 0, () => this.runBlock(suite, level, args, failed), null, args, failed);
    }
    async suiteArgs(hook, suite) {
        const context = hook.fixtures === null ? {} : await this.shared.provide(hook.fixtures, suite, wantedBy(hook.fn, hook.kind === 'aroundAll' ? 1 : 0), true);
        return [context, suiteTask(suite)];
    }
    async suiteHook(hook, suite, args) {
        const contextual = hook.vitest || hook.fixtures !== null;
        return this.call(hook.fn, contextual ? await args(hook) : [], { takes: contextual ? 'nothing' : 'done', limit: this.hookTimeout(hook), rec: null });
    }
    async runBlock(suite, level, args, failed) {
        const cleanups = [];
        let ok = true;
        for (const h of suite.beforeAll) {
            if (!this.applies(h, suite)) continue;
            try {
                const cleanup = await this.suiteHook(h, suite, args);
                if (h.vitest && typeof cleanup === 'function') cleanups.unshift({ ...h, fn: cleanup });
            } catch (e) { failed(e, 'beforeAll'); ok = false; break; }
        }
        if (ok) await this.runChildren(suite, level);
        for (const h of [...this.after(suite, 'afterAll'), ...cleanups]) {
            if (!this.applies(h, suite)) continue;
            try { await this.suiteHook(h, suite, args); } catch (e) { failed(e, 'afterAll'); }
        }
    }
    async runChildren(suite, level) {
        let mix = this.opts.randomize;
        for (let s = suite; s.parent !== null && !mix; s = s.parent) mix = s.mode.shuffle === true;
        const children = mix ? shuffled(suite.children, this.random) : suite.children;
        let batch = [];
        const flush = async () => { const all = batch; batch = []; await Promise.all(all.map((c) => c())); };
        for (const c of children) {
            const start = () => (this.report.bailed ? undefined : c.kind === 'test' ? this.runTest(c) : this.runSuite(c, level + 1));
            if (this.concurrent(c) && (c.kind !== 'test' || this.modeOf(c) === 'run')) {
                if (state.context === null) state.context = new (require('node/async_hooks').AsyncLocalStorage)();
                batch.push(start);
                continue;
            }
            if (batch.length !== 0) await flush();
            await start();
        }
        await flush();
    }

    // ---- tests ----
    async runTest(t) {
        const mode = this.modeOf(t);
        if (mode === 'filtered') { this.report.filtered++; return; }
        const { vitest } = t.flags;
        if (mode === 'skip' || mode === 'todo') {
            if (state.snapshots !== null) state.snapshots.keep.push(namesOf(t));
            this.report.test(t, mode, { time: 0 });
            return;
        }
        const parallel = this.concurrent(t);
        if (parallel) await this.take();
        const retry = Number(this.optionOf(t, 'retry') ?? this.opts.retry) || 0, repeats = Number(this.optionOf(t, 'repeats')) || 0;
        const inverted = mode === 'todo-run' ? 'todo' : t.flags.fails ? 'fails' : t.flags.failing ? 'failing' : null;
        const task = testTask(t, { timeout: this.timeoutOf(t), retry, repeats });
        const start = now();
        const earlier = [];     // the errors of the attempts before the last one
        let rec, attempt = 1, failed;
        for (; ; attempt++) {
            rec = await this.attempt(t, task, inverted, parallel);
            failed = rec.errors.length !== 0;
            // failing: only an error of the test's own code counts.
            if (inverted !== null) failed = !(inverted === 'failing' ? rec.errors.some((e) => e.own) : failed);
            this.report.expects += rec.expectCalls;
            if (rec.outcome !== null) break;
            if (failed ? attempt <= retry : attempt <= repeats && repeats !== 0) {
                if (failed) { earlier.push(rec.errors); task.result.retryCount++; } else task.result.repeatCount++;
                if (state.snapshots !== null) state.snapshots.rewind(rec);
                continue;
            }
            break;
        }
        if (parallel) this.give();
        const outcome = rec.outcome !== null ? rec.outcome : inverted === 'todo' ? (failed ? 'fail' : 'todo') : failed ? 'fail' : 'pass';
        task.result.state = outcome === 'todo' ? 'skip' : outcome;
        if (outcome !== 'pass' && state.snapshots !== null) state.snapshots.keep.push(namesOf(t));
        this.report.test(t, outcome, { time: now() - start, attempts: attempt, retried: retry !== 0 && attempt > 1, repeated: repeats !== 0, inverted: outcome === 'fail' ? inverted : null,
            timedOut: rec.timedOut, errors: rec.errors, earlier, expects: rec.expectCalls });
    }
    async take() { if (this.free > 0) this.free--; else await new Promise((resolve) => this.queue.push(resolve)); }
    give() { if (this.queue.length !== 0) this.queue.shift()(); else this.free++; }

    /// One attempt of a test, with everything around it.
    async attempt(t, task, inverted, parallel) {
        const rec = state.makeRecord(task);
        rec.vitest = t.flags.vitest;
        rec.testName = namesOf(t);
        rec.concurrent = parallel;
        rec.abort = new AbortController();
        rec.timedOut = null;
        rec.over = false;
        rec.expectsFailure = inverted !== null;
        rec.quiet = inverted !== null;
        mocks.beforeTest(state.config, rec.vitest);
        const context = makeContext(rec, task, rec.vitest);
        const scope = new Scope(this.shared, context);
        const fail = (error, kind) => {
            if (error instanceof SkipError || error instanceof Interrupt) return;
            if (error instanceof TimedOut) {
                if (rec.timedOut === null) rec.timedOut = { ms: error.ms, kind };
                rec.errors.push({ error, timeout: true });
                rec.abort.abort(new Error(`Test ${error.message}`));
                return;
            }
            rec.errors.push({ error, own: kind === undefined });
            if (!rec.quiet && rec.outcome === null) this.report.error(error);
        };
        const chain = this.chain(t.parent);
        const run = async () => {
            const around = chain.flatMap((s) => s.aroundEach);
            const body = () => this.body(t, rec, context, scope, chain, fail);
            if (around.length === 0) await body();
            else await this.around(around, 0, body, rec, async (hook) => {
                if (hook.fixtures !== null) await scope.provide(hook.fixtures, t.parent, wantedBy(hook.fn, 1));
                return [context, suiteTask(t.parent)];
            }, fail);
            try { await scope.tearDown(); } catch (e) { fail(e, 'fixture'); }
        };
        if (parallel) await state.context.run(rec, run);
        else {
            state.test = rec;
            try { await run(); } finally { state.test = null; }
        }
        rec.over = true;
        task.result.errors = rec.errors.length === 0 ? undefined : rec.errors.map((e) => e.error);
        return rec;
    }
    async body(t, rec, context, scope, chain, fail) {
        const cleanups = [];
        const each = async (hook, kind) => {
            const contextual = hook.vitest || hook.fixtures !== null;
            const set = hook.fixtures || (hook.vitest ? t.flags.fixtures : null);
            const limit = this.hookTimeout(hook);
            if (set !== null) await this.wait(scope.provide(set, t.parent, wantedBy(hook.fn)), limit, rec);
            return this.call(hook.fn, contextual ? [context, suiteTask(t.parent)] : [], { takes: contextual ? 'nothing' : 'done', limit, rec });
        };
        const kept = scope.teardowns.length;
        const before = async () => {
            for (const s of chain) for (const h of s.beforeEach) {
                try {
                    const cleanup = await each(h, 'beforeEach');
                    if ((h.vitest || h.fixtures !== null) && typeof cleanup === 'function') cleanups.unshift({ ...h, fn: cleanup });
                } catch (e) { fail(e, 'beforeEach'); return; }
            }
        };
        await before();
        if (rec.errors.length === 0 && rec.outcome === null) await this.own(t, rec, context, scope, fail);
        for (const h of [...chain.slice().reverse().flatMap((s) => this.after(s, 'afterEach')), ...cleanups]) {
            try { await each(h, 'afterEach'); } catch (e) { fail(e, 'afterEach'); }
        }
        // (What an aroundEach hook asked for lasts until that hook ends.)
        try { await scope.tearDown(kept); } catch (e) { fail(e, 'fixture'); }
        await this.settle(rec, (e) => fail(e, 'afterEach'));
        const last = (list) => [...list.filter((h) => !h.vitest), ...list.filter((h) => h.vitest).reverse()];
        context.task.result.state = rec.errors.length === 0 ? 'pass' : 'fail';
        context.task.result.errors = rec.errors.map((e) => e.error);
        for (const h of [...(rec.errors.length !== 0 ? last(rec.failed) : []), ...last(rec.finished), ...rec.lateHooks]) {
            try { await this.call(h.fn, h.vitest ? [context] : [], { takes: h.vitest ? 'nothing' : 'done', limit: this.hookTimeout(h), rec }); } catch (e) { fail(e, 'onTestFinished'); }
        }
    }
    /// The test's own code, and its assertions.
    async own(t, rec, context, scope, fail) {
        const limit = this.timeoutOf(t);
        try {
            const { fixtures } = t.flags;
            // (test.each on an extended test gets its row and no context.)
            if (fixtures !== null) await this.wait(scope.provide(fixtures, t.parent, t.takes === 'context' ? wantedBy(t.fn, t.args.length) : []), limit, rec);
            await this.call(t.fn, t.takes === 'context' ? [...t.args, context] : t.args, { takes: t.takes, limit, rec });
        } catch (e) { fail(e); }
        await turn();
        await this.settle(rec, (e) => fail(e));
        for (const e of rec.soft.splice(0)) fail(e);
        if (rec.errors.length !== 0 || rec.outcome !== null) return;
        const { expectCalls: made, assertionsExpected: wanted } = rec;
        const many = (n) => `${n} assertion${n === 1 ? '' : 's'}`;
        if (wanted !== null && made !== wanted) fail(assertionError(`expected ${many(wanted)}, but test ended with ${many(made)}`), 'assertions');
        else if (rec.hasAssertions && made === 0) fail(assertionError('received 0 assertions, but expected at least one assertion to be called'), 'assertions');
    }
}
function assertionError(message) {
    const e = new Error(message);
    e.name = 'AssertionError';
    e.stack = `AssertionError: ${message}`;
    return e;
}

module.exports = { FileRun, TimedOut };
