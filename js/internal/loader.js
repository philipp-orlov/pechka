// Modules: resolution, CommonJS, ES modules (compiled by the engine into one function each), JSON, and the builtins.
//
// A file is compiled once with `native.compile`. Without `import`, `export` or a top-level `await` it is CommonJS (the
// function takes exports, require, module, __filename, __dirname); with them it is an ES module, whose function takes
// a host object and the namespace object of each import. A namespace object has a getter for each export, so imported
// bindings are live.
'use strict';

const path = require('node/path');
const fsn = native.fs;

// Paths as the system writes them: "/" on POSIX; on Windows "\" (and "/" read as one too).
const kWindows = process.platform === 'win32';
const kSep = path.sep;
/// Where the last separator of `p` is, or -1.
function lastSeparator(p) { return kWindows ? Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) : p.lastIndexOf('/'); }
/// Whether `d` is a root ("/", "C:\"), which has no directory above it.
function isRoot(d) { return kWindows ? path.dirname(d) === d : d === '/'; }
/// Whether a specifier names a file by its path: relative ("./x", "../x"; on Windows also ".\x") or absolute.
function isPathSpecifier(s) {
    if (s.startsWith('./') || s.startsWith('../') || s === '.' || s === '..') return true;
    if (kWindows) return s.startsWith('.\\') || s.startsWith('..\\') || path.isAbsolute(s);
    return s.startsWith('/');
}
/// An absolute path as its file: URL.
function fileUrlOf(p) {
    if (kWindows) return require('node/url').pathToFileURL(p).href;
    return 'file://' + encodeURI(p).replace(/[?#]/g, encodeURIComponent);
}

const kScriptParams = ['exports', 'require', 'module', '__filename', '__dirname'];
const registry = new Map();  // absolute path -> Module
const builtinCache = new Map();

// ---- builtins ----
const nodeBuiltins = {
    assert: 'node/assert', 'assert/strict': 'node/assert_strict', buffer: 'node/buffer', child_process: 'node/child_process',
    console: 'node/console', constants: 'node/constants', crypto: 'node/crypto', events: 'node/events', fs: 'node/fs',
    'fs/promises': 'node/fs_promises', module: 'node/module', os: 'node/os', path: 'node/path', 'path/posix': 'node/path',
    'path/win32': 'node/path', perf_hooks: 'node/perf_hooks', process: 'node/process', querystring: 'node/querystring',
    readline: 'node/readline', 'readline/promises': 'node/readline_promises', stream: 'node/stream',
    'stream/promises': 'node/stream_promises', 'stream/web': 'node/stream_web', string_decoder: 'node/string_decoder',
    timers: 'node/timers', 'timers/promises': 'node/timers_promises', tty: 'node/tty', url: 'node/url', util: 'node/util',
    'util/types': 'node/util_types', sys: 'node/util', worker_threads: 'node/worker_threads', async_hooks: 'node/async_hooks',
    diagnostics_channel: 'node/diagnostics_channel', zlib: 'node/zlib', http: 'node/http', https: 'node/https',
    net: 'node/net', dns: 'node/dns', 'dns/promises': 'node/dns_promises', vm: 'node/vm', v8: 'node/v8',
    punycode: 'node/punycode', domain: 'node/domain', tls: 'node/tls', dgram: 'node/dgram', cluster: 'node/cluster',
    inspector: 'node/inspector', http2: 'node/http2', trace_events: 'node/trace_events', wasi: 'node/wasi', repl: 'node/repl',
    sqlite: 'node/sqlite', test: 'node/test',
    'stream/consumers': 'node/stream_consumers', 'inspector/promises': 'node/inspector_promises',
    _http_agent: 'node/_http_agent', _http_client: 'node/_http_client', _http_common: 'node/_http_common',
    _http_incoming: 'node/_http_incoming', _http_outgoing: 'node/_http_outgoing', _http_server: 'node/_http_server',
    _stream_duplex: 'node/_stream_duplex', _stream_passthrough: 'node/_stream_passthrough',
    _stream_readable: 'node/_stream_readable', _stream_transform: 'node/_stream_transform', _stream_wrap: 'node/_stream_wrap',
    _stream_writable: 'node/_stream_writable', _tls_common: 'node/_tls_common', _tls_wrap: 'node/_tls_wrap',
};
const bunBuiltins = { bun: 'bun/bun_module', 'bun:test': 'bun/test', 'bun:sqlite': 'bun/sqlite', 'bun:ffi': 'bun/ffi', 'bun:jsc': 'bun/jsc' };
// Packages Bun answers from inside: ws and undici always, detect-libc when none is installed.
bunBuiltins.ws = 'node/ws';
bunBuiltins.undici = 'node/undici';
const lateBuiltins = { 'detect-libc': 'node/detect_libc' };
// (Bun's list, in its order.)
const builtinModules = [
    '_http_agent', '_http_client', '_http_common', '_http_incoming', '_http_outgoing', '_http_server',
    '_stream_duplex', '_stream_passthrough', '_stream_readable', '_stream_transform', '_stream_wrap',
    '_stream_writable', '_tls_common', '_tls_wrap', 'assert', 'assert/strict', 'async_hooks', 'buffer', 'bun:ffi',
    'bun:jsc', 'bun:sqlite', 'bun:test', 'bun', 'child_process', 'cluster', 'console', 'constants', 'crypto', 'dgram',
    'diagnostics_channel', 'dns', 'dns/promises', 'domain', 'events', 'fs', 'fs/promises', 'http', 'http2', 'https',
    'inspector', 'inspector/promises', 'module', 'net', 'node:sqlite', 'os', 'path', 'path/posix', 'path/win32',
    'perf_hooks', 'process', 'punycode', 'querystring', 'readline', 'readline/promises', 'repl', 'stream',
    'stream/consumers', 'stream/promises', 'stream/web', 'string_decoder', 'sys', 'timers', 'timers/promises', 'tls',
    'trace_events', 'tty', 'undici', 'url', 'util', 'util/types', 'v8', 'vm', 'wasi', 'worker_threads', 'ws', 'zlib',
];

function builtinId(specifier) {
    if (specifier.startsWith('node:')) {
        const name = specifier.slice(5);
        return nodeBuiltins[name] ? 'node:' + name : null;
    }
    if (nodeBuiltins[specifier]) return 'node:' + specifier;
    if (bunBuiltins[specifier]) return specifier;
    return null;
}

// ---- mock.module (bun:test): a module replaced by what a factory gives ----
const mocks = new Map();  // id (a path or a builtin's name) -> the mock's module record

/// A record whose exports are `value`; ES importers see `value.default` as the default when it has one.
function mockRecord(id, value) {
    const m = new Module(id, null);
    m.kind = 'cjs';
    m.exports = value;
    m.state = kEvaluated;
    m.loaded = true;
    m.mock = true;
    return m;
}

function mockModule(specifier, factory, fromFile) {
    if (typeof factory !== 'function') throw new TypeError('mock.module(specifier, factory): factory must be a function');
    let id;
    try { id = resolve(String(specifier), fromFile, true); } catch { id = path.resolve(path.dirname(fromFile), String(specifier)); }
    const value = factory();
    if (value && typeof value.then === 'function') throw new TypeError('mock.module: the factory must return the module, not a promise');
    const loaded = registry.get(id) || builtinCache.get(id);
    if (loaded && !loaded.mock) {
        // Loaded already: its exports and namespace change in place, so that earlier imports see the mock.
        if (loaded.exports && typeof loaded.exports === 'object') Object.assign(loaded.exports, value);
        if (loaded.ns) {
            for (const k of Object.keys(value)) Object.defineProperty(loaded.ns, k, { get: () => value[k], enumerable: true, configurable: true });
        }
    }
    mocks.set(id, mockRecord(id, value));
}

function loadBuiltin(id) {
    const mocked = mocks.get(id);
    if (mocked) return mocked;
    let m = builtinCache.get(id);
    if (m) return m;
    const internalId = id.startsWith('node:') ? nodeBuiltins[id.slice(5)] : bunBuiltins[id] || lateBuiltins[id];
    if (internalId === undefined || !native.hasSource(internalId + '.js')) {
        const e = new Error(`pechka does not have the module '${id}' yet`);
        e.code = 'ERR_UNKNOWN_BUILTIN_MODULE';
        throw e;
    }
    const exports = internal.require(internalId);
    m = new Module(id, null);
    m.kind = 'builtin';
    m.exports = exports;
    m.state = kEvaluated;
    m.loaded = true;
    builtinCache.set(id, m);
    return m;
}

// ---- resolution ----
const kExtensions = ['.tsx', '.jsx', '.ts', '.mjs', '.js', '.cjs', '.json'];
const kindCache = new Map();
const packageJsonCache = new Map();

// While a bundle is made (`listDirectories`), a path is looked up in the listing of its directory, read once: a
// resolution tries seven extensions for a name, and a bundle of some hundreds of modules asked the system about
// thousands of paths that are not there.
let dirListings = null;  // directory -> Map(name -> 1 file, 2 directory, 0 look at it), or null: off
function listingOf(dir) {
    let names = dirListings.get(dir);
    if (names === undefined) {
        names = null;
        const r = fsn.readdir(dir, true);
        if (Array.isArray(r)) {
            names = new Map();
            for (let i = 0; i < r[0].length; i++) names.set(r[0][i], r[1][i] === kEntryFile ? 1 : r[1][i] === kEntryDirectory ? 2 : 0);
        }
        dirListings.set(dir, names);
    }
    return names;
}
const kEntryFile = 1, kEntryDirectory = 2;  // sys::fs::EntryType
/// Turns the directory listings on or off (the bundler, around one build: files do not change under it).
function listDirectories(on) { dirListings = on ? new Map() : null; }

function kind(p) {
    let k = kindCache.get(p);
    if (k === undefined) {
        k = -1;
        if (dirListings !== null) {
            const slash = lastSeparator(p);
            if (slash > 0) {
                const names = listingOf(p.slice(0, slash));
                if (names !== null) {
                    const known = names.get(p.slice(slash + 1));
                    k = known === undefined ? 0 : known === 0 ? -1 : known;
                    if (k === 0) return 0;  // (not kept: the file may be made after the build)
                }
            }
        }
        if (k < 0) k = fsn.kind(p);
        kindCache.set(p, k);
    }
    return k;
}

function readPackageJson(dir) {
    const file = dir + kSep + 'package.json';
    let pj = packageJsonCache.get(file);
    if (pj !== undefined) return pj;
    pj = null;
    if (kind(file) === 1) {
        const text = fsn.readFile(file, true);
        if (typeof text === 'string') {
            try { pj = JSON.parse(text); } catch (e) {
                const err = new SyntaxError(`${file}: ${e.message}`);
                err.code = 'ERR_INVALID_PACKAGE_CONFIG';
                throw err;
            }
            if (pj === null || typeof pj !== 'object') pj = {};
        }
    }
    packageJsonCache.set(file, pj);
    return pj;
}

/// The nearest package.json above `dir`: [dir, data], or null.
function packageScope(dir) {
    for (let d = dir; ; d = path.dirname(d)) {
        if (path.basename(d) === 'node_modules') return null;
        const pj = readPackageJson(d);
        if (pj) return [d, pj];
        if (isRoot(d)) return null;
    }
}

function tryFile(p) {
    if (kind(p) === 1) return p;
    return null;
}

function tryExtensions(p) {
    if (dirListings !== null) {
        // One look at the directory's listing for all the extensions.
        const slash = lastSeparator(p);
        const names = slash > 0 ? listingOf(p.slice(0, slash)) : null;
        if (names !== null) {
            const base = p.slice(slash + 1);
            for (const ext of kExtensions) {
                const k = names.get(base + ext);
                if (k === 1) return p + ext;
                if (k === 0 && kind(p + ext) === 1) return p + ext;  // a link, or a type the listing did not say
            }
            return null;
        }
    }
    for (const ext of kExtensions) {
        const f = tryFile(p + ext);
        if (f) return f;
    }
    return null;
}

function tryDirectory(dir, conditions) {
    const pj = readPackageJson(dir);
    if (pj) {
        for (const field of conditions.has('import') ? ['module', 'main'] : ['main']) {
            const main = pj[field];
            if (typeof main === 'string' && main) {
                const p = path.resolve(dir, main);
                const f = tryFile(p) || tryExtensions(p) || (kind(p) === 2 && tryIndex(p));
                if (f) return f;
            }
        }
    }
    return tryIndex(dir);
}

function tryIndex(dir) { return tryExtensions(dir + '/index'); }

/// A file, by the rules for a relative or absolute path.
function resolvePath(p, conditions) {
    const k = kind(p);
    if (k === 1) return p;
    const f = tryExtensions(p);
    if (f) return f;
    // `./a.js` written for a file that is `./a.ts`.
    const ext = path.extname(p);
    if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
        const base = p.slice(0, -ext.length);
        for (const alt of ext === '.mjs' ? ['.mts'] : ext === '.cjs' ? ['.cts'] : ['.ts', '.tsx']) {
            const g = tryFile(base + alt);
            if (g) return g;
        }
    }
    if (k === 2) return tryDirectory(p, conditions);
    return null;
}

function matchConditions(target, conditions) {
    if (typeof target === 'string' || target === null) return target;
    if (Array.isArray(target)) {
        for (const t of target) {
            const r = matchConditions(t, conditions);
            if (r !== undefined && r !== null) return r;
        }
        return undefined;
    }
    if (typeof target === 'object') {
        for (const key of Object.keys(target)) {
            if (key === 'default' || conditions.has(key)) {
                const r = matchConditions(target[key], conditions);
                if (r !== undefined) return r;
            }
        }
    }
    return undefined;
}

/// `exports` or `imports` of a package.json for `subpath` ("." or "./x" or "#x"): the target, or undefined.
function resolveMap(map, subpath, conditions) {
    if (typeof map === 'string' || Array.isArray(map) || (map && typeof map === 'object' && !Object.keys(map).some((k) => k[0] === '.' || k[0] === '#'))) {
        return subpath === '.' ? matchConditions(map, conditions) : undefined;
    }
    if (!map || typeof map !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(map, subpath) && !subpath.includes('*'))
        return matchConditions(map[subpath], conditions);
    let best = null;
    let bestKey = '';
    for (const key of Object.keys(map)) {
        const star = key.indexOf('*');
        if (star < 0) continue;
        const prefix = key.slice(0, star), suffix = key.slice(star + 1);
        if (subpath.startsWith(prefix) && subpath.length >= key.length && subpath.endsWith(suffix) &&
            (prefix.length > bestKey.indexOf('*') || (prefix.length === bestKey.indexOf('*') && key.length > bestKey.length))) {
            best = subpath.slice(prefix.length, subpath.length - suffix.length);
            bestKey = key;
        }
    }
    if (bestKey) {
        const target = matchConditions(map[bestKey], conditions);
        if (typeof target === 'string') return target.split('*').join(best);
        return target;
    }
    // The old folder form: "./dir/".
    for (const key of Object.keys(map)) {
        if (key.endsWith('/') && subpath.startsWith(key)) {
            const target = matchConditions(map[key], conditions);
            if (typeof target === 'string') return target + subpath.slice(key.length);
        }
    }
    return undefined;
}

/// The error of a specifier that names nothing, as Bun makes it: a ResolveMessage (internal/messages) with Node's codes.

function notFound(specifier, from, esm, kind) {
    const pathLike = specifier.startsWith('.') || isPathSpecifier(specifier);
    let message, code = esm ? 'ERR_MODULE_NOT_FOUND' : 'MODULE_NOT_FOUND';
    if (specifier.startsWith('node:') && kind !== 'require-resolve') {
        message = `No such built-in module: ${specifier}`;
        code = 'ERR_UNKNOWN_BUILTIN_MODULE';
    } else if (esm) {
        // A package is named without the path inside it.
        const parts = specifier.split('/');
        const name = pathLike ? specifier : specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
        message = `Cannot find ${pathLike ? 'module' : 'package'} '${name}' imported from ${from}`;
    } else {
        message = `Cannot find module '${specifier}'\nRequire stack:\n- ${from}`;
    }
    return internal.require('internal/messages').resolveMessage(message, { code, specifier, referrer: from, importKind: kind || (esm ? 'import-statement' : 'require-call') });
}

function conditionsFor(esm) { return esm ? kImportConditions : kRequireConditions; }
const kImportConditions = new Set(['bun', 'import', 'node', 'module', 'default']);
const kRequireConditions = new Set(['bun', 'require', 'node', 'module', 'default']);

/// specifier -> builtin id, or an absolute file path. `conds`: other conditions than the runtime's (the bundler's for a
/// browser).
function resolve(specifier, fromFile, esm, conds) {
    if (typeof specifier !== 'string') throw new TypeError('The module specifier must be a string');
    const b = builtinId(specifier);
    if (b) return b;
    const fromDir = fromFile ? path.dirname(fromFile) : process.cwd();
    const conditions = conds || conditionsFor(esm);
    if (specifier.startsWith('file://'))
        specifier = kWindows ? require('node/url').fileURLToPath(specifier) : decodeURIComponent(new URL(specifier).pathname);
    if (isPathSpecifier(specifier)) {
        const p = path.resolve(fromDir, specifier);
        const f = resolvePath(p, conditions);
        if (f) return f;
        throw notFound(specifier, fromFile || fromDir, esm);
    }
    if (specifier.startsWith('#')) {
        const scope = packageScope(fromDir);
        if (scope && scope[1].imports) {
            const target = resolveMap(scope[1].imports, specifier, conditions);
            if (typeof target === 'string') {
                if (target.startsWith('./')) {
                    const f = resolvePath(path.resolve(scope[0], target), conditions);
                    if (f) return f;
                } else {
                    return resolve(target, scope[0] + kSep + 'package.json', esm, conds);
                }
            }
        }
        throw notFound(specifier, fromFile || fromDir, esm);
    }
    // A package: name and subpath.
    let name, subpath;
    const firstSlash = specifier.indexOf('/');
    if (specifier[0] === '@') {
        const second = specifier.indexOf('/', firstSlash + 1);
        name = second < 0 ? specifier : specifier.slice(0, second);
        subpath = second < 0 ? '.' : '.' + specifier.slice(second);
    } else {
        name = firstSlash < 0 ? specifier : specifier.slice(0, firstSlash);
        subpath = firstSlash < 0 ? '.' : '.' + specifier.slice(firstSlash);
    }
    // Itself, by its own name.
    const self = packageScope(fromDir);
    if (self && self[1].name === name && self[1].exports !== undefined) {
        const r = resolvePackage(self[0], self[1], subpath, conditions);
        if (r) return r;
    }
    for (let d = fromDir; ; d = path.dirname(d)) {
        if (path.basename(d) !== 'node_modules') {
            const dir = (isRoot(d) ? d.slice(0, -1) : d) + kSep + 'node_modules' + kSep + (kWindows ? name.replace('/', '\\') : name);
            if (kind(dir) === 2) {
                const pj = readPackageJson(dir);
                const r = resolvePackage(dir, pj, subpath, conditions);
                if (r) return r;
            }
        }
        if (isRoot(d)) break;
    }
    const nodePath = process.env.NODE_PATH;
    if (nodePath) {
        for (const base of nodePath.split(path.delimiter)) {
            if (!base) continue;
            const f = resolvePath(path.resolve(base, specifier), conditions);
            if (f) return f;
        }
    }
    if (lateBuiltins[specifier]) return specifier;
    throw notFound(specifier, fromFile || fromDir, esm);
}

function resolvePackage(dir, pj, subpath, conditions) {
    if (pj && pj.exports !== undefined && pj.exports !== null) {
        const target = resolveMap(pj.exports, subpath, conditions);
        if (typeof target === 'string') {
            const f = resolvePath(path.resolve(dir, target), conditions);
            if (f) return f;
        }
        const e = new Error(`Package subpath '${subpath}' is not defined by "exports" in ${dir}/package.json`);
        e.code = 'ERR_PACKAGE_PATH_NOT_EXPORTED';
        throw e;
    }
    if (subpath === '.') return tryDirectory(dir, conditions);
    return resolvePath(path.resolve(dir, subpath), conditions);
}

// ---- module records ----
const kNew = 0, kLinked = 1, kEvaluating = 2, kEvaluated = 3, kErrored = 4;

class Module {
    constructor(id, parent) {
        this.id = id;
        this.filename = id;
        this.path = id ? path.dirname(id) : '.';
        this.exports = {};
        this.parent = parent;
        this.children = [];
        this.loaded = false;
        this.paths = id && path.isAbsolute(id) ? nodeModulePaths(path.dirname(id)) : [];
        this.kind = 'cjs';
        this.state = kNew;
        this.ns = null;
        this.info = null;
        this.deps = null;
        this.promise = null;
        this.error = undefined;
        this.isMain = false;
        // The Bun.ModuleGraph a module is of (bun/module_graph); the program's own modules have none.
        this.graph = parent ? parent.graph : undefined;
    }
    require(id) { return makeRequire(this)(id); }
    _compile(content, filename) {
        compileInto(this, content, filename);
        evaluate(this);
    }
}
Module._cache = Object.create(null);
Module._extensions = Object.create(null);
Module.builtinModules = builtinModules;
Module.wrap = (script) => `(function (exports, require, module, __filename, __dirname) { ${script}\n});`;
Module.wrapper = ['(function (exports, require, module, __filename, __dirname) { ', '\n});'];
Module._resolveFilename = (request, parent) => resolve(request, parent && parent.filename, false);
Module._load = (request, parent) => makeRequire(parent || mainModule || new Module(path.join(process.cwd(), '[eval]'), null))(request);
Module._nodeModulePaths = nodeModulePaths;
Module.isBuiltin = (s) => builtinId(s) !== null;
Module.createRequire = (filename) => {
    if (filename instanceof URL || (typeof filename === 'string' && filename.startsWith('file:')))
        filename = kWindows ? require('node/url').fileURLToPath(filename) : decodeURIComponent(new URL(filename).pathname);
    const m = new Module(filename, null);
    return makeRequire(m);
};
Module.register = () => {};
Module.syncBuiltinESMExports = () => {};
Module.findSourceMap = () => undefined;
Module.Module = Module;

function nodeModulePaths(from) {
    const out = [];
    from = path.resolve(from);
    for (let d = from; ; d = path.dirname(d)) {
        if (path.basename(d) !== 'node_modules') out.push(isRoot(d) ? d.slice(0, -1) + kSep + 'node_modules' : d + kSep + 'node_modules');
        if (isRoot(d)) break;
    }
    return out;
}

const kTsExtensions = new Set(['.ts', '.tsx', '.mts', '.cts']);

function readSource(filename) {
    const text = fsn.readFile(filename, true);
    if (typeof text === 'number') throw require('internal/errors').uvException(text, 'open', filename);
    return text;
}

/// Read and compile a file into `m`; the module's dependencies are linked (ES) but nothing runs. `as`: the extension
/// to read it by, when it is not the file's (a plugin names a loader).
function compileInto(m, source, filename, as) {
    const ext = as || path.extname(filename);
    if (ext === '.json' || ext === '.toml' || ext === '.yaml' || ext === '.yml' || ext === '.html') {
        // Data files, as Bun imports them: the parsed value is the default export (and module.exports).
        m.kind = 'json';
        m.jsonSource = source;
        m.dataFormat = ext;
        return;
    }
    if (ext === '.jsx' || ext === '.tsx') {
        // The engine reads the JSX settings from pragmas; those of the nearest tsconfig.json go in front, on line 1,
        // and, as Bun outside production, the development form (jsxDEV from jsx-dev-runtime).
        let pragma = source.includes('@jsx') ? '' : jsxPragmaFor(path.dirname(filename));
        if (process.env.NODE_ENV !== 'production') pragma += '/* @jsxDev */';
        if (pragma) source = source.startsWith('#!') ? source.replace(/^.*/, (l) => l + pragma) : pragma + source;
    }
    // A file with macro imports: their calls are run now (internal/macros).
    if (source.includes('macro') && /\bwith\s*\{\s*type\s*:\s*["']macro["']/.test(source)) {
        source = require('internal/macros').expand(source, (specifier) => {
            const dep = moduleFor(specifier, m, true);
            if (evaluate(dep)) native.drainJobs();
            return namespaceOf(dep);
        });
    }
    // (A graph's `globals` are more names of the module's scope.)
    const params = m.graph ? m.graph.params : kScriptParams;
    let compiled = native.compile(source, filename, kTsExtensions.has(ext), params);
    // A .mjs or .mts file is an ES module (strict) with no import or export in it too.
    if (!compiled.isModule && (ext === '.mjs' || ext === '.mts'))
        compiled = native.compile(source + '\nexport {};', filename, kTsExtensions.has(ext), params);
    m.info = compiled;
    m.kind = compiled.isModule ? 'esm' : 'cjs';
    if (m.kind === 'esm') link(m);
}

/// tsconfig.json or jsconfig.json, with comments and trailing commas as TypeScript allows them.
function readConfigJson(file) {
    const text = fsn.readFile(file, true);
    if (typeof text !== 'string') return null;
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            const start = i;
            for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
            out += text.slice(start, i + 1);
        } else if (c === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            out += '\n';
        } else if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 1;
        } else {
            out += c;
        }
    }
    try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
}

