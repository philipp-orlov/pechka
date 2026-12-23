// `pechka test` (match-bun.md T14-04): the command line and bunfig.toml, the search for test files, the preload scripts, and
// the processes of --isolate and --parallel. internal/test_run runs a file, internal/test_report prints.
'use strict';

const fs = require('node/fs');
const path = require('node/path');
const state = require('internal/test_state');
const { Report, errorText, out } = require('internal/test_report');

const kTestFile = /(\.|_)(test|spec)\.(c|m)?(j|t)sx?$/;
const kWorker = 'PECHKA_TEST_WORKER';  // in a child of --isolate or --parallel: the file its results go to

// ---- options ----
const list = (o, name, v) => { o[name] = (o.given.has(name) ? o[name] : []).concat(v); };
/// The flags that take a value: name → [option, reader]. An option of the command line takes the place of bunfig.toml's.
const kValues = {
    '-t': ['namePattern', (v) => new RegExp(v)], '--test-name-pattern': ['namePattern', (v) => new RegExp(v)],
    '--timeout': ['timeout', Number], '--retry': ['retry', Number], '--rerun-each': ['rerunEach', Number], '--max-concurrency': ['maxConcurrency', Number],
    '--seed': ['seed', Number], '--reporter-outfile': ['junitFile', String], '--reporter-junit-suites': ['junitSuites', String],
    '--environment': ['environment', String], '--shard': ['shard', String], '--parallel-delay': ['parallelDelay', Number], '--config': ['config', String], '-c': ['config', String],
};
const kLists = { '--preload': 'preload', '-r': 'preload', '--require': 'preload', '--import': 'preload', '--path-ignore-patterns': 'pathIgnorePatterns', '--timings': 'timings', '--files-from': 'filesFrom' };
const kSwitches = { '-u': 'update', '--update-snapshots': 'update', '--only': 'only', '--todo': 'todo', '--pass-with-no-tests': 'passWithNoTests', '--concurrent': 'concurrent', '--randomize': 'randomize',
    '--dots': 'dots', '--only-failures': 'onlyFailures', '--check': 'check', '--runExternalCode': 'runExternalCode', '--update-timings': 'updateTimings', '--no-isolate': 'noIsolate' };
/// What changes nothing here: memory, the installer.
const kNothing = new Set(['--smol', '--prefer-offline', '--prefer-latest', '--frozen-lockfile', '--no-install', '--no-clear-screen', '--watch', '--hot']);

function parseArgs(args) {
    const o = { filters: [], namePattern: null, timeout: undefined, bail: 0, retry: 0, rerunEach: 0, maxConcurrency: 20, seed: undefined, junit: false, junitFile: undefined, junitSuites: 'nested',
        environment: undefined, shard: undefined, config: undefined, preload: [], pathIgnorePatterns: [], timings: [], filesFrom: [], globals: 'bun', root: undefined, isolate: false,
        parallel: 0, coverage: false, given: new Set() };
    const set = (name, value) => { o[name] = value; o.given.add(name); };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
        const value = () => {
            const v = inline !== undefined ? inline : args[++i];
            if (v === undefined) throw new Error(`The argument '${flag}' requires a value but none was supplied.`);
            return v;
        };
        if (Object.hasOwn(kValues, flag)) {
            const [name, read] = kValues[flag];
            const v = read(value());
            if (read === Number && !(v >= 0)) throw new Error(`${flag} expects a number that is not negative`);
            set(name, v);
        } else if (Object.hasOwn(kLists, flag)) { const v = value(); list(o, kLists[flag], v); o.given.add(kLists[flag]); }
        else if (Object.hasOwn(kSwitches, flag)) set(kSwitches[flag], true);
        else if (flag === '--bail') set('bail', inline !== undefined ? Number(inline) : 1);
        else if (flag === '--isolate') set('isolate', true);
        else if (flag === '--parallel') set('parallel', inline !== undefined ? Number(inline) : require('node/os').availableParallelism());
        else if (flag === '--globals') { if (inline === 'vitest' || inline === 'bun') set('globals', inline); }
        else if (flag === '--reporter') {
            const v = value();
            if (v === 'junit') set('junit', true);
            else if (v === 'dots') set('dots', true);
            else throw new Error(`unsupported reporter format '${v}'. Available options: 'junit' (for XML test results), 'dots'`);
        } else if (flag.startsWith('--coverage')) {
            if ((flag === '--coverage-reporter' || flag === '--coverage-dir') && inline === undefined) i++;
            o.coverage = true;
        } else if (kNothing.has(flag)) continue;
        else if (a.startsWith('-') && a !== '-') throw new Error(`pechka test: unknown option ${a}`);
        else o.filters.push(a);
    }
    return o;
}

