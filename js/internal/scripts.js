// package.json scripts and package binaries, as Bun runs them: `pechka run <script>` (and `pechka <script>` when no
// file has that name), `pechka x <bin>` and `bunx <bin>`.
'use strict';
const fs = require('node/fs');
const path = require('node/path');

/// The nearest package.json from `dir` up, parsed, with its directory; null when there is none.
function nearestPackage(dir) {
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        const file = path.join(d, 'package.json');
        if (fs.existsSync(file)) {
            try { return { dir: d, pkg: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return null; }
        }
        if (path.dirname(d) === d) return null;
    }
}

/// Whether `name` names a file to run: itself, or with one of the extensions the loader tries.
function isFile(name) {
    if (!name) return false;
    for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']) {
        try { if (fs.statSync(name + ext).isFile()) return true; } catch {}
    }
    return false;
}

/// PATH with every node_modules/.bin from `dir` up first, as Bun and npm give a script.
function pathFor(dir) {
    const bins = [];
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        bins.push(path.join(d, 'node_modules', '.bin'));
        if (path.dirname(d) === d) break;
    }
    return bins.concat(process.env.PATH ? [process.env.PATH] : []).join(path.delimiter);
}

/// An argument as Bun writes it after a script: bare when it needs no quotes, else in double quotes.
function quote(arg) { return /^[\w@%+=:,./-]+$/.test(arg) ? arg : '"' + String(arg).replace(/(["\\$`])/g, '\\$1') + '"'; }

/// A directory with a link `node` that leads to this program, for --bun.
function nodeLink() {
    const dir = path.join(require('node/os').tmpdir(), `pechka-node-${process.versions.pechka}-${process.getuid ? process.getuid() : 0}`);
    const link = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
    let there;
    try { there = fs.readlinkSync(link); } catch {}
    if (there === process.execPath) return dir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const made = link + '.' + process.pid;
    if (process.platform === 'win32') fs.copyFileSync(process.execPath, made); else fs.symlinkSync(process.execPath, made);
    fs.renameSync(made, link);
    return dir;
}

/// The environment of the scripts of a package.
function envFor(found, options) {
    return Object.assign({}, process.env, {
        PATH: (options.bun ? nodeLink() + path.delimiter : '') + pathFor(found.dir),
        npm_package_name: found.pkg.name || '',
        npm_package_version: found.pkg.version || '',
        npm_package_json: path.join(found.dir, 'package.json'),
        npm_config_user_agent: 'bun/' + process.versions.bun,
        npm_execpath: process.execPath,
    });
}

/// The shell of the scripts: bash when there is one, as Bun looks for it.
function systemShell() { return Bun.which('bash') || 'sh'; }

/// The program that runs a script's command, with its arguments: the system's shell, or Bun's (--shell=bun).
function shellFor(command, options) {
    if (options.shell === 'bun') return { file: process.execPath, args: ['exec', command] };
    return require('node/child_process').shellOf(process.platform === 'win32' ? undefined : systemShell(), command);
}

/// The commands of the script `name`, with `pre` and `post` scripts around it: [[step, command], ...].
function stepsOf(scripts, name, args, everywhere) {
    const extra = args.length ? ' ' + args.map(quote).join(' ') : '';
    return ['pre' + name, name, 'post' + name].filter((step) => typeof scripts[step] === 'string')
        .map((step) => [step, scripts[step] + (step === name || everywhere ? extra : '')]);
}

/// The script `name` of the nearest package.json, if there is one. The exit code, or undefined when there is no such script.
function runScript(name, args, options = {}) {
    const found = nearestPackage(process.cwd());
    const scripts = found && found.pkg.scripts;
    if (!scripts || typeof scripts[name] !== 'string') return undefined;
    const env = envFor(found, options);
    // (There `pechka check` is the type checker and not this script: internal/check.)
    if (name === 'check') env.PECHKA_IN_CHECK_SCRIPT = '1';
    for (const [step, command] of stepsOf(scripts, name, args, false)) {
        if (!options.silent) process.stderr.write(process.stderr.isTTY ? '\x1b[2m$ ' + command + '\x1b[0m\n' : '$ ' + command + '\n');
        env.npm_lifecycle_event = step;
        const sh = shellFor(command, options);
        const r = require('node/child_process').spawnSync(sh.file, sh.args, { cwd: found.dir, env, stdio: 'inherit', windowsVerbatimArguments: sh.verbatim });
        const code = r.status === null ? 1 : r.status;
        if (code !== 0) {
            if (!options.silent) process.stderr.write(`error: script "${step}" exited with code ${code}\n`);
            return code;
        }
    }
    return 0;
}

// ---- several scripts: --filter, --workspaces, --parallel, --sequential ----
function fail(message) {
    process.stderr.write(`error: ${message}\n`);
    return 1;
}

/// The packages of the workspace around the working directory, by path: [{ dir, pkg }].
function workspacePackages() {
    for (let d = process.cwd(); ; d = path.dirname(d)) {
        const found = nearestPackage(d);
        if (found === null) return [];
        if (found.pkg.workspaces) return require('internal/install').findWorkspaces(found.dir, found.pkg);
        d = found.dir;
        if (path.dirname(d) === d) return [];
    }
}

/// The packages that --filter takes: by name, or by path when the pattern starts with "."; "!" leaves some out.
function filtered(packages, filters) {
    const { Glob } = require('bun/glob');
    const test = (pattern) => {
        const glob = new Glob(pattern.startsWith('.') ? path.resolve(pattern) : pattern === '*' ? '**' : pattern);
        return (p) => glob.match(pattern.startsWith('.') ? p.dir : p.pkg.name);
    };
    const takes = filters.filter((f) => !f.startsWith('!')).map(test), leaves = filters.filter((f) => f.startsWith('!')).map((f) => test(f.slice(1)));
    return packages.filter((p) => (takes.length === 0 || takes.some((t) => t(p))) && !leaves.some((t) => t(p)));
}

/// Runs the steps of a task one after the other, each output line with the task's label in front. The exit code.
async function runTask(task, options, print, running) {
    const { spawn } = require('node/child_process');
    for (const [step, command] of task.steps) {
        const start = native.now();
        const sh = shellFor(command, options);
        const child = spawn(sh.file, sh.args, { cwd: task.dir, env: { ...task.env, npm_lifecycle_event: step }, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: sh.verbatim });
        running.add(child);
        const lines = (stream, fd) => new Promise((done) => {
            const { StringDecoder } = require('node/string_decoder');
            const decoder = new StringDecoder('utf8');
            let rest = '';
            stream.on('data', (d) => {
                const parts = (rest + decoder.write(d)).split('\n');
                rest = parts.pop();
                for (const l of parts) print(fd, task, step, l);
            });
            stream.on('close', () => { rest += decoder.end(); if (rest !== '') print(fd, task, step, rest); done(); });
        });
        const ended = new Promise((done) => { child.on('close', (code, signal) => done([code, signal])); child.on('error', () => done([127, null])); });
        await Promise.all([lines(child.stdout, 1), lines(child.stderr, 2)]);
        const [code, signal] = await ended;
        running.delete(child);
        print(0, task, step, null, { code, signal, time: native.now() - start });
        if (code !== 0) return signal ? 128 + (require('node/os').constants.signals[signal] || 0) : code;
    }
    return 0;
}

/// `pechka run --filter <pattern> <script>` and `--workspaces`: the script in each package, a package after those of the
/// workspace that it depends on.
async function runFiltered(packages, name, args, options) {
    const tasks = new Map(packages.map((p) => [p.pkg.name, { label: p.pkg.name, dir: p.dir, env: envFor(p, options), steps: stepsOf(p.pkg.scripts, name, args, true), pkg: p.pkg }]));
    const print = (fd, task, step, line, end) => process.stdout.write(`${task.label} ${step}: ${end === undefined ? line : end.signal ? `Signaled: ${end.signal}` : `Exited with code ${end.code}`}\n`);
    const started = new Map(), waiting = new Set();
    const run = (task) => {
        if (started.has(task)) return started.get(task);
        waiting.add(task);
        const before = [];
        for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
            for (const dep of Object.keys(task.pkg[field] || {})) {
                const other = tasks.get(dep);
                if (other !== undefined && !waiting.has(other)) before.push(run(other));  // (not in a cycle)
            }
        waiting.delete(task);
        const done = Promise.all(before).then(() => runTask(task, options, print, new Set()));
        started.set(task, done);
        return done;
    };
    const codes = await Promise.all([...tasks.values()].map(run));
    return codes.find((c) => c !== 0) || 0;
}

/// `pechka run --parallel a b` and `--sequential a b`: each argument is a script, a pattern of scripts, or a command.
async function runMany(packages, names, options, labeled) {
    const { Glob } = require('bun/glob');
    const tasks = [];
    for (const p of packages) {
        const scripts = p.pkg.scripts || {}, env = envFor(p, options);
        const add = (name, steps) => tasks.push({ label: labeled ? `${p.pkg.name}:${name}` : name, dir: p.dir, env, steps });
        for (const name of names) {
            if (typeof scripts[name] === 'string') add(name, stepsOf(scripts, name, [], false));
            else if (/[*?[{]/.test(name)) {
                const glob = new Glob(name);
                for (const s of Object.keys(scripts)) if (glob.match(s)) add(s, stepsOf(scripts, s, [], false));
            } else if (!labeled) add(name, [[name, isFile(name) ? `${quote(process.execPath)} ${quote(name)}` : name]]);
        }
    }
    if (tasks.length === 0) return options.ifPresent ? 0 : fail(`No scripts matched ${names.map((n) => `"${n}"`).join(', ')}`);
    const width = Math.max(...tasks.map((t) => t.label.length));
    const colors = process.stdout.isTTY ? [36, 33, 35, 32, 34, 31] : null;
    tasks.forEach((t, i) => { t.prefix = colors ? `\x1b[${colors[i % colors.length]}m${t.label.padEnd(width)} |\x1b[0m ` : `${t.label.padEnd(width)} | `; });
    const running = new Set();
    const print = (fd, task, step, line, end) => {
        const text = end === undefined ? line : end.signal ? `Signaled: ${end.signal}` : end.code !== 0 ? `Exited with code ${end.code}`
            : `Done in ${end.time < 1000 ? Math.round(end.time) + 'ms' : (end.time / 1000).toFixed(2) + 's'}`;
        (fd === 1 ? process.stdout : process.stderr).write(task.prefix + text + '\n');
    };
    let worst = 0;
    const one = async (task) => {
        const code = await runTask(task, options, print, running);
        if (code === 0) return;
        if (worst === 0 && !options.keepGoing) for (const child of running) child.kill('SIGINT');
        worst = Math.max(worst, code);
    };
    if (options.parallel) await Promise.all(tasks.map(one));
    else for (const task of tasks) { await one(task); if (worst !== 0 && !options.keepGoing) break; }
    return worst;
}

/// Whether the options ask for several scripts; then the exit code, a promise.
function runSeveral(names, options) {
    const many = options.filters.length !== 0 || options.workspaces;
    if (!many && !options.parallel && !options.sequential) return undefined;
    if (names.length === 0) return Promise.resolve(fail('No script to run was given'));
    let packages;
    if (many) {
        packages = filtered(workspacePackages(), options.filters);
        if (packages.length === 0) return Promise.resolve(fail(options.filters.length !== 0 ? `No workspace packages matched the filter ${options.filters.map((f) => `"${f}"`).join(', ')}` : 'No workspace packages were found'));
    } else {
        const found = nearestPackage(process.cwd());
        packages = [found || { dir: process.cwd(), pkg: {} }];
    }
    if (options.parallel || options.sequential) return runMany(packages, names, options, many);
    const [name, ...args] = names;
    const have = packages.filter((p) => p.pkg.scripts && typeof p.pkg.scripts[name] === 'string');
    if (options.workspaces && options.filters.length === 0 && have.length !== packages.length && !options.ifPresent)
        return Promise.resolve(fail(`Missing '${name}' script at '${packages.findLast((p) => !have.includes(p)).dir}'`));
    if (have.length === 0) {
        return Promise.resolve(options.ifPresent ? 0 : fail(`Script "${name}" not found in ${packages.length === 1 ? `package "${packages[0].pkg.name}"` : `${packages.length} packages matching ${options.filters.map((f) => `"${f}"`).join(', ')}`}`));
    }
    return runFiltered(have, name, args, options);
}

/// `pechka x <bin> [args]`: the binary from node_modules/.bin above the working directory; else the package of that
/// name installed into pechka's cache and its binary run from there. The exit code (a promise).
async function runBinary(args) {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i++;  // (--bun and the like: the binary's own shebang decides)
    const spec = args[i];
    if (!spec) {
        process.stderr.write('usage: pechka x <package>[@version] [args...]\n');
        return 1;
    }
    const rest = args.slice(i + 1);
    const at = spec.lastIndexOf('@');
    const name = at > 0 ? spec.slice(0, at) : spec;
    const version = at > 0 ? spec.slice(at + 1) : 'latest';
    const binName = name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name;
    const env = Object.assign({}, process.env, { PATH: pathFor(process.cwd()) });
    for (let d = process.cwd(); ; d = path.dirname(d)) {
        const local = binFile(path.join(d, 'node_modules', '.bin', binName));
        if (at <= 0 && fs.existsSync(local)) return exec(local, rest, env);
        if (path.dirname(d) === d) break;
    }
    // Installed once per name and version into the cache, as Bun keeps them.
    const home = process.env.BUN_INSTALL_CACHE_DIR || process.env.PECHKA_INSTALL_CACHE_DIR ||
        path.join(require('node/os').homedir(), '.pechka', 'install', 'cache');
    const dir = path.join(home, '.x', (name + '@' + version).replace(/\//g, '+'));
    const bin = binFile(path.join(dir, 'node_modules', '.bin', binName));
    if (!fs.existsSync(bin)) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'pechka-x', private: true, dependencies: { [name]: version } }));
        const saved = process.cwd();
        process.chdir(dir);
        let code;
        try { code = await require('internal/install').cli('install', ['--silent']); } finally { process.chdir(saved); }
        if (code) return code;
        if (!fs.existsSync(bin)) {
            // A package whose one binary has another name.
            const binDir = path.join(dir, 'node_modules', '.bin');
            const all = fs.existsSync(binDir) ? fs.readdirSync(binDir) : [];
            if (all.length !== 1) {
                process.stderr.write(`error: could not determine executable to run for package ${name}\n`);
                return 1;
            }
            return exec(binFile(path.join(binDir, all[0])), rest, env);
        }
    }
    env.PATH = path.join(dir, 'node_modules', '.bin') + path.delimiter + env.PATH;
    return exec(bin, rest, env);
}

/// The file that runs a binary of node_modules/.bin: on Windows its .cmd.
function binFile(file) { return process.platform === 'win32' && !file.endsWith('.cmd') ? file + '.cmd' : file; }

/// An argument for a .cmd that passes %* on: quoted for the program, and each of cmd's characters escaped twice, once
/// for each time cmd reads the line.
function cmdArg(arg) {
    if (/^[\w@+:./\\-]+$/.test(arg)) return arg;
    const quoted = '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1') + '"';
    const meta = /([()\][%!^"`<>&|;, *?])/g;
    return quoted.replace(meta, '^$1').replace(meta, '^$1');
}

function exec(file, args, env) {
    const { spawnSync, shellOf } = require('node/child_process');
    let options = { stdio: 'inherit', env };
    if (process.platform === 'win32' && file.endsWith('.cmd')) {
        const sh = shellOf(undefined, [`"${file}"`, ...args.map(cmdArg)].join(' '));
        [file, args, options] = [sh.file, sh.args, { ...options, windowsVerbatimArguments: sh.verbatim }];
    }
    const r = spawnSync(file, args, options);
    if (r.error) {
        process.stderr.write(`error: ${r.error.message}\n`);
        return 1;
    }
    return r.status === null ? 1 : r.status;
}

module.exports = { isFile, runScript, runSeveral, runBinary };