const jsxPragmas = new Map();
/// The JSX settings of the nearest tsconfig.json (or jsconfig.json) above `dir`, as a pragma comment; '' for the
/// engine's default (the automatic runtime from react, as Bun).
function jsxPragmaFor(dir) {
    if (jsxPragmas.has(dir)) return jsxPragmas.get(dir);
    let pragma = '';
    const config = readConfigJson(path.join(dir, 'tsconfig.json')) || readConfigJson(path.join(dir, 'jsconfig.json'));
    if (config) {
        const o = config.compilerOptions || {};
        const words = [];
        if (o.jsx === 'react') {
            words.push('@jsxRuntime classic');
            if (o.jsxFactory) words.push('@jsx ' + o.jsxFactory);
            if (o.jsxFragmentFactory) words.push('@jsxFrag ' + o.jsxFragmentFactory);
        } else if (o.jsxImportSource) {
            words.push('@jsxRuntime automatic');
        }
        if (o.jsxImportSource) words.push('@jsxImportSource ' + o.jsxImportSource);
        if (words.length) pragma = '/* ' + words.join(' ') + ' */';
    } else {
        const parent = path.dirname(dir);
        pragma = parent === dir ? '' : jsxPragmaFor(parent);
    }
    jsxPragmas.set(dir, pragma);
    return pragma;
}

