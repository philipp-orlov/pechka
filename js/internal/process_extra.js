// The members of `process` a program seldom reads: internal/process.js loads this file at the first read of one.
'use strict';
const { codes, makeError, uvException } = require('internal/errors');
const process = internal.process;
const proc = native.proc;

/// A user or group given to setuid and its kin: a number or a name.
function checkId(id) {
    if (typeof id !== 'number' && typeof id !== 'string') throw codes.ERR_INVALID_ARG_TYPE('id', ['number', 'string'], id);
    return id;
}
/// What a native of the credentials gave, as Node's error.
function credential(r, call, id, what) {
    if (r === -1000) throw makeError(Error, 'ERR_UNKNOWN_CREDENTIAL', `${what} identifier does not exist: ${id}`);
    if (r < 0) {
        const [code, text] = native.fs.errname(r);
        const e = makeError(Error, code, `${call}() failed: ${code}: ${text[0].toUpperCase()}${text.slice(1)}`);
        e.errno = r;
        e.syscall = call;
        throw e;
    }
    const fresh = native.ids();
    for (let i = 0; i < 4; i++) internal.processIds[i] = fresh[i];
    return 0;
}
function setter(which, call, what) {
    return { [call](id) { return credential(proc.setid(which, checkId(id)), call, id, what); } }[call];
}

