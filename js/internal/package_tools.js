// `pechka why`, `link`, `unlink`, `pm why`, `pm pkg`, `pm version` and `pm pack`: the package manager's commands that
// need no registry, with Bun's output.
'use strict';
const fs = require('node/fs');
const path = require('node/path');
const install = require('internal/install');
const semver = require('internal/semver');

const out = (text) => process.stdout.write(text);
const { InstallError } = install;
const kVersion = () => `v${process.versions.pechka}`;
const isObject = (v) => typeof v === 'object' && v !== null;

// ---- package.json ----
/// The nearest package.json from the working directory up.
function findPackage() {
    for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, 'package.json'))) return { dir, ...install.readPackageJson(dir) };
        if (path.dirname(dir) === dir)
            throw new InstallError(`error: No package.json was found for directory "${process.cwd()}"\nnote: Run "bun init" to initialize a project`);
    }
}

/// The options of a command: `flags` take no value, `values` take one. The rest are its arguments.
function parseOptions(args, flags, values) {
    const o = { rest: [] };
    for (let i = 0; i < args.length; i++) {
        const [, name, value] = /^([^=]*)(?:=([^]*))?$/.exec(args[i]);
        if (Object.hasOwn(flags, name)) o[flags[name]] = true;
        else if (Object.hasOwn(values, name)) {
            o[values[name]] = value ?? args[++i];
            if (o[values[name]] === undefined) throw new InstallError(`error: The argument '${name}' requires a value but none was supplied.`);
        } else if (args[i].startsWith('-') && args[i] !== '-') throw new InstallError(`error: unknown option ${name}`);
        else o.rest.push(args[i]);
    }
    return o;
}

// ---- pm pkg ----
/// "a.b[0][x.y].c[]" as its parts: ['a', 'b', 0 ...]. A part in brackets can hold a dot; '[]' is the place after the last.
const kAppend = Symbol('append');
function keyParts(key) {
    const parts = [];
    for (const m of key.matchAll(/\[([^\]]*)\]|([^.[]+)|\.(?=\.|$)/g)) parts.push(m[1] === '' ? kAppend : m[1] ?? m[2] ?? '');
    return parts;
}
const isIndex = (part) => typeof part === 'string' && /^\d+$/.test(part);
/// Whether a value has the part as a member of its own (never one of a prototype).
const has = (value, part) => isObject(value) && part !== kAppend && (Array.isArray(value) ? isIndex(part) && Number(part) < value.length : Object.hasOwn(value, part));
/// Sets a member of its own, whatever its name.
const put = (value, part, to) => Object.defineProperty(value, part, { value: to, writable: true, enumerable: true, configurable: true });

function setKey(pkg, key, value) {
    const parts = keyParts(key);
    let at = pkg, done = '';
    parts.forEach((part, i) => {
        const wrong = (text, note) => { throw new InstallError(`error: "${key}": ${text}` + (note ? `\nnote: ${note}` : '')); };
        if (!isObject(at)) wrong(`"${done}" already exists and is not an object or array`);
        if (Array.isArray(at)) {
            if (part === kAppend) part = String(at.length);
            else if (!isIndex(part)) wrong(`"${done}" is an array, so "${part}" must be an index or []`);
            else if (Number(part) > at.length) wrong(`index ${part} is out of range for "${done}" (length ${at.length})`, `${done}[] appends to the end of the array`);
        } else if (part === kAppend) wrong(`"${done}" is not an array`);
        if (i + 1 === parts.length) put(at, part, value);
        else {
            // A new container is an array when the key asks for one with brackets.
            const next = parts[i + 1];
            if (!has(at, part)) put(at, part, next === kAppend || (isIndex(next) && key.includes(`[${next}]`)) ? [] : {});
            at = at[part];
        }
        done += done === '' ? String(part) : isIndex(part) ? `[${part}]` : `.${part}`;
    });
}

const kPkgHelp = `  Manage data in package.json

Subcommands:
  get [key ...]          Get values from package.json
  set key=value ...      Set values in package.json
    └ --json             Parse values as JSON (e.g. {"a":1})
  delete key ...         Delete keys from package.json
  fix                    Auto-correct common package.json errors

Examples:
  $ bun pm pkg get name version
  $ bun pm pkg set description="My awesome package"
  $ bun pm pkg set keywords='["test","demo","example"]' --json
  $ bun pm pkg set 'keywords[]=cli' 'files[0]=dist'
  $ bun pm pkg delete scripts.test devDependencies.webpack
`;