/// The record for `filename`, compiled and (ES) linked; made on first use.
// ---- Bun.plugin (run time): modules by name, files loaded by a callback, path specifiers resolved by one ----
const pluginModules = new Map();  // specifier -> callback
const pluginLoads = [];           // [filter, callback]: files
const pluginResolves = [];        // [filter, callback]: specifiers that are paths
const kPluginExtensions = { js: '.js', jsx: '.jsx', ts: '.ts', tsx: '.tsx', json: '.json', toml: '.toml', yaml: '.yaml' };

/// What a plugin's callback gave, now: a promise is run to its end here (the jobs it waits for run now). A module is
/// linked in one step, so a callback cannot wait for the event loop.
function pluginResult(r) {
    let s = native.promiseState(r);
    if (s === undefined) return r;
    r.then(undefined, () => {});
    for (let turn = 0; s[0] === 0 && turn < 64; turn++) {
        native.drainJobs();
        native.runJobs();
        s = native.promiseState(r);
    }
    if (s[0] === 0) throw new Error('pechka: a plugin callback cannot wait for the event loop yet (read the file with node:fs, not with Bun.file)');
    if (s[0] === 2) throw s[1];
    return s[1];
}

/// The module record of what a plugin's callback returned for `id`.
function pluginRecord(id, result, parent) {
    if (result === null || typeof result !== 'object') throw new TypeError('onLoad() expects an object returned');
    const loader = result.loader === undefined ? 'js' : result.loader;
    let m;
    if (loader === 'object') {
        m = mockRecord(id, result.exports);
        m.mock = false;
        m.objectLoader = true;  // its `default` key is the default export
    } else {
        if (!Object.prototype.hasOwnProperty.call(kPluginExtensions, loader))
            throw new Error('Expected loader to be one of "js", "jsx", "object", "ts", "tsx", "toml", "yaml", "json", "xml", or "md"');
        const contents = result.contents;
        m = new Module(id, parent || null);
        compileInto(m, typeof contents === 'string' ? contents : Buffer.from(contents.buffer || contents, contents.byteOffset, contents.byteLength).toString(), id, kPluginExtensions[loader]);
    }
    registry.set(id, m);
    return m;
}

