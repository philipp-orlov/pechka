// The bundler (match-bun.md T14-10, T14-15 in part): `Bun.build`, `pechka build`, and `Bun.Transpiler`.
//
// Each file is printed by the engine (`native.transpile`, libscript's script/transpile.hpp) as one function, as the
// engine itself runs a module: an ES module takes a host object and the namespace object of each import, and reads an
// imported name as a property of it, so bindings stay live; a CommonJS module takes exports, require, module,
// __filename and __dirname. The bundle holds these functions and a small runtime that links and runs them in the
// order of ES modules (the same rules as js/internal/loader.js). `define` replaces global reads (`process.env.NODE_ENV`
// is "development" by default, as in Bun). Tree shaking is by the module and by the statement
// (the native code decides: `shake` in src/native/bundle_graph.cpp). Not done yet: scope hoisting, code splitting, source maps, plugins, CSS and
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
// Tree shaking leaves modules out: a dep that is left out is null, and a module that only passes exports on has no
// fn. The native side writes this list (`bundleRows` in src/native/bundle_graph.cpp).
// The result runs module `i` and gives its namespace object, or a promise of it when a module awaits at its top level.
const kRuntime = `function __pechkaRuntime(defs, external, meta) {
  var recs = [], hasOwn = Object.prototype.hasOwnProperty, nothing = null;
  var required = Object.create(null, { __esModule: { value: true } });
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
        // An export named "module.exports" is what require gives; other namespaces say __esModule, as the runtime's do.
        if (r.state === 2 && r.ns["module.exports"] !== undefined) return r.ns["module.exports"];
        if (!("__esModule" in r.ns)) Object.setPrototypeOf(r.ns, required);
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
const { BuildMessage, ResolveMessage, buildMessage, resolveMessage } = require('internal/messages');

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
    try { value = JSON.parse(source); } catch (e) { throw buildMessage(`${file}: ${e.message}`); }
    return minify ? JSON.stringify(value) : JSON.stringify(value, null, 2).replace(/\n/g, '\n  ');
}

/// One bundle: the graph from `entry`, its modules printed and shaken; gives what `emit` needs. Throws an array of
/// BuildMessages.
function bundleOne(entry, o, assets) {
    const mods = [];
    const byFile = new Map();
    const errors = [];
    const pending = [];  // code files not printed yet
    const browser = o.target === 'browser';
    const conditionsFor = (esm) => (browser ? (esm ? kBrowserConditions : kBrowserRequireConditions) : undefined);
    const production = o.minify || process.env.NODE_ENV === 'production';

    // What a specifier resolves to depends only on the directory it is written in, and on import or require: a
    // bundle asks the same of one directory many times (half of the 1,089 resolutions of a 373-module bundle).
    const resolved = new Map();
    // `optional`: a require() only inside try or catch blocks; one that does not resolve is left for the run, as Bun.
    function resolveDep(spec, from, esm, optional, type) {
        if (isExternal(spec, o.external)) return spec;
        const key = (esm ? 'i' : 'r') + path.dirname(from) + '\0' + spec;
        // (The query of an import says how to read the file: ?raw its text, ?url its path.)
        if (type === undefined || type === '') type = spec.endsWith('?raw') ? 'text' : spec.endsWith('?url') ? 'file' : undefined;
        let file = resolved.get(key);
        if (file !== undefined) return path.isAbsolute(file) ? add(file, type) : file;
        try {
            file = loader.resolveParts(spec, from, esm, conditionsFor(esm))[0];
            resolved.set(key, file);
        } catch {
            if (optional) return spec;
            const pkg = !spec.startsWith('.') && !path.isAbsolute(spec);
            errors.push(resolveMessage(`Could not resolve: "${spec}"${pkg ? '. Maybe you need to "bun install"?' : ''}`, { code: 'ERR_MODULE_NOT_FOUND', specifier: spec,
                referrer: from, importKind: esm ? 'import-statement' : 'require-call', position: { file: from } }));
            return spec;
        }
        if (!path.isAbsolute(file)) return file;  // a builtin
        return add(file, type);
    }

    /// The code of a module that is not printed (JSON, a text, a file to copy): its value as a CommonJS module. null
    /// with an error; undefined for a file of another kind.
    function leafCode(file, ext, type) {
        // (An import with { type: "file" } is a file to copy, whatever its extension.)
        if (type === 'file') ext = '';
        else if (type === 'text') ext = '.txt';
        if (ext === '.json') {
            return `function (exports, require, module) {\n  module.exports = ${jsonCode(fs.readFileSync(file, 'utf8'), file, o.minify)};\n}`;
        }
        if (ext === '.toml' || ext === '.yaml' || ext === '.yml') {
            // Parsed now: the bundle holds the value as JSON.
            let value;
            try { value = require(ext === '.toml' ? 'bun/toml' : 'bun/yaml').parse(fs.readFileSync(file, 'utf8')); } catch (e) {
                errors.push(buildMessage(`${file}: ${e.message}`, 'error', { file }));
                return null;
            }
            return `function (exports, require, module) {\n  module.exports = ${jsonCode(JSON.stringify(value === undefined ? null : value), file, o.minify)};\n}`;
        }
        if (kText.has(ext)) {
            return `function (exports, require, module) {\n  module.exports = ${JSON.stringify(fs.readFileSync(file, 'utf8'))};\n}`;
        }
        if (type === 'file' || kFile.has(ext) || (!kCode.has(ext) && o.loader[ext] === 'file')) {
            // The file is copied next to the bundle; the import is its path there.
            ext = path.extname(file).toLowerCase();
            const bytes = fs.readFileSync(file);
            const hash = Bun.hash(bytes).toString(36).slice(0, 8);
            const name = `${path.basename(file, ext)}-${hash}${ext}`;
            assets.push({ name, bytes, file });
            return `function (exports, require, module) {\n  module.exports = ${JSON.stringify((o.publicPath || './') + name)};\n}`;
        }
        return undefined;
    }

    function add(file, type) {
        const key = type === 'file' || type === 'text' ? file + '\0' + type : file;
        if (byFile.has(key)) return byFile.get(key);
        const index = mods.length;
        const m = { file, index, kind: 1, code: '', deps: [], exports: [], stars: [], imports: [], isAsync: false, map: {} };
        byFile.set(key, index);
        mods.push(m);
        const ext = path.extname(file).toLowerCase();
        const code = leafCode(file, ext, type);
        if (code !== undefined) {
            if (code !== null) m.code = code;
            return index;
        }
        if (!kCode.has(ext) && o.loader[ext] !== 'js' && o.loader[ext] !== 'ts') {
            errors.push(buildMessage(`No loader is configured for "${ext}" files: ${path.relative(process.cwd(), file)}`, 'error', { file }));
            return index;
        }
        // Read and printed with others, on many threads (`flush`).
        let prefix = '';
        if (ext === '.jsx' || ext === '.tsx') {
            prefix = loader.jsxPragmaFor(path.dirname(file));
            if (!production) prefix += '/* @jsxDev */';
        }
        if (kTs.has(ext)) prefix += loader.decoratorPragmaFor(path.dirname(file));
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
            if (t.error === 'import.meta.glob') {
                // Its calls are replaced here, then the file is printed (internal/import_glob).
                const source = fs.readFileSync(m.file, 'utf8');
                m.pending[3] = require('internal/import_glob').expand(source, m.file, loader,
                    () => native.compile(source, m.file, m.pending[1], kScriptParams).isModule).source;
                pending.push(m);
                continue;
            }
            m.pending = null;
            if (t.error !== undefined) {
                errors.push(buildMessage(String(t.error), 'error', { file: m.file }));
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
            m.deps = t.requests.map((r) => resolveDep(r.specifier, m.file, true, false, r.type));
            for (const spec of t.requires) m.map[spec] = resolveDep(spec, m.file, false, t.optionalRequires.includes(spec));
            for (const spec of t.dynamicImports) m.map[spec] = resolveDep(spec, m.file, true);
        }
    }

    /// The graph as the native walks it (`native.bundleGraph`) and shakes it; the codes of the files that are not
    /// printed are made here. Gives what `emit` needs (`native.bundleRows`), or null when the native gave up: the walk
    /// is then done here.
    function fromGraph() {
        if (Object.keys(o.loader).length || process.env.NODE_PATH || loader.aliasesFor(path.dirname(entry)) !== null) return null;
        const leaves = native.bundleGraph(entry, {
            minify: o.minify, scriptParams: kScriptParams, defines: o.defines,
            importConditions: [...(conditionsFor(true) || loader.conditionsFor(true))],
            requireConditions: [...(conditionsFor(false) || loader.conditionsFor(false))],
            external: o.external, nodeBuiltins: loader.builtinModules.filter((n) => !n.includes(':') && !loader.bunBuiltinNames.includes(n)), bunBuiltins: loader.bunBuiltinNames,
            leaves: kLeaves, production, cwd: process.cwd(), root: o.root,
        });
        if (leaves === null) return null;
        return native.bundleRows(leaves.map((file) => leafCode(file, path.extname(file).toLowerCase()) || ''), o.minify);
    }

    let rows = fromGraph();
    if (rows === null) {
        loader.listDirectories(true);
        try {
            add(entry);
            while (pending.length) flush();
        } finally {
            loader.listDirectories(false);
        }
        if (!errors.length) {
            rows = native.bundleRowsOf(mods.map((m) => {
                const rel = path.relative(process.cwd(), m.file);
                return [m.kind === 0, m.pure === true, m.isAsync, m.code, rel.startsWith('../') ? path.relative(o.root, m.file) : rel, m.deps,
                    m.exports, m.stars, Object.keys(m.map), Object.values(m.map)];
            }), o.minify);
        }
    }
    if (errors.length) throw errors;
    return rows;
}

function quoteName(n) { return /^[A-Za-z_$][\w$]*$/.test(n) ? n : JSON.stringify(n); }

/// The text of the bundle: `rows` is what the native side says of its list of modules ([modules, isAsync, externals,
/// requiresExternal, entryNames]: `native.bundleRows`), which it holds and `native.bundleJoin` puts in.
/// With `file`, the text is written there and the result is its size in bytes.
function emit(rows, o, file) {
    const nl = o.minify ? '' : '\n';
    const parts = [];
    let out = o.target === 'bun' ? '// @bun\n' : '';
    const esm = o.format === 'esm';
    const ext = rows[2];
    if (esm) ext.forEach((spec, k) => { out += `import * as __ext${k} from ${JSON.stringify(spec)};${nl}`; });
    const table = ext.map((spec, k) => `${JSON.stringify(spec)}: ${esm ? `__ext${k}` : 'null'}`).join(', ');
    // An ES bundle finds a require() where it runs: Bun's and pechka's import.meta.require, or Node's createRequire.
    const req = !esm ? 'require' : !rows[3] ? 'null'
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
    parts.push(out, true);
    out = '';
    out += `];${nl}`;
    const metaExpr = esm ? 'import.meta' : o.format === 'cjs' ? '{ url: require("url").pathToFileURL(__filename).href, path: __filename, dir: __dirname }'
        : '{ url: typeof document !== "undefined" && document.currentScript ? document.currentScript.src : "" }';
    const anyAsync = rows[1];
    const runExpr = `__pechkaRuntime(__modules, __external, ${metaExpr})(0)`;
    if (esm) {
        out += `var __entry = ${anyAsync ? 'await ' : ''}${runExpr};${nl}`;
        const names = rows[4];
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
    if (file === undefined) return native.bundleJoin(parts);
    const size = native.bundleWrite(file, parts);
    if (typeof size !== 'number') throw buildMessage(`${file}: ${size}`);
    return size;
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
        check: o.check ? {
            tsconfig: o.tsconfig, conditions: [].concat(o.conditions || []).map(String), loaders: Object.entries(o.loader || {}).flat().map(String),
            runExternalCode: typeof o.check === 'object' && o.check.runExternalCode === true,
        } : null,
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
        while (!(f + path.sep).startsWith(path.dirname(dir) === dir ? dir : dir + path.sep)) dir = path.dirname(dir);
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

/// The work of `Bun.build`: { outputs: [{ path, bytes, kind, loader }], logs, modules }. With `toFiles`, each bundle
/// is written to its file in `o.outdir` at once, and its output has `size` and `fullPath` and no `bytes`.
function run(o, toFiles) {
    if (o.check) toFiles = false;  // (nothing is written before the check has passed)
    const outputs = [];
    const logs = [];
    let modules = 0;
    const assets = [];
    for (const entry of o.entries) {
        if (!fs.existsSync(entry)) {
            logs.push(buildMessage(`ModuleNotFound resolving "${path.relative(process.cwd(), entry).startsWith('..') ? entry : './' + path.relative(process.cwd(), entry)}" (entry point)`, 'error'));
            continue;
        }
        try {
            const rows = bundleOne(entry, o, assets);
            modules += rows[0];
            const out = { path: outputName(o, entry), kind: 'entry-point', loader: kTs.has(path.extname(entry)) ? path.extname(entry).slice(1) : 'js' };
            if (toFiles) {
                out.fullPath = path.join(o.outdir, out.path);
                fs.mkdirSync(path.dirname(out.fullPath), { recursive: true });
                out.size = emit(rows, o, out.fullPath);
            } else {
                out.bytes = emit(rows, o);
            }
            outputs.push(out);
        } catch (e) {
            if (Array.isArray(e)) logs.push(...e);
            else if (e instanceof BuildMessage) logs.push(e);
            else throw e;
        }
    }
    for (const a of assets) outputs.push({ path: a.name, bytes: a.bytes, kind: 'asset', loader: 'file' });
    if (o.check && !logs.some((l) => l.level === 'error')) logs.push(...require('internal/check').buildErrors({ ...o.check, entries: o.entries }));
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
        if (out.fullPath !== undefined) continue;  // written already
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

function printErrors(errors) {
    const { print } = require('internal/messages');
    for (const e of errors) {
        const { file, line } = e.position || {};
        native.write(2, line ? [e, ...e.notes].map(print).join('\n\n') + '\n\n' : `error: ${e.message}${file ? `\n    at ${file}` : ''}\n`);
    }
}

function cli(args) {
    const opts = { entrypoints: [], external: [], loader: {} };
    let outfile = null;
    let compile = false, bytecode = true, runExternalCode = false;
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
            case '--check': opts.check = true; break;
            case '--runExternalCode': runExternalCode = true; break;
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
    if (opts.check) opts.check = { runExternalCode };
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
    // (One bundle goes to its file as it is put together. Of several, none is written when one fails.)
    const result = run(o, Boolean(o.outdir) && o.entries.length === 1);
    const errors = result.logs.filter((l) => l.level === 'error');
    if (errors.length) {
        printErrors(errors);
        return 1;
    }
    if (!o.outdir) {
        for (const out of result.outputs) if (out.kind !== 'asset') fs.writeSync(1, out.bytes);
        return 0;
    }
    write(o, result);
    const ms = Math.round(native.now() - started);
    const rows = result.outputs.map((out) => [out.path, sizeText(out.size !== undefined ? out.size : out.bytes.length), out.kind === 'entry-point' ? '  (entry point)' : '']);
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
    // An imported file's path is its name in the executable.
    opts.publicPath = '/$bunfs/root/';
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
        printErrors(errors);
        return 1;
    }
    // The files the program imports as files go into the executable: [name, bytes, ...].
    const files = [];
    for (const x of result.outputs) if (x.kind === 'asset') files.push(path.basename(x.path), x.bytes);
    const bundled = native.now();
    const source = result.outputs.find((x) => x.kind === 'entry-point').bytes;
    const made = native.writeExecutable(out, path.basename(out), source, bytecode, kScriptParams, files);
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
        this._trim = o.trimUnusedImports === true;
        let config = o.tsconfig;
        if (typeof config === 'string') try { config = JSON.parse(config); } catch (e) { throw new TypeError(`Invalid tsconfig: ${e.message}`); }
        const c = (config && config.compilerOptions) || {};
        this._decorators = require('internal/loader').decoratorPragma({ oldDecorators: c.experimentalDecorators === true, metadata: c.emitDecoratorMetadata === true });
    }
    _run(code, loader, form) {
        const l = loader || this._loader;
        const ext = kLoaders[l];
        if (!ext) throw new TypeError(`Invalid loader "${l}"`);
        let source = String(code);
        if ((ext === '.jsx' || ext === '.tsx') && !source.includes('@jsx') && process.env.NODE_ENV !== 'production') source = '/* @jsxDev */' + source;
        if (this._decorators && (ext === '.ts' || ext === '.tsx')) source = this._decorators + source;
        return native.transpile(source, 'input' + ext, ext === '.ts' || ext === '.tsx', form, this._minify, null, this._trim);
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
