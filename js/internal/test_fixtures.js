// test.extend(): fixtures, the values that a test or a hook asks for by destructuring its first parameter; and the test
// context that holds them.
'use strict';

const state = require('internal/test_state');
const { mask } = require('internal/macros');

const kNoUse = (name) => new Error(`Fixture "${name}" returned without calling "use()". Call "await use(value)" in it, also when the value is undefined.`);

/// The names that a function destructures from its parameter `index`; null when that is no object pattern.
const patterns = new WeakMap();
function wantedBy(fn, index = 0) {
    const known = patterns.get(fn);
    if (known !== undefined && known.index === index) return known.names;
    const names = parsePattern(fn, index);
    patterns.set(fn, { index, names });
    return names;
}
function parsePattern(fn, index) {
    const source = Function.prototype.toString.call(fn), code = mask(source);
    if (/^\s*(?:async\s+)?[\w$]+\s*=>/.test(code)) return null;
    // The parts of a list between brackets, at its own level.
    const parts = (from) => {
        const out = [];
        let depth = 0, start = from + 1;
        for (let i = from + 1; i < code.length; i++) {
            const c = code[i];
            if (depth === 0 && (c === ',' || c === ')' || c === '}')) {
                out.push([start, i]);
                start = i + 1;
                if (c !== ',') break;
            } else if ('([{'.includes(c)) depth++;
            else if (')]}'.includes(c)) depth--;
        }
        return out;
    };
    const at = parts(code.indexOf('('))[index];
    if (at === undefined) return null;
    const open = at[0] + code.slice(...at).search(/\S/);
    if (code[open] !== '{') return null;
    const names = [];
    for (const [from, to] of parts(open)) {
        const text = source.slice(from, to).replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, '').trim();
        if (text === '') continue;
        if (text.startsWith('...')) throw new Error(`Rest parameters are not supported in the fixture pattern of a test: "${text}".`);
        names.push(/^(?:'([^']*)'|"([^"]*)"|([\w$]+))/.exec(text)?.slice(1).find((x) => x !== undefined) ?? text);
    }
    return names;
}

/// One fixture: `use` tells how its function gives the value. `before`: the fixtures it was added to.
function makeFixture(name, value, options, use, before) {
    const old = before === null ? undefined : before.get(name);
    if (use && typeof value === 'function' && wantedBy(value) === null && value.length > 0)
        throw new Error(`The first argument inside a fixture must use object destructuring pattern, e.g. ({ test } => {}). The fixture is "${name}".`);
    const { auto = old ? old.auto : false, scope = old ? old.scope : 'test' } = options || {};
    return { name, value, use, auto, shared: scope !== 'test', before };
}
const kOptions = new Set(['auto', 'scope', 'injected']);
const isOptions = (o) => o !== null && typeof o === 'object' && Object.keys(o).length !== 0 && Object.keys(o).every((k) => kOptions.has(k));
/// The fixtures of `test.extend(...)`: { name: fixture }, or (name, [options], value).
function read(before, given) {
    if (typeof given[0] === 'string') {
        const options = given.length > 2 ? given[1] : undefined;
        return [makeFixture(given[0], given[given.length - 1], options, false, before)];
    }
    if (given[0] === null || typeof given[0] !== 'object') throw new TypeError('test.extend() expects an object of fixtures');
    return Object.entries(given[0]).map(([name, v]) => {
        const tuple = Array.isArray(v) && v.length === 2 && isOptions(v[1]);
        return makeFixture(name, tuple ? v[0] : v, tuple ? v[1] : undefined, true, before);
    });
}
function extend(before, given) {
    const set = new Map(before);
    for (const f of read(before, given)) set.set(f.name, f);
    return set;
}
/// test.override(): the fixtures of the tests in a describe block.
function override(suite, set, given) {
    if (suite === null) throw new Error('Cannot call test.override() inside a test.');
    const layer = new Map(suite.overrides);
    for (const f of read(set, given)) {
        if (set === null || !set.has(f.name)) throw new Error(`Fixture "${f.name}" is not defined. test.override() can only replace the fixtures of test.extend().`);
        layer.set(f.name, f);
    }
    suite.overrides = layer;
}