function plugin(options) {
    if (options === null || typeof options !== 'object') throw new TypeError('plugin needs an object as first argument');
    if (typeof options.setup !== 'function') throw new TypeError('plugin needs a setup() function');
    const filterOf = (name, constraints) => {
        if (constraints === null || typeof constraints !== 'object' || !(constraints.filter instanceof RegExp))
            throw new TypeError(`${name}() expects first argument to be an object with a filter RegExp`);
        return constraints.filter;
    };
    const build = {
        target: 'bun',
        module(specifier, callback) {
            if (typeof callback !== 'function') throw new TypeError('module() expects second argument to be a function');
            pluginModules.set(String(specifier), callback);
            return this;
        },
        onLoad(constraints, callback) {
            const filter = filterOf('onLoad', constraints);
            if (typeof callback !== 'function') throw new TypeError('onLoad() expects second argument to be a function');
            if (constraints.namespace === undefined || constraints.namespace === 'file') pluginLoads.push([filter, callback]);
            return this;
        },
        onResolve(constraints, callback) {
            const filter = filterOf('onResolve', constraints);
            if (typeof callback !== 'function') throw new TypeError('onResolve() expects second argument to be a function');
            if (constraints.namespace === undefined || constraints.namespace === 'file') pluginResolves.push([filter, callback]);
            return this;
        },
    };
    const r = options.setup(build);
    return r !== null && typeof r === 'object' && typeof r.then === 'function' ? r.then(() => undefined) : undefined;
}
plugin.clearAll = function clearAll() {
    pluginModules.clear();
    pluginLoads.length = 0;
    pluginResolves.length = 0;
};