function pkgCommand(args) {
    const command = args[0];
    if (!['get', 'set', 'delete', 'fix'].includes(command)) {
        out(`pechka pm pkg ${kVersion()}\n${kPkgHelp}`);
        if (command !== undefined) throw new InstallError(`error: Unknown subcommand: ${command}`);
        return 0;
    }
    const file = findPackage();
    const { dir, pkg, oneLine } = file;
    const { json, rest } = parseOptions(args.slice(1), { '--json': 'json' }, {});
    if (command === 'get') {
        if (rest.length === 0) {
            out(install.printJson(pkg, '  ', oneLine) + '\n');
            return 0;
        }
        const found = {};
        for (const key of rest) {
            let at = pkg;
            const there = keyParts(key).every((part) => has(at, part) && ((at = at[part]), true));
            if (there) put(found, key, at);
        }
        const keys = Object.keys(found);
        out(install.printJson(keys.length === 1 ? found[keys[0]] : found, '  ', oneLine) + '\n');
        return 0;
    }
    if (command === 'set') {
        if (rest.length === 0) throw new InstallError('error: bun pm pkg set expects a key=value pair of args');
        for (const arg of rest) {
            const eq = arg.indexOf('=');
            if (eq < 0) throw new InstallError(`error: Invalid argument: ${arg} (expected key=value)`);
            const key = arg.slice(0, eq);
            let value = arg.slice(eq + 1);
            if (key === '') throw new InstallError(`error: Empty key in argument: ${arg}`);
            if (value === '') throw new InstallError(`error: Empty value in argument: ${arg}`);
            if (json) {
                const source = value;
                try { value = JSON.parse(source); } catch (e) {
                    throw new InstallError(`error: Invalid JSON value for "${key}": ${e.message}\nnote: --json parses each value as JSON. To store the text as a string, drop --json.`);
                }
                for (const array of install.singleLineArrays(value, source)) oneLine.add(array);
            }
            setKey(pkg, key, value);
        }
    } else if (command === 'delete') {
        if (rest.length === 0) throw new InstallError('error: bun pm pkg delete expects key args');
        for (const key of rest) {
            const parts = keyParts(key), last = parts.pop();
            let at = pkg;
            if (!parts.every((part) => has(at, part) && ((at = at[part]), true)) || !has(at, last)) continue;
            if (Array.isArray(at)) at.splice(Number(last), 1);
            else delete at[last];
        }
    } else if (typeof pkg.name === 'string') {
        pkg.name = pkg.name.toLowerCase();
    }
    install.writePackageJson(dir, file);
    return 0;
}

// ---- pm version ----
function increment(version, kind, preid) {
    const v = semver.parse(version);
    if (!v) return null;
    let { major, minor, patch } = v;
    const pre = v.prerelease.length ? v.prerelease.map(String) : null;
    const first = preid ? `-${preid}.0` : '-0';
    const release = () => `${major}.${minor}.${patch}`;
    switch (kind) {
        case 'patch': return pre ? release() : `${major}.${minor}.${patch + 1}`;
        case 'minor': return pre && patch === 0 ? release() : `${major}.${minor + 1}.0`;
        case 'major': return pre && patch === 0 && minor === 0 ? release() : `${major + 1}.0.0`;
        case 'prepatch': return `${major}.${minor}.${patch + 1}${first}`;
        case 'preminor': return `${major}.${minor + 1}.0${first}`;
        case 'premajor': return `${major + 1}.0.0${first}`;
    }
    // prerelease: the last number of the same identifier goes up.
    if (!pre) return `${major}.${minor}.${patch + 1}${first}`;
    if (preid && pre[0] !== preid) return release() + first;
    const last = pre.findLastIndex((p) => /^\d+$/.test(p));
    if (last < 0) return `${release()}-${pre.join('.')}.0`;
    pre[last] = String(Number(pre[last]) + 1);
    return `${release()}-${pre.join('.')}`;
}

