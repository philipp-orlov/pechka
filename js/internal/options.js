// The options of the command line and of BUN_OPTIONS (src/main.cpp reads them), bunfig.toml and the .env files: put to
// work before the program starts.
'use strict';
const path = require('node/path');

/// What each option says, the last one of a name (`values`) or all of them (`lists`).
const values = new Map(), lists = new Map();
const all = (name) => lists.get(name) || [];

/// Ends the process: the command line is wrong.
function wrong(message) {
    native.write(2, `error: ${message}\n`);
    native.exit(1);
}

/// { name: text } for the defines of `list` ("K:V" or "K=V").
function definesOf(list) {
    const out = {};
    for (const d of list) {
        const at = d.search(/[:=]/);
        if (at <= 0) wrong(`--define "${d}" is missing a ":" or "=" separator. Expected --define key=value, for example --define process.env.NODE_ENV='"production"'`);
        out[d.slice(0, at)] = d.slice(at + 1);
    }
    return out;
}

function readConfig() {
    const named = values.get('--config');
    const text = native.fs.readFile(path.resolve(named || 'bunfig.toml'), true);
    if (typeof text !== 'string') {
        if (named) wrong(`Failed to read config file "${named}"`);
        return {};
    }
    try { return require('bun/toml').parse(text); } catch (e) { return wrong(`${named || 'bunfig.toml'}: ${e.message}`); }
}

const kUnhandled = ['strict', 'throw', 'warn', 'none', 'warn-with-error-code'];
const kMissing = { '--inspect': 'a debugger', '--inspect-wait': 'a debugger', '--inspect-brk': 'a debugger', '--cpu-prof': 'a CPU profiler', '--cpu-prof-md': 'a CPU profiler',
    '--heap-prof': 'a heap profiler', '--heap-prof-md': 'a heap profiler' };

/// What the loader does in another way (js/internal/loader.js `configure`): this holds in a worker too.
function code(config) {
    const o = {};
    const defines = { ...config.define, ...definesOf(all('--define')) }, drop = all('--drop');
    if (Object.keys(defines).length !== 0 || drop.length !== 0) o.replace = [Object.entries(defines).flatMap(([k, v]) => [k, String(v)]), drop];
    if (config.loader) o.loaders = Object.entries(config.loader);
    for (const l of all('--loader')) {
        const at = l.indexOf(':');
        if (l[0] !== '.') wrong(`file extension must start with a '.' (while mapping loader "${l}")`);
        (o.loaders || (o.loaders = [])).push([l.slice(0, at), l.slice(at + 1)]);
    }
    const words = (name) => all(name).flatMap((v) => v.split(','));
    if (lists.has('--conditions')) o.conditions = words('--conditions');
    if (lists.has('--extension-order')) o.extensions = words('--extension-order');
    if (lists.has('--main-fields')) o.mainFields = words('--main-fields');
    if (values.has('--tsconfig-override')) o.tsconfig = path.resolve(values.get('--tsconfig-override'));
    o.noAddons = internal.noAddons = values.has('--no-addons');
    internal.noFfiCc = o.noAddons || values.has('--no-ffi-cc');
    o.preserveSymlinks = values.has('--preserve-symlinks');
    o.noMacros = values.has('--no-macros');
    const jsx = { runtime: values.get('--jsx-runtime') || config.jsx, factory: values.get('--jsx-factory') || config.jsxFactory,
        fragment: values.get('--jsx-fragment') || config.jsxFragment, importSource: values.get('--jsx-import-source') || config.jsxImportSource };
    if (Object.values(jsx).some((v) => v !== undefined)) o.jsx = jsx;
    internal.features = new Set(all('--feature'));
    const failed = require('internal/loader').configure(o);
    if (failed) wrong(failed);
}