function load(filename, parent) {
    const mocked = mocks.get(filename);
    if (mocked) return mocked;
    if (parent && parent.graph) return loadInGraph(filename, parent);
    let m = registry.get(filename);
    if (m) return m;
    for (let i = 0; i < pluginLoads.length; i++) {
        if (!pluginLoads[i][0].test(filename)) continue;
        m = pluginRecord(filename, pluginResult(pluginLoads[i][1]({ path: filename })), parent);
        Module._cache[filename] = m;
        return m;
    }
    m = new Module(filename, parent);
    registry.set(filename, m);
    Module._cache[filename] = m;
    if (parent && parent.children) parent.children.push(m);
    try {
        compileInto(m, readSource(filename), filename);
    } catch (e) {
        registry.delete(filename);
        delete Module._cache[filename];
        throw e;
    }
    return m;
}

/// `load` for a module of a Bun.ModuleGraph: the graph's own registry, and no plugins.
function loadInGraph(filename, parent) {
    const registry = parent.graph.registry;
    let m = registry.get(filename);
    if (m) return m;
    m = new Module(filename, parent);
    registry.set(filename, m);
    try {
        compileInto(m, readSource(filename), filename);
    } catch (e) {
        registry.delete(filename);
        throw e;
    }
    return m;
}

/// The namespace of `specifier` in a Bun.ModuleGraph, when its modules have run.
function importInGraph(graph, specifier) {
    const root = new Module(path.join(process.cwd(), '[module-graph]'), null);
    root.graph = graph;
    const m = moduleFor(specifier, root, true);
    const p = evaluate(m);
    return p ? p.then(() => namespaceOf(m)) : Promise.resolve(namespaceOf(m));
}