/// The [test] section of bunfig.toml, for what the command line does not say.
function readConfig(o) {
    const file = path.resolve(o.config || 'bunfig.toml');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
        if (o.config !== undefined) throw new Error(`could not read ${file}`);
        return;
    }
    const config = require('bun/toml').parse(text);
    const test = config.test || {}, reporter = test.reporter || {};
    const strings = (v) => (v === undefined ? [] : [].concat(v));
    const from = (name, value) => { if (value !== undefined && !o.given.has(name)) o[name] = value; };
    const preload = [...strings(config.preload), ...strings(test.preload)];
    if (preload.length !== 0) o.preload = [...preload, ...o.preload];
    from('pathIgnorePatterns', test.pathIgnorePatterns && strings(test.pathIgnorePatterns));
    for (const name of ['root', 'retry', 'rerunEach', 'timeout', 'environment', 'concurrentTestGlob', 'onlyFailures', 'clearMocks', 'mockReset', 'restoreMocks', 'unstubEnvs', 'unstubGlobals', 'randomize', 'coverage']) from(name, test[name]);
    if (test.randomize || o.given.has('randomize')) from('seed', test.seed);
    if (test.globals === 'vitest' || test.globals === 'bun') from('globals', test.globals);
    from('dots', reporter.dots);
    if (reporter.junit) { from('junit', true); from('junitFile', reporter.junit); }
    from('junitSuites', reporter.junitSuites);
}

