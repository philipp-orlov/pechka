// The bundler (match-bun.md T14-10, T14-15 in part): `Bun.build`, `pechka build`, and `Bun.Transpiler`.
//
// Each file is printed by the engine (`native.transpile`, libscript's script/transpile.hpp) as one function, as the
// engine itself runs a module: an ES module takes a host object and the namespace object of each import, and reads an
// imported name as a property of it, so bindings stay live; a CommonJS module takes exports, require, module,
// __filename and __dirname. The bundle holds these functions and a small runtime that links and runs them in the
// order of ES modules (the same rules as js/internal/loader.js). `define` replaces global reads (`process.env.NODE_ENV`
// is "development" by default, as in Bun). Tree shaking is by the module and by the statement
// (`applyShake`; the native code decides). Not done yet: scope hoisting, code splitting, source maps, plugins, CSS and
// HTML entries.
'use strict';

const path = require('node/path');
const fs = require('node/fs');
const loader = require('internal/loader');

const kScriptParams = ['exports', 'require', 'module', '__filename', '__dirname'];
const kTs = new Set(['.ts', '.mts', '.cts', '.tsx']);
const kCode = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx']);
const kText = new Set(['.txt']);
const kLeafStart = ['.json', '.toml', '.yaml', '.yml'];
const kFile = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.otf',
    '.eot', '.mp3', '.mp4', '.webm', '.wav', '.ogg', '.wasm', '.pdf', '.bin']);
/// What the bundler makes a module of itself (not printed): `add` below.
const kLeaves = [...kLeafStart, ...kText, ...kFile];
const kBrowserConditions = new Set(['browser', 'import', 'module', 'default']);
const kBrowserRequireConditions = new Set(['browser', 'require', 'module', 'default']);