/// The text of a .env file as [name, value] pairs: NAME=value lines, "export" before a name, quotes of the three
/// kinds (a quoted value may span lines; \n in double quotes is a line break), "#" comments.
function parseEnv(text) {
    const out = [];
    const line = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\[^])*)"|'([^']*)'|`([^`]*)`|([^\n#]*))?[ \t]*(?:#.*)?$/gm;
    for (let m; (m = line.exec(text));) {
        let value = m[2] !== undefined ? m[2].replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\(["\\])/g, '$1')
            : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : (m[5] || '').trim();
        out.push([m[1], value]);
    }
    return out;
}

let capture = null;  // setUncaughtExceptionCaptureCallback's
const finalized = new Map();  // process.finalization: object -> callbacks, run at exit

function report() {
    const os = require('node/os');
    return {
        header: {
            reportVersion: 3, event: 'JavaScript API', trigger: 'GetReport', filename: null, dumpEventTime: new Date().toISOString(),
            dumpEventTimeStamp: String(Date.now()), processId: process.pid, threadId: 0, cwd: process.cwd(), commandLine: process.argv.slice(),
            nodejsVersion: process.version, wordSize: 64, arch: process.arch, platform: process.platform, componentVersions: process.versions,
            release: process.release, osName: os.type(), osRelease: os.release(), osVersion: os.version(), osMachine: os.machine(),
            cpus: os.cpus(), networkInterfaces: [], host: os.hostname(),
        },
        javascriptStack: { message: 'No stack.', stack: ['Unavailable.'] },
        javascriptHeap: {}, nativeStack: [], resourceUsage: process.resourceUsage(), libuv: [], workers: [],
        environmentVariables: Object.assign({}, process.env), userLimits: {}, sharedObjects: [],
    };
}

class NodeEnvironmentFlagsSet extends Set {
    constructor(flags) {
        super();
        for (const flag of flags) super.add(flag);
    }
    add() { return this; }
    delete() { return false; }
    clear() {}
}

module.exports = {
    _debugEnd() {}, _debugProcess() {}, _startProfilerIdleNotifier() {}, _stopProfilerIdleNotifier() {}, _linkedBinding() {},
    dlopen(module) {
        const filename = arguments[1];
        const missing = !require('node/fs').existsSync(String(filename));
        throw makeError(Error, 'ERR_DLOPEN_FAILED', missing ? `${filename}: cannot open shared object file: No such file or directory`
            : `${filename}: pechka does not load native add-ons`);
    },
    _fatalException(e) { internal.onUncaught(e); return true; },
    _getActiveHandles() { return []; },
    _getActiveRequests() { return []; },
    getActiveResourcesInfo() { return []; },
    _kill(pid, signal) { return Math.abs(native.kill(pid, signal)); },
    _rawDebug() { native.write(2, require('node/util').format.apply(null, arguments) + '\n'); },
    _tickCallback() { require('internal/process').runTicks(); },
    assert(value) { if (!value) throw makeError(Error, 'ERR_ASSERTION', arguments[1] || 'assertion error'); },
    availableMemory() { return require('node/os').freemem(); },
    /// The memory limit of the control group the process is in, or 0 when it has none.
    constrainedMemory() {
        try {
            const limit = Number(require('node/fs').readFileSync('/sys/fs/cgroup/memory.max', 'utf8'));
            return Number.isFinite(limit) ? limit : 0;
        } catch { return 0; }
    },
    finalization: {
        register(object, callback) {
            if (finalized.size === 0) process.once('exit', () => { for (const [o, list] of finalized) for (const cb of list) cb(o, 'exit'); });
            finalized.set(object, (finalized.get(object) || []).concat(callback));
        },
        registerBeforeExit(object, callback) {
            process.once('beforeExit', () => { if (finalized.delete(object)) callback(object, 'beforeExit'); });
            finalized.set(object, []);
        },
        unregister(object) { finalized.delete(object); },
    },
    getBuiltinModule(moduleName) {
        if (typeof moduleName !== 'string') throw codes.ERR_INVALID_ARG_TYPE('moduleName', 'string', moduleName);
        const loader = require('internal/loader');
        const id = loader.builtinId(moduleName);
        return id === null ? undefined : loader.loadBuiltin(id).exports;
    },
    hasUncaughtExceptionCaptureCallback() { return capture !== null; },
    setUncaughtExceptionCaptureCallback(fn) {
        if (fn !== null && typeof fn !== 'function') throw codes.ERR_INVALID_ARG_TYPE('fn', ['function', 'null'], fn);
        if (fn !== null && capture !== null)
            throw makeError(Error, 'ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET', '`process.setupUncaughtExceptionCapture()` was called while a capture callback was already active');
        internal.uncaughtCapture = capture = fn;
    },
    setuid: setter(0, 'setuid', 'User'), seteuid: setter(1, 'seteuid', 'User'), setgid: setter(2, 'setgid', 'Group'), setegid: setter(3, 'setegid', 'Group'),
    setgroups(groups) {
        if (!Array.isArray(groups)) throw codes.ERR_INVALID_ARG_TYPE('groups', 'Array', groups);
        credential(proc.setgroups(groups.map(checkId)), 'setgroups', groups, 'Group');
    },
    initgroups(user, extraGroup) { credential(proc.initgroups(checkId(user), checkId(extraGroup)), 'initgroups', user, 'User'); },
    getgroups() { return proc.getgroups(); },
    loadEnvFile(path) {
        if (path === undefined) path = './.env';
        const text = require('node/fs').readFileSync(path, 'utf8');
        for (const [name, value] of parseEnv(text)) if (process.env[name] === undefined) process.env[name] = value;
    },
    openStdin() { process.stdin.resume(); return process.stdin; },
    ref(maybeRefable) { if (maybeRefable && typeof maybeRefable.ref === 'function') maybeRefable.ref(); },
    unref(maybeUnrefable) { if (maybeUnrefable && typeof maybeUnrefable.unref === 'function') maybeUnrefable.unref(); },
    report: {
        compact: false, directory: '', filename: '', getReport: report, reportOnFatalError: false, reportOnSignal: false,
        reportOnUncaughtException: false, excludeEnv: false,
        writeReport(filename) {
            if (typeof filename !== 'string') filename = `report.${Date.now()}.${process.pid}.json`;
            require('node/fs').writeFileSync(filename, JSON.stringify(report(), null, 2));
            return filename;
        },
    },
    setSourceMapsEnabled(enabled) {},
    threadCpuUsage(previous) { return process.cpuUsage(previous); },
    /// Replaces this program by another: it returns only when that fails.
    execve(execPath, args, env) {
        if (args === undefined) args = [];
        if (env === undefined) env = process.env;
        if (typeof execPath !== 'string') throw codes.ERR_INVALID_ARG_TYPE('execPath', 'string', execPath);
        if (!Array.isArray(args)) throw codes.ERR_INVALID_ARG_TYPE('args', 'Array', args);
        const r = proc.execve(execPath, args.map(String), Object.keys(env).map((k) => `${k}=${env[k]}`));
        throw uvException(r, 'execve', execPath);
    },
    get allowedNodeEnvironmentFlags() {
        return new NodeEnvironmentFlagsSet(['--abort-on-uncaught-exception', '--conditions', '-C', '--disable-warning', '--dns-result-order',
            '--enable-source-maps', '--experimental-loader', '--import', '--inspect', '--inspect-brk', '--inspect-port', '--loader', '--max-http-header-size',
            '--max-old-space-size', '--no-deprecation', '--no-warnings', '--preserve-symlinks', '--require', '-r', '--stack-trace-limit',
            '--throw-deprecation', '--title', '--trace-deprecation', '--trace-warnings', '--unhandled-rejections', '--use-openssl-ca', '--zero-fill-buffers']);
    },
};
