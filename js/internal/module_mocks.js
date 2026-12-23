// Module mocks of `pechka test`: vi.mock, jest.mock and mock.module with all that goes with them, and the hoisting of the
// calls at the top level of a file. The loader asks `find` for each module that is imported.
'use strict';

const path = require('node/path');
const fs = require('node/fs');
const state = require('internal/test_state');
const loader = require('internal/loader');
const { mask } = require('internal/macros');
const { mockValue } = require('internal/test_mocks');
const { callSite } = require('internal/test_snapshots');

const { registry, builtinCache, Module, States } = loader.internals;
const kModules = new Set(['bun:test', 'vitest', '@jest/globals', 'bun']);
const kLink = 'hoistedImports';

const mocks = new Map();     // id → Mock
let asReal = null;           // the id that is loaded without its mock
let generation = 0;          // the number of the file that runs
let evicted = [];            // [key, module] of what an earlier file had loaded: they come back when the file ends
const undo = [];             // what puts back the modules that changed in place
const lost = new Set();      // modules to evaluate again after the file: those that saw a mock, or made one
const uses = new Map();      // module → the modules that import it
const imports = new Set();   // the import() calls that wait

const inPackage = (id) => /[\\/]node_modules[\\/]/.test(id);
/// A .js file with `import` or `export` in a package that does not say "type": "module": Vitest reads it as the program's own.
const isOwn = (m) => !inPackage(m.id) || (path.extname(m.id) === '.js' && m.kind === 'esm' && (loader.packageScope(path.dirname(m.id))?.type !== 'module'));
const keyOf = (id) => { try { return fs.realpathSync(id); } catch { return id; } };

/// One mocked module. `api`: 'vi', 'jest' or 'module' (mock.module).
class Mock {
    constructor(id, api, factory, spy, vitest) {
        Object.assign(this, { id, api, factory, spy, vitest, preloaded: state.preloading, module: null, running: false, users: new Set() });
        this.reset();
    }
    /// A record of the loader that calls the factory when it is evaluated.
    reset() {
        const m = this.module = new Module(this.id, null);
        m.kind = 'mock';
        m.mock = this;
        m.run = () => this.run();
        const own = (key) => Object.prototype.hasOwnProperty.call(Object(m.exports), key);
        // (`default` of what a jest factory gives is the object itself, unless it says __esModule.)
        const isDefault = (key) => key === 'default' && (this.api === 'jest' || !own('default')) && !(m.exports && m.exports.__esModule) && !(this.api === 'vi');
        const get = (key) => (isDefault(key) ? m.exports : m.exports === null || m.exports === undefined ? undefined : m.exports[key]);
        const names = () => [...new Set([...Object.keys(Object(m.exports)), ...(this.api === 'vi' ? [] : ['default'])])];
        const handler = {
            get: (t, key) => (key === Symbol.toStringTag ? 'Module' : key === 'then' && !own('then') ? undefined : get(key)),
            set: (t, key, value) => { m.exports[key] = value; return true; },
            has: (t, key) => own(key) || isDefault(key),
            ownKeys: () => names(),
            deleteProperty: (t, key) => delete m.exports[key],
            defineProperty: (t, key, d) => Reflect.defineProperty(m.exports, key, { ...d, configurable: true }),
            getOwnPropertyDescriptor: (t, key) => (own(key) || isDefault(key) ? { value: get(key), writable: true, enumerable: true, configurable: true } : undefined),
        };
        m.ns = new Proxy(Object.create(null), handler);
        // What an import of the program sees: a name that vi.mock()'s factory left out is an error.
        m.seen = this.api !== 'vi' ? m.ns : new Proxy(Object.create(null), { ...handler, get: (t, key) => {
            if (typeof key === 'string' && key !== 'then' && key !== '__esModule' && !(key in Object(m.exports))) throw this.missing(key);
            return handler.get(t, key);
        } });
    }
    missing(name) {
        const p = JSON.stringify(this.specifier);
        return new Error(`[vitest] No "${name}" export is defined on the ${p} mock. Did you ${name === 'default' ? 'want to' : 'forget to'} return ${name === 'default' ? '{ default: ... }' : 'it'} from "vi.mock"?\n`
            + `If you need to partially mock a module, you can use "importOriginal" helper inside:\n\nvi.mock(import(${p}), async (importOriginal) => {\n  const actual = await importOriginal()\n  return {\n    ...actual,\n    // your mocked methods\n  }\n})`);
    }
    /// Calls the factory: undefined, or a promise when it gives one.
    run() {
        const m = this.module;
        this.running = true;
        const before = new Set(registry.values());
        const done = (value) => {
            this.running = false;
            if (this.api === 'vi' && (value === null || typeof value !== 'object')) throw new Error(`[vitest] vi.mock(${JSON.stringify(this.specifier)}, factory: () => object) is not returning an object. Did you mean to return an object with a "default" key?`);
            m.exports = value;
            m.state = States.kEvaluated;
            m.loaded = true;
            // What the factory loaded, and has the original, is the factory's alone.
            for (const u of usersOf(this.id)) if (!before.has(u)) evict(u);
        };
        const failed = (e) => {
            this.running = false;
            m.state = States.kErrored;
            m.error = this.api === 'vi' && e instanceof Error && e.message.startsWith('[vitest]') === false && this.factory !== null
                ? Object.assign(new Error('[vitest] There was an error when mocking a module. If you are using "vi.mock" factory, make sure there are no top level variables inside, since this call is hoisted to top of the file.', { cause: e }), {}) : e;
            throw m.error;
        };
        m.state = States.kEvaluating;
        let value;
        try {
            value = this.factory !== null ? this.factory(async () => copyOf(await importReal(this.id))) : this.automock();
            if (value === null || typeof value !== 'object' || typeof value.then !== 'function') return done(value);
        } catch (e) { return failed(e); }
        return m.promise = value.then(done).catch(failed);
    }
    /// Without a factory: the file in __mocks__, or the original with its functions mocked.
    automock() {
        const file = this.spy ? undefined : manualMock(this.id);
        if (file !== undefined) {
            const m = loader.internals.load(file, null);
            const p = loader.internals.evaluate(m);
            const value = () => (m.kind === 'esm' ? m.ns : m.exports);
            return p ? p.then(value) : value();
        }
        return mocked(this.id, this.spy, this.vitest);
    }
}