// ---- the runtime in each bundle ----
// defs[i] = [kind (0 ES module, 1 CommonJS), fn, 0, deps (per request: a module index, or an external's specifier),
// exports (flat: name, request (-1 local), import name), stars, imports (the request of each import binding),
// isAsync, map (specifier -> dep, for require() and import())]. `external(spec, asNamespace)` gives an external module.
// Tree shaking (`shake`) leaves modules out: a dep that is left out is null, and a module that only passes exports
// on has no fn.
// The result runs module `i` and gives its namespace object, or a promise of it when a module awaits at its top level.
const kRuntime = `function __pechkaRuntime(defs, external, meta) {
  var recs = [], hasOwn = Object.prototype.hasOwnProperty, nothing = null;
  defs.forEach(function (d) { for (var k = 3; k < 7; k++) d[k] = d[k] || []; d[8] = d[8] || {}; });
  // __filename and __dirname of every module: the bundle's own.
  var file = meta.path || meta.filename || "", dir = meta.dir || meta.dirname || "";
  function emptyNs() {
    var ns = Object.create(null);
    Object.defineProperty(ns, Symbol.toStringTag, { value: "Module" });
    return ns;
  }
  function toNs(value) {
    var ns = emptyNs(), interop = value && value.__esModule && hasOwn.call(value, "default");
    Object.defineProperty(ns, "default", { get: function () { return interop ? value.default : value; }, enumerable: true });
    if (value !== null && (typeof value === "object" || typeof value === "function"))
      Object.keys(value).forEach(function (k) {
        if (k !== "default") Object.defineProperty(ns, k, { get: function () { return value[k]; }, enumerable: true });
      });
    return ns;
  }
  // The keys of a namespace object are in the order of their code units.
  function sortNs(ns) {
    var keys = Object.keys(ns), k = 1;
    while (k < keys.length && keys[k - 1] < keys[k]) k++;
    if (k < keys.length) keys.sort().forEach(function (key) {
      var d = Object.getOwnPropertyDescriptor(ns, key);
      delete ns[key];
      Object.defineProperty(ns, key, d);
    });
  }
  function names(dep, seen) {
    if (typeof dep === "string") { var e = external(dep, true); return e ? Object.keys(e) : []; }
    if (seen.has(dep)) return [];
    seen.add(dep);
    var d = defs[dep];
    if (d[0] !== 0) { var ex = run(dep).exports; return ex !== null && (typeof ex === "object" || typeof ex === "function") ? Object.keys(ex) : []; }
    var out = [];
    for (var k = 0; k < d[4].length; k += 3) out.push(d[4][k]);
    d[5].forEach(function (s) { names(d[3][s], seen).forEach(function (n) { if (n !== "default") out.push(n); }); });
    return out;
  }
  function record(i) {
    var r = recs[i];
    if (r) return r;
    var d = defs[i];
    r = recs[i] = { d: d, state: 0, module: { exports: {} }, ns: null, promise: null, error: null };
    Object.defineProperty(r, "exports", { get: function () { return r.module.exports; } });
    if (d[0] === 0) {
      var ns = r.ns = emptyNs();
      for (var k = 0; k < d[4].length; k += 3) {
        if (d[4][k + 1] < 0) continue;
        (function (name, dep, from) {
          Object.defineProperty(ns, name, { get: from === "*" ? function () { return nsOf(dep); } : function () { return nsOf(dep)[from]; }, enumerable: true, configurable: true });
        })(d[4][k], d[3][d[4][k + 1]], d[4][k + 2]);
      }
      d[5].forEach(function (s) {
        var dep = d[3][s];
        names(dep, new Set([i])).forEach(function (n) {
          if (n !== "default" && !hasOwn.call(ns, n))
            Object.defineProperty(ns, n, { get: function () { return nsOf(dep)[n]; }, enumerable: true, configurable: true });
        });
      });
      sortNs(ns);
    }
    return r;
  }
  function nsOf(dep) {
    if (typeof dep === "string") return external(dep, true);
    if (dep === null) return nothing || (nothing = emptyNs());
    var r = record(dep);
    if (r.ns) return r.ns;
    if (r.state === 0) evaluate(dep);
    var ns = toNs(r.exports);
    if (r.state === 2) r.ns = ns;
    return ns;
  }
  function run(i) {
    var r = record(i);
    if (r.state === 0) evaluate(i);
    return r;
  }
  function host(i) {
    var d = defs[i], r = recs[i];
    return {
      export: function (list) {
        for (var k = 0; k < list.length; k += 2) Object.defineProperty(r.ns, list[k], { get: list[k + 1], enumerable: true, configurable: true });
        sortNs(r.ns);
      },
      import: function (spec) {
        var dep = hasOwn.call(d[8], spec) ? d[8][spec] : String(spec);
        if (typeof dep === "string") return external(dep, true, true);
        return new Promise(function (resolve, reject) {
          try {
            var p = evaluate(dep);
            if (p) p.then(function () { resolve(nsOf(dep)); }, reject); else resolve(nsOf(dep));
          } catch (e) { reject(e); }
        });
      },
      meta: meta,
      require: requireFor(i),
      module: undefined,
      exports: undefined,
      __filename: file,
      __dirname: dir,
    };
  }
  function requireFor(i) {
    var d = defs[i];
    var require = function (spec) {
      var dep = hasOwn.call(d[8], spec) ? d[8][spec] : String(spec);
      if (typeof dep === "string") return external(dep, false);
      var r = record(dep);
      if (r.d[0] === 0) {
        if (evaluate(dep)) throw new Error("require() cannot be used on an ESM graph with top-level await. Use import() instead.");
        return r.ns;
      }
      if (r.state === 0) evaluate(dep);
      return r.exports;
    };
    require.resolve = function (spec) { return spec; };
    return require;
  }
  function evaluate(i) {
    var r = record(i), d = r.d;
    if (r.state === 2) return r.promise || undefined;
    if (r.state === 3) throw r.error;
    if (r.state === 1) return undefined;
    r.state = 1;
    try {
      if (d[0] === 1) {
        // module.exports is read where it is when asked: a module in a cycle sees what the other set so far.
        var module = r.module = { exports: r.module.exports, filename: file, loaded: false };
        d[1].call(module.exports, module.exports, requireFor(i), module, file, dir, host(i));
        module.loaded = true;
        r.state = 2;
        return undefined;
      }
      var pending = null;
      d[3].forEach(function (dep) {
        if (typeof dep !== "number") return;
        var p = evaluate(dep);
        if (p) (pending || (pending = [])).push(p);
      });
      var go = function () {
        if (!d[1]) { r.state = 2; return undefined; }
        var args = [host(i)];
        d[6].forEach(function (req) { args.push(nsOf(d[3][req])); });
        var res = d[1].apply(undefined, args);
        if (d[7]) return res.then(function () { r.state = 2; }, function (e) { r.state = 3; r.error = e; throw e; });
        r.state = 2;
        return undefined;
      };
      if (pending) return r.promise = Promise.all(pending).then(go);
      var p = go();
      if (p) return r.promise = p;
      return undefined;
    } catch (e) {
      r.state = 3;
      r.error = e;
      throw e;
    }
  }
  return function (i) {
    var p = evaluate(i);
    return p ? p.then(function () { return nsOf(i); }) : nsOf(i);
  };
}`;

// ---- errors and messages, as Bun gives them ----
class BuildMessage {
    constructor(message, level, position) {
        this.message = message;
        this.level = level || 'error';
        this.position = position || null;
        this.name = 'BuildMessage';
    }
    toString() { return `${this.name}: ${this.message}`; }
}

/// A specifier that does not resolve, as Bun reports it.
class ResolveMessage extends BuildMessage {
    constructor(message, specifier, referrer, importKind) {
        super(message, 'error', { file: referrer });
        this.name = 'ResolveMessage';
        this.specifier = specifier;
        this.referrer = referrer;
        this.importKind = importKind;
    }
}