function versionHelp(current) {
    const row = (kind) => `  ${kind.padEnd(10)} ${current} → ${increment(current, kind)}\n`;
    return `pechka pm version ${kVersion()}
Current package version: v${current}

Increment:
${['patch', 'minor', 'major', 'prerelease'].map(row).join('')}  from-git   Use version from latest git tag
  1.2.3      Set specific version

Options:
  --no-git-tag-version Skip git operations
  --allow-same-version Prevents throwing error if version is the same
  --message=<val>, -m  Custom commit message, use %s for version substitution
  --preid=<val>        Prerelease identifier (i.e beta → ${increment(current, 'prerelease', 'beta')})
  --force, -f          Bypass dirty git history check
  --dry-run            Print the new version without writing, running scripts, or tagging
`;
}

const kIncrements = ['patch', 'minor', 'major', 'prepatch', 'preminor', 'premajor', 'prerelease'];
function versionCommand(args) {
    const o = parseOptions(args, { '--no-git-tag-version': 'noGit', '--allow-same-version': 'same', '--force': 'force', '-f': 'force', '--dry-run': 'dry', '--ignore-scripts': 'noScripts' },
        { '--message': 'message', '-m': 'message', '--preid': 'preid', '--git-tag-version': 'gitTag' });
    const file = findPackage();
    const { dir, pkg } = file;
    const current = typeof pkg.version === 'string' ? pkg.version : '0.0.0';
    const kind = o.rest[0];
    if (kind === undefined) {
        out(versionHelp(current));
        return 0;
    }
    const git = (...list) => require('node/child_process').spawnSync('git', list, { cwd: dir, encoding: 'utf8' });
    const useGit = !o.noGit && o.gitTag !== 'false' && !o.dry && fs.existsSync(path.join(dir, '.git'));
    if (useGit && !o.force && git('status', '--porcelain').stdout.trim() !== '') throw new InstallError('error: Git working directory not clean.');
    let next;
    if (kind === 'from-git') {
        const tag = git('describe', '--tags', '--abbrev=0');
        if (tag.status !== 0) throw new InstallError('error: No git tags found');
        next = tag.stdout.trim().replace(/^v/, '');
    } else {
        next = kIncrements.includes(kind) ? increment(current, kind, o.preid) : kind.replace(/^v/, '');
    }
    if (next === null) throw new InstallError(`error: The version in package.json is not valid: "${current}"`);
    if (!semver.parse(next))
        throw new InstallError(`error: Invalid version argument: "${kind}"\nnote: Valid options: patch, minor, major, prepatch, preminor, premajor, prerelease, from-git, or a specific semver version`);
    if (next === current && !o.same) throw new InstallError('error: Version not changed');
    if (!o.dry) {
        const script = (name) => { if (!o.noScripts) lifecycle(dir, pkg, name); };
        script('preversion');
        pkg.version = next;
        install.writePackageJson(dir, file);
        script('version');
        if (useGit) {
            const message = (o.message || 'v%s').replaceAll('%s', () => next);
            if (git('add', 'package.json').status !== 0) throw new InstallError('error: Git add failed');
            if (git('commit', '-m', message).status !== 0) throw new InstallError('error: Git commit failed');
            if (git('tag', '-a', 'v' + next, '-m', 'v' + next).status !== 0) throw new InstallError('error: Git tag failed');
        }
        script('postversion');
    }
    out(`v${next}\n`);
    return 0;
}

/// Runs a script of the package, its command written first.
function lifecycle(dir, pkg, name) {
    if (!pkg.scripts || typeof pkg.scripts[name] !== 'string') return;
    process.stderr.write(`$ ${pkg.scripts[name]}\n`);
    install.runScript(dir, pkg, name, dir);
}

// ---- pm pack ----
// Left out everywhere, and at the top of the package only.
const kNeverNames = new Set(['.git', '.svn', '.hg', 'CVS', '.DS_Store', '.gitignore', '.npmignore', '.npmrc', '.lock-wscript', 'npm-debug.log', 'node_modules']);
const kNeverAtTop = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock']);
const kSecret = new Set(['.git', '.npmrc', 'node_modules']);  // not even when "files" names them
const isNever = (name) => kNeverNames.has(name) || name.startsWith('._') || name.startsWith('.wafpickle-') || /^\..*\.swp$/.test(name);
const kAlways = /^(?:package\.json|(?:readme|licen[sc]e)(?:\..*)?)$/i;