/// The original of `id` with its functions mocked; a promise when it awaits at its top level.
function mocked(id, spy, vitest) {
    const flavor = { vi: vitest !== null, vitest: vitest === true };
    const m = realModule(id);
    const make = () => {
        if (m.kind !== 'esm') {
            const ex = m.exports;
            if (!spy || ex === null || typeof ex !== 'object') return mockValue(ex, flavor, spy);
            return Object.fromEntries(Object.keys(ex).map((k) => [k, mockValue(ex[k], flavor, true)]));
        }
        const out = {}, seen = new Map();
        for (const k of Object.keys(m.ns)) out[k] = mockValue(m.ns[k], flavor, spy, seen);
        Object.defineProperty(out, '__esModule', { value: true });
        return out;
    };
    const p = loader.internals.evaluate(m);
    return p ? p.then(make) : make();
}
function manualMock(id) {
    const exts = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.json'];
    const find = (base) => {
        for (const p of [base, ...exts.map((e) => base + e), ...exts.map((e) => path.join(base, 'index' + e))]) try { if (fs.statSync(p).isFile()) return p; } catch {}
        return undefined;
    };
    if (path.isAbsolute(id) && !inPackage(id)) return find(path.join(path.dirname(id), '__mocks__', path.basename(id, path.extname(id))));
    const name = path.isAbsolute(id) ? /.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id)[1] : id.replace(/^node:/, '');
    return find(path.join(process.cwd(), '__mocks__', name));
}