/// What the runtime's own parts read of the options, from `internal`.
function settings(config) {
    const number = (name, given) => {
        const v = values.has(name) ? values.get(name) : given;
        return v === undefined ? undefined : /^\d+$/.test(String(v)) ? Number(v) : NaN;
    };
    const depth = number('--console-depth', config.console && config.console.depth);
    if (depth !== undefined) {
        if (Number.isNaN(depth)) wrong(`Invalid value for --console-depth: "${values.get('--console-depth')}". Must be a positive integer`);
        internal.consoleDepth = depth === 0 ? Infinity : depth;
    }
    const port = number('--port', config.serve && config.serve.port);
    if (port !== undefined) {
        if (!(port <= 65535)) wrong(`The value of "--port" is out of range. It must be >= 0 and <= 65535. Received ${values.get('--port')}`);
        internal.port = port;
    }
    internal.userAgent = values.get('--user-agent');
    internal.maxHeaderSize = number('--max-http-header-size');
    const order = values.get('--dns-result-order');
    if (order !== undefined && !['verbatim', 'ipv4first', 'ipv6first'].includes(order)) wrong('Invalid DNS result order.');
    internal.dnsOrder = order;
    for (const [name] of values) {
        const m = /^--tls-(min|max)-(v1\.\d)$/.exec(name);
        if (m) internal[m[1] === 'min' ? 'tlsMin' : 'tlsMax'] = 'TLS' + m[2];
        if (kMissing[name] !== undefined) native.write(2, `note: pechka has not ${kMissing[name]} yet: ${name} does nothing\n`);
    }
    if (values.has('--title')) process.title = values.get('--title');
    if (values.has('--expose-gc')) Object.defineProperty(globalThis, 'gc', { value: function gc() { native.gc(); }, writable: true, configurable: true });
    if (values.has('--no-deprecation')) process.noDeprecation = true;
    if (values.has('--throw-deprecation')) process.throwDeprecation = true;
    if (values.has('--trace-deprecation')) process.traceDeprecation = true;
    if (['--no-warnings', '--trace-warnings', '--redirect-warnings', '--disable-warning'].some((n) => values.has(n)))
        internal.warnings = { silent: values.has('--no-warnings'), trace: values.has('--trace-warnings'), file: values.get('--redirect-warnings'), disabled: new Set(all('--disable-warning')) };
    const mode = values.get('--unhandled-rejections');
    if (mode !== undefined && !kUnhandled.includes(mode)) wrong(`Invalid value for --unhandled-rejections: "${mode}". Must be one of ${kUnhandled.slice(0, 4).map((m) => `"${m}"`).join(', ')}, "${kUnhandled[4]}"`);
    internal.unhandledRejections = mode;
}

/// How `pechka run` runs scripts (internal/scripts), and what it loads before the program.
function runOf(config) {
    const run = config.run || {};
    const shell = values.get('--shell') || run.shell;
    if (shell !== undefined && shell !== 'bun' && shell !== 'system') wrong(`Expected --shell to be one of 'bun' or 'system'. Received: "${shell}"`);
    return {
        preload: [...[].concat(config.preload === undefined ? [] : config.preload), ...all('--preload')].map(String),
        silent: values.has('--silent') || run.silent === true, bun: values.has('--bun') || run.bun === true, shell,
        ifPresent: values.has('--if-present'), filters: all('--filter'), workspaces: values.has('--workspaces'), parallel: values.has('--parallel'),
        sequential: values.has('--sequential'), keepGoing: values.has('--no-exit-on-error'),
    };
}

/// Everything in its order. What `runOf` gives.
function start() {
    for (let i = 0; i < native.runOptions.length; i += 2) {
        const name = native.runOptions[i], value = native.runOptions[i + 1];
        values.set(name, value);
        if (lists.has(name)) lists.get(name).push(value); else lists.set(name, [value]);
    }
    if (native.worker.isWorker) {
        code(readConfig());
        return runOf({});
    }
    if (values.has('--cwd')) {
        const dir = values.get('--cwd');
        try { process.chdir(dir); } catch (e) {
            native.write(2, `${e.code}: ${e.code === 'ENOENT' ? 'No such file or directory' : e.message}: Could not change directory to "${dir}" (chdir)\n`);
            native.exit(1);
        }
    }
    // (`pechka test` reads bunfig.toml by itself, for its own section: internal/test_runner.)
    const config = readConfig();
    const files = all('--env-file').flatMap((f) => f.split(','));
    const off = values.has('--no-env-file') || config.env === false || (config.env && config.env.file === false);
    const mode = native.command === 'test' ? 'test' : process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test' ? process.env.NODE_ENV : 'development';
    if (files.length !== 0 || !off) require('internal/env_files').load(files.length !== 0 ? files : require('internal/env_files').defaults(mode));
    code(config);
    settings(config);
    return runOf(config);
}

/// The options given, for a process that runs a part of this one's work (`pechka test --isolate`): its working directory
/// is this one's.
function forChild() {
    const out = [];
    for (let i = 0; i < native.runOptions.length; i += 2) {
        const [name, value] = [native.runOptions[i], native.runOptions[i + 1]];
        if (name !== '--cwd') out.push(value === '' ? name : `${name}=${value}`);
    }
    return out;
}

module.exports = { start, forChild, wrong };