/// The rules of an ignore file, or of a list of patterns, for paths below `base` ('' or 'a/b/').
function ignoreRules(lines, base) {
    const rules = [];
    for (let line of lines) {
        line = line.replace(/\r$/, '').replace(/(?<!\\) +$/, '');
        if (line === '' || line[0] === '#') continue;
        const negated = line[0] === '!';
        if (negated) line = line.slice(1);
        const dirOnly = line.endsWith('/');
        line = line.replace(/\/+$/, '').replace(/^\.\//, '/');
        const anchored = line.includes('/');  // a pattern with a slash is for the whole path, one without for a name
        rules.push({ negated, dirOnly, anchored, base, glob: new Bun.Glob(line.replace(/^\//, '')) });
    }
    return rules;
}
/// Whether the rules leave a path out: the last one that matches decides. Null: none does.
function ignored(rules, file, isDir) {
    let result = null;
    for (const rule of rules) {
        if ((rule.dirOnly && !isDir) || !file.startsWith(rule.base)) continue;
        const below = file.slice(rule.base.length);
        if (rule.glob.match(rule.anchored ? below : path.posix.basename(below))) result = !rule.negated;
    }
    return result;
}

/// The files of the package in its directory, as names with '/', in order.
function filesToPack(dir, pkg) {
    const found = new Set(['package.json']);
    const own = (value) => path.posix.normalize(value).replace(/^(?:\.?\/)+/, '');  // (nothing above the package)
    const isFile = (name) => { try { return fs.lstatSync(path.join(dir, name)).isFile(); } catch { return false; } };
    const include = Array.isArray(pkg.files) ? pkg.files.filter((f) => typeof f === 'string') : null;
    const wanted = include && include.filter((f) => f[0] !== '!').map((f) => new Bun.Glob(own(f).replace(/\/+$/, '')));
    const unwanted = include && ignoreRules(include.filter((f) => f[0] === '!').map((f) => '/' + own(f.slice(1))), '');
    // `inside`: a directory above is in "files", so all of it is wanted.
    const walk = (at, rules, inside) => {
        const entries = fs.readdirSync(path.join(dir, at), { withFileTypes: true });
        if (include === null || inside) {
            const file = ['.npmignore', '.gitignore'].find((name) => entries.some((e) => e.name === name && e.isFile()));
            if (file) rules = rules.concat(ignoreRules(fs.readFileSync(path.join(dir, at, file), 'utf8').split('\n'), at));
        }
        for (const e of entries) {
            const name = at + e.name, isDir = e.isDirectory();
            if (!isDir && !e.isFile()) continue;  // (symbolic links are not packed)
            if (kSecret.has(e.name) || (at === '' && kNeverAtTop.has(e.name))) continue;
            if (at === '' && !isDir && kAlways.test(name)) { found.add(name); continue; }
            const named = wanted !== null && wanted.some((g) => g.match(name));
            if (isNever(e.name) && !named) continue;
            if (ignored(rules, name, isDir) || (unwanted !== null && ignored(unwanted, name, isDir))) continue;
            if (isDir) walk(name + '/', rules, inside || named);
            else if (include === null || inside || named) found.add(name);
        }
    };
    walk('', [], false);
    const always = [pkg.main, ...(typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin || {}))].filter((f) => typeof f === 'string').map(own);
    for (const name of always) if (!name.startsWith('..') && isFile(name)) found.add(name);
    found.delete('package.json');
    const bins = new Set(always.slice(pkg.main === undefined ? 0 : 1));
    return { names: ['package.json', ...[...found].sort()], bins };
}

/// The bundled dependencies that are installed, with those they need, and their files.
function bundledFiles(dir, pkg) {
    const field = pkg.bundledDependencies ?? pkg.bundleDependencies;
    const first = field === true ? Object.keys(pkg.dependencies || {}) : Array.isArray(field) ? field.filter((n) => typeof n === 'string') : [];
    const queue = [...first], names = new Set(), files = [];
    const walk = (at) => {
        for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
            if (e.isDirectory()) walk(`${at}/${e.name}`);
            else if (e.isFile() && !isNever(e.name)) files.push(`${at}/${e.name}`);
        }
    };
    for (const name of queue) {
        const at = 'node_modules/' + name;
        if (names.has(name) || name.split('/').includes('..') || !fs.existsSync(path.join(dir, at))) continue;
        names.add(name);
        walk(at);
        try { queue.push(...Object.keys(JSON.parse(fs.readFileSync(path.join(dir, at, 'package.json'), 'utf8')).dependencies || {})); } catch {}
    }
    return { first: first.filter((n) => names.has(n)), files };
}

/// The package.json of the tarball: `workspace:` ranges become versions. Null when the file stays as it is.
function publishedPackage(dir, pkg) {
    let changed = false, versions = null;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        for (const [name, range] of Object.entries(pkg[field] || {})) {
            if (typeof range !== 'string' || !range.startsWith('workspace:')) continue;
            if (versions === null) {
                versions = new Map();
                for (let at = dir; ; at = path.dirname(at)) {
                    try {
                        const found = install.findWorkspaces(at, JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')));
                        for (const w of found) versions.set(w.pkg.name, w.pkg.version);
                        if (found.length) break;
                    } catch {}
                    if (path.dirname(at) === at) break;
                }
            }
            let to = range.slice(10);
            if (to === '*' || to === '^' || to === '~') {
                if (!versions.get(name)) throw new InstallError(`error: Failed to resolve workspace version for "${name}" in \`${field}\`. Run \`bun install\` and try again.`);
                to = (to === '*' ? '' : to) + versions.get(name);
            }
            pkg[field][name] = to;
            changed = true;
        }
    }
    return changed;
}

/// A size as Bun writes it: 0.51KB from 512 bytes on, 0.26MB from 262,144 on; 1.0KB for what is near a whole number.
function sizeText(n) {
    if (n < 512) return `${n}B`;
    const unit = Math.min(Math.floor(Math.floor(Math.log2(n)) / 9), 4), value = n / 1000 ** unit;
    return value.toFixed(value - Math.trunc(value) <= 0.1 ? 1 : 2) + ' KMGT'[unit] + 'B';
}

function packCommand(args) {
    const o = parseOptions(args, { '--dry-run': 'dry', '--ignore-scripts': 'noScripts', '--quiet': 'quiet' },
        { '--destination': 'destination', '--filename': 'filename', '--gzip-level': 'level' });
    const level = o.level === undefined ? 9 : Number(o.level);
    if (!Number.isInteger(level) || level < 0 || level > 9) throw new InstallError(`error: compression level must be between 0 and 9, received ${o.level}`);
    if (o.filename !== undefined && o.destination !== undefined) throw new InstallError('error: --filename and --destination cannot be used at the same time');
    let file = findPackage();
    const { dir } = file;
    let { pkg } = file;
    const say = o.quiet ? () => {} : out;
    say(`pechka pack ${kVersion()}\n`);
    if (typeof pkg.name !== 'string' || pkg.name === '' || typeof pkg.version !== 'string' || pkg.version === '')
        throw new InstallError('error: package.json must have `name` and `version` fields');
    if (!o.noScripts && !o.dry) {
        for (const name of ['prepack', 'prepare']) lifecycle(dir, pkg, name);
        file = install.readPackageJson(dir);  // a script can write it
        pkg = file.pkg;
    }
    const { names, bins } = filesToPack(dir, pkg);
    const bundled = bundledFiles(dir, pkg);
    const { text, oneLine } = file;
    const indent = /\n([ \t]+)"/.exec(text);
    const ownText = publishedPackage(dir, pkg) ? install.printJson(pkg, indent ? indent[1] : '  ', oneLine) + (text.endsWith('\n') ? '\n' : '') : text;
    let size = 0;
    say('\n');
    const entries = [...names, ...bundled.files].map((name, i) => {
        const full = path.join(dir, name);
        const data = i === 0 ? Buffer.from(ownText) : fs.readFileSync(full);
        if (i < names.length) {
            size += data.length;
            say(`packed ${sizeText(data.length)} ${name}\n`);
        }
        // The time of every entry is the one that npm writes, so the same files give the same tarball.
        return { name: 'package/' + name, kind: 0, data, mode: (fs.statSync(full).mode & 0o777) | (bins.has(name) ? 0o111 : 0) | 0o644, mtime: 499162500000 };
    });
    for (const name of bundled.first) say(`bundled ${name}\n`);
    const fileName = pkg.name.replace(/^@/, '').replaceAll('/', '-') + '-' + pkg.version + '.tgz';
    const target = o.filename !== undefined ? path.resolve(o.filename) : path.join(o.destination !== undefined ? path.resolve(o.destination) : dir, path.basename(fileName));
    const shown = o.filename === undefined && o.destination === undefined ? fileName : target;
    let hashes = '', packed = '';
    if (!o.dry) {
        const bytes = require('node/zlib').gzipSync(require('bun/archive').packTar(entries), { level });
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
        const digest = (name, encoding) => new Bun.CryptoHasher(name).update(bytes).digest(encoding);
        const sha512 = digest('sha512', 'base64');
        hashes = `Shasum: ${digest('sha1', 'hex')}\nIntegrity: sha512-${sha512.slice(0, 13)}[...]${sha512.slice(-15)}\n`;
        packed = `Packed size: ${sizeText(bytes.length)}\n`;
    }
    if (o.quiet) out(shown + '\n');
    say(`\n${shown}\n\nTotal files: ${entries.length}\n${hashes}Unpacked size: ${sizeText(size)}\n${packed}` + (bundled.first.length ? `Bundled deps: ${bundled.first.length}\n` : ''));
    if (!o.noScripts && !o.dry) lifecycle(dir, pkg, 'postpack');
    return 0;
}

// ---- why ----
const kWhyHelp = `Explain why a package is installed

Arguments:
  <package>     The package name or alias to explain (supports glob patterns like '@org/*')

Options:
  --top         Show only the top dependency tree instead of nested ones
  --depth <NUM> Maximum depth of the dependency tree to display

Examples:
  $ bun why react
  $ bun why "@types/*" --depth 2
  $ bun why "*-lodash" --top
`;

/// The packages of a lockfile, each with the packages that depend on it.
function packagesOf(lock) {
    const all = [], byKey = new Map();
    const add = (key, name, version, info) => {
        const node = { key, name, version, info, dependents: [] };
        all.push(node);
        byKey.set(key, node);
        return node;
    };
    const root = lock.workspaces?.[''] || {};
    add('', root.name || '', '', root).isRoot = true;
    for (const [key, entry] of Object.entries(lock.packages || {})) {
        const at = entry[0].lastIndexOf('@', entry[0].indexOf(':') < 0 ? undefined : entry[0].indexOf(':'));
        const version = entry[0].slice(at + 1);
        const workspace = version.startsWith('workspace:') ? lock.workspaces[version.slice(10)] : undefined;
        const node = add(key, entry[0].slice(0, at), version.replace(/^(?:file|link):/, ''), workspace || entry.find(isObject) || {});
        node.isWorkspace = workspace !== undefined;
    }
    // A name is looked for below the package first, and then below those that hold it.
    const resolve = (key, name) => {
        for (;;) {
            const found = byKey.get(key === '' ? name : key + '/' + name);
            if (found || key === '') return found;
            const parts = key.split('/');
            key = parts.slice(0, parts.length >= 2 && parts[parts.length - 2][0] === '@' ? -2 : -1).join('/');
        }
    };
    const kinds = [['dependencies', ''], ['peerDependencies', 'peer '], ['optionalPeers', 'optional peer '], ['optionalDependencies', 'optional '], ['devDependencies', 'dev ']];
    for (const by of all) {
        kinds.forEach(([field, label], kind) => {
            for (const [name, range] of Object.entries(field === 'optionalPeers' ? {} : by.info[field] || {})) {
                const optionalPeer = kind === 1 && (by.info.optionalPeers || []).includes(name);
                const node = resolve(by.key, name);
                if (node) node.dependents.push({ by, range, kind: optionalPeer ? 2 : kind, label: optionalPeer ? kinds[2][1] : label });
            }
        });
        if (by.isWorkspace) by.dependents.push({ by: all[0], range: '', kind: 0, label: '' });
    }
    // The most exact ranges first, then by the kind of dependency.
    const exact = (range) => (range === '' ? 1 : range === '*' ? 4 : /^[~^<>=]/.test(range) ? 2 : /x/i.test(range) || !/^\d|:/.test(range) ? 3 : 0);
    for (const node of all) node.dependents.sort((a, b) => exact(a.range) - exact(b.range) || a.kind - b.kind);
    return all;
}

function whyCommand(args) {
    const o = parseOptions(args, { '--top': 'top' }, { '--depth': 'depth' });
    if (o.depth !== undefined && !/^\d+$/.test(o.depth)) throw new InstallError(`error: invalid depth value: '${o.depth}', must be a positive integer`);
    if (o.rest.length === 0) {
        out(`pechka why ${kVersion()}\n${kWhyHelp}`);
        return 1;
    }
    let dir = findPackage().dir;
    while (!fs.existsSync(path.join(dir, 'bun.lock')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    let text;
    try { text = fs.readFileSync(path.join(dir, 'bun.lock'), 'utf8'); } catch { throw new InstallError("error: missing lockfile\nnote: run 'bun install' first"); }
    const [, pattern, version] = /^(.[^@]*)(?:@(.*))?$/.exec(o.rest[0]) || [null, o.rest[0]];
    const glob = new Bun.Glob(pattern);
    const found = packagesOf(install.parseJsonc(text)).filter((n) => (n.name === pattern || glob.match(n.name)) && (!version || n.version === version || semver.satisfies(n.version, version)));
    if (found.length === 0) throw new InstallError(`error: No packages matching '${o.rest[0]}' found in lockfile`);
    const most = o.top ? 1 : o.depth === undefined ? Infinity : Number(o.depth);
    for (const node of found) {
        out(`${node.name}@${node.version}\n`);
        if (node.dependents.length === 0) out('  └─ No dependents found\n');
        else if (most === 0) out('  └─ (deeper dependencies hidden)\n');
        else tree(node, '  ', 1, new Set([node]), new Set([node]));
        out('\n');
    }
    /// Writes who depends on a package. A blank line comes after a list of several, but nowhere below the last of a list.
    function tree(node, prefix, depth, above, seen) {
        node.dependents.forEach(({ by, range, label }, i) => {
            const last = i + 1 === node.dependents.length;
            const id = by.isRoot ? by.name : `${by.name}@${by.isWorkspace ? 'workspace' : by.version}`;
            out(`${prefix}${last ? '└─' : '├─'} ${label}${id}${range === '' ? '' : ` (requires ${range})`}\n`);
            const below = prefix + (last ? '   ' : '│  ');
            if (by.isRoot || by.isWorkspace || by.dependents.length === 0 || o.top) return;
            if (above.has(by)) return out(`${below}└─ *circular\n`);
            if (seen.has(by) && by.dependents.length > 1) return out(`${below}└─ *deduped\n`);
            if (depth >= most) return out(`${below}└─ (deeper dependencies hidden)\n`);
            above.add(by);
            seen.add(by);
            tree(by, below, depth + 1, above, seen);
            if (by.dependents.length > 1 && !last && /^ {2}(?:│ {2})*$/.test(prefix)) out(below + '\n');
            above.delete(by);
        });
    }
    return 0;
}

// ---- link and unlink ----
const binsOf = (pkg) => (typeof pkg.bin === 'string' ? { [pkg.name.replace(/^@[^/]+\//, '')]: pkg.bin } : pkg.bin || {});
const globalBin = () => process.env.BUN_INSTALL_BIN || path.join(process.env.BUN_INSTALL || path.join(require('node/os').homedir(), '.bun'), 'bin');

/// A symbolic link in place of what is there, when that is a symbolic link or nothing.
function linkTo(target, at) {
    let old;
    try { old = fs.lstatSync(at); } catch {}
    if (old && !old.isSymbolicLink()) throw new InstallError(`error: ${at} exists and is not a link`);
    if (old) fs.unlinkSync(at);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : undefined);
}

function namedPackage() {
    const { dir, pkg } = findPackage();
    if (typeof pkg.name !== 'string' || pkg.name === '') throw new InstallError(`error: package.json missing "name" in "${path.join(dir, 'package.json')}"`);
    if (!/^(?:@[^/\\]+\/)?[^/\\@]+$/.test(pkg.name) || /(?:^|\/)\.\.?$/.test(pkg.name)) throw new InstallError(`error: package.json has an invalid "name": "${pkg.name}"`);
    return { dir, pkg };
}
const binName = (name) => /^[^/\\]+$/.test(name) && name !== '.' && name !== '..';

async function linkCommand(args) {
    const o = parseOptions(args, { '--save': 'save', '--silent': 'silent' }, {});
    out(`pechka link ${kVersion()}\n`);
    if (o.rest.length === 0) {
        const { dir, pkg } = namedPackage();
        linkTo(dir, path.join(install.linkedDir(), pkg.name));
        // (On Windows a file cannot be linked without a privilege: the package's programs are run through the project.)
        if (process.platform !== 'win32') {
            for (const [name, file] of Object.entries(binsOf(pkg))) {
                if (!binName(name) || !fs.existsSync(path.join(dir, file))) continue;
                linkTo(path.join(install.linkedDir(), pkg.name, file), path.join(globalBin(), name));
                fs.chmodSync(path.join(dir, file), 0o755);
            }
        }
        out(`Success! Registered "${pkg.name}"\n\nTo use ${pkg.name} in a project, run:\n  bun link ${pkg.name}\n\nOr add it in dependencies in your package.json file:\n  "${pkg.name}": "link:${pkg.name}"\n`);
        return 0;
    }
    const started = native.now();
    const file = findPackage();
    const { dir, pkg } = file;
    const linked = o.rest.map((name) => {
        let real, own;
        try {
            real = fs.realpathSync(path.join(install.linkedDir(), name));
            own = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'));
        } catch {
            throw new InstallError(`error: Package "${name}" is not linked\n\nTo install a linked package:\n   bun link my-pkg-name-from-package-json\n\n` +
                `Tip: the package name is from package.json, which can differ from the folder name.\n\n\nerror: ${name}@link:${name} failed to resolve`);
        }
        return { name, real, bins: binsOf({ ...own, name }) };
    });
    if (o.save) {
        for (const { name } of linked) {
            const field = ['dependencies', 'devDependencies', 'optionalDependencies'].find((f) => pkg[f] && pkg[f][name] !== undefined) || 'dependencies';
            pkg[field] = Object.fromEntries(Object.entries({ ...pkg[field], [name]: 'link:' + name }).sort(([a], [b]) => (a < b ? -1 : 1)));
        }
        install.writePackageJson(dir, file);
        await install.installPackages(dir, pkg);
    }
    for (const { name, real, bins } of linked) {
        const at = path.join(dir, 'node_modules', name);
        if (!o.save) {
            fs.rmSync(at, { recursive: true, force: true });
            fs.mkdirSync(path.dirname(at), { recursive: true });
            linkTo(process.platform === 'win32' ? real : path.relative(fs.realpathSync(path.dirname(at)), real), at);
            install.linkBins(dir, [install.linkedNode(name, real, bins)]);
        }
        const names = Object.keys(bins);
        out(`\ninstalled ${name}@link:${name}${names.length ? ' with binaries:' : ''}\n${names.map((n) => ` - ${n}\n`).join('')}`);
    }
    out(`\n${linked.length} package${linked.length === 1 ? '' : 's'} installed [${(native.now() - started).toFixed(2)}ms]\n`);
    return 0;
}

function unlinkCommand(args) {
    const o = parseOptions(args, { '--silent': 'silent' }, {});
    out(`pechka unlink ${kVersion()}\n`);
    if (o.rest.length) throw new InstallError('error: bun unlink {packageName} not implemented yet');
    const { pkg } = namedPackage();
    const at = path.join(install.linkedDir(), pkg.name);
    const linkOf = (file) => { try { return fs.readlinkSync(file); } catch { return null; } };
    if (linkOf(at) === null) {
        out(`success: package "${pkg.name}" is not globally linked, so there's nothing to do.\n`);
        return 0;
    }
    fs.unlinkSync(at);
    for (const name of Object.keys(binsOf(pkg))) {
        const bin = path.join(globalBin(), name);
        const target = binName(name) ? linkOf(bin) : null;
        if (target !== null && path.resolve(path.dirname(bin), target).startsWith(at + path.sep)) fs.unlinkSync(bin);
    }
    out(`success: unlinked package "${pkg.name}"\n`);
    return 0;
}

const kCommands = { why: whyCommand, link: linkCommand, unlink: unlinkCommand, pkg: pkgCommand, version: versionCommand, pack: packCommand };
/// Runs a command; the process's exit code.
async function cli(command, args) {
    try {
        return await kCommands[command](args);
    } catch (e) {
        if (!(e instanceof InstallError)) throw e;
        process.stderr.write(e.message + '\n');
        return 1;
    }
}

module.exports = { cli };