// ---- what the loader asks ----
/// The mock that `parent` gets for `id`.
function find(id, parent) {
    const mock = mocks.get(id);
    if (mock === undefined || id === asReal || mock.running) return undefined;
    if (mock.api === 'vi' && path.isAbsolute(id) && inPackage(id) && parent && inPackage(parent.id) && !isOwn(parent)) return undefined;
    if (parent) { mock.users.add(parent); lost.add(parent); }
    return mock.module;
}
/// The mock of a module that does not exist.
function virtual(specifier, parent) {
    return mocks.size === 0 ? undefined : find(/^\.{0,2}[\\/]/.test(specifier) ? path.resolve(path.dirname(parent.filename), specifier) : specifier, parent);
}
/// `parent` imports `m`. (A module of an earlier file has an older number.)
function used(parent, m) {
    if (m.generation === undefined) m.generation = generation;
    if (!parent) return;
    if (!uses.has(m)) uses.set(m, new Set());
    uses.get(m).add(parent);
}
/// All modules that lead to `id`, through any number of others.
function usersOf(id) {
    const out = new Set(), queue = [...uses.keys()].filter((m) => m.id === id);
    while (queue.length !== 0) for (const u of uses.get(queue.pop()) || []) if (!out.has(u)) { out.add(u); queue.push(u); }
    return out;
}
function evict(m, keep = false) {
    if (registry.get(m.id) !== m) return;
    registry.delete(m.id);
    delete Module._cache[m.id];
    if (keep) evicted.push(m);
}

/// The module `id` without its mock.
function realModule(id) {
    const before = asReal;
    asReal = id;
    try { return path.isAbsolute(id) ? loader.internals.load(id, null) : loader.loadBuiltin(id); } finally { asReal = before; }
}
/// A namespace as it is now: a mock that changes the module in place does not change this one.
function copyOf(ns) {
    const out = {};
    for (const k of Object.keys(ns)) out[k] = ns[k];
    return out;
}
async function importReal(id) {
    const m = realModule(id);
    await loader.internals.evaluate(m);
    return m.actual || loader.internals.namespaceOf(m);
}
/// require() of a mock. One whose factory is async gives the original until the factory ran.
function required(mock) {
    const m = mock.module;
    if (m.state === States.kNew) loader.internals.evaluate(m)?.catch(() => {});
    if (m.state === States.kEvaluated) return m.exports;
    if (m.state === States.kErrored) throw m.error;
    const real = realModule(mock.id);
    loader.internals.evaluate(real);
    return real.kind === 'esm' ? real.ns : real.exports;
}
/// The names that `export * from` a mock gives, before its factory runs.
function namesOf(mock) {
    if (mock.module.state === States.kEvaluated) return Object.keys(Object(mock.module.exports));
    try { return loader.internals.exportNames(realModule(mock.id), new Set()); } catch { return []; }
}