function isExternal(spec, externals) {
    for (const e of externals) {
        if (e === spec) return true;
        if (e.includes('*')) {
            const re = new RegExp('^' + e.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
            if (re.test(spec)) return true;
        } else if (spec.startsWith(e + '/')) {
            return true;
        }
    }
    return false;
}

function jsonCode(source, file, minify) {
    let value;
    try { value = JSON.parse(source); } catch (e) { throw new BuildMessage(`${file}: ${e.message}`); }
    return minify ? JSON.stringify(value) : JSON.stringify(value, null, 2).replace(/\n/g, '\n  ');
}

/// One bundle: the graph from `entry`, its modules printed, the runtime. Throws an array of BuildMessages.
function bundleOne(entry, o, assets) {
    const mods = [];
    const byFile = new Map();
    const errors = [];
    const pending = [];  // code files not printed yet
    let verdicts = null;  // of tree shaking, when the native walk gave them
    const browser = o.target === 'browser';
    const conditionsFor = (esm) => (browser ? (esm ? kBrowserConditions : kBrowserRequireConditions) : undefined);
    const production = o.minify || process.env.NODE_ENV === 'production';

    // What a specifier resolves to depends only on the directory it is written in, and on import or require: a
    // bundle asks the same of one directory many times (half of the 1,089 resolutions of a 373-module bundle).
    const resolved = new Map();
    // `optional`: a require() only inside try or catch blocks; one that does not resolve is left for the run, as Bun.
    function resolveDep(spec, from, esm, optional) {
        if (isExternal(spec, o.external)) return spec;
        const key = (esm ? 'i' : 'r') + from.slice(0, from.lastIndexOf('/')) + '\0' + spec;
        let file = resolved.get(key);
        if (file !== undefined) return file.startsWith('/') ? add(file) : file;
        try {
            file = loader.resolve(spec, from, esm, conditionsFor(esm));
            resolved.set(key, file);
        } catch {
            if (optional) return spec;
            const pkg = !spec.startsWith('.') && !spec.startsWith('/');
            errors.push(new ResolveMessage(`Could not resolve: "${spec}"${pkg ? '. Maybe you need to "bun install"?' : ''}`, spec, from,
                esm ? 'import-statement' : 'require-call'));
            return spec;
        }
        if (!file.startsWith('/')) return file.startsWith('node:') || !file.includes(':') ? file : file;  // a builtin
        return add(file);
    }

    function add(file) {
        if (byFile.has(file)) return byFile.get(file);
        const index = mods.length;
        const m = { file, index, kind: 1, code: '', deps: [], exports: [], stars: [], imports: [], isAsync: false, map: {} };
        byFile.set(file, index);
        mods.push(m);
        const ext = path.extname(file).toLowerCase();
        if (ext === '.json') {
            m.code = `function (exports, require, module) {\n  module.exports = ${jsonCode(fs.readFileSync(file, 'utf8'), file, o.minify)};\n}`;
            return index;
        }
        if (ext === '.toml' || ext === '.yaml' || ext === '.yml') {
            // Parsed now: the bundle holds the value as JSON.
            let value;
            try { value = require(ext === '.toml' ? 'bun/toml' : 'bun/yaml').parse(fs.readFileSync(file, 'utf8')); } catch (e) {
                errors.push(new BuildMessage(`${file}: ${e.message}`, 'error', { file }));
                return index;
            }
            m.code = `function (exports, require, module) {\n  module.exports = ${jsonCode(JSON.stringify(value === undefined ? null : value), file, o.minify)};\n}`;
            return index;
        }
        if (kText.has(ext)) {
            m.code = `function (exports, require, module) {\n  module.exports = ${JSON.stringify(fs.readFileSync(file, 'utf8'))};\n}`;
            return index;
        }
        if (kFile.has(ext) || (!kCode.has(ext) && o.loader[ext] === 'file')) {
            // The file is copied next to the bundle; the import is its path there.
            const bytes = fs.readFileSync(file);
            const hash = Bun.hash(bytes).toString(36).slice(0, 8);
            const name = `${path.basename(file, ext)}-${hash}${ext}`;
            assets.push({ name, bytes, file });
            m.code = `function (exports, require, module) {\n  module.exports = ${JSON.stringify((o.publicPath || './') + name)};\n}`;
            return index;
        }
        if (!kCode.has(ext) && o.loader[ext] !== 'js' && o.loader[ext] !== 'ts') {
            errors.push(new BuildMessage(`No loader is configured for "${ext}" files: ${path.relative(process.cwd(), file)}`, 'error', { file }));
            return index;
        }
        // Read and printed with others, on many threads (`flush`).
        let prefix = '';
        if (ext === '.jsx' || ext === '.tsx') {
            prefix = loader.jsxPragmaFor(path.dirname(file));
            if (!production) prefix += '/* @jsxDev */';
        }
        m.pending = [file, kTs.has(ext) || o.loader[ext] === 'ts', prefix];
        pending.push(m);
        return index;
    }

    /// The pending files, printed at once; their dependencies make the next round.
    function flush() {
        const batch = pending.splice(0);
        const results = native.transpileFiles(batch.map((m) => m.pending), o.minify, kScriptParams, o.defines);
        for (let k = 0; k < batch.length; k++) {
            const m = batch[k], t = results[k];
            m.pending = null;
            if (t.error !== undefined) {
                errors.push(new BuildMessage(String(t.error), 'error', { file: m.file }));
                continue;
            }
            m.code = t.code;  // the number of the printed code in the native (`native.bundleJoin` puts it in place)
            m.kind = t.isModule ? 0 : 1;
            m.isAsync = t.isAsync;
            for (const e of t.exports) m.exports.push(e.name, e.request, e.importName);
            m.stars = t.stars;
            m.imports = t.imports.map((i) => i.request);
            // (Only an ES module is ever left out. A package.json inside a package that only gives the folder's "type"
            // does not speak for the package.)
            let scope = t.isModule ? loader.packageScope(path.dirname(m.file)) : null;
            while (scope !== null && !('sideEffects' in scope[1]) && !('name' in scope[1]) && scope[0] !== '/') scope = loader.packageScope(path.dirname(scope[0]));
            m.pure = scope !== null && scope[1].sideEffects === false;
            m.deps = t.requests.map((r) => resolveDep(r.specifier, m.file, true));
            for (const spec of t.requires) m.map[spec] = resolveDep(spec, m.file, false, t.optionalRequires.includes(spec));
            for (const spec of t.dynamicImports) m.map[spec] = resolveDep(spec, m.file, true);
        }
    }

    /// The graph as the native walked it (`native.bundleGraph`), in the same order: code modules as `flush` makes
    /// them, the other files through `add`. False when the native gave up: the walk is then done here.
    function fromGraph() {
        if (Object.keys(o.loader).length || process.env.NODE_PATH) return false;
        const graph = native.bundleGraph(entry, {
            minify: o.minify, scriptParams: kScriptParams, defines: o.defines,
            importConditions: [...(conditionsFor(true) || loader.conditionsFor(true))],
            requireConditions: [...(conditionsFor(false) || loader.conditionsFor(false))],
            external: o.external, nodeBuiltins: loader.builtinModules, bunBuiltins: loader.bunBuiltinNames,
            leaves: kLeaves, production, cwd: process.cwd(), root: o.root,
        });
        if (graph === null) return false;
        verdicts = [];
        for (let i = 0; i < graph.length; i++) {
            const g = graph[i];
            if (g === null) {  // left out
                mods.push(null);
                verdicts.push(null);
                continue;
            }
            verdicts.push(g[g.length - 1]);
            if (g[1]) {
                add(g[0]);
                mods[i].name = g[2];
                continue;
            }
            const m = { file: g[0], index: i, kind: g[3] ? 0 : 1, code: g[2], deps: g[8], exports: g[5], stars: g[6], imports: g[7],
                isAsync: g[4], map: {}, name: g[13] };
            byFile.set(m.file, i);
            mods.push(m);
            for (let k = 0; k < g[9].length; k++) m.map[g[9][k]] = g[10][k];
            for (let k = 0; k < g[11].length; k++) m.map[g[11][k]] = g[12][k];
        }
        return true;
    }

    if (!fromGraph()) {
        loader.listDirectories(true);
        try {
            add(entry);
            while (pending.length) flush();
        } finally {
            loader.listDirectories(false);
        }
    }
    if (errors.length) throw errors;
    if (verdicts === null) {
        verdicts = native.bundleShake(mods.map((m) => [m.kind === 0, m.pure === true, m.deps, m.exports, m.stars,
            Object.values(m.map), typeof m.code === 'number' ? m.code : null]));
    }
    return applyShake(mods, verdicts);
}

/// What tree shaking leaves of `mods` (src/native/bundle_graph.cpp `shake`): the modules that stay, numbered again.
/// A verdict is [run, exports, stars, deps], or null for a module that is left out: a module that does not run only
/// passes exports on and has no code; `exports` are the places in `m.exports` of those that stay; `deps` says for each
/// request whether the module still loads it.
function applyShake(mods, verdicts) {
    const number = [], out = [];
    for (let i = 0; i < mods.length; i++) number.push(verdicts[i] === null ? null : out.push(mods[i]) - 1);
    const dep = (d) => (typeof d === 'number' ? number[d] : d);
    for (let i = 0; i < mods.length; i++) {
        const v = verdicts[i];
        if (v === null) continue;
        const m = mods[i];
        m.index = number[i];
        const exports = [];
        for (const k of v[1]) exports.push(m.exports[3 * k], m.exports[3 * k + 1], m.exports[3 * k + 2]);
        m.exports = exports;
        m.stars = v[2];
        m.deps = m.deps.map((d, r) => (v[3][r] ? dep(d) : null));
        if (v[0]) {
            for (const k of Object.keys(m.map)) m.map[k] = dep(m.map[k]);
        } else {
            m.code = null;
            m.imports = [];
            m.isAsync = false;
            m.map = {};
        }
    }
    return out;
}

/// The names `mods[0]` exports, known before it runs (an ES module's, with those of `export *`).
function entryExportNames(mods) {
    const seen = new Set();
    const names = (i) => {
        if (seen.has(i)) return [];
        seen.add(i);
        const m = mods[i];
        if (m.kind !== 0) return [];
        const out = [];
        for (let k = 0; k < m.exports.length; k += 3) out.push(m.exports[k]);
        for (const s of m.stars) if (typeof m.deps[s] === 'number') for (const n of names(m.deps[s])) if (n !== 'default') out.push(n);
        return out;
    };
    return [...new Set(names(0))];
}

function quoteName(n) { return /^[A-Za-z_$][\w$]*$/.test(n) ? n : JSON.stringify(n); }

/// The text of the bundle for `mods`.
function emit(mods, o) {
    const nl = o.minify ? '' : '\n';
    const externalsImported = new Set();
    const externalsRequired = new Set();
    for (const m of mods) {
        for (const d of m.deps) if (typeof d === 'string') externalsImported.add(d);
        for (const k of Object.keys(m.map)) if (typeof m.map[k] === 'string') externalsRequired.add(m.map[k]);
    }
    // The pieces of the bundle: text made here, and the numbers of the codes the native printed and keeps.
    const parts = [];
    let out = o.target === 'bun' ? '// @bun\n' : '';
    const esm = o.format === 'esm';
    const ext = [...externalsImported];
    if (esm) ext.forEach((spec, k) => { out += `import * as __ext${k} from ${JSON.stringify(spec)};${nl}`; });
    const table = ext.map((spec, k) => `${JSON.stringify(spec)}: ${esm ? `__ext${k}` : 'null'}`).join(', ');
    // An ES bundle finds a require() where it runs: Bun's and pechka's import.meta.require, or Node's createRequire.
    const req = !esm ? 'require' : !externalsRequired.size ? 'null'
        : 'import.meta.require || (typeof process === "object" && process.getBuiltinModule ? process.getBuiltinModule("module").createRequire(import.meta.url) : null)';
    out += minifyRuntime() + nl;  // (not the program's code: as short as it can be in every bundle)
    out += `var __externals = { ${table} }, __require = ${req};${nl}`;
    out += 'function __external(spec, asNamespace, dynamic) {' + nl +
        '  if (dynamic) return import(spec);' + nl +
        '  var ns = Object.prototype.hasOwnProperty.call(__externals, spec) ? __externals[spec] : null;' + nl +
        '  if (ns && asNamespace) return ns;' + nl +
        '  if (!__require) throw new Error("Cannot load the external module \\"" + spec + "\\" here");' + nl +
        '  var value = __require(spec);' + nl +
        '  if (!asNamespace) return ns && ns["module.exports"] !== undefined ? ns["module.exports"] : value;' + nl +
        '  var out = Object.create(null);' + nl +
        '  Object.defineProperty(out, "default", { value: value, enumerable: true });' + nl +
        '  if (value && typeof value === "object") Object.keys(value).forEach(function (k) { if (k !== "default") out[k] = value[k]; });' + nl +
        '  return __externals[spec] = out;' + nl +
        '}' + nl;
    out += `var __modules = [${nl}`;
    for (const m of mods) {
        if (m.name === undefined) {
            const rel = path.relative(process.cwd(), m.file);
            m.name = rel.startsWith('../') ? path.relative(o.root, m.file) : rel;
        }
        if (!o.minify) out += `// ${m.name}\n`;
        const map = JSON.stringify(m.map);
        out += `[${m.kind}, `;
        if (typeof m.code === 'number') {
            parts.push(out, m.code);
            out = '';
        } else if (m.code === null) {
            out += 'null';
        } else {
            out += m.code;
        }
        // (The lists and marks that are empty at the end are left out: the runtime fills them in.)
        const rest = [JSON.stringify(m.deps), JSON.stringify(m.exports), JSON.stringify(m.stars), JSON.stringify(m.imports), m.isAsync ? '1' : '0', map];
        while (rest.length && ['[]', '0', '{}'].includes(rest[rest.length - 1])) rest.pop();
        out += `, 0${rest.map((r) => ', ' + r).join('')}],${nl}`;
    }
    out += `];${nl}`;
    const metaExpr = esm ? 'import.meta' : o.format === 'cjs' ? '{ url: require("url").pathToFileURL(__filename).href, path: __filename, dir: __dirname }'
        : '{ url: typeof document !== "undefined" && document.currentScript ? document.currentScript.src : "" }';
    const anyAsync = mods.some((m) => m.isAsync);
    const runExpr = `__pechkaRuntime(__modules, __external, ${metaExpr})(0)`;
    if (esm) {
        out += `var __entry = ${anyAsync ? 'await ' : ''}${runExpr};${nl}`;
        const names = entryExportNames(mods);
        if (names.length) {
            const list = names.map((n, k) => `__exp${k} as ${quoteName(n)}`);
            out += `var ${names.map((n, k) => `__exp${k} = __entry[${JSON.stringify(n)}]`).join(', ')};${nl}`;
            out += `export { ${list.join(', ')} };${nl}`;
        }
    } else if (o.format === 'cjs') {
        out += `module.exports = ${runExpr};${nl}`;
    } else {
        parts.unshift(`(() => {${nl}`);
        out += `${runExpr};${nl}})();${nl}`;
    }
    parts.push(out);
    return native.bundleJoin(parts);
}

let minifiedRuntime = null;
function minifyRuntime() {
    if (minifiedRuntime === null) minifiedRuntime = native.transpile(kRuntime, 'runtime.js', false, false, true, null).code;
    return minifiedRuntime;
}

function normalizeOptions(options) {
    const o = options || {};
    if (!Array.isArray(o.entrypoints) || o.entrypoints.length === 0) throw new TypeError('Expected entrypoints to be an array of strings');
    const target = o.target || 'browser';
    if (!['browser', 'bun', 'node'].includes(target)) throw new TypeError(`Invalid target "${target}"`);
    const format = o.format || 'esm';
    if (!['esm', 'cjs', 'iife'].includes(format)) throw new TypeError(`Invalid format "${format}"`);
    const minify = typeof o.minify === 'object' && o.minify !== null ? Boolean(o.minify.whitespace) : Boolean(o.minify);
    const entries = o.entrypoints.map((e) => path.resolve(String(e)));
    const root = o.root ? path.resolve(o.root) : commonDir(entries);
    return {
        entries, root, target, format, minify,
        outdir: o.outdir ? path.resolve(o.outdir) : null,
        external: Array.isArray(o.external) ? o.external.map(String) : [],
        naming: typeof o.naming === 'string' ? o.naming : (o.naming && o.naming.entry) || '[dir]/[name].[ext]',
        publicPath: o.publicPath || '',
        loader: o.loader || {},
        throw: o.throw !== false,
        defines: definesOf(o.define),
    };
}

/// The defines as the printer takes them, [name, text, ...]: `process.env.NODE_ENV` is "development" unless given or
/// NODE_ENV is production (as Bun).
function definesOf(define) {
    const out = [];
    const given = define && typeof define === 'object' ? define : {};
    for (const k of Object.keys(given)) out.push(k, String(given[k]));
    if (!('process.env.NODE_ENV' in given)) out.push('process.env.NODE_ENV', JSON.stringify(process.env.NODE_ENV === 'production' ? 'production' : 'development'));
    return out;
}

function commonDir(files) {
    let dir = path.dirname(files[0]);
    for (const f of files.slice(1)) {
        while (!(f + '/').startsWith(dir === '/' ? '/' : dir + '/')) dir = path.dirname(dir);
    }
    return dir;
}

function outputName(o, entry) {
    const rel = path.relative(o.root, entry);
    const dir = path.dirname(rel);
    const name = path.basename(rel, path.extname(rel));
    let out = o.naming.replace('[dir]', dir === '.' ? '' : dir).replace('[name]', name).replace('[ext]', 'js');
    out = out.replace(/^\/+/, '').replace(/\/+/g, '/');
    return out;
}

/// The work of `Bun.build`: { outputs: [{ path, bytes, kind, loader }], logs, modules }.
function run(o) {
    const outputs = [];
    const logs = [];
    let modules = 0;
    const assets = [];
    for (const entry of o.entries) {
        if (!fs.existsSync(entry)) {
            logs.push(new BuildMessage(`ModuleNotFound resolving "${path.relative(process.cwd(), entry).startsWith('..') ? entry : './' + path.relative(process.cwd(), entry)}" (entry point)`, 'error'));
            continue;
        }
        try {
            const mods = bundleOne(entry, o, assets);
            modules += mods.length;
            outputs.push({ path: outputName(o, entry), bytes: emit(mods, o), kind: 'entry-point', loader: kTs.has(path.extname(entry)) ? path.extname(entry).slice(1) : 'js' });
        } catch (e) {
            if (Array.isArray(e)) logs.push(...e);
            else if (e instanceof BuildMessage) logs.push(e);
            else throw e;
        }
    }
    for (const a of assets) outputs.push({ path: a.name, bytes: a.bytes, kind: 'asset', loader: 'file' });
    return { outputs, logs, modules };
}

const kArtifact = Symbol('artifact');
class BuildArtifact extends Blob {
    constructor(out, fullPath) {
        super([out.bytes], { type: out.kind === 'asset' ? 'application/octet-stream' : 'text/javascript;charset=utf-8' });
        this[kArtifact] = {
            path: fullPath, kind: out.kind, loader: out.loader,
            hash: out.kind === 'asset' ? null : Bun.hash(out.bytes).toString(16).slice(0, 8),
        };
    }
    get path() { return this[kArtifact].path; }
    get kind() { return this[kArtifact].kind; }
    get loader() { return this[kArtifact].loader; }
    get hash() { return this[kArtifact].hash; }
    get sourcemap() { return null; }
}

function write(o, result) {
    for (const out of result.outputs) {
        const full = path.join(o.outdir, out.path);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, out.bytes);
        out.fullPath = full;
    }
}

