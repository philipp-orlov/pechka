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
const diagnostics = require('internal/diagnostics');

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
const bunBuiltins = { bun: 'bun/bun_module', 'bun:bundle': 'bun/bundle', 'bun:test': 'bun/test', 'bun:sqlite': 'bun/sqlite', 'bun:ffi': 'bun/ffi', 'bun:jsc': 'bun/jsc' };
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

// ---- the module mocks of `pechka test` (internal/module_mocks) ----
let mocking = null;  // what it does at each step of a module; null outside a test run

function loadBuiltin(id, parent) {
    const mocked = mocking !== null && mocking.find(id, parent);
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
let kExtensions = ['.tsx', '.jsx', '.ts', '.mjs', '.js', '.cjs', '.json'];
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
        if (k !== 0) kindCache.set(p, k);  // (what is not there now may be made later)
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
    if (pj !== null || !early) packageJsonCache.set(file, pj);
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
        // As Bun: "main", then the index file, then "module".
        for (const field of mainFields || (conditions.has('browser') && conditions.has('import') ? ['module', 'main'] : ['main', 'module'])) {
            const main = pj[field];
            if (field === 'module' && mainFields === null && typeof pj.main !== 'string') {
                const f = tryIndex(dir);
                if (f) return f;
            }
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
    if (early) return undefined;  // (`followPackages`)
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
const kImportConditions = new Set(['bun', 'import', 'node', 'node-addons', 'module', 'default']);
const kRequireConditions = new Set(['bun', 'require', 'node', 'node-addons', 'module', 'default']);

// ---- tsconfig.json's "paths" and "baseUrl" ----
const aliasCache = new Map();  // directory -> { paths: [[before *, after *, targets]], pathsBase, baseUrl }, or null

/// A config with those it extends under it: { paths, pathsBase, baseUrl, oldDecorators, metadata }.
function readAliases(file, seen) {
    const config = seen.has(file) ? null : readConfigJson(file);
    if (config === null || typeof config !== 'object') return null;
    seen.add(file);
    const dir = path.dirname(file);
    let out = { paths: undefined, pathsBase: undefined, baseUrl: undefined, oldDecorators: undefined, metadata: undefined };
    for (const parent of config.extends === undefined ? [] : [].concat(config.extends)) {
        let p = String(parent);
        if (isPathSpecifier(p)) p = path.resolve(dir, p);
        else {
            for (let d = dir; ; d = path.dirname(d)) {
                const at = path.join(d, 'node_modules', p);
                if (kind(at) !== 0 || kind(at + '.json') === 1) { p = at; break; }
                if (isRoot(d)) break;
            }
        }
        if (kind(p) === 2) p = path.join(p, 'tsconfig.json');
        else if (kind(p) !== 1) p += '.json';
        const from = readAliases(p, seen);
        if (from !== null) for (const k of Object.keys(out)) if (from[k] !== undefined) out[k] = from[k];
    }
    const o = config.compilerOptions || {};
    if (typeof o.baseUrl === 'string') out.baseUrl = path.resolve(dir, o.baseUrl);
    if (o.paths && typeof o.paths === 'object') {
        out.paths = o.paths;
        out.pathsBase = dir;
    }
    if (o.experimentalDecorators !== undefined) out.oldDecorators = o.experimentalDecorators === true;
    if (o.emitDecoratorMetadata !== undefined) out.metadata = o.emitDecoratorMetadata === true;
    return out;
}

/// The aliases of the nearest tsconfig.json (or jsconfig.json) above `dir`, or null. A package has none.
function aliasesFor(dir) {
    let found = aliasCache.get(dir);
    if (found !== undefined) return found;
    found = null;
    if (path.basename(dir) !== 'node_modules') {
        const file = tsconfig !== null ? tsconfig : [dir + kSep + 'tsconfig.json', dir + kSep + 'jsconfig.json'].find((f) => kind(f) === 1);
        if (file !== undefined) {
            const r = readAliases(file, new Set());
            if (r !== null && (r.paths !== undefined || r.baseUrl !== undefined)) {
                const paths = Object.keys(r.paths || {}).filter((k) => Array.isArray(r.paths[k])).map((k) => {
                    const star = k.indexOf('*');
                    return [star < 0 ? k : k.slice(0, star), star < 0 ? null : k.slice(star + 1), r.paths[k].map(String)];
                });
                // The exact names first, then the longest beginning.
                paths.sort((a, b) => (a[1] === null ? 0 : 1) - (b[1] === null ? 0 : 1) || b[0].length - a[0].length);
                found = { paths, base: r.baseUrl || r.pathsBase, baseUrl: r.baseUrl };
            }
        } else if (!isRoot(dir)) found = aliasesFor(path.dirname(dir));
    }
    aliasCache.set(dir, found);
    return found;
}

/// The targets of `specifier` in "paths", with what its * stands for in them; null when it has none.
function pathTargets(aliases, specifier) {
    for (const [before, after, targets] of aliases.paths) {
        if (after === null ? specifier !== before : !(specifier.startsWith(before) && specifier.endsWith(after) && specifier.length >= before.length + after.length)) continue;
        const star = after === null ? '' : specifier.slice(before.length, specifier.length - after.length);
        return targets.map((t) => t.replace('*', () => star));
    }
    return null;
}

function resolveAlias(aliases, specifier, conditions) {
    for (const target of pathTargets(aliases, specifier) || []) {
        const f = resolvePath(path.resolve(aliases.base, target), conditions) || (isPathSpecifier(target) ? null : builtinId(target));
        if (f) return f;
    }
    return aliases.baseUrl === undefined ? null : resolvePath(path.resolve(aliases.baseUrl, specifier), conditions);
}

/// For import.meta.glob: the pattern that an alias (tsconfig.json's, or "imports" of package.json) stands for, as
/// [directory, pattern], or null.
function aliasOf(pattern, dir) {
    if (pattern[0] === '#') {
        const scope = packageScope(dir);
        const target = scope && scope[1].imports ? resolveMap(scope[1].imports, pattern, kImportConditions) : undefined;
        if (typeof target === 'string') return [scope[0], target];
    }
    const aliases = aliasesFor(dir);
    if (aliases === null) return null;
    const targets = pathTargets(aliases, pattern);
    if (targets !== null && targets.length !== 0) return [aliases.base, targets[0]];
    return aliases.baseUrl === undefined ? null : [aliases.baseUrl, pattern];
}

/// A specifier's path and its query ("?x#y", or '').
function splitQuery(specifier) {
    const q = specifier.indexOf('?');
    if (q <= 0 || (path.isAbsolute(specifier) && kind(specifier) === 1)) return [specifier, ''];
    return [specifier.slice(0, q), specifier.slice(q)];
}

/// specifier -> builtin id, or an absolute file path with the specifier's query. `conds`: other conditions than the
/// runtime's (the bundler's for a browser).
function resolve(specifier, fromFile, esm, conds) {
    if (typeof specifier !== 'string') throw new TypeError('The module specifier must be a string');
    const [id, query] = resolveParts(specifier, fromFile, esm, conds);
    return path.isAbsolute(id) ? id + query : id;
}

const realFiles = new Map();
/// The file that `id` leads to over symbolic links: a module is known by that name, and finds its own imports from there.
function realOf(id) {
    if (preserveSymlinks || !path.isAbsolute(id)) return id;
    let real = realFiles.get(id);
    if (real === undefined) {
        real = extensionsSet ? undefined : native.fileAt('/', id);
        if (real === undefined) real = fsn.realpath(id);
        if (typeof real !== 'string') real = id;
        realFiles.set(id, real);
    }
    return real;
}

/// What specifiers named in a folder: folder -> specifier -> file. (Only by the runtime's conditions, and not what NODE_PATH led to.)
const importsOf = new Map(), requiresOf = new Map();

/// What a specifier names, and its query.
function resolveParts(specifier, fromFile, esm, conds) {
    if (conds !== undefined || !fromFile || typeof specifier !== 'string' || dirListings !== null) return resolvePartsNow(specifier, fromFile, esm, conds);
    const dir = path.dirname(fromFile), of = esm ? importsOf : requiresOf;
    let known = of.get(dir);
    if (known === undefined) of.set(dir, known = new Map());
    let id = known.get(specifier);
    if (id !== undefined) return [id, ''];
    if (!extensionsSet && !preserveSymlinks && isPathSpecifier(specifier) && !specifier.includes('?')) id = native.fileAt(dir, specifier);
    if (id === undefined) {
        const parts = resolvePartsNow(specifier, fromFile, esm, conds);
        if (parts[1] !== '' || !path.isAbsolute(parts[0]) || process.env.NODE_PATH) return parts;
        id = parts[0];
    }
    known.set(specifier, id);
    return [id, ''];
}
function resolvePartsNow(specifier, fromFile, esm, conds) {
    const [name, query] = splitQuery(String(specifier));
    if (query === '') return [realOf(resolveName(name, fromFile, esm, conds)), ''];
    try {
        return [realOf(resolveName(name, fromFile, esm, conds)), query];
    } catch (e) {
        if (e instanceof internal.require('internal/messages').ResolveMessage) throw notFound(String(specifier), fromFile || process.cwd(), esm);
        throw e;
    }
}

function resolveName(specifier, fromFile, esm, conds) {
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
    const aliases = aliasesFor(fromDir);
    if (aliases !== null) {
        const f = resolveAlias(aliases, specifier, conditions);
        if (f) return f;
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
                    return resolveName(target, scope[0] + kSep + 'package.json', esm, conds);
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
    constructor(id, parent, query = '') {
        this.id = id + query;
        this.filename = id + query;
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
        this.passed = null;  // the names it passes on of other ES modules: [name, module, name there]
        this.promise = null;
        this.error = undefined;
        this.isMain = false;
        if (query !== '') Object.defineProperty(this, '_query', { value: query });
        // The Bun.ModuleGraph a module is of (bun/module_graph); the program's own modules have none.
        this.graph = parent ? parent.graph : undefined;
    }
    require(id) { return makeRequire(this)(id); }
    _compile(content, filename) {
        require('internal/code_strings').refuse();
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

/// The file of a module: its filename without the query of the import.
function fileOf(m) { return m._query === undefined ? m.filename : m.filename.slice(0, -m._query.length); }

const modulePaths = new Map();  // folder -> its `nodeModulePaths`
function nodeModulePaths(from) {
    from = path.resolve(from);
    const known = modulePaths.get(from);
    if (known !== undefined) return known.slice();
    const out = [];
    for (let d = from; ; d = path.dirname(d)) {
        if (path.basename(d) !== 'node_modules') out.push(isRoot(d) ? d.slice(0, -1) + kSep + 'node_modules' : d + kSep + 'node_modules');
        if (isRoot(d)) break;
    }
    modulePaths.set(from, out);
    return out.slice();
}

const kTsExtensions = new Set(['.ts', '.tsx', '.mts', '.cts']);
const kJsExtensions = new Set(['.js', '.mjs', '.cjs']);

let onRead = null;  // `--watch`: takes each file that is loaded

// While the main module loads: the files that a module names are read and parsed by other threads before they are asked for.
let ahead = false;

function readSource(filename) {
    if (onRead !== null) onRead(filename);
    const text = fsn.readFile(filename, true);
    if (typeof text === 'number') throw require('internal/errors').uvException(text, 'open', filename);
    return text;
}

/// CommonJS by its extension, or by the package's "type": never an ES module for want of another sign.
function isCommonJs(filename, ext) {
    if (ext === '.cjs' || ext === '.cts') return true;
    if (ext === '.mjs' || ext === '.mts') return false;
    const scope = packageScope(path.dirname(path.resolve(filename)));  // (that of `-e` is a name alone)
    return scope !== null && scope[1].type === 'commonjs';
}

/// `native.compile` with the names of a CommonJS module. A file that declares one of them itself (`const module = 3`) is an ES
/// module, as in Bun, with no import or export in it too.
function compileText(source, filename, ext, params, jsx) {
    const typescript = kTsExtensions.has(ext);
    try {
        return native.compile(source, filename, typescript, params, jsx);
    } catch (e) {
        if (!(e instanceof SyntaxError) || !/^Identifier '(exports|require|module|__filename|__dirname)' has already/.test(e.message)
            || isCommonJs(filename, ext)) throw e;
        return native.compile(source + '\nexport {};', filename, typescript, params, jsx);
    }
}

/// A script without an extension, or the code of `-e`, is TSX, as in Bun: what is no JavaScript is made JavaScript.
function compileBare(source, filename, dir) {
    try {
        return [compileText(source, filename, '', kScriptParams), source];
    } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        const pragma = (source.includes('@jsx') ? '' : jsxPragmaFor(dir)) + (process.env.NODE_ENV !== 'production' ? '/* @jsxDev */' : '');
        try {
            source = native.transpile(source.startsWith('#!') ? source.replace(/^.*/, () => pragma) : pragma + source, filename + '.tsx', true, false, false, null).code;
        } catch (e) {
            e.message = e.message.replace(filename + '.tsx', () => filename);
            throw e;
        }
        return [compileText(source, filename, '', kScriptParams), source];
    }
}

/// The engine reads the JSX settings from pragmas; those of the nearest tsconfig.json go in front, on line 1, and, as Bun
/// outside production, the development form (jsxDEV from jsx-dev-runtime).
function withJsx(source, filename) {
    let pragma = source.includes('@jsx') ? '' : jsxPragmaFor(path.dirname(filename));
    if (process.env.NODE_ENV !== 'production') pragma += '/* @jsxDev */';
    return pragma === '' ? source : source.startsWith('#!') ? source.replace(/^.*/, (l) => l + pragma) : pragma + source;
}

/// (Few sources have the word: the module that reads them is loaded for those.)
const mayCallGlob = (source) => source.includes('glob') && require('internal/import_glob').mayCall(source);

/// `compileInto` for a file of plain JavaScript, which is most of them. False: nothing was done.
function compileFile(m, filename, ext) {
    if (!kJsExtensions.has(ext) || onRead !== null || mocking !== null || replacing || m.graph) return false;
    let compiled;
    try {
        compiled = native.compileFile(filename, ahead);
    } catch (e) {
        if (e instanceof SyntaxError) return false;  // `compileInto` says what is wrong, or reads the file in another way
        throw e;
    }
    if (compiled === undefined || (!compiled.isModule && ext === '.mjs')) return false;
    m.info = compiled;
    m.kind = compiled.isModule ? 'esm' : 'cjs';
    if (compiled.packages !== undefined) followPackages(compiled.packages, filename, compiled.isModule);
    if (compiled.isModule) link(m);
    return true;
}

/// The files of these packages are read ahead. (Nothing is thrown, and a package.json may be there later.)
function followPackages(specifiers, filename, esm) {
    const files = [];
    early = true;
    for (const specifier of specifiers) {
        if (builtinId(specifier) !== null) continue;
        try {
            const id = resolveParts(specifier, filename, esm)[0];
            if (!registry.has(id)) files.push(id);
        } catch {}
    }
    early = false;
    if (files.length !== 0) native.followFiles(files);
}
let early = false;

/// Read and compile a file into `m`; the module's dependencies are linked (ES) but nothing runs. `as`: the extension
/// to read it by, when it is not the file's (a plugin names a loader).
function compileInto(m, source, filename, as) {
    const ext = as || path.extname(filename);
    if (mayCallGlob(source)) {
        const r = require('internal/import_glob').expand(source, filename, module.exports, () => ext === '.mjs' || ext === '.mts' || compileText(source, filename, ext, kScriptParams).isModule);
        source = r.source;
        m.globs = r.replaced;
    }
    if (ext === '.json' || ext === '.toml' || ext === '.yaml' || ext === '.yml' || ext === '.html') {
        // Data files, as Bun imports them: the parsed value is the default export (and module.exports).
        m.kind = 'json';
        m.jsonSource = source;
        m.dataFormat = ext;
        return;
    }
    if (mocking !== null) {
        const r = mocking.hoist(source, filename, (text) => ext === '.mjs' || ext === '.mts' || compileText(text, filename, ext, kScriptParams).isModule);
        if (r !== null) { source = r.source; m.lazy = r.lazy; }
    }
    if (ext === '.jsx' || ext === '.tsx') source = withJsx(source, filename);
    if (kTsExtensions.has(ext) && source.includes('@')) {
        const pragma = decoratorPragmaFor(path.dirname(filename));
        if (pragma) source = source.startsWith('#!') ? source.replace('\n', () => '\n' + pragma) : pragma + source;
    }
    // A file with macro imports: their calls are run now (internal/macros).
    if (!noMacros && source.includes('macro') && /\bwith\s*\{\s*type\s*:\s*["']macro["']/.test(source)) {
        source = require('internal/macros').expand(source, (specifier) => {
            const dep = moduleFor(specifier, m, true);
            if (evaluate(dep)) native.drainJobs();
            return namespaceOf(dep);
        });
    }
    // (A graph's `globals` are more names of the module's scope.)
    const params = m.graph ? m.graph.params : kScriptParams;
    let compiled, jsx = ext === '.jsx' || ext === '.tsx';
    try {
        compiled = ext === '' && !m.graph ? compileBare(source, filename, path.dirname(filename))[0]
            : compileText(source, filename, ext, params, jsx);
    } catch (e) {
        // JSX in a .js file, as Bun reads it. (The error of code that is wrong in another way is the first one.)
        if (!(e instanceof SyntaxError) || !kJsExtensions.has(ext) || !source.includes('<')) throw e;
        const pragma = withJsx(source, filename);
        try { compiled = compileText(pragma, filename, ext, params, true); } catch { throw e; }
        [source, jsx] = [pragma, true];
    }
    // A .mjs or .mts file is an ES module (strict) with no import or export in it too.
    if (!compiled.isModule && (ext === '.mjs' || ext === '.mts'))
        compiled = native.compile(source + '\nexport {};', filename, kTsExtensions.has(ext), params, jsx);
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
    if (jsxOptions !== null) {
        const { runtime, factory, fragment, importSource } = jsxOptions;
        const words = [`@jsxRuntime ${runtime === 'classic' || runtime === 'react' || (runtime === undefined && factory) ? 'classic' : 'automatic'}`];
        if (factory) words.push('@jsx ' + factory);
        if (fragment) words.push('@jsxFrag ' + fragment);
        if (importSource) words.push('@jsxImportSource ' + importSource);
        return `/* ${words.join(' ')} */`;
    }
    if (jsxPragmas.has(dir)) return jsxPragmas.get(dir);
    let pragma = '';
    const config = tsconfig !== null ? readConfigJson(tsconfig) : readConfigJson(path.join(dir, 'tsconfig.json')) || readConfigJson(path.join(dir, 'jsconfig.json'));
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

const decoratorPragmas = new Map();
/// "experimentalDecorators" and "emitDecoratorMetadata" of the nearest tsconfig.json above a TypeScript file, as the
/// comment that the engine reads; '' for standard decorators.
function decoratorPragmaFor(dir) {
    let pragma = decoratorPragmas.get(dir);
    if (pragma === undefined) {
        const file = [dir + kSep + 'tsconfig.json', dir + kSep + 'jsconfig.json'].find((f) => kind(f) === 1);
        if (file !== undefined) pragma = decoratorPragma(readAliases(file, new Set()) || {});
        else pragma = isRoot(dir) ? '' : decoratorPragmaFor(path.dirname(dir));
        decoratorPragmas.set(dir, pragma);
    }
    return pragma;
}
function decoratorPragma({ oldDecorators, metadata }) {
    return !oldDecorators ? '' : metadata ? '/* @experimentalDecorators @emitDecoratorMetadata */' : '/* @experimentalDecorators */';
}

/// The record for `filename`, compiled and (ES) linked; made on first use.
// ---- Bun.plugin (run time): modules by name, files loaded by a callback, path specifiers resolved by one ----
const pluginModules = new Map();  // specifier -> callback
const pluginLoads = [];           // [filter, callback, namespace]: files, and modules of a namespace of the plugin's
const pluginResolves = [];        // [filter, callback]: specifiers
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
        m = new Module(id, null);
        m.exports = result.exports;
        m.state = kEvaluated;
        m.loaded = true;
        m.objectLoader = true;  // its `default` key is the default export
    } else {
        if (!Object.prototype.hasOwnProperty.call(kPluginExtensions, loader))
            throw new Error('Expected loader to be one of "js", "jsx", "object", "ts", "tsx", "toml", "yaml", "json", "xml", or "md"');
        require('internal/code_strings').refuse();
        const contents = result.contents;
        m = new Module(id, parent || null);
        compileInto(m, typeof contents === 'string' ? contents : Buffer.from(contents.buffer || contents, contents.byteOffset, contents.byteLength).toString(), id, kPluginExtensions[loader]);
    }
    registry.set(id, m);
    return m;
}

/// The module that a plugin's onLoad makes of `path`, or undefined when none takes it: one that gives undefined lets the
/// next have the file. `id` is the module's name.
function pluginLoaded(namespace, path, id, parent) {
    for (let i = 0; i < pluginLoads.length; i++) {
        const [filter, callback, of] = pluginLoads[i];
        if (of !== namespace || !filter.test(path)) continue;
        const result = pluginResult(callback(namespace === 'file' ? { path } : { path, namespace }));
        if (result !== undefined) return pluginRecord(id, result, parent);
    }
    return undefined;
}

/// What the plugins make of a specifier: the module of a namespace of theirs, or the specifier to go on with.
function pluginResolved(specifier, parent) {
    for (let i = 0; i < pluginResolves.length; i++) {
        if (!pluginResolves[i][0].test(specifier)) continue;
        const r = pluginResult(pluginResolves[i][1]({ path: specifier, importer: parent ? parent.filename : '' }));
        if (r === null || typeof r !== 'object' || typeof r.path !== 'string') continue;
        specifier = r.namespace === undefined || r.namespace === 'file' ? r.path : r.namespace + ':' + r.path;
        break;
    }
    const colon = specifier.indexOf(':');
    if (colon <= 0) return specifier;
    return registry.get(specifier) || pluginLoaded(specifier.slice(0, colon), specifier.slice(colon + 1), specifier, parent) || specifier;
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
            pluginLoads.push([filter, callback, constraints.namespace === undefined ? 'file' : String(constraints.namespace)]);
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

// ---- how a file is read ----
/// By its extension; a file of another one is its path.
const kLoaders = { '.js': '.js', '.cjs': '.cjs', '.mjs': '.mjs', '.jsx': '.jsx', '.ts': '.ts', '.tsx': '.tsx', '.mts': '.mts', '.cts': '.cts', '.node': '.node',
    '.json': '.json', '.jsonc': 'jsonc', '.json5': 'json5', '.toml': '.toml', '.yaml': '.yaml', '.yml': '.yml', '.xml': 'xml', '.html': '.html',
    '.txt': 'text', '.text': 'text', '.md': 'md', '.markdown': 'md', '.css': 'css', '.module.css': 'cssModule' };
/// By the `type` attribute of the import.
const kTypes = { js: '.js', jsx: '.jsx', ts: '.ts', tsx: '.tsx', json: '.json', jsonc: 'jsonc', json5: 'json5', toml: '.toml', yaml: '.yaml', xml: 'xml', html: '.html',
    text: 'text', md: 'md', css: 'css', file: 'file', base64: 'file', dataurl: 'file', wasm: 'file', bytes: 'bytes', sqlite: 'sqlite', empty: 'css' };
/// By the query of the import.
const kQueries = { '?raw': 'text', '?url': 'file', '?inline': 'dataurl', '?init': 'init', '?worker': 'worker' };

function loaderOf(filename, query, type, esm) {
    if (type !== undefined && Object.hasOwn(kTypes, type)) return kTypes[type];
    if (query !== '' && Object.hasOwn(kQueries, query)) return kQueries[query];
    const ext = path.extname(filename);
    // The longest extension that has a loader: ".module.css" before ".css".
    const base = path.basename(filename);
    for (let at = base.indexOf('.', 1); at >= 0 && at < base.length - ext.length; at = base.indexOf('.', at + 1))
        if (Object.hasOwn(kLoaders, base.slice(at))) return kLoaders[base.slice(at)];
    if (Object.hasOwn(kLoaders, ext)) return kLoaders[ext];
    // require() of a package's file without an extension is code, as in Node.
    return ext === '' && !esm && filename.includes(kSep + 'node_modules' + kSep) ? '.js' : 'file';
}

/// The value of a file that is no code, by its loader. A loader in `kNamed` gives an object's keys as exports too.
const kValues = {
    text: (file) => readSource(file),
    file: (file) => file,
    css: () => ({}),
    cssModule: (file) => require('internal/css_modules').readModule(file),
    jsonc: (file) => require('bun/json_formats').JSONC.parse(readSource(file)),
    json5: (file) => require('bun/json_formats').JSON5.parse(readSource(file)),
    xml: (file) => require('bun/xml').XML.parse(readSource(file)),
    '.toml': (file) => require('bun/toml').parse(readSource(file)),
    '.yaml': (file) => require('bun/yaml').parse(readSource(file)),
    md: (file) => require('bun/markdown').markdown.html(readSource(file)),
    bytes: (file) => new Uint8Array(require('node/fs').readFileSync(file)),
    sqlite: (file) => new (require('bun/sqlite').Database)(file),
    dataurl(file) {
        const bytes = require('node/fs').readFileSync(file);
        const start = 'data:' + require('bun/mime').mimeOf(file).replace(/;charset=utf-8$/, '');
        const base64 = ';base64,' + bytes.toString('base64');
        const text = bytes.toString();
        if (!Buffer.from(text).equals(bytes)) return start + base64;
        const plain = ',' + text.replace(/[%#"\x00-\x20\x7f-\u{10ffff}]/gu, encodeURIComponent);
        return start + (plain.length <= base64.length ? plain : base64);
    },
    init(file) {
        return async (imports) => (await WebAssembly.instantiate(require('node/fs').readFileSync(file), imports || {})).instance;
    },
    worker(file) {
        return function (options) { return new Worker(file, options); };
    },
};
kValues['.yml'] = kValues['.yaml'];

// ---- what the options of the command line change (internal/options) ----
let mainFields = null, tsconfig = null, preserveSymlinks = false, extensionsSet = false, noMacros = false, replacing = false, jsxOptions = null;
/// `o`: { replace, loaders, conditions, extensions, mainFields, tsconfig, noAddons, preserveSymlinks, noMacros, jsx }. The text
/// of what is wrong with it, if something is.
function configure(o) {
    if (o.replace) { native.setReplacements(o.replace[0], o.replace[1]); replacing = true; }
    for (const [ext, name] of o.loaders || []) {
        if (!Object.hasOwn(kTypes, name)) return `invalid loader "${name}", expected one of:\n${Object.keys(kTypes).map((k) => '-  ' + k).join('\n')}`;
        kLoaders[ext] = kTypes[name];
    }
    for (const set of [kImportConditions, kRequireConditions]) {
        if (o.noAddons) set.delete('node-addons');
        for (const c of o.conditions || []) set.add(c);
    }
    if (o.extensions) { kExtensions = o.extensions; extensionsSet = true; }
    if (o.mainFields) mainFields = o.mainFields;
    if (o.tsconfig) tsconfig = o.tsconfig;
    if (o.jsx) jsxOptions = o.jsx;
    preserveSymlinks = o.preserveSymlinks;
    noMacros = o.noMacros;
    return undefined;
}

const kNamed = new Set(['cssModule', 'jsonc', 'json5', 'xml', '.toml', '.yaml', '.yml']);

/// The module of a file that is no code.
function readValue(m, how, file) {
    let value;
    try { value = kValues[how](file); } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        throw internal.require('internal/messages').buildMessage(e.message.replace(/^\w+ Parse error: /, ''), 'error', { file });
    }
    m.kind = 'json';
    m.exports = value;
    m.state = kEvaluated;
    m.loaded = true;
    const ns = m.ns = emptyNamespace();
    const named = kNamed.has(how) && value !== null && typeof value === 'object';
    if (!named && how !== 'text' && how !== 'md' && how !== 'bytes') Object.defineProperty(ns, '__esModule', { value: true, enumerable: true });
    if (how === 'sqlite') Object.defineProperty(ns, 'db', { value, enumerable: true });
    Object.defineProperty(ns, 'default', { value, enumerable: true });
    if (named && !Array.isArray(value))
        for (const k of Object.keys(value)) if (k !== 'default') Object.defineProperty(ns, k, { value: value[k], enumerable: true });
    m.isValue = true;  // require() gives the namespace
}

/// The modules that `load` put into `require.cache`: one that the program takes out there is loaded again.
const listed = new Set();
/// The module of what the program put there itself.
function putInCache(record, id) {
    if (record instanceof Module) return record;
    const m = new Module(id, null);
    Object.defineProperty(m, 'exports', { get: () => record.exports, set: (v) => { record.exports = v; }, enumerable: true });
    m.state = kEvaluated;
    m.loaded = true;
    return m;
}

/// The record for `filename` as an import with `query` and the attribute `type` sees it.
function load(filename, parent, query = '', type = undefined, esm = true) {
    const mocked = mocking !== null && mocking.find(filename, parent);
    if (mocked) return mocked;
    if (parent && parent.graph) return loadInGraph(filename, parent);
    const how = loaderOf(filename, query, type, esm), id = filename + query;
    // (An import that a `type` has read in another way is a module of its own.)
    const typed = type !== undefined && how !== loaderOf(filename, query, undefined, esm);
    const key = typed ? id + '\0' + how : id;
    let m = registry.get(key);
    const cached = Module._cache[id];
    if (m && (typed || !listed.has(id) || cached === m || (esm && cached !== undefined))) return m;
    if (!typed && !esm && cached !== undefined) return putInCache(cached, id);
    if (!typed && pluginLoads.length !== 0 && (m = pluginLoaded('file', filename, id, parent)) !== undefined) {
        Module._cache[id] = m;
        return m;
    }
    m = new Module(filename, parent, query);
    registry.set(key, m);
    if (!typed) { Module._cache[id] = m; listed.add(id); }
    if (parent && parent.children) parent.children.push(m);
    try {
        if (Object.hasOwn(kValues, how)) readValue(m, how, filename);
        else if (!compileFile(m, filename, how)) compileInto(m, readSource(filename), filename, how);
    } catch (e) {
        registry.delete(key);
        if (!typed) delete Module._cache[id];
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

function moduleFor(specifier, parent, esm, type) {
    if (pluginModules.size !== 0 && pluginModules.has(specifier))
        return registry.get(specifier) || pluginRecord(specifier, pluginResult(pluginModules.get(specifier)()), parent);
    if (typeof specifier !== 'string') throw new TypeError('The module specifier must be a string');
    if (pluginResolves.length !== 0 || pluginLoads.length !== 0) {
        const r = pluginResolved(specifier, parent);
        if (typeof r !== 'string') return r;
        specifier = r;
    }
    let id, query;
    try { [id, query] = resolveParts(specifier, parent && fileOf(parent), esm); } catch (e) {
        const mocked = mocking !== null && parent ? mocking.virtual(specifier, parent) : undefined;
        if (mocked === undefined) throw e;
        return mocked;
    }
    let m;
    if (path.isAbsolute(id)) {
        try { m = load(id, parent, query, type || undefined, esm); } catch (e) {
            // (The file was there when it was looked for, which can be long before.)
            if (e.code !== 'ENOENT' || e.syscall !== 'open' || e.path !== id) throw e;
            (esm ? importsOf : requiresOf).get(path.dirname(fileOf(parent)))?.delete(specifier);
            throw notFound(specifier, fileOf(parent), esm);
        }
    } else {
        m = loadBuiltin(id, parent);
    }
    if (mocking !== null) mocking.used(parent, m);
    return m;
}

// ---- ES modules ----
function importFrom(from, specifier, options, phase) {
    const tracing = diagnostics.tracing('module.import');
    if (tracing === null) return importNow(from, specifier, options, phase);
    return tracing.tracePromise(importNow, { __proto__: null, parentURL: fileUrlOf(fileOf(from)), url: specifier }, undefined, from, specifier, options, phase);
}
function importNow(from, specifier, options, phase) {
    return new Promise((resolve, reject) => {
        try {
            const attributes = options === undefined || options === null ? undefined : options.with;
            const dep = moduleInPhase(String(specifier), from, attributes ? attributes.type : undefined, phase);
            const p = evaluate(dep);
            if (p && mocking !== null) mocking.importing(p);
            if (p) p.then(() => resolve(seenBy(dep)), reject);
            else resolve(seenBy(dep));
        } catch (e) {
            reject(e);
        }
    });
}

/// The module of an import: `import source` and `import defer` get a record of their own, whose `ns` is what they give.
function moduleInPhase(specifier, from, type, phase) {
    if (phase === 'source') return sourceOf(specifier, from);
    const m = moduleFor(specifier, from, true, type);
    return phase === 'defer' ? deferredOf(m) : m;
}

const sources = new Map();  // file -> the record of its `import source`
/// `import source`: the WebAssembly.Module of a .wasm file. No other module has a source.
function sourceOf(specifier, from) {
    const id = resolveParts(specifier, fileOf(from), true)[0];
    let m = sources.get(id);
    if (m) return m;
    if (path.extname(id) !== '.wasm') {
        const e = new SyntaxError(`Source phase import object is not defined for module '${path.isAbsolute(id) ? fileUrlOf(id) : id}'`);
        e.code = 'ERR_SOURCE_PHASE_NOT_DEFINED';
        throw e;
    }
    m = new Module(id, null);
    m.kind = 'phase';
    m.ns = new WebAssembly.Module(require('node/fs').readFileSync(id));
    m.state = kEvaluated;
    sources.set(id, m);
    return m;
}

/// `import defer`: a namespace whose first use runs the module. What cannot wait (`eagerOf`) runs with the import.
function deferredOf(target) {
    if (target.deferred) return target.deferred;
    const m = target.deferred = new Module(target.id, null);
    m.kind = 'phase';
    m.deps = [target];
    const now = () => {
        if (target.state === kEvaluating) throw new TypeError(`${target.filename}: the deferred module cannot be evaluated now`);
        evaluate(target);
        return namespaceOf(target);
    };
    // (Not for a symbol, and not for `then`, so that a promise can be resolved with the namespace.)
    const asks = (key) => typeof key === 'string' && key !== 'then';
    m.ns = new Proxy(Object.defineProperty(Object.create(null), Symbol.toStringTag, { value: 'Deferred Module' }), {
        get: (t, key) => (asks(key) ? now()[key] : t[key]),
        set: () => false,
        has: (t, key) => (asks(key) ? key in now() : key in t),
        deleteProperty: (t, key) => !(asks(key) && key in now()),
        defineProperty: () => false,
        ownKeys: () => [...Object.keys(now()).filter((key) => key !== 'then').sort(), Symbol.toStringTag],
        getOwnPropertyDescriptor(t, key) {
            if (!asks(key)) return Reflect.getOwnPropertyDescriptor(t, key);
            const ns = now();
            return key in ns ? { value: ns[key], writable: true, enumerable: true, configurable: true } : undefined;
        },
    });
    return m;
}

/// The modules of `m` that `import defer` runs at once: a module with top-level await, and all that is not an ES module.
function eagerOf(m, seen, out) {
    if (seen.has(m)) return out;
    seen.add(m);
    if (m.state === kEvaluated) return out;
    if (m.state === kErrored || m.kind !== 'esm' || m.info.isAsync) out.push(m);
    else if (m.state !== kEvaluating) for (const dep of m.deps) eagerOf(dep, seen, out);
    return out;
}

class ModuleHost {
    constructor(m) { this.m = m; }
    export(list) {
        const ns = this.m.ns;
        for (let i = 0; i < list.length; i += 2)
            Object.defineProperty(ns, list[i], { get: list[i + 1], enumerable: true, configurable: true });
    }
    import(specifier, options) { return importFrom(this.m, specifier, options); }
    importDefer(specifier, options) { return importFrom(this.m, specifier, options, 'defer'); }
    importSource(specifier, options) { return importFrom(this.m, specifier, options, 'source'); }
    get meta() {
        const m = this.m, file = fileOf(m);
        const meta = {
            url: fileUrlOf(file) + (m._query || ''),
            path: file,
            dir: m.path,
            file: path.basename(file),
            dirname: m.path,
            filename: file,
            main: m.isMain,
            resolve: (s) => {
                s = String(s);
                let r;
                try {
                    r = resolve(s, file, true);
                } catch (e) {
                    // A path that names no file is still a URL, as in Bun.
                    if (s.startsWith('node:') || s.startsWith('bun:')) return s;
                    if (!isPathSpecifier(s)) throw e;
                    r = path.resolve(m.path, s);
                }
                return path.isAbsolute(r) ? (kWindows ? fileUrlOf(r) : 'file://' + r) : r;
            },
            require: makeRequire(m),
            env: mocking !== null ? mocking.metaEnv() : process.env,
        };
        if (m.hoistedImports) Object.defineProperty(meta, 'hoistedImports', { value: m.hoistedImports });
        if (m.globs) meta.glob = require('internal/import_glob').glob;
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
/// What `import()` calls is a parameter of a module's function. Code made from a string (`new Function('s', 'return import(s)')`,
/// `(0, eval)`) has it from the global scope: the importer is the module that runs the code.
Object.defineProperty(globalThis, '%module', { configurable: true, get() {
    for (const line of String(new Error().stack).split('\n')) {
        const file = /(?:\(|at )(?:async )?(?:file:\/\/)?([^()]+?):\d+:\d+\)?\s*$/.exec(line)?.[1];
        if (file !== undefined && path.isAbsolute(file)) return new ModuleHost(registry.get(file) || new Module(file, null));
    }
    return new ModuleHost(mainModule);
} });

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
    const depOf = (r) => moduleInPhase(r.specifier, m, r.type, r.phase);
    if (m.lazy) mocking.lazyDeps(m, depOf);
    else m.deps = info.requests.map(depOf);
    for (const e of info.exports) {
        if (e.request < 0) continue;
        const dep = m.deps[e.request];
        if (e.importName === '*') {
            Object.defineProperty(m.ns, e.name, { get: () => namespaceOf(dep), enumerable: true, configurable: true });
        } else {
            const name = e.importName;
            Object.defineProperty(m.ns, e.name, { get: () => (dep.ns || namespaceOf(dep))[name], enumerable: true, configurable: true });
            if (dep.kind === 'esm') (m.passed || (m.passed = [])).push([e.name, dep, name]);
        }
    }
    for (const s of info.stars) {
        const dep = m.deps[s];
        for (const name of exportNames(dep, new Set())) {
            if (name === 'default' || Object.prototype.hasOwnProperty.call(m.ns, name)) continue;
            Object.defineProperty(m.ns, name, { get: () => (dep.ns || namespaceOf(dep))[name], enumerable: true, configurable: true });
            if (dep.kind === 'esm') (m.passed || (m.passed = [])).push([name, dep, name]);
        }
    }
}

/// The names that `m` passes on, once the modules they come from have run: each gets the getter of the module that has the
/// variable, which the engine reads without a call. (Not in a cycle, whose modules have not all run.)
function passOn(m) {
    for (const [name, dep, from] of m.passed) {
        const own = Object.getOwnPropertyDescriptor(dep.ns, from);
        if (own !== undefined && own.get !== undefined) Object.defineProperty(m.ns, name, { get: own.get, enumerable: true, configurable: true });
    }
    m.passed = null;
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
    if (m.kind === 'mock') return mocking.namesOf(m.mock);
    if (m.kind === 'builtin' || m.kind === 'cjs') {
        if (m.state !== kEvaluated) evaluate(m);
        const ex = m.exports;
        return ex !== null && (typeof ex === 'object' || typeof ex === 'function') ? Object.keys(ex) : [];
    }
    return [];
}

/// The namespace that a module importing `m` gets: a mock's says which name its factory left out.
function seenBy(m) { return m.kind === 'mock' ? m.seen : namespaceOf(m); }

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
    const interop = ex && (ex.__esModule || m.objectLoader) && Object.prototype.hasOwnProperty.call(ex, 'default') && (m.kind !== 'builtin' || ex.__esModule);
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
    if (m.state === kEvaluated) return undefined;
    if (m.state === kErrored) throw m.error;
    if (m.state === kEvaluating) return m.promise || undefined;  // it awaits, or it is further up this chain (a cycle)
    if (m.kind === 'mock') return m.run();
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
        if (m.kind === 'phase') {  // (`import defer`)
            const waits = eagerOf(m.deps[0], new Set(), []).map(evaluate).filter((p) => p !== undefined);
            if (waits.length === 0) return finish(m);
            return m.promise = Promise.all(waits).then(() => finish(m), (e) => { fail(m, e); throw e; });
        }
        let pending = null;
        for (const dep of m.deps) {
            const p = evaluate(dep);
            if (p) (pending || (pending = [])).push(p);
        }
        const run = () => {
            if (m.passed !== null && mocking === null) passOn(m);
            const fn = m.info.fn;
            const args = [m.graph ? Object.assign(new ModuleHost(m), m.graph.globals) : new ModuleHost(m)];
            for (const i of m.info.imports) {
                const dep = m.deps[i.request];
                args.push(seenBy(dep));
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

const kRequired = Object.freeze(Object.create(null, { __esModule: { value: true } }));
function makeRequire(m) {
    const load = (specifier) => {
        const dep = moduleFor(specifier, m, false);
        if (dep.kind === 'mock') return mocking.required(dep.mock);
        if (dep.isValue || (dep.kind === 'json' && dep._query !== undefined)) return namespaceOf(dep);
        if (dep.kind === 'builtin') return dep.exports;
        if (dep.kind === 'esm') {
            const p = evaluate(dep);
            if (p) {
                const e = new Error(`require() cannot be used on an ESM graph with top-level await. Use import() instead. To see where the top-level await occurs, use --experimental-print-required-tla.\n  From ${m.filename}\n  Requiring ${dep.filename}`);
                e.code = 'ERR_REQUIRE_ASYNC_MODULE';
                throw e;
            }
            // An export named 'module.exports' is what `require` gives, as in Node.
            const whole = dep.state === kEvaluated ? dep.ns['module.exports'] : undefined;
            if (whole !== undefined) return dep.exports = whole;
            // What a compiler made of an `import` asks for it: `m.__esModule ? m : { default: m }`. (Under the names of the module.)
            if (!('__esModule' in dep.ns)) Object.setPrototypeOf(dep.ns, kRequired);
            return dep.exports = dep.ns;
        }
        if (dep.state !== kEvaluated && dep.state !== kEvaluating) evaluate(dep);
        return dep.exports;
    };
    const require = function require(specifier) {
        const tracing = diagnostics.tracing('module.require');
        return tracing === null ? load(specifier) : tracing.traceSync(load, { __proto__: null, parentFilename: m.filename, id: specifier }, undefined, specifier);
    };
    require.resolve = function resolveFn(specifier, options) {
        if (options && options.paths) {
            for (const p of options.paths) {
                try { return resolve(specifier, path.join(path.resolve(p), 'index.js'), false); } catch {}
            }
        }
        try {
            return resolve(specifier, fileOf(m), false);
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
    filename = realOf(filename);
    process.argv[1] = filename;
    const m = new Module(filename, null);
    m.isMain = true;
    mainModule = m;
    registry.set(filename, m);
    Module._cache[filename] = m;
    process.mainModule = m;
    ahead = true;
    let r;
    try {
        if (!compileFile(m, filename, path.extname(filename))) compileInto(m, readSource(filename), filename);
        r = evaluate(m);
    } finally {
        ahead = false;
        native.endAhead();
    }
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

/// Loads the modules of --preload, one after the other: a promise when one of them awaits.
function preload(list) {
    const from = path.join(process.cwd(), '[preload]');
    const next = (i) => {
        for (; i < list.length; i++) {
            let m;
            const spec = !isPathSpecifier(list[i]) && kind(path.resolve(list[i])) === 1 ? './' + list[i] : list[i];
            try { m = moduleFor(spec, new Module(from, null), true); } catch (e) {
                if (!(e instanceof internal.require('internal/messages').ResolveMessage) || e.specifier !== spec) throw e;
                internal.require('internal/options').wrong(`preload not found "${list[i]}"`);
            }
            const r = evaluate(m);
            if (r) return r.then(() => next(i + 1));
        }
        return undefined;
    };
    return next(0);
}

/// `print`: the value of the code is asked for (-p).
function runEval(source, name = '[eval]', print = false) {
    const filename = path.join(process.cwd(), name);
    const m = new Module(filename, null);
    m.isMain = true;
    mainModule = m;
    if (mayCallGlob(source)) {
        const r = require('internal/import_glob').expand(source, filename, module.exports, () => compileBare(source, name, process.cwd())[0].isModule);
        source = r.source;
        m.globs = r.replaced;
    }
    const [compiled, code] = compileBare(source, name, process.cwd());
    if (compiled.isModule) {
        m.info = compiled;
        if (print) try { m.info = native.compile(`export default (${source}\n)`, name, false, kScriptParams); } catch {}  // (one expression)
        m.kind = 'esm';
        link(m);
        const r = evaluate(m), value = () => (print ? m.ns.default : undefined);
        return r ? r.then(value, (e) => internal.onUncaught(e)) : value();
    }
    // A script: its value is that of its last statement, in the global scope as with `node -e`.
    globalThis.require = makeRequire(m);
    globalThis.module = m;
    globalThis.exports = m.exports;
    globalThis.__filename = filename;
    globalThis.__dirname = m.path;
    // What `import()` calls is a parameter of a module's function; a script has it from the global scope.
    if (code.includes('import')) Object.defineProperty(globalThis, '%module', { value: new ModuleHost(m), configurable: true });
    return native.evalScript(replacing ? native.transpile(code, name, false, false, false, null, false, true).code : code, name);
}

module.exports = { kRequired, watchReads(fn) { onRead = fn; }, configure, preload, Module, resolve, resolveParts, aliasOf, aliasesFor, runMain, runStandalone, runEval, loadFile, plugin, notFound, builtinModules, makeRequire, loadBuiltin, builtinId, jsxPragmaFor, decoratorPragmaFor, decoratorPragma, readConfigJson, listDirectories, packageScope,
    conditionsFor, bunBuiltinNames: Object.keys(bunBuiltins), importInGraph, scriptParams: kScriptParams,
    /// For internal/module_mocks.
    setMocking(hooks) {
        mocking = hooks;
        bunBuiltins.vitest = 'bun/vitest';
        bunBuiltins['@jest/globals'] = 'bun/test';
    },
    get internals() { return { registry, builtinCache, Module, States: { kNew, kLinked, kEvaluating, kEvaluated, kErrored }, load, evaluate, namespaceOf, seenBy, exportNames }; } };