function moduleFor(specifier, parent, esm) {
    if (pluginModules.size !== 0 && pluginModules.has(specifier))
        return registry.get(specifier) || pluginRecord(specifier, pluginResult(pluginModules.get(specifier)()), parent);
    if (pluginResolves.length !== 0 && isPathSpecifier(specifier)) {
        // A specifier that is a path may be sent elsewhere (Bun asks its run time plugins about these only).
        for (let i = 0; i < pluginResolves.length; i++) {
            if (!pluginResolves[i][0].test(specifier)) continue;
            const r = pluginResult(pluginResolves[i][1]({ path: specifier, importer: parent ? parent.filename : '' }));
            if (r !== null && typeof r === 'object' && typeof r.path === 'string') {
                specifier = r.path;
                break;
            }
        }
    }
    const id = resolve(specifier, parent && parent.filename, esm);
    if (!path.isAbsolute(id)) return loadBuiltin(id);
    return load(id, parent);
}

// ---- ES modules ----
class ModuleHost {
    constructor(m) { this.m = m; }
    export(list) {
        const ns = this.m.ns;
        for (let i = 0; i < list.length; i += 2)
            Object.defineProperty(ns, list[i], { get: list[i + 1], enumerable: true, configurable: true });
    }
    import(specifier, options) {
        const from = this.m;
        return new Promise((resolve, reject) => {
            try {
                const dep = moduleFor(String(specifier), from, true);
                const p = evaluate(dep);
                if (p) p.then(() => resolve(namespaceOf(dep)), reject);
                else resolve(namespaceOf(dep));
            } catch (e) {
                reject(e);
            }
        });
    }
    get meta() {
        const m = this.m;
        const meta = {
            url: fileUrlOf(m.filename),
            path: m.filename,
            dir: m.path,
            file: path.basename(m.filename),
            dirname: m.path,
            filename: m.filename,
            main: m.isMain,
            resolve: (s) => {
                s = String(s);
                let r;
                try {
                    r = resolve(s, m.filename, true);
                } catch (e) {
                    // A path that names no file is still a URL, as in Bun.
                    if (s.startsWith('node:') || s.startsWith('bun:')) return s;
                    if (!isPathSpecifier(s)) throw e;
                    r = path.resolve(m.path, s);
                }
                return path.isAbsolute(r) ? (kWindows ? fileUrlOf(r) : 'file://' + r) : r;
            },
            require: makeRequire(m),
            env: process.env,
        };
        Object.defineProperty(this, 'meta', { value: meta });
        return meta;
    }
    // The CommonJS names an ES module may use, as in Bun (the engine reads them from here: libscript T0-23): require,
    // __filename and __dirname; module and exports are undefined in an ES module there.
    get require() { return this.meta.require; }
    get module() { return undefined; }
    get exports() { return undefined; }
    get __filename() { return this.m.filename; }
    get __dirname() { return this.m.path; }
}

function emptyNamespace() {
    const ns = Object.create(null);
    Object.defineProperty(ns, Symbol.toStringTag, { value: 'Module' });
    return ns;
}