// ---- the calls ----
/// The file that calls: paths are relative to it.
function caller() {
    const site = callSite(new Error().stack);
    return site !== null && path.isAbsolute(site.file) ? site.file : state.currentFile || path.join(process.cwd(), '[test]');
}
function idOf(specifier, from) {
    try { return loader.resolve(String(specifier), from, true); } catch { return path.isAbsolute(specifier) || specifier.startsWith('.') ? path.resolve(path.dirname(from), specifier) : specifier; }
}
/// `inPlace`: a module that is loaded changes too, so what imported it sees the mock.
function setMock(specifier, factory, { api, vitest = null, inPlace, hoisted = false }) {
    let spy = false;
    if (factory !== undefined && typeof factory !== 'function') {
        if (api === 'module' || factory === null || typeof factory !== 'object') throw new TypeError('mock(module, fn) requires a function');
        spy = factory.spy === true;
        factory = undefined;
    }
    if (factory === undefined && api === 'module') throw new TypeError('mock(module, fn) requires a function');
    const from = caller(), id = idOf(specifier, from);
    const maker = registry.get(from);
    if (maker !== undefined) lost.add(maker);
    drop(id);
    const mock = new Mock(id, api, factory || null, spy, vitest);
    mock.specifier = String(specifier);
    // What an earlier file loaded counts as not loaded.
    const old = registry.get(id);
    if (old === undefined || old.generation !== generation || hoisted) for (const u of usersOf(id)) if (u.generation !== generation) evict(u, true);
    const loaded = path.isAbsolute(id) ? registry.get(id) : builtinCache.get(id);
    const isPackage = path.isAbsolute(id) && inPackage(id);
    const now = loaded !== undefined && loaded.state === States.kEvaluated
        && (api !== 'vi' ? !hoisted || loaded.generation === generation || loaded.kind === 'builtin' : loaded.kind === 'builtin' || (inPlace && !isPackage && loaded.generation === generation));
    let p;
    if (now) {
        p = loader.internals.evaluate(mock.module);
        if (p === undefined) change(loaded, mock);
        else p = p.then(() => change(loaded, mock));
    }
    mocks.set(id, mock);
    if (p !== undefined && state.current !== null) state.outside.pending.add({ promise: p });
    return p;
}
/// Changes a loaded module in place.
function change(loaded, mock) {
    const value = mock.module.exports;
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
    const keys = Object.keys(value);
    if (loaded.actual === undefined) {
        loaded.actual = copyOf(loader.internals.namespaceOf(loaded));
        undo.push([mock, () => { loaded.actual = undefined; }]);
    }
    if (loaded.kind === 'esm' || loaded.ns !== null) {
        const { ns } = loaded, before = new Map();
        for (const k of keys) {
            const own = Object.getOwnPropertyDescriptor(ns, k);
            if ((own === undefined && mock.api === 'vi') || (own !== undefined && !own.configurable)) continue;
            before.set(k, own);
            const v = value[k];
            Object.defineProperty(ns, k, { get: () => v, enumerable: true, configurable: true });
        }
        undo.push([mock, () => { for (const [k, own] of before) if (own === undefined) delete ns[k]; else Object.defineProperty(ns, k, own); }]);
    }
    if (loaded.kind === 'builtin') {
        const { exports } = loaded;
        // (The object itself is what pechka's own modules use: importers read a copy.)
        loaded.exports = typeof exports === 'function' ? exports : Object.assign(Object.create(Object.getPrototypeOf(exports), Object.getOwnPropertyDescriptors(exports)), value);
        undo.push([mock, () => { loaded.exports = exports; }]);
    } else if (loaded.kind !== 'esm' && loaded.exports !== null && typeof loaded.exports === 'object') {
        const { exports } = loaded, before = keys.map((k) => [k, Object.getOwnPropertyDescriptor(exports, k)]);
        Object.assign(exports, value);
        undo.push([mock, () => { for (const [k, own] of before) if (own === undefined) delete exports[k]; else Object.defineProperty(exports, k, own); }]);
    }
}
/// Takes a mock away; what had it is evaluated again at its next import.
function drop(id) {
    const mock = mocks.get(id);
    if (mock === undefined) return;
    mocks.delete(id);
    putBack((m) => m === mock);
    for (const u of [...mock.users].flatMap((m) => [m, ...usersOf(m.id)])) if (u.id !== state.currentFile) evict(u);
}
function putBack(which) {
    for (let i = undo.length; i-- > 0;) if (which(undo[i][0])) undo.splice(i, 1)[0][1]();
}
/// Modules are evaluated again at their next import; vi leaves packages alone.
function resetModules(vi) {
    for (const m of [...registry.values()]) if (m.id !== state.currentFile && !(vi && inPackage(m.id) && !isOwn(m))) evict(m, m.generation !== generation);
    if (!vi) for (const mock of mocks.values()) if (!mock.running) mock.reset();
}

state.afterPreload(() => { generation++; undo.length = 0; lost.clear(); });
state.atFileEnd(() => {
    const ofPreload = new Map();
    for (const [id, mock] of mocks) if (mock.preloaded) ofPreload.set(id, mock);
    putBack(() => true);
    const gone = new Set();
    for (const m of lost) { gone.add(m); for (const u of usersOf(m.id)) gone.add(u); }
    for (const m of gone) if (m.generation === generation) evict(m);
    for (const m of evicted) if (registry.get(m.id) === undefined && !gone.has(m)) { registry.set(m.id, m); Module._cache[m.id] = m; }
    evicted = [];
    lost.clear();
    for (const [m] of uses) if (registry.get(m.id) !== m && builtinCache.get(m.id) !== m) uses.delete(m);
    mocks.clear();
    for (const [id, mock] of ofPreload) mocks.set(id, mock);
    generation++;
});

