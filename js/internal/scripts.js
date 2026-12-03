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

function shell(command, dir, env) {
    const { spawnSync, shellOf } = require('node/child_process');
    const sh = shellOf(process.platform === 'win32' ? undefined : 'sh', command);
    const r = spawnSync(sh.file, sh.args, { cwd: dir, env, stdio: 'inherit', windowsVerbatimArguments: sh.verbatim });
    return r.status === null ? 1 : r.status;
}

/// The script `name` of the nearest package.json, with `pre` and `post` scripts around it, if there is one. The exit
/// code, or undefined when there is no such script.
function runScript(name, args) {
    const found = nearestPackage(process.cwd());
    const scripts = found && found.pkg.scripts;
    if (!scripts || typeof scripts[name] !== 'string') return undefined;
    const env = Object.assign({}, process.env, {
        PATH: pathFor(found.dir),
        npm_lifecycle_event: name,
        npm_package_name: found.pkg.name || '',
        npm_package_version: found.pkg.version || '',
        npm_package_json: path.join(found.dir, 'package.json'),
        npm_config_user_agent: 'bun/' + process.versions.bun,
        npm_execpath: process.execPath,
    });
    for (const [step, extra] of [['pre' + name, []], [name, args], ['post' + name, []]]) {
        const text = scripts[step];
        if (typeof text !== 'string') continue;
        const command = extra.length ? text + ' ' + extra.map(quote).join(' ') : text;
        process.stderr.write(process.stderr.isTTY ? '\x1b[2m$ ' + command + '\x1b[0m\n' : '$ ' + command + '\n');
        env.npm_lifecycle_event = step;
        const code = shell(command, found.dir, env);
        if (code !== 0) {
            process.stderr.write(`error: script "${step}" exited with code ${code}\n`);
            return code;
        }
    }
    return 0;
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

module.exports = { isFile, runScript, runBinary };