function link(m) {
    if (m.ns) return;
    m.ns = emptyNamespace();
    m.state = kLinked;
    const info = m.info;
    m.deps = info.requests.map((r) => {
        const dep = moduleFor(r.specifier, m, true);
        if (r.type === 'json' && dep.kind !== 'json') {
            const e = new TypeError(`Module "${dep.id}" is not of type "json"`);
            throw e;
        }
        return dep;
    });
    for (const e of info.exports) {
        if (e.request < 0) continue;
        const dep = m.deps[e.request];
        if (e.importName === '*') {
            Object.defineProperty(m.ns, e.name, { get: () => namespaceOf(dep), enumerable: true, configurable: true });
        } else {
            const name = e.importName;
            Object.defineProperty(m.ns, e.name, { get: () => namespaceOf(dep)[name], enumerable: true, configurable: true });
        }
    }
    for (const s of info.stars) {
        const dep = m.deps[s];
        for (const name of exportNames(dep, new Set())) {
            if (name === 'default' || Object.prototype.hasOwnProperty.call(m.ns, name)) continue;
            Object.defineProperty(m.ns, name, { get: () => namespaceOf(dep)[name], enumerable: true, configurable: true });
        }
    }
}

/// What a module exports, known before it runs for an ES module; a CommonJS module's keys once it ran.
function exportNames(m, seen) {
    if (seen.has(m)) return [];
    seen.add(m);
    if (m.kind === 'esm') {
        const out = m.info.exports.map((e) => e.name);
        for (const s of m.info.stars) for (const n of exportNames(m.deps[s], seen)) if (n !== 'default') out.push(n);
        return out;
    }
    if (m.kind === 'builtin' || m.kind === 'cjs') {
        if (m.state !== kEvaluated) evaluate(m);
        const ex = m.exports;
        return ex !== null && (typeof ex === 'object' || typeof ex === 'function') ? Object.keys(ex) : [];
    }
    return [];
}

/// The namespace object an import of `m` sees.
function namespaceOf(m) {
    if (m.ns) return m.ns;
    if (m.kind === 'json') {
        if (m.state !== kEvaluated) evaluate(m);
        m.ns = emptyNamespace();
        Object.defineProperty(m.ns, 'default', { value: m.exports, enumerable: true });
        // A data file's top-level keys are named exports too, as Bun gives them.
        const ex = m.exports;
        if (ex !== null && typeof ex === 'object' && !Array.isArray(ex))
            for (const k of Object.keys(ex)) if (k !== 'default') Object.defineProperty(m.ns, k, { value: ex[k], enumerable: true });
        return m.ns;
    }
    // CommonJS and builtins: `default` is module.exports (its `default` for a Babel-made `__esModule`), and each own key
    // of module.exports a live named export.
    if (m.state !== kEvaluated && m.state !== kEvaluating) evaluate(m);
    const ns = emptyNamespace();
    const ex = m.exports;
    const interop = ex && (ex.__esModule || m.mock || m.objectLoader) && Object.prototype.hasOwnProperty.call(ex, 'default') && (m.kind !== 'builtin' || ex.__esModule);
    Object.defineProperty(ns, 'default', { get: () => (interop ? m.exports.default : m.exports), enumerable: true });
    if (ex !== null && (typeof ex === 'object' || typeof ex === 'function')) {
        for (const k of Object.keys(ex)) {
            if (k === 'default') continue;
            Object.defineProperty(ns, k, { get: () => m.exports[k], enumerable: true });
        }
        if (m.id === 'node:process') {
            // `process` is an EventEmitter: its methods are exports of node:process too.
            for (const k of [...Object.keys(require('node/events').prototype), ...internal.processExtra]) {
                if (k[0] !== '_' || internal.processExtra.has(k)) Object.defineProperty(ns, k, { get: () => m.exports[k], enumerable: true, configurable: true });
            }
        }
        if (m.kind === 'builtin' && typeof ex === 'object') {
            // Builtins export methods that are not enumerable on some classes; their own names are what Node offers.
            // Such a name can be imported, and is not among the names the namespace lists.
            for (const k of Object.getOwnPropertyNames(ex)) {
                if (k === 'default' || Object.prototype.hasOwnProperty.call(ns, k)) continue;
                Object.defineProperty(ns, k, { get: () => m.exports[k], enumerable: false });
            }
        }
    }
    if (m.state === kEvaluated) m.ns = ns;
    return ns;
}

/// Run `m` and what it imports, depth first. Undefined when everything ran now; a promise when a module awaits at its
/// top level.
function evaluate(m) {
    if (m.state === kEvaluated) return m.promise || undefined;
    if (m.state === kErrored) throw m.error;
    if (m.state === kEvaluating) return undefined;  // a cycle: it is further up this chain
    m.state = kEvaluating;
    try {
        if (m.kind === 'json') {
            const format = m.dataFormat || '.json';
            if (format === '.html') {
                // An HTML import: what Bun.serve's routes serve as a page (bun/html_bundle).
                m.exports = new (require('bun/html_bundle').HTMLBundle)(m.filename);
            } else if (format === '.json') {
                try { m.exports = JSON.parse(m.jsonSource); } catch (e) { throw new SyntaxError(`${m.filename}: ${e.message}`); }
            } else {
                m.exports = require(format === '.toml' ? 'bun/toml' : 'bun/yaml').parse(m.jsonSource);
            }
            m.jsonSource = undefined;
            finish(m);
            return undefined;
        }
        if (m.kind === 'cjs') {
            runCommonJS(m);
            finish(m);
            return undefined;
        }
        let pending = null;
        for (const dep of m.deps) {
            const p = evaluate(dep);
            if (p) (pending || (pending = [])).push(p);
        }
        const run = () => {
            const fn = m.info.fn;
            const args = [m.graph ? Object.assign(new ModuleHost(m), m.graph.globals) : new ModuleHost(m)];
            for (const i of m.info.imports) {
                const dep = m.deps[i.request];
                args.push(namespaceOf(dep));
            }
            const r = fn.apply(undefined, args);
            if (m.info.isAsync) return r.then(() => finish(m), (e) => fail(m, e));
            finish(m);
            return undefined;
        };
        if (pending) {
            m.promise = Promise.all(pending).then(run).catch((e) => { fail(m, e); throw e; });
            return m.promise;
        }
        const r = run();
        if (r) {
            m.promise = r.then(() => { if (m.state === kErrored) throw m.error; });
            return m.promise;
        }
        return undefined;
    } catch (e) {
        fail(m, e);
        throw e;
    }
}