// ---- hoisting ----
const kMayHoist = /\.\s*(?:mock|unmock|hoisted)\s*[<(]/;
const kHoisted = new Set(['mock', 'unmock', 'hoisted']);

/// The top-level calls of vi.mock(), vi.hoisted() and so on, as [start, end] of their statements; and the constants they use.
function hoistedSpans(source, code) {
    const names = new Set(['vi', 'vitest', 'jest']);
    for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:vitest|bun:test|@jest\/globals)['"]/g))
        for (const a of m[1].matchAll(/\b(vi|vitest|jest)\s+as\s+([\w$]+)/g)) names.add(a[2]);
    // The depth of brackets at each call.
    const re = /[([{]|[)\]}]|(?<![\w$.])([\w$]+)\s*\.\s*([\w$]+)\s*(?=[<(])|(?<![\w$.])(?:const|let)\s+([\w$]+)/g;
    const spans = [], constants = [];
    let depth = 0;
    const closing = (i) => { for (let d = 0; i < code.length; i++) { if ('([{'.includes(code[i])) d++; else if (')]}'.includes(code[i]) && --d === 0) return i + 1; } return code.length; };
    /// Where the arguments start: type arguments may be before them.
    const afterTypes = (i) => {
        if (code[i] === '<') for (let d = 0; i < code.length; i++) { if (code[i] === '<') d++; else if (code[i] === '>' && code[i - 1] !== '=' && --d === 0) { i++; break; } }
        return code.indexOf('(', i);
    };
    for (let m; (m = re.exec(code)) !== null;) {
        if (m[0] === '(' || m[0] === '[' || m[0] === '{') { depth++; continue; }
        if (m[0] === ')' || m[0] === ']' || m[0] === '}') { depth--; continue; }
        if (depth !== 0) continue;
        if (m[3] !== undefined) {
            const value = /^\s*(?::\s*[\w\s|]+)?=\s*(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.)*`|[-+]?[\d.][\w.]*|true|false|null|undefined)[ \t]*(?:;|(?=\n)|$)/.exec(source.slice(re.lastIndex));
            if (value !== null) constants.push([m.index, re.lastIndex + value[0].length, m[3]]);
            continue;
        }
        if (!names.has(m[1]) || !kHoisted.has(m[2])) continue;
        const before = /(?:^|[;\n}])[ \t]*((?:export\s+)?(?:const|let|var)\s+[^;=]*=\s*)?(await\s+)?$/.exec(code.slice(0, m.index));
        if (before === null || (m[2] !== 'hoisted' && before[1] !== undefined)) continue;
        const start = m.index - (before[1] || '').length - (before[2] || '').length;
        let end = closing(afterTypes(m.index + m[0].length));
        for (let more; (more = /^\s*\.\s*[\w$]+\s*(?=\()/.exec(code.slice(end))) !== null;) end = closing(end + more[0].length);
        const rest = /^[ \t]*(?:as\s+[^;\n]*)?;?/.exec(code.slice(end));
        end += rest[0].length;
        spans.push([start, end, m[1]]);
        re.lastIndex = end;
    }
    if (spans.length !== 0) {
        // A constant that one of them names goes with them.
        for (const [from, to, name] of constants) if (spans.some(([a, b]) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(source.slice(a, b)))) spans.push([from, to]);
        spans.sort((a, b) => a[0] - b[0]);
    }
    return spans;
}
/// Code on one line: no comments, and a semicolon where the end of a line stands for one.
function onOneLine(source, code) {
    let out = '';
    for (let i = 0; i < source.length;) {
        if (code[i] === source[i] && source[i] !== '\n') { out += source[i++]; continue; }
        if (source[i] === '\n') {
            const last = /(\S)\s*$/.exec(out), next = /\S+/.exec(code.slice(i)) || [''];
            const isHead = last && last[1] === ')' && /(?:^|[^\w$.])(?:if|for|while|with)\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*$/.test(out);
            const ends = last && /[\w$)\]}'"`]/.test(last[1]) && !isHead && !/(?:^|[^\w$.])(?:else|do|const|let|var|new|typeof|await|async|case|in|of|instanceof|extends)\s*$/.test(out);
            out += ends && /^[\w$'"`{@#]/.test(next[0] || source[i + 1]) && !(last[1] === '}' ? /^(?:else|catch|finally|while|instanceof|in|of|as|satisfies)\b/ : /^(?:instanceof|in|of|as|satisfies)\b/).test(next[0]) ? ';' : ' ';
            i++;
            continue;
        }
        // A string, a template, a comment or a regular expression.
        let end = i;
        while (end < source.length && code[end] === ' ' && source[end] !== '\n') end++;
        if (source.startsWith('//', i)) { i = end; continue; }
        if (source.startsWith('/*', i)) { i = source.indexOf('*/', i) + 2; out += ' '; continue; }
        if (source[i] === '`') while (end < source.length && (code[end] === ' ' || code[end] === '\n') && source[end - 1] !== '`') end++;
        if (end === i) end++;
        out += source.slice(i, end).replace(/\n/g, '\\n');
        i = end;
    }
    return out;
}
const blank = (s) => s.replace(/[^\n]/g, ' ');

/// The source of a file with its hoisted calls first; `lazy` when its imports have to wait for them. `testFile`: a file of
/// vitest imports one module after the other also without such a call.
function hoist(source, filename, isModule) {
    if (inPackage(filename)) return null;
    // vi.mock(import('./m')): the module by its name.
    if (/\b(?:un)?mock\s*\(\s*import\s*\(/i.test(source))
        source = source.replace(/(\.\s*(?:do)?(?:un)?mock\s*\(\s*)import\s*\(\s*((['"])[^'"\n]*\3)\s*\)/gi, (m, head, name) => head + name + ' '.repeat(m.length - head.length - name.length));
    const isTest = filename === state.currentFile || state.preloading;
    const inTurn = isTest && (state.vitestGlobals || /\bfrom\s*(['"])vitest\1/.test(source));
    const may = kMayHoist.test(source);
    if (!may && !inTurn) return { source, lazy: false };
    const code = mask(source), spans = may ? hoistedSpans(source, code) : [];
    if (spans.length === 0 && !inTurn) return { source, lazy: false };
    const esm = isModule(source);
    const link = esm ? `await import.meta.${kLink}();` : '';
    // After the comments at the top: the JSX settings may be in one.
    const start = /^(?:#![^\n]*(?:\n|$))?(?:\s*(?:\/\/[^\n]*(?:\n|$)|\/\*[^]*?\*\/))*/.exec(source)[0].length;
    if (spans.length === 0) return { source: esm ? source.slice(0, start) + link + source.slice(start) : source, lazy: esm };
    // Nothing but imports and these calls before the end of the last one: the calls stay where they are.
    const last = spans[spans.length - 1][1];
    let rest = source.slice(start, last);
    for (const [a, b] of spans) rest = rest.slice(0, a - start) + blank(rest.slice(a - start, b - start)) + rest.slice(b - start);
    rest = rest.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, blank).replace(/\bimport\s+(?:[^'"();]*?\sfrom\s*)?(['"])[^'"\n]*\1(?:\s*with\s*\{[^}]*\})?/g, blank).replace(/^\s*(['"])use strict\1/, blank);
    if (/^[\s;]*$/.test(rest)) return { source: source.slice(0, last) + ';' + link + source.slice(last), lazy: esm };
    let out = source, moved = '';
    for (const [a, b, name] of spans) {
        const text = onOneLine(source.slice(a, b), code.slice(a, b)) + ';';
        // (In a CommonJS file `jest` is a constant of its own, which has no value yet.)
        moved += esm || name === undefined ? text : text.replace(name, () => `require(${/\brequire\s*\(\s*(['"])vitest\1/.test(source) ? '"vitest"' : '"bun:test"'}).${name === 'jest' ? 'jest' : 'vi'}`);
        out = out.slice(0, a) + blank(out.slice(a, b)) + out.slice(b);
    }
    return { source: out.slice(0, start) + moved + link + out.slice(start), lazy: esm };
}

/// The imports of a file with hoisted calls that wait: their namespaces read the module once it is there.
function lazyDeps(m, link) {
    const fixed = new Set([...m.info.exports.map((e) => e.request), ...m.info.stars]);
    const waits = [];
    m.deps = m.info.requests.map((r, i) => {
        if (fixed.has(i) || kModules.has(r.specifier) || r.type || r.phase) return link(r);
        const dep = new Module(r.specifier, null);
        dep.kind = 'phase';
        dep.state = States.kEvaluated;
        let ns = null;
        const now = () => { if (ns === null) throw new ReferenceError(`Cannot access '${r.specifier}' before it is imported`); return ns; };
        dep.ns = new Proxy(Object.create(null), {
            get: (t, key) => now()[key], set: (t, key, v) => Reflect.set(now(), key, v), has: (t, key) => key in now(), deleteProperty: (t, key) => delete now()[key],
            defineProperty: (t, key, d) => Reflect.defineProperty(now(), key, { ...d, configurable: true }), ownKeys: () => Reflect.ownKeys(now()),
            getOwnPropertyDescriptor(t, key) { const d = Reflect.getOwnPropertyDescriptor(now(), key); return d && { ...d, configurable: true }; },
        });
        waits.push([r, (value) => { ns = value; }]);
        return dep;
    });
    m.hoistedImports = async () => {
        for (const [r, set] of waits) {
            const dep = link(r);
            const p = loader.internals.evaluate(dep);
            if (p) await p;
            set(loader.internals.seenBy(dep));
        }
    };
}

/// import.meta.env in a test: process.env, and Vite's names.
let env;
function metaEnv() {
    const production = process.env.NODE_ENV === 'production';
    const vite = { MODE: () => 'test', DEV: () => !production, PROD: () => production, SSR: () => typeof document === 'undefined', BASE_URL: () => '/' };
    return env = env || new Proxy(process.env, {
        get(t, key) {
            const v = process.env[key];
            if (!Object.hasOwn(vite, key)) return v;
            return v === undefined ? vite[key]() : key === 'DEV' || key === 'PROD' || key === 'SSR' ? v !== '' : v;
        },
        has: (t, key) => key in process.env || Object.hasOwn(vite, key),
    });
}

loader.setMocking({ find, virtual, used, required, namesOf, hoist, lazyDeps, metaEnv, importing(p) { imports.add(p); p.then(() => imports.delete(p), () => imports.delete(p)); } });

/// Waits until no import() is left.
async function dynamicImportSettled() {
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    await turn();
    while (imports.size !== 0) { await Promise.allSettled(imports); await turn(); }
}

const own = (specifier) => idOf(specifier, caller());
module.exports = {
    setMock, resetModules, dynamicImportSettled,
    unmock(specifier) { drop(own(specifier)); },
    importActual: (specifier) => importReal(own(specifier)),
    requireActual(specifier) {
        const m = realModule(own(specifier));
        if (loader.internals.evaluate(m)) throw new Error(`require() cannot load ${JSON.stringify(specifier)}: it awaits at its top level`);
        return m.kind === 'esm' ? m.actual || m.ns : m.exports;
    },
    async importMock(specifier, vitest) {
        const id = own(specifier), mock = mocks.get(id) || Object.assign(new Mock(id, 'vi', null, false, vitest), { specifier });
        await loader.internals.evaluate(mock.module);
        return mock.module.seen;
    },
    requireMock(specifier) {
        const id = own(specifier);
        return required(mocks.get(id) || Object.assign(new Mock(id, 'jest', null, false, null), { specifier }));
    },
    createMockFromModule(specifier) { return mocked(own(specifier), false, null); },
};