async function build(options) {
    const o = normalizeOptions(options);
    const result = run(o);
    const errors = result.logs.filter((l) => l.level === 'error');
    if (errors.length) {
        if (o.throw) {
            const e = new AggregateError(errors, 'Bundle failed');
            throw e;
        }
        return { outputs: [], success: false, logs: result.logs };
    }
    if (o.outdir) write(o, result);
    const outputs = result.outputs.map((out) => new BuildArtifact(out, out.fullPath || './' + out.path));
    return { outputs, success: true, logs: result.logs };
}

// ---- pechka build ----
function sizeText(n) { return n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(2)} KB`; }

function cli(args) {
    const opts = { entrypoints: [], external: [], loader: {} };
    let outfile = null;
    let compile = false, bytecode = true;
    for (let i = 0; i < args.length; i++) {
        let a = args[i];
        let value = null;
        const eq = a.startsWith('--') ? a.indexOf('=') : -1;
        if (eq > 0) { value = a.slice(eq + 1); a = a.slice(0, eq); }
        const next = () => (value !== null ? value : args[++i]);
        switch (a) {
            case '--outdir': opts.outdir = next(); break;
            case '--outfile': outfile = next(); break;
            case '--minify': case '--minify-whitespace': opts.minify = true; break;
            case '--minify-syntax': case '--minify-identifiers': break;
            case '--target': opts.target = next(); break;
            case '--format': opts.format = next(); break;
            case '--external': case '-e': opts.external.push(next()); break;
            case '--root': opts.root = next(); break;
            case '--public-path': opts.publicPath = next(); break;
            case '--entry-naming': opts.naming = next(); break;
            case '--loader': { const [ext, l] = next().split(':'); opts.loader[ext.startsWith('.') ? ext : '.' + ext] = l; break; }
            case '--production': process.env.NODE_ENV = 'production'; opts.minify = true; break;
            case '--compile': compile = true; break;
            case '--bytecode': bytecode = true; break;
            case '--no-bytecode': bytecode = false; break;
            case '--define': {
                const d = next();
                const eq = d.indexOf('=');
                if (eq > 0) (opts.define || (opts.define = {}))[d.slice(0, eq)] = d.slice(eq + 1);
                break;
            }
            default:
                if (a.startsWith('-')) {
                    native.write(2, `error: unknown option ${a}\n`);
                    return 1;
                }
                opts.entrypoints.push(a);
        }
    }
    if (opts.entrypoints.length === 0) {
        native.write(2, 'error: Missing entrypoints. What would you like to bundle?\n\nUsage:\n  $ pechka build <entrypoint> [...<entrypoints>] [...flags]\n');
        return 1;
    }
    const started = native.now();
    if (compile) return compileCli(opts, outfile, bytecode, started);
    let o;
    try {
        o = normalizeOptions(opts);
    } catch (e) {
        native.write(2, `error: ${e.message}\n`);
        return 1;
    }
    if (outfile) {
        o.outdir = path.dirname(path.resolve(outfile));
        o.naming = path.basename(outfile);
    }
    const result = run(o);
    const errors = result.logs.filter((l) => l.level === 'error');
    if (errors.length) {
        for (const e of errors) native.write(2, `error: ${e.message}${e.position && e.position.file ? `\n    at ${e.position.file}` : ''}\n`);
        return 1;
    }
    if (!o.outdir) {
        for (const out of result.outputs) if (out.kind !== 'asset') fs.writeSync(1, out.bytes);
        return 0;
    }
    write(o, result);
    const ms = Math.round(native.now() - started);
    const rows = result.outputs.map((out) => [out.path, sizeText(out.bytes.length), out.kind === 'entry-point' ? '  (entry point)' : '']);
    const width = Math.max(...rows.map((r) => r[0].length));
    const sizeWidth = Math.max(...rows.map((r) => r[1].length));
    let text = `Bundled ${result.modules} module${result.modules === 1 ? '' : 's'} in ${ms}ms\n\n`;
    for (const [name, size, kind] of rows) text += `  ${name.padEnd(width)}  ${size.padStart(sizeWidth)}${kind}\n`;
    native.write(1, text + '\n');
    return 0;
}

/// pechka build --compile: the bundle of one entry point in a copy of pechka (rt/standalone.hpp). As Bun, it implies
/// --production and the output is named after the entry point when --outfile is not given. Unlike Bun, the code image
/// (--bytecode) is on unless --no-bytecode: every function is compiled at build time, and the program starts with no
/// parse (a 9 MB bundle: 0.73 s to 0.08 s, and half the memory).
function compileCli(opts, outfile, bytecode, started) {
    if (opts.entrypoints.length !== 1) {
        native.write(2, 'error: --compile takes one entry point\n');
        return 1;
    }
    process.env.NODE_ENV = 'production';
    opts.minify = true;
    opts.target = 'bun';
    opts.format = 'esm';
    delete opts.outdir;
    let o;
    try {
        o = normalizeOptions(opts);
    } catch (e) {
        native.write(2, `error: ${e.message}\n`);
        return 1;
    }
    const entry = opts.entrypoints[0];
    const out = path.resolve(outfile || path.basename(entry, path.extname(entry)));
    const result = run(o);
    const errors = result.logs.filter((l) => l.level === 'error');
    if (errors.length) {
        for (const e of errors) native.write(2, `error: ${e.message}${e.position && e.position.file ? `\n    at ${e.position.file}` : ''}\n`);
        return 1;
    }
    const assets = result.outputs.filter((x) => x.kind === 'asset');
    if (assets.length) {
        native.write(2, `error: --compile does not embed files yet (${assets.map((a) => a.path).join(', ')})\n`);
        return 1;
    }
    const bundled = native.now();
    const source = result.outputs.find((x) => x.kind === 'entry-point').bytes;
    const made = native.writeExecutable(out, path.basename(out), source, bytecode, kScriptParams);
    if (made.error) {
        native.write(2, `error: ${made.error}\n`);
        return 1;
    }
    const done = native.now();
    const ms = (t) => `[${Math.round(t - started)}ms]`.padStart(7);
    let text = `  ${ms(bundled)}  bundle  ${result.modules} module${result.modules === 1 ? '' : 's'}\n`;
    if (bytecode && !made.bytecode) text += '  (no bytecode: the program has a direct eval or a tagged template)\n';
    text += `  ${ms(done)} compile  ${path.relative(process.cwd(), out) || out}\n`;
    native.write(1, text);
    return 0;
}

// ---- Bun.Transpiler ----
const kLoaders = { js: '.js', jsx: '.jsx', ts: '.ts', tsx: '.tsx', mjs: '.js', cjs: '.js', mts: '.ts', cts: '.ts' };

class Transpiler {
    constructor(options) {
        const o = options || {};
        this._loader = o.loader || 'js';
        if (!kLoaders[this._loader]) throw new TypeError(`Invalid loader "${this._loader}"`);
        this._minify = Boolean(o.minifyWhitespace || o.minify === true);
    }
    _run(code, loader, form) {
        const l = loader || this._loader;
        const ext = kLoaders[l];
        if (!ext) throw new TypeError(`Invalid loader "${l}"`);
        let source = String(code);
        if ((ext === '.jsx' || ext === '.tsx') && !source.includes('@jsx') && process.env.NODE_ENV !== 'production') source = '/* @jsxDev */' + source;
        return native.transpile(source, 'input' + ext, ext === '.ts' || ext === '.tsx', form, this._minify, null);
    }
    transformSync(code, loader) { return this._run(code, loader, false).code; }
    transform(code, loader) {
        try { return Promise.resolve(this.transformSync(code, loader)); } catch (e) { return Promise.reject(e); }
    }
    scan(code) {
        const t = this._run(code, null, false);
        const reexported = new Set(t.exports.filter((e) => e.request >= 0).map((e) => e.request).concat(t.stars));
        const imports = t.requests.map((r, i) => ({ kind: 'import-statement', path: r.specifier, used: reexported.has(i) || t.imports.some((x) => x.request === i) }))
            .map(({ kind, path: p }) => ({ kind, path: p }));
        for (const d of t.dynamicImports) imports.push({ kind: 'dynamic-import', path: d });
        return { exports: t.exports.map((e) => e.name), imports };
    }
    scanImports(code) {
        const t = this._run(code, null, false);
        const out = t.requests.map((r) => ({ kind: 'import-statement', path: r.specifier }));
        for (const d of t.dynamicImports) out.push({ kind: 'dynamic-import', path: d });
        for (const r of t.requires) out.push({ kind: 'require-call', path: r });
        return out;
    }
}

module.exports = { build, cli, Transpiler, BuildMessage, ResolveMessage };