/// The fixtures that are set up, for one attempt of a test or for a file. `suite`: whose overrides count.
class Scope {
    constructor(shared, context) {
        this.shared = shared;       // the scope of the file; null for that one itself
        this.context = context;
        this.values = new Map();    // fixture → a promise of its value
        this.teardowns = [];
    }
    find(set, name, suite) {
        const fixture = set.get(name);
        if (fixture === undefined) return undefined;
        for (let s = suite; s !== null; s = s.parent) if (s.overrides !== null && s.overrides.has(name)) return s.overrides.get(name);
        return fixture;
    }
    /// Sets up what `fn` asks for, and the automatic ones. `sharedOnly`: a beforeAll or afterAll hook.
    async provide(set, suite, names, sharedOnly = false) {
        const missing = [];
        for (const f of set.values()) if (this.find(set, f.name, suite).auto && (!sharedOnly || f.shared)) missing.push(f.name);
        for (const n of names || []) if (!missing.includes(n)) missing.push(n);
        for (const name of missing) {
            const f = this.find(set, name, suite);
            if (f === undefined) continue;
            if (sharedOnly && !f.shared) throw new Error(`Fixture "${name}" has the scope "test". A beforeAll, afterAll or aroundAll hook only gets fixtures with the scope "file" or "worker".`);
            define(this.context, name, await this.valueOf(f, set, suite));
        }
        return this.context;
    }
    valueOf(f, set, suite) {
        if (f.shared && this.shared !== null) return this.shared.valueOf(f, set, suite);
        let made = this.values.get(f);
        if (made === undefined) {
            made = this.setUp(f, set, suite);
            this.values.set(f, made);
        }
        return made;
    }
    async setUp(f, set, suite) {
        if (typeof f.value !== 'function') return f.value;
        const context = Object.create(this.context);
        for (const name of wantedBy(f.value) || []) {
            // Its own name is the fixture that it replaces.
            const other = name === f.name ? f.before && f.before.get(name) : this.find(set, name, suite);
            if (other === undefined || other === null) continue;
            if (f.shared && !other.shared) throw new Error(`Fixture "${f.name}" has the scope "file", so it cannot use "${name}", which has the scope "test".`);
            define(context, name, await this.valueOf(other, set, suite));
        }
        if (!f.use) {
            const cleanups = [];
            this.teardowns.push(async () => { for (const c of cleanups.reverse()) await c(); });
            return f.value(context, { onCleanup: (fn) => { cleanups.push(fn); } });
        }
        return new Promise((resolve, reject) => {
            let end, used = false;
            const over = new Promise((r) => { end = r; });
            const run = (async () => f.value(context, (value) => {
                used = true;
                this.teardowns.push(() => { end(); return run; });
                resolve(value);
                return over;
            }))();
            run.then(() => { if (!used) reject(kNoUse(f.name)); }, (e) => { if (!used) reject(e); });
        });
    }
    /// The last one set up ends first. `from`: only those after it.
    async tearDown(from = 0) {
        let failed;
        while (this.teardowns.length > from) {
            try { await this.teardowns.pop()(); } catch (e) { failed = failed || { error: e }; }
        }
        if (failed !== undefined) throw failed.error;
    }
}
function define(context, name, value) { Object.defineProperty(context, name, { value, writable: true, configurable: true, enumerable: true }); }

// ---- what a test and its block look like to a program ----
function suiteTask(suite) {
    if (suite.task) return suite.task;
    const isFile = suite.parent === null;
    const task = { type: 'suite', name: isFile ? require('node/path').relative(process.cwd(), state.currentFile || '') : suite.name, mode: modeOf(suite.mode), meta: {} };
    suite.task = task;
    if (isFile) Object.assign(task, { filepath: state.currentFile, fullName: task.name, file: task });
    else {
        const above = suiteTask(suite.parent);
        Object.assign(task, { fullName: `${above.fullName} > ${task.name}`, file: above.file, suite: suite.parent.parent === null ? undefined : above });
    }
    return task;
}
const modeOf = (flags) => (flags.skip ? 'skip' : flags.todo ? 'todo' : flags.only ? 'only' : 'run');
let ids = 0;
function testTask(t, { timeout, retry, repeats }) {
    const above = suiteTask(t.parent);
    const task = { type: 'test', id: String(++ids), name: t.name, fullName: `${above.fullName} > ${t.name}`, fullTestName: namesOf(t).join(' > '), mode: modeOf(t.flags), meta: {},
        file: above.file, suite: t.parent.parent === null ? undefined : above, timeout, retry, repeats, annotations: [], result: { state: 'run', retryCount: 0, repeatCount: 0 } };
    if (t.flags.fails || t.flags.failing) task.fails = true;
    if (t.flags.concurrent) task.concurrent = true;
    t.task = task;
    return task;
}
/// The names of the blocks around a node, and its own.
function namesOf(node) {
    const names = [];
    for (let n = node; n.parent !== null; n = n.parent) if (n.name !== '') names.unshift(n.name);
    return names;
}

class SkipError extends Error {
    constructor(note) { super('test is skipped; abort execution'); this.note = note; }
}
/// The context of a test: a function only to say that it is not `done`.
function makeContext(rec, task, vitest) {
    const context = function () { throw new Error('done() callback is deprecated, use promise instead'); };
    delete context.name;
    delete context.length;
    const lazy = (name, make) => Object.defineProperty(context, name, { get() { const v = make(); define(context, name, v); return v; }, set(v) { define(context, name, v); }, configurable: true, enumerable: true });
    const { timeoutOf } = require('internal/test_api');
    define(context, 'task', task);
    Object.defineProperty(task, 'context', { value: context, configurable: true });
    lazy('expect', () => require('internal/test_expect').makeExpect(vitest, rec));
    lazy('signal', () => rec.abort.signal);
    define(context, 'skip', (condition, note) => {
        if (typeof condition === 'boolean') { if (!condition) return; } else note = condition;
        task.result.note = note;
        rec.outcome = 'skip';
        throw new SkipError(note);
    });
    define(context, 'onTestFinished', (fn, options) => { rec.finished.push({ fn, timeout: timeoutOf(options), vitest: true }); });
    define(context, 'onTestFailed', (fn, options) => { rec.failed.push({ fn, timeout: timeoutOf(options), vitest: true }); });
    define(context, 'annotate', async (message, type = 'notice', attachment) => {
        const a = typeof type === 'object' ? { message, type: 'notice', attachment: type } : { message, type };
        if (attachment !== undefined) a.attachment = attachment;
        task.annotations.push(a);
        return a;
    });
    return context;
}

module.exports = { extend, override, Scope, wantedBy, makeContext, suiteTask, testTask, namesOf, SkipError };