// ---- test files ----
function findFiles(dir, ignored, outList, seen = new Set()) {
    let entries;
    try {
        const real = fs.realpathSync(dir);
        if (seen.has(real)) return;
        seen.add(real);
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        let isDir = e.isDirectory();
        if (e.isSymbolicLink()) try { isDir = fs.statSync(p).isDirectory(); } catch { continue; }
        if (ignored(p, isDir)) continue;
        if (isDir) findFiles(p, ignored, outList, seen);
        else if (kTestFile.test(e.name)) outList.push(p);
    }
}
const slashes = (p) => p.replace(/\\/g, '/');
/// Whether a path matches one of the glob patterns; a directory also when all in it does.
function matcherOf(patterns) {
    if (patterns.length === 0) return () => false;
    const { Glob } = require('bun/glob');
    const globs = patterns.map((p) => new Glob(p.replace(/^\.\//, '')));
    return (p, isDir) => {
        const relative = slashes(path.relative(process.cwd(), p));
        return globs.some((g) => g.match(relative) || (isDir && g.match(relative + '/x') && g.match(relative + '/x/y')));
    };
}
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
function filesFor(o) {
    const cwd = process.cwd(), ignored = matcherOf(o.pathIgnorePatterns);
    const isPath = (f) => /^(?:\.{0,2}[\\/]|[A-Za-z]:[\\/])/.test(f);
    const direct = [];
    for (const from of o.filesFrom) for (const l of fs.readFileSync(from, 'utf8').split(/\r?\n/)) if (l.trim() !== '') direct.push(path.resolve(l.trim()));
    for (const f of o.filters) {
        const p = path.resolve(f);
        if (isFile(p) && (isPath(f) || kTestFile.test(f))) direct.push(p);
        else if (isPath(f)) { if (fs.existsSync(p)) findFiles(p, ignored, direct); }
        else if (o.filesFrom.length !== 0) throw new Error(`--files-from cannot be used with a filter: "${f}". Write the path of a file with ./ before it.`);
    }
    for (const p of direct) if (!isFile(p)) throw new Error(`Test file not found: ${p}`);
    const named = o.filters.filter((f) => !isPath(f) && !direct.includes(path.resolve(f)));
    if (o.filesFrom.length !== 0 || (o.filters.length !== 0 && named.length === 0)) return { files: [...new Set(direct)], searched: direct.length };
    const all = [];
    findFiles(path.resolve(o.root || cwd), ignored, all);
    const picked = named.length === 0 ? all : all.filter((p) => named.some((f) => slashes(path.relative(cwd, p)).includes(slashes(f))));
    return { files: [...new Set([...direct, ...picked])], searched: all.length };
}

// ---- --shard and --timings ----
function readTimings(o) {
    const times = new Map();
    for (const f of o.timings) {
        let text;
        try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
        for (const [k, v] of Object.entries(JSON.parse(text).files || {})) times.set(k, v);
    }
    return times;
}
/// Runs of neighbors that take about as long as each other.
function split(files, count, timeOf) {
    const total = files.reduce((n, f) => n + timeOf(f), 0);
    const parts = Array.from({ length: count }, () => []);
    let sum = 0;
    for (const f of files) {
        const t = timeOf(f);
        parts[Math.min(count - 1, Math.floor(((sum + t / 2) / (total || 1)) * count))].push(f);
        sum += t;
    }
    return parts;
}
function timeOf(times) {
    const known = [...times.values()].sort((a, b) => a - b), median = known.length === 0 ? 1 : known[known.length >> 1];
    return (f) => times.get(slashes(path.relative(process.cwd(), f))) ?? median;
}
function shardOf(files, o, times) {
    const m = /^(\d+)\/(\d+)$/.exec(o.shard);
    const index = m && Number(m[1]), count = m && Number(m[2]);
    if (!m || index < 1 || index > count) throw new Error(`--shard expects <index>/<count> with an index from 1 to the count, got "${o.shard}"`);
    const sorted = files.slice().sort();
    return times.size === 0 ? sorted.filter((f, i) => i % count === index - 1) : split(sorted, count, timeOf(times))[index - 1];
}
function writeTimings(o, times, report) {
    if (o.timings.length === 0) throw new Error('--update-timings needs --timings=<file>');
    const files = o.shard === undefined ? new Map(times) : new Map();
    for (const f of report.files) files.set(slashes(f.file), Math.round(f.time));
    const sorted = [...files].sort((a, b) => b[1] - a[1]);
    fs.mkdirSync(path.dirname(path.resolve(o.timings[0])), { recursive: true });
    fs.writeFileSync(o.timings[0], JSON.stringify({ version: 1, files: Object.fromEntries(sorted) }, null, 2) + '\n');
}

// ---- the globals of test files ----
const kGlobals = ['test', 'it', 'describe', 'expect', 'beforeAll', 'beforeEach', 'afterAll', 'afterEach', 'aroundAll', 'aroundEach', 'onTestFinished', 'vi', 'expectTypeOf'];
const kFlavors = { bun: [...kGlobals, 'jest', 'xit', 'xtest', 'xdescribe'], vitest: [...kGlobals, 'suite', 'onTestFailed', 'assertType'] };
let ours = {};
/// Puts the names of bun:test or of vitest on globalThis. One that a preload script set itself stays.
function setGlobals(flavor) {
    const api = require(flavor === 'vitest' ? 'bun/vitest' : 'bun/test');
    const next = {};
    for (const name of new Set([...kFlavors.bun, ...kFlavors.vitest])) {
        const own = Object.getOwnPropertyDescriptor(globalThis, name);
        if (own !== undefined && !(Object.hasOwn(ours, name) && own.value === ours[name])) continue;
        if (!kFlavors[flavor].includes(name)) { delete globalThis[name]; continue; }
        next[name] = api[name];
        Object.defineProperty(globalThis, name, { value: api[name], writable: true, configurable: true, enumerable: false });
    }
    ours = next;
}
const importsVitest = (source) => /(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*(['"])vitest\1/.test(source);

// ---- running files in this process ----
class Session {
    constructor(opts, report) {
        this.opts = opts;
        this.report = report;
        this.global = state.makeSuite('', null, {});
        this.fileRun = null;
    }
    config() {
        const o = this.opts;
        return { clearMocks: o.clearMocks, mockReset: o.mockReset, restoreMocks: o.restoreMocks, unstubEnvs: o.unstubEnvs, unstubGlobals: o.unstubGlobals,
            testTimeout: o.timeout !== undefined ? o.timeout : 5000, hookTimeout: undefined, maxConcurrency: o.maxConcurrency };
    }
    /// The code of a file, with the globals and the window that it asks for.
    async load(file, source, isPreload) {
        const vitest = this.opts.globals === 'vitest' || importsVitest(source);
        setGlobals(vitest ? 'vitest' : 'bun');
        this.leave = await require('internal/test_environment').enter(this.opts.environment, isPreload ? '' : source, (warning) => out(warning));
        return require('internal/loader').loadFile(file);
    }
    async preload() {
        const { FileRun } = require('internal/test_run');
        state.resetFile();
        state.config = this.config();
        this.base = state.config;
        state.preloading = true;
        this.report.file = '';
        let ok = true;
        for (const p of this.opts.preload) {
            const loader = require('internal/loader');
            const file = loader.resolve(p.startsWith('.') || path.isAbsolute(p) ? p : fs.existsSync(p) ? './' + p : p, path.join(process.cwd(), '[test]'));
            state.currentFile = undefined;
            this.fileRun = new FileRun(this, file);
            if (!(await this.fileRun.load(() => this.load(file, fs.readFileSync(file, 'utf8'), true)))) { ok = false; break; }
        }
        this.base = state.config;
        state.preloading = false;
        state.endPreload();
        this.global = state.root;
        return ok;
    }
    /// The files, with the beforeAll, afterAll and aroundAll hooks of the preload scripts around them.
    async run(files) {
        const { FileRun } = require('internal/test_run');
        if (!(await this.preload())) return;
        const all = async () => { for (const f of files) { if (this.report.bailed) break; await this.runFile(f); } };
        const g = this.global;
        const args = async () => [{}, { type: 'suite', name: '', fullName: '', mode: 'run', meta: {} }];
        const failed = (e, kind) => this.report.hookFailed(g, e, kind);
        const run = this.fileRun || new FileRun(this, '');
        const block = async () => {
            state.preloading = true;
            let ok = true;
            for (const h of g.beforeAll) try { await run.suiteHook(h, g, args); } catch (e) { failed(e, 'beforeAll'); ok = false; break; }
            state.preloading = false;
            if (ok) await all();
            for (const h of run.after(g, 'afterAll')) try { await run.suiteHook(h, g, args); } catch (e) { failed(e, 'afterAll'); }
        };
        if (g.aroundAll.length === 0) await block();
        else await run.around(g.aroundAll, 0, block, null, args, failed);
    }
    async runFile(file) {
        const { FileRun } = require('internal/test_run');
        const { Store } = require('internal/test_snapshots');
        const { report } = this;
        const start = native.now();
        report.startFile(file);
        state.resetFile();
        state.config = { ...this.base };
        state.currentFile = file;
        const concurrent = this.opts.concurrent || matcherOf([].concat(this.opts.concurrentTestGlob || []))(file, false);
        this.fileRun = new FileRun({ opts: { ...this.opts, concurrent }, report, global: this.global }, file);
        const loaded = await this.fileRun.load(() => this.load(file, fs.readFileSync(file, 'utf8'), false));
        if (loaded) {
            try { state.snapshots = new Store(file); } catch (e) { report.unhandled(e); }
            await this.fileRun.root(state.root);
            if (state.shuffled) report.shuffled = true;
            if (state.snapshots !== null) { state.snapshots.save(); report.addSnapshots(state.snapshots); }
            state.snapshots = null;
        }
        state.endFile();
        if (this.leave) this.leave();
        state.currentFile = undefined;
        report.endFile(native.now() - start);
    }
}

// ---- --isolate and --parallel: a process for each file ----
async function runProcesses(files, opts, args, report, times) {
    const { spawn } = require('node/child_process');
    const temp = fs.mkdtempSync(path.join(require('node/os').tmpdir(), 'pechka-test-'));
    const workers = Math.max(1, Math.min(opts.parallel || 1, files.length));
    // Without --isolate, a process takes a run of neighbors.
    const jobs = opts.noIsolate ? split(files.slice().sort(), workers, timeOf(times)).filter((j) => j.length !== 0)
        : (times.size === 0 ? files : files.slice().sort((a, b) => timeOf(times)(b) - timeOf(times)(a))).map((f) => [f]);
    let next = 0, n = 0;
    const run = (job, slot) => new Promise((resolve) => {
        const results = path.join(temp, `${n++}.json`), listFile = results + '.files';
        fs.writeFileSync(listFile, job.join('\n'));
        const env = { ...process.env, [kWorker]: results };
        if (opts.parallel) for (const k of ['BUN_TEST_WORKER_ID', 'JEST_WORKER_ID', 'VITEST_POOL_ID', 'VITEST_WORKER_ID']) env[k] = String(slot);
        const grouped = workers > 1;
        const child = spawn(process.execPath, [...require('internal/options').forChild(), 'test', ...args, `--files-from=${listFile}`, `--seed=${opts.seed}`, ...(opts.randomize ? ['--randomize'] : [])],
            { env, stdio: ['inherit', grouped ? 'pipe' : 'inherit', grouped ? 'pipe' : 'inherit'] });
        const chunks = [];
        if (grouped) {
            child.stdout.on('data', (d) => chunks.push([1, d]));
            child.stderr.on('data', (d) => chunks.push([2, d]));
        }
        child.on('close', (code, signal) => {
            for (const [fd, d] of chunks) (fd === 1 ? process.stdout : process.stderr).write(d);
            let data = null;
            try { data = JSON.parse(fs.readFileSync(results, 'utf8')); } catch {}
            if (data !== null) {
                report.merge(data);
                if (data.shuffled) report.shuffled = true;
            } else {
                report.startFile(job[0], true);
                if (report.quiet) report.fileHeader();
                report.counts.fail++;
                const why = `the worker process ended with ${signal ? `signal ${signal}` : `exit code ${code}`} before its tests did`;
                out(`error: ${why}\n(fail) (worker crashed)`);
                report.add({ names: ['(worker crashed)'], outcome: 'fail', time: 0, errors: [{ type: 'Error', message: why }], earlier: [], expects: 0 });
                report.checkBail();
            }
            resolve();
        });
    });
    try {
        await Promise.all(Array.from({ length: workers }, async (_, i) => { while (next < jobs.length && !report.bailed) await run(jobs[next++], i + 1); }));
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

// ---- the command ----
async function main(args) {
    const opts = parseArgs(args);
    const isWorker = process.env[kWorker];
    delete process.env[kWorker];
    readConfig(opts);
    if (process.env.NODE_ENV === undefined) process.env.NODE_ENV = 'test';
    if (process.env.TZ === undefined) process.env.TZ = 'Etc/UTC';
    for (const k of ['VITEST_POOL_ID', 'VITEST_WORKER_ID']) if (process.env[k] === undefined) process.env[k] = '1';
    if (opts.seed === undefined) opts.seed = Math.floor(Math.random() * 2 ** 32); else if (opts.given.has('seed') && !isWorker) opts.randomize = true;
    if (opts.parallel && !opts.noIsolate) opts.isolate = true;
    if (opts.junit && !opts.junitFile) throw new Error('--reporter=junit requires --reporter-outfile [file] to specify where to save the XML report');
    if (!['nested', 'flat'].includes(opts.junitSuites)) throw new Error(`--reporter-junit-suites expects "nested" or "flat", got "${opts.junitSuites}"`);
    if (opts.updateTimings && opts.timings.length === 0) throw new Error('--update-timings needs --timings=<file>');
    state.update = Boolean(opts.update);
    state.wantLines = opts.junit;
    state.ci = ['CI', 'GITHUB_ACTIONS', 'BUILDKITE', 'GITLAB_CI', 'CIRCLECI', 'TRAVIS'].some((k) => process.env[k] !== undefined && !['', '0', 'false'].includes(process.env[k])) && process.env.CI !== 'false';

    const start = native.now();
    let { files, searched } = filesFor(opts);
    const times = isWorker ? new Map() : readTimings(opts);
    if (opts.shard !== undefined && !isWorker) files = shardOf(files, opts, times);
    const processes = !isWorker && (opts.isolate || opts.parallel > 1) && files.length > 1;
    if (!isWorker) out(`pechka test v${process.versions.pechka} (bun:test)${processes && opts.parallel > 1 ? ` ${Math.min(opts.parallel, files.length)}x PARALLEL` : ''}`);
    if (opts.coverage && !isWorker) out('note: pechka does not measure code coverage yet. The tests run without it.');
    if (files.length === 0 && opts.shard === undefined) {
        if (opts.passWithNoTests) return;
        if (opts.filters.length) {
            out(`The following filters did not match any test files:\n${opts.filters.map((f) => ' ' + f).join('')}\n${searched} file${searched === 1 ? ' was' : 's were'} searched [${(native.now() - start).toFixed(2)}ms]\n`);
        } else out('No tests found!\n');
        out('note: Tests need ".test", "_test_", ".spec" or "_spec_" in the filename (ex: "MyApp.test.ts")\n\nLearn more about bun test: https://bun.com/docs/cli/test');
        process.exitCode = 1;
        return;
    }
    if (opts.check && !require('internal/check').passes({ entries: files, runExternalCode: Boolean(opts.runExternalCode) })) {
        process.exitCode = 1;
        return;
    }
    if (opts.rerunEach > 1) files = files.flatMap((f) => Array(opts.rerunEach).fill(f));
    const report = new Report(opts);
    if (processes) {
        // The files, the shard and the report are this process's.
        const own = /^--(?:shard|timings|files-from|parallel|parallel-delay|rerun-each|bail|reporter-outfile|seed)(?:=|$)|^--(?:isolate(?:=.*)?|no-isolate|update-timings|check|runExternalCode|randomize|watch|hot)$/;
        const rest = [];
        for (let i = 0; i < args.length; i++) {
            const a = args[i], takesValue = !a.includes('=') && (Object.hasOwn(kValues, a) || Object.hasOwn(kLists, a) || a === '--reporter');
            if (own.test(a)) { if (takesValue) i++; continue; }
            if (opts.filters.includes(a) && !takesValue) continue;
            rest.push(a);
            if (takesValue) rest.push(args[++i]);
        }
        if (opts.junit) rest.push(`--reporter-outfile=${opts.junitFile}`);
        await runProcesses(files, opts, rest, report, times);
    } else {
        require('internal/fake_timers').installDate();
        require('internal/module_mocks');
        state.vitestGlobals = opts.globals === 'vitest';
        const session = new Session(opts, report);
        process.on('beforeExit', () => { if (session.fileRun !== null) session.fileRun.idle(); });
        await session.run(files);
        internal.uncaughtCapture = undefined;
    }
    const c = report.counts;
    if (isWorker) {
        fs.writeFileSync(isWorker, JSON.stringify(report.data()));
        if (c.fail || c.errors) process.exit(1);
        process.exit(0);
    }
    if (opts.junit) {
        fs.mkdirSync(path.dirname(path.resolve(opts.junitFile)), { recursive: true });
        fs.writeFileSync(opts.junitFile, report.junit());
    }
    if (opts.updateTimings) writeTimings(opts, times, report);
    if (opts.namePattern !== null && c.pass + c.fail + c.skip + c.todo + c.errors === 0) {
        out(`\nerror: regex ${JSON.stringify(opts.namePattern.source)} matched 0 tests. Searched ${files.length} file${files.length === 1 ? '' : 's'} (skipping ${report.filtered} test${report.filtered === 1 ? '' : 's'}) [${(native.now() - start).toFixed(2)}ms]`);
        process.exit(1);
    }
    report.summary(new Set(files).size, native.now() - start);
    // (A handle that a test left open does not keep the run alive.)
    process.exit(c.fail || c.errors ? 1 : process.exitCode || 0);
}

module.exports = {
    run(args) {
        main(args).catch((e) => { out(errorText(e)); process.exit(1); });
    },
};
