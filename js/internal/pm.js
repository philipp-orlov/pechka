// `pechka outdated`, `pechka pm ls|bin|cache`: the package manager's utilities, with Bun's output.
'use strict';
const fs = require('node/fs');
const path = require('node/path');
const install = require('internal/install');
const semver = require('internal/semver');

function out(text) { process.stdout.write(text); }

/// The lockfile of the working directory, parsed; null when there is none.
function readLock(root) {
    try { return install.parseJsonc(fs.readFileSync(path.join(root, 'bun.lock'), 'utf8')); } catch { return null; }
}

/// A lockfile entry's version: "name@1.2.3" (a scoped name has its own @).
function versionOf(entry) {
    const id = Array.isArray(entry) ? entry[0] : String(entry);
    return id.slice(id.lastIndexOf('@') + 1);
}

/// The root's direct dependencies, by kind, as Bun labels them in `outdated`.
function directOf(pkg) {
    const out = [];
    for (const [field, label] of [['dependencies', ''], ['devDependencies', ' (dev)'], ['peerDependencies', ' (peer)'], ['optionalDependencies', ' (optional)']])
        for (const name of Object.keys(pkg[field] || {})) if (!out.some((d) => d.name === name)) out.push({ name, range: String(pkg[field][name]), label });
    return out;
}

async function outdated() {
    const root = process.cwd();
    out(`bun outdated v${process.versions.bun} (pechka ${process.versions.pechka})\n`);
    const lock = readLock(root);
    if (!lock) {
        process.stderr.write('error: Lockfile not found\n');
        return 1;
    }
    const { pkg } = install.readPackageJson(root);
    const registry = new install.Registry(install.loadConfig(root));
    const rows = [];
    for (const d of directOf(pkg).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const entry = lock.packages && lock.packages[d.name];
        if (!entry) continue;
        const current = versionOf(entry);
        let manifest;
        try { manifest = await registry.packument(d.name); } catch { continue; }
        const update = install.pick(manifest, d.range) || current;
        const latest = manifest.tags.latest || update;
        if (current === latest && current === update) continue;
        rows.push([d.name + d.label, current, update, latest]);
    }
    if (!rows.length) return 0;
    const head = ['Package', 'Current', 'Update', 'Latest'];
    const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    const line = (cells) => '| ' + cells.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |\n';
    const total = widths.reduce((a, w) => a + w, 0) + 3 * (widths.length - 1) + 4;
    const rule = '|' + '-'.repeat(total - 2) + '|\n';
    out(rule + line(head) + '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|\n' + rows.map(line).join('') + rule);
    return 0;
}

/// `pm ls`: the direct dependencies as the lockfile has them; `--all`: every package, nested ones under their parent.
function ls(args) {
    const root = process.cwd();
    const lock = readLock(root);
    if (!lock || !lock.packages) {
        process.stderr.write('error: Lockfile not found\n');
        return 1;
    }
    const names = Object.keys(lock.packages).sort();
    const nm = path.join(root, 'node_modules');
    if (!args.includes('--all')) {
        const { pkg } = install.readPackageJson(root);
        const direct = directOf(pkg).map((d) => d.name).filter((n) => lock.packages[n]).sort();
        out(`${root} node_modules (${names.length} installed)\n`);
        direct.forEach((n, i) => out(`${i + 1 === direct.length ? '└──' : '├──'} ${n}@${versionOf(lock.packages[n])}\n`));
        return 0;
    }
    // A key "a/b" (or "@s/a/b") is package b placed under package a.
    const parentOf = (key) => {
        const parts = key.split('/');
        const tail = parts.length >= 2 && parts[parts.length - 2].startsWith('@') ? 2 : 1;  // the last name: scoped or not
        return parts.length > tail ? parts.slice(0, parts.length - tail).join('/') : null;
    };
    const children = new Map();
    for (const key of names) {
        const parent = parentOf(key);
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(key);
    }
    out(`${root} node_modules\n`);
    const walk = (parent, prefix) => {
        const list = children.get(parent) || [];
        list.forEach((key, i) => {
            const lastOne = i + 1 === list.length;
            const name = parent ? key.slice(parent.length + 1) : key;
            out(`${prefix}${lastOne ? '└──' : '├──'} ${name}@${versionOf(lock.packages[key])}\n`);
            walk(key, prefix + (lastOne ? '    ' : '│   '));
        });
    };
    walk(null, '');
    return 0;
}

function cacheDir(root) {
    return install.loadConfig(root).cache;
}

async function pm(args) {
    const root = process.cwd();
    switch (args[0]) {
        case 'ls': return ls(args.slice(1));
        case 'why': case 'pkg': case 'version': case 'pack': return require('internal/package_tools').cli(args[0], args.slice(1));
        case 'bin': out(path.join(root, 'node_modules', '.bin') + '\n'); return 0;
        case 'cache':
            if (args[1] === 'rm' || args[1] === 'clean') {
                fs.rmSync(cacheDir(root), { recursive: true, force: true });
                out('Cleared \'bun install\' cache\n');
                return 0;
            }
            out(cacheDir(root) + '\n');
            return 0;
        default:
            process.stderr.write(`pechka pm: ${args[0] ? 'unknown command ' + args[0] : 'a command is needed'} (ls [--all], bin, cache [rm], why <package>, pack, version [increment], pkg get|set|delete|fix)\n`);
            return 1;
    }
}

module.exports = { outdated, pm };