function finish(m) {
    m.state = kEvaluated;
    m.loaded = true;
    m.info = m.info ? { exports: m.info.exports, stars: m.info.stars, isAsync: m.info.isAsync } : null;
}
function fail(m, e) {
    m.state = kErrored;
    m.error = e;
}

function runCommonJS(m) {
    const fn = m.info.fn;
    const require = makeRequire(m);
    if (m.graph) fn.call(m.exports, m.exports, require, m, m.filename, m.path, ...m.graph.values, new ModuleHost(m));
    else fn.call(m.exports, m.exports, require, m, m.filename, m.path, new ModuleHost(m));
}

function makeRequire(m) {
    const require = function require(specifier) {
        const dep = moduleFor(specifier, m, false);
        if (dep.kind === 'builtin') return dep.exports;
        if (dep.kind === 'esm') {
            const p = evaluate(dep);
            if (p) {
                const e = new Error(`require() cannot be used on an ESM graph with top-level await. Use import() instead. To see where the top-level await occurs, use --experimental-print-required-tla.\n  From ${m.filename}\n  Requiring ${dep.filename}`);
                e.code = 'ERR_REQUIRE_ASYNC_MODULE';
                throw e;
            }
            return dep.ns;
        }
        if (dep.state !== kEvaluated && dep.state !== kEvaluating) evaluate(dep);
        return dep.exports;
    };
    require.resolve = function resolveFn(specifier, options) {
        if (options && options.paths) {
            for (const p of options.paths) {
                try { return resolve(specifier, path.join(path.resolve(p), 'index.js'), false); } catch {}
            }
        }
        try {
            return resolve(specifier, m.filename, false);
        } catch (e) {
            if (e instanceof internal.require('internal/messages').ResolveMessage) throw notFound(String(specifier), m.filename, false, 'require-resolve');
            throw e;
        }
    };
    require.resolve.paths = (s) => (builtinId(s) ? null : nodeModulePaths(m.path));
    require.cache = Module._cache;
    require.main = mainModule;
    require.extensions = Module._extensions;
    return require;
}

let mainModule = null;

function runMain(file) {
    const p = path.resolve(file);
    let filename;
    try {
        filename = resolvePath(p, kImportConditions);
    } catch {}
    if (!filename) {
        if (!file.startsWith('.') && !path.isAbsolute(file)) {
            try { filename = resolve(file, null, true); } catch {}
        }
    }
    if (!filename || !path.isAbsolute(filename)) {
        const e = new Error(`Module not found "${file}"`);
        e.code = 'ERR_MODULE_NOT_FOUND';
        throw e;
    }
    process.argv[1] = filename;
    const m = new Module(filename, null);
    m.isMain = true;
    mainModule = m;
    registry.set(filename, m);
    Module._cache[filename] = m;
    process.mainModule = m;
    compileInto(m, readSource(filename), filename);
    const r = evaluate(m);
    if (r) r.catch((e) => internal.onUncaught(e));
}

/// A standalone executable's program (pechka build --compile): the bundle, an ES module named under /$bunfs/root/. Its
/// code image, when it has one, spares the parse and the compile.
function runStandalone(program) {
    // The files the executable holds are files under /$bunfs/root/ from here on.
    if (program.files.length !== 0) require('bun/embedded').install();
    const filename = program.name;
    const m = new Module(filename, null);
    m.isMain = true;
    mainModule = m;
    registry.set(filename, m);
    Module._cache[filename] = m;
    process.mainModule = m;
    const fn = program.info !== undefined ? native.standaloneFunction() : undefined;
    if (fn !== undefined) {
        m.info = JSON.parse(program.info);
        m.info.fn = fn;
        m.kind = m.info.isModule ? 'esm' : 'cjs';
        if (m.kind === 'esm') link(m);
    } else {
        compileInto(m, native.standaloneSource(), filename);
    }
    const r = evaluate(m);
    if (r) r.catch((e) => internal.onUncaught(e));
}

/// For the test runner: load and run one file as a module of its own; a promise when it is an async ES module.
function loadFile(filename) {
    const m = new Module(filename, null);
    registry.set(filename, m);
    Module._cache[filename] = m;
    compileInto(m, readSource(filename), filename);
    return evaluate(m);
}

function runEval(source) {
    const filename = path.join(process.cwd(), '[eval]');
    const m = new Module(filename, null);
    m.isMain = true;
    mainModule = m;
    const compiled = native.compile(source, '[eval]', false, kScriptParams);
    if (compiled.isModule) {
        m.info = compiled;
        m.kind = 'esm';
        link(m);
        const r = evaluate(m);
        if (r) r.catch((e) => internal.onUncaught(e));
        return undefined;
    }
    // A script: its value is that of its last statement, in the global scope as with `node -e`.
    globalThis.require = makeRequire(m);
    globalThis.module = m;
    globalThis.exports = m.exports;
    globalThis.__filename = filename;
    globalThis.__dirname = m.path;
    return native.evalScript(source, '[eval]');
}

module.exports = { Module, resolve, runMain, runStandalone, runEval, loadFile, mockModule, plugin, notFound, builtinModules, makeRequire, loadBuiltin, builtinId, jsxPragmaFor, listDirectories, packageScope,
    conditionsFor, bunBuiltinNames: Object.keys(bunBuiltins), importInGraph, scriptParams: kScriptParams };
