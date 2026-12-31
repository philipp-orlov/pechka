// The package manager (match-bun.md T14-20 to T14-23): `pechka install`, `add`, `remove`.
//
// Reads package.json and bun.lock, resolves the dependencies against the npm registry (packuments, semver), lays out
// node_modules as Bun does (each package as high as it can go without a conflict, nested under the one that needs it
// when it cannot), downloads and checks the tarballs (sha512 integrity), unpacks them on many threads, links their
// `bin` files, and writes bun.lock in Bun's text format, so either tool reads it. Lifecycle scripts run for the root
// package and for `trustedDependencies` only, as in Bun. Not done yet: workspaces, git and tarball-URL dependencies,
// `overrides`, peer conflicts, `update`, `outdated`.
'use strict';

const path = require('node/path');
const fs = require('node/fs');
const os = require('node/os');
const semver = require('internal/semver');

const kVersionLine = () => `v${process.versions.pechka}`;
const kConcurrency = 64;
const kUnsupported = /^(file|link|workspace|git|github|https?):|^[^@/]+\/[^/]+$/;
const kLocal = /^(file|link):/;

// --silent: nothing on stdout or stderr but errors (`pechka x` installs this way before it runs a binary).
let silent = false;
function out(text) { if (!silent) native.write(1, text); }
function err(text) { if (!silent || text.startsWith('error')) native.write(2, text); }

class InstallError extends Error {}

// ---- configuration: registries and tokens, from .npmrc files and the environment ----
function readNpmrc(file, into) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line[0] === '#' || line[0] === ';') continue;
        const eq = line.indexOf('=');
        if (eq < 0) continue;
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim().replace(/\$\{([^}]+)\}/g, (_, n) => process.env[n] || '');
        into[key] = value.replace(/^"(.*)"$/, '$1');
    }
}

function loadConfig(root) {
    const npmrc = {};
    readNpmrc(path.join(os.homedir(), '.npmrc'), npmrc);
    readNpmrc(path.join(root, '.npmrc'), npmrc);
    const registry = (process.env.NPM_CONFIG_REGISTRY || process.env.npm_config_registry || npmrc.registry || 'https://registry.npmjs.org/')
        .replace(/\/?$/, '/');
    const scopes = {};
    for (const k of Object.keys(npmrc)) {
        const m = /^(@[^:]+):registry$/.exec(k);
        if (m) scopes[m[1]] = npmrc[k].replace(/\/?$/, '/');
    }
    const cache = process.env.PECHKA_INSTALL_CACHE_DIR || process.env.BUN_INSTALL_CACHE_DIR || path.join(os.homedir(), '.pechka', 'install', 'cache');
    return { registry, scopes, npmrc, cache };
}

function registryFor(config, name) {
    if (name[0] === '@') {
        const scope = name.slice(0, name.indexOf('/'));
        if (config.scopes[scope]) return config.scopes[scope];
    }
    return config.registry;
}

function authHeader(config, url) {
    const u = new URL(url);
    const host = '//' + u.host + u.pathname;
    let best = null;
    for (const k of Object.keys(config.npmrc)) {
        const m = /^(\/\/.+?):(_authToken|_auth)$/.exec(k);
        if (!m || !host.startsWith(m[1].replace(/\/?$/, '/').replace(/\/$/, '')) || (best && best[0].length > m[1].length)) continue;
        best = [m[1], m[2], config.npmrc[k]];
    }
    if (!best) return null;
    return best[1] === '_authToken' ? `Bearer ${best[2]}` : `Basic ${best[2]}`;
}

// ---- the registry ----
class Registry {
    constructor(config) {
        this.config = config;
        this.packuments = new Map();  // name -> packument, or a promise of it
        this.ensuring = new Map();    // name@version -> Promise of its directory in the cache
        this.present = new Set();     // directories of the cache known to be there
        this.unpacking = [];          // downloaded tarballs waiting to be unpacked together
        this.unpackingNow = false;    // a batch is being unpacked
        this.active = 0;
        this.waiting = [];
    }
    async limited(fn) {
        if (this.active >= kConcurrency) await new Promise((resolve) => this.waiting.push(resolve));
        this.active++;
        try { return await fn(); } finally {
            this.active--;
            const next = this.waiting.shift();
            if (next) next();
        }
    }
    /// The packument, or a promise of it when the registry must be asked.
    packument(name) {
        let p = this.packuments.get(name);
        if (!p) {
            const cached = this.savedPackument(name);
            p = cached && Date.now() - cached.fetched < 300000 ? cached : this.limited(() => this.fetchPackument(name, cached));
            this.packuments.set(name, p);
        }
        return p;
    }
    /// Lets go of the packuments and, now, of their text.
    forget() {
        for (const p of this.packuments.values()) Promise.resolve(p).then((m) => m.close(), () => {});
        this.packuments.clear();
    }
    /// `url` fetched by a native, with no part of it on this thread (native.client.download): [status, result], or null
    /// when it did not give what was asked for: then `fetch` does it again, with redirects, and has the words for a fault.
    async download(url, extra, dir, file, integrity) {
        const u = new URL(url);
        const tls = u.protocol === 'https:';
        const insecure = tls && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0';
        if (tls && require('internal/tls_options').poolFor(undefined, undefined, insecure)) return null;
        const { outgoingHeaders, hostHeader } = require('internal/http_fetch');
        const port = u.port ? Number(u.port) : tls ? 443 : 80;
        const auth = authHeader(this.config, url);
        const user = auth ? [...extra, 'authorization', auth] : extra;
        const host = u.hostname[0] === '[' ? u.hostname.slice(1, -1) : u.hostname;
        const [headers, keepAlive] = outgoingHeaders(user, hostHeader(host, port, tls ? 443 : 80), 'gzip, deflate, br, zstd', null);
        const options = { method: 'GET', host, port, tls, insecure, target: u.pathname + u.search, headers, body: null, keepAlive };
        return new Promise((resolve) => native.client.download(options, dir, file, integrity,
            (status, result) => resolve(result || status === 304 ? [status, result] : null)));
    }
    manifestFile(name) { return path.join(this.config.cache, '.manifests', name.replace('/', '+') + '.txt'); }
    /// The manifest in the disk cache, or null. One younger than five minutes is used as it is (as the registry's
    /// max-age says).
    savedPackument(name) {
        try { return new Manifest(this.manifestFile(name), null); } catch { return null; }
    }
    /// A manifest from the registry, asking with the ETag of the `cached` one so that an unchanged one costs no body.
    async fetchPackument(name, cached) {
        const file = this.manifestFile(name);
        const url = registryFor(this.config, name) + name.replace('/', '%2f');
        const accept = 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8';
        this.makeManifestDir(file);
        const got = await this.download(url, cached && cached.etag ? ['accept', accept, 'if-none-match', cached.etag] : ['accept', accept], null, file, '');
        if (got !== null && got[0] === 200) return new Manifest(null, null, got[1]);
        if (got !== null && cached) {
            cached.fetched = Date.now();
            this.save(file, cached);
            return cached;
        }
        const headers = { accept };
        const auth = authHeader(this.config, url);
        if (auth) headers.authorization = auth;
        if (cached && cached.etag) headers['if-none-match'] = cached.etag;
        let res;
        try { res = await fetch(url, { headers }); } catch (e) {
            if (cached) return cached;
            throw new InstallError(`error: ${e.message} downloading package manifest ${name}`);
        }
        if (res.status === 304 && cached) {
            cached.fetched = Date.now();
            this.save(file, cached);
            return cached;
        }
        if (res.status === 404) throw new InstallError(`error: package "${name}" not found ${new URL(url).host}/${name} 404`);
        if (!res.ok) throw new InstallError(`error: GET ${url} - ${res.status}`);
        // Made slim off the loop's thread: the requests for the other manifests go on meanwhile.
        const bytes = new Uint8Array(await res.arrayBuffer());
        const handle = await new Promise((resolve) => native.manifestParse(bytes, resolve));
        if (handle === null) throw new InstallError(`error: the manifest of ${name} is not JSON`);
        const manifest = new Manifest(null, null, handle);
        manifest.fetched = Date.now();
        manifest.etag = res.headers.get('etag');
        this.save(file, manifest);
        return manifest;
    }
    makeManifestDir(file) {
        if (!this.madeManifestDir) try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
        this.madeManifestDir = true;
    }
    save(file, manifest) {
        try {
            this.makeManifestDir(file);
            if (manifest.save(file + '.tmp')) fs.renameSync(file + '.tmp', file);
        } catch {}
    }
    /// The package's directory in the cache, unpacked: downloaded, checked and unpacked once (a lookup when it is
    /// there). Packages are unpacked in batches, on many threads.
    ensure(name, version, meta) {
        const key = name + '@' + version;
        let p = this.ensuring.get(key);
        if (!p) {
            p = this.fetchAndUnpack(name, version, meta);
            this.ensuring.set(key, p);
        }
        return p;
    }
    /// The same, started while resolution goes on.
    warm(name, version, meta) {
        if (!this.has(this.cacheDir(name, version))) this.ensure(name, version, meta).catch(() => {});
    }
    has(dir) {
        if (this.present.has(dir)) return true;
        if (!fs.existsSync(dir + path.sep + 'package.json')) return false;
        this.present.add(dir);
        return true;
    }
    /// The same for each of `nodes`, those not known yet asked in one native call.
    hasEach(nodes) {
        const dirs = nodes.map((n) => this.cacheDir(n.meta.realName, n.meta.version));
        const ask = dirs.filter((d) => !this.present.has(d));
        native.zip.filesExist(ask.map((d) => d + path.sep + 'package.json')).forEach((there, i) => { if (there) this.present.add(ask[i]); });
        return dirs.map((d) => this.present.has(d));
    }
    /// Where the cache keeps a package's files.
    cacheDir(name, version) { return `${this.config.cache}${path.sep}${name.replace('/', '+')}@${version}`; }
    async fetchAndUnpack(name, version, meta) {
        const dir = this.cacheDir(name, version);
        if (this.has(dir)) return dir;
        const url = meta.tarball;
        const scratch = `${dir}.tmp-${process.pid}`;
        if (await this.limited(() => this.download(url, [], dir, scratch, meta.integrity || ''))) return dir;
        fs.rmSync(scratch, { recursive: true, force: true });
        if (this.has(dir)) return dir;  // another install put it there first
        const headers = {};
        const auth = authHeader(this.config, url);
        if (auth) headers.authorization = auth;
        const bytes = await this.limited(async () => {
            const res = await fetch(url, { headers });
            if (!res.ok) throw new InstallError(`error: GET ${url} - ${res.status}`);
            return new Uint8Array(await res.arrayBuffer());
        });
        if (!checkIntegrity(bytes, meta.integrity))
            throw new InstallError(`error: Integrity check failed for tarball: ${name}@${version}`);
        await new Promise((resolve, reject) => {
            this.unpacking.push({ bytes, dir, resolve, reject, name: key(name, version) });
            if (this.unpacking.length === 1) setImmediate(() => this.flushUnpacking());
        });
        return dir;
    }
    /// The tarballs that wait, unpacked together off the loop's thread: one batch at a time, and what arrives
    /// meanwhile makes the next one.
    flushUnpacking() {
        if (this.unpackingNow || !this.unpacking.length) return;
        this.unpackingNow = true;
        const jobs = this.unpacking.splice(0);
        const tmp = (j) => `${j.dir}.tmp-${process.pid}`;
        const finish = (results) => {
            jobs.forEach((j, i) => {
                if (typeof results[i] === 'string') {
                    fs.rmSync(tmp(j), { recursive: true, force: true });
                    j.reject(new InstallError(`error: extracting ${j.name}: ${results[i]}`));
                    return;
                }
                try {
                    fs.renameSync(tmp(j), j.dir);
                } catch {
                    fs.rmSync(tmp(j), { recursive: true, force: true });  // another install put it there first
                }
                j.resolve();
            });
            this.unpackingNow = false;
            this.flushUnpacking();
        };
        try {
            for (const j of jobs) fs.rmSync(tmp(j), { recursive: true, force: true });
            fs.mkdirSync(this.config.cache, { recursive: true });
            native.zip.extractTarballs(jobs.map((j) => [j.bytes, tmp(j)]), finish);
        } catch (e) {
            for (const j of jobs) j.reject(e);
            this.unpackingNow = false;
            this.flushUnpacking();
        }
    }
}

const key = (name, version) => `${name}@${version}`;


/// A packument as `native.slimManifest` gives it: a head line, then `version<TAB>json` per version. The text stays in
/// the native (`native.manifestOpen`): the manifests of a project are megabytes, and what is read of one is its head,
/// its versions when a range needs them (most ranges take the `latest` tag), and the line of the version picked.
class Manifest {
    /// From the cache file `file`, or (with null) from `text`, or the handle `native.manifestParse` made. Throws
    /// when there is none.
    constructor(file, text, handle) {
        this._handle = handle || native.manifestOpen(file, text);
        if (this._handle === null) throw new Error('no manifest');
        const head = JSON.parse(native.manifestHead(this._handle));
        this.name = head.name;
        this.tags = head['dist-tags'] || {};
        this.fetched = head.fetched || 0;
        this.etag = head.etag || null;
        this._versions = null;  // every version, and each one parsed when a range looked at it
        this._parsedVersions = null;
        this._picks = new Map();  // range -> the version it picked
        this.parsed = new Map();  // version -> its record
    }
    get versions() {
        if (this._versions === null) {
            this._versions = native.manifestVersions(this._handle);
            this._parsedVersions = new Array(this._versions.length).fill(null);
        }
        return this._versions;
    }
    /// The highest version that satisfies `range`; a range asked again is remembered.
    maxSatisfying(range) {
        let picked = this._picks.get(range);
        if (picked === undefined) {
            picked = semver.maxSatisfyingLazy(this.versions, this._parsedVersions, range);
            this._picks.set(range, picked);
        }
        return picked;
    }
    close() { native.manifestClose(this._handle); }
    has(version) { return this.get(version) !== undefined; }
    get(version) {
        let v = this.parsed.get(version);
        if (!v) {
            const line = native.manifestLine(this._handle, version);
            if (line === undefined) return undefined;
            v = JSON.parse(line);
            this.parsed.set(version, v);
        }
        return v;
    }
    /// Written to `file`, with when it was fetched and its ETag in the head line.
    save(file) {
        return native.manifestSave(this._handle, file, JSON.stringify({ name: this.name, 'dist-tags': this.tags, fetched: this.fetched, etag: this.etag }));
    }
}

function checkIntegrity(bytes, integrity) {
    if (!integrity) return true;
    for (const part of integrity.split(/\s+/)) {
        const dash = part.indexOf('-');
        const algo = part.slice(0, dash), want = part.slice(dash + 1);
        if (algo !== 'sha512' && algo !== 'sha1' && algo !== 'sha256') continue;
        return require('node/crypto').createHash(algo).update(bytes).digest('base64') === want;
    }
    return true;
}

/// The version a range picks from a packument: a dist-tag, or the highest that satisfies (`latest` first when it does).
function pick(manifest, range) {
    const tags = manifest.tags;
    if (tags[range]) return tags[range];
    if (tags.latest && semver.satisfies(tags.latest, range) && manifest.has(tags.latest)) return tags.latest;
    return manifest.maxSatisfying(range);
}

/// What a lockfile and the layout keep of one version.
function metaOf(packument, version) {
    const v = packument.get(version);
    const deps = {};
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) if (v[field] && Object.keys(v[field]).length) deps[field] = v[field];
    if (deps.peerDependencies) {
        // A peer that is also a dependency is the dependency (as Bun writes it).
        const peers = {};
        for (const k of Object.keys(deps.peerDependencies)) if (!(deps.dependencies && k in deps.dependencies)) peers[k] = deps.peerDependencies[k];
        if (Object.keys(peers).length) deps.peerDependencies = peers; else delete deps.peerDependencies;
    }
    if (v.peerDependenciesMeta) {
        // As Bun 1.4 writes them: an optional peer named only in peerDependenciesMeta is a peer of any version.
        const meta = v.peerDependenciesMeta;
        const optional = Object.keys(meta).filter((k) => meta[k] && meta[k].optional && !(deps.dependencies && k in deps.dependencies));
        if (optional.length) {
            const peers = Object.assign({}, deps.peerDependencies);
            for (const k of optional) if (!(k in peers)) peers[k] = '*';
            deps.peerDependencies = peers;
            deps.optionalPeers = optional.sort();
        }
    }
    if (v.bin) deps.bin = typeof v.bin === 'string' ? { [packument.name.replace(/^@[^/]+\//, '')]: v.bin } : v.bin;
    if (v.os) deps.os = v.os;
    if (v.cpu) deps.cpu = v.cpu;
    return { version, info: deps, integrity: v.dist.integrity || (v.dist.shasum ? '' : ''), tarball: v.dist.tarball,
        hasInstallScript: Boolean(v.hasInstallScript), latest: packument.tags.latest };
}

/// `npm:name@range` aliases: [real name, range].
function aliasOf(name, range) {
    if (typeof range === 'string' && range.startsWith('npm:')) {
        const spec = range.slice(4);
        const at = spec.lastIndexOf('@');
        return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, 'latest'];
    }
    return [name, range];
}

function platformOk(info) {
    const ok = (list, value) => {
        if (!list || !list.length) return true;
        const neg = list.filter((x) => x[0] === '!').map((x) => x.slice(1));
        if (neg.includes(value)) return false;
        const pos = list.filter((x) => x[0] !== '!');
        return !pos.length || pos.includes(value);
    };
    return ok(info.os, process.platform) && ok(info.cpu, process.arch);
}

// ---- the layout: a tree of node_modules directories ----
class Node {
    constructor(name, parent, meta) {
        this.name = name;             // the directory name (an alias's own name)
        this.parent = parent;
        this.meta = meta;             // { version, info, integrity, tarball, realName }
        this.children = new Map();
    }
    /// The lockfile key: the names from the top, joined by "/".
    get key() {
        const names = [];
        for (let n = this; n.parent; n = n.parent) names.unshift(n.name);
        return names.join('/');
    }
    dir(root) {
        let d = '';
        for (let n = this; n.parent; n = n.parent) d = `/node_modules/${n.name}${d}`;
        return root + (path.sep === '/' ? d : d.replaceAll('/', path.sep));
    }
    /// The package `name` resolves to from here, as Node's lookup walks up.
    visible(name) {
        for (let n = this; n; n = n.parent) {
            const c = n.children.get(name);
            if (c) return c;
        }
        return null;
    }
}

function dependenciesOf(pkg, isRoot, production) {
    const out = [];
    const add = (field, kind) => {
        const deps = pkg[field];
        if (!deps) return;
        for (const name of Object.keys(deps)) if (!out.some((d) => d.name === name)) out.push({ name, range: String(deps[name]), kind });
    };
    add('dependencies', 'prod');
    add('optionalDependencies', 'optional');
    if (isRoot && !production) add('devDependencies', 'dev');
    // Peers are installed, the root's too (as Bun: `bun init` puts typescript there), unless they are optional.
    {
        const meta = pkg.peerDependenciesMeta || {};
        const optionalPeers = new Set(pkg.optionalPeers || Object.keys(meta).filter((n) => meta[n] && meta[n].optional));
        const peers = pkg.peerDependencies || {};
        for (const name of Object.keys(peers)) if (!optionalPeers.has(name) && !out.some((d) => d.name === name)) out.push({ name, range: String(peers[name]), kind: 'peer' });
    }
    // By name, as Bun walks them: which version of a package gets the top level depends on it.
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/// Resolves `root`'s dependencies breadth first and places each package (see the file's comment).
/// The workspaces of the root package.json: [{ path, dir, pkg }], by path. Patterns: a path, `dir/*`, `dir/**`, and
/// `!pattern` to leave some out.
function findWorkspaces(root, rootPkg) {
    const patterns = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces
        : rootPkg.workspaces && Array.isArray(rootPkg.workspaces.packages) ? rootPkg.workspaces.packages : [];
    const found = new Map();
    const exclude = patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1).replace(/\/+$/, ''));
    const add = (rel) => {
        rel = rel.replace(/^\.\//, '').replace(/\/+$/, '');
        if (found.has(rel) || exclude.some((e) => e === rel || (e.endsWith('/*') && rel.startsWith(e.slice(0, -1))))) return;
        const dir = path.join(root, rel);
        let pkg;
        try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return; }
        if (!pkg.name) throw new InstallError(`error: the workspace at ${rel} has no "name" in its package.json`);
        found.set(rel, { path: rel, dir, pkg });
    };
    const subdirs = (rel) => {
        try { return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')).map((e) => (rel ? rel + '/' : '') + e.name); } catch { return []; }
    };
    for (const pattern of patterns) {
        if (pattern.startsWith('!')) continue;
        const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
        if (p.endsWith('/**')) {
            const walk = (rel) => { for (const d of subdirs(rel)) { add(d); walk(d); } };
            walk(p.slice(0, -3));
        } else if (p.endsWith('/*')) {
            for (const d of subdirs(p.slice(0, -2))) add(d);
        } else {
            add(p);
        }
    }
    return [...found.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/// `overrides` (npm) and `resolutions` (yarn) of the root package.json, as one map of name -> range. A nested npm
/// override uses its "." entry; a yarn key like "**/x" or "a/x" names the last package.
function overridesOf(pkg) {
    const out = {};
    const add = (name, value) => {
        if (typeof value === 'object' && value !== null) value = value['.'];
        if (typeof value === 'string') out[name] = value;
    };
    for (const [k, v] of Object.entries(pkg.resolutions || {})) add(k.replace(/^.*\/(?=(@[^/]+\/)?[^/@]+$)/, ''), v);
    for (const [k, v] of Object.entries(pkg.overrides || {})) add(k, v);
    return sortKeys(out);
}

/// A workspace's own node: a link at the top of node_modules to its directory.
function workspaceNode(ws, root) {
    const info = {};
    for (const f of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) if (ws.pkg[f]) info[f] = ws.pkg[f];
    if (ws.pkg.bin) info.bin = typeof ws.pkg.bin === 'string' ? { [ws.pkg.name.replace(/^@[^/]+\//, '')]: ws.pkg.bin } : ws.pkg.bin;
    return new Node(ws.pkg.name, root, { workspace: ws.path, dir: ws.dir, version: ws.pkg.version || '0.0.0', info, realName: ws.pkg.name, pkg: ws.pkg });
}

/// Whether a dependency is met by the workspace `seen` (a `workspace:` range, or a range its version satisfies).
function workspaceMeets(seen, range) {
    return Boolean(seen && seen.meta.workspace && (range.startsWith('workspace:') || semver.satisfies(seen.meta.version, range)));
}

/// Where `pechka link` registers packages: Bun's place, so that each finds the other's.
function linkedDir() {
    return path.join(process.env.BUN_INSTALL_GLOBAL_DIR || path.join(process.env.BUN_INSTALL || path.join(os.homedir(), '.bun'), 'install', 'global'), 'node_modules');
}
/// The node of a registered package at the top of a project, for linkBins.
const linkedNode = (name, dir, bin) => new Node(name, new Node('', null, null), { local: 'link', dir, info: { bin } });

/// A `file:` (a directory, copied) or `link:` (a symbolic link) dependency of the package at `fromDir`.
function localNode(name, range, parent, fromDir) {
    const kind = range.startsWith('link:') ? 'link' : 'file';
    const rel = range.slice(kind.length + 1);
    // link:name is a package that `pechka link` registered.
    const registered = kind === 'link' && !/^(?:\.|\/|[a-z]:)/i.test(rel) && fs.existsSync(path.join(linkedDir(), rel, 'package.json'));
    const dir = registered ? fs.realpathSync(path.join(linkedDir(), rel)) : path.resolve(fromDir, rel);
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch {
        throw new InstallError(`error: ${name}@${range}: no package.json in ${dir}`);
    }
    const info = {};
    if (kind === 'file') {
        for (const f of ['dependencies', 'optionalDependencies', 'peerDependencies']) if (pkg[f] && Object.keys(pkg[f]).length) info[f] = pkg[f];
    }
    if (pkg.bin && (kind === 'file' || registered)) info.bin = typeof pkg.bin === 'string' ? { [name.replace(/^@[^/]+\//, '')]: pkg.bin } : pkg.bin;
    return new Node(name, parent, { local: kind, spec: rel, dir, version: pkg.version || '0.0.0', info, realName: name });
}

/// `settled` is told of the packages of each level once they have their place, which stays theirs.
async function resolveTree(rootPkg, registry, production, workspaces, rootDir, settled) {
    const overrides = overridesOf(rootPkg);
    // Below the root and the workspaces, an override's range replaces the one asked for.
    const rangeFor = (node, d) => (node.parent && !node.meta.workspace && overrides[d.name] !== undefined ? overrides[d.name] : d.range);
    // Manifests are asked for as soon as a version is known to need them, before the layout gets to their level:
    // the requests overlap instead of waiting for one level at a time.
    const asked = new Set();
    const prefetch = (name, range) => {
        const [real, r] = aliasOf(name, range);
        if (kUnsupported.test(r) || asked.has(real + '@' + r)) return;
        asked.add(real + '@' + r);
        const found = (pk) => {
            const version = pick(pk, r);
            if (!version) return;
            const v = pk.get(version);
            if (v.dist && v.dist.tarball) registry.warm(real, version, { tarball: v.dist.tarball, integrity: v.dist.integrity });
            const optional = v.peerDependenciesMeta || {};
            for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'])
                for (const n of Object.keys(v[field] || {})) if (!(field === 'peerDependencies' && optional[n] && optional[n].optional)) prefetch(n, overrides[n] !== undefined ? overrides[n] : v[field][n]);
        };
        const p = registry.packument(real);
        p instanceof Promise ? p.then(found, () => {}) : found(p);
    };
    workspaces = workspaces || [];
    const workspaceNames = new Set(workspaces.map((w) => w.pkg.name));
    // (Only once a manifest is missing: with all of them in the cache no level waits for anything.)
    let ahead = false;
    const goAhead = () => {
        ahead = true;
        for (const d of dependenciesOf(rootPkg, true, production)) if (!workspaceNames.has(d.name)) prefetch(d.name, d.range);
        for (const w of workspaces) for (const d of dependenciesOf(w.pkg, true, production)) if (!workspaceNames.has(d.name)) prefetch(d.name, d.range);
    };
    const root = new Node('', null, null);
    let level = [{ node: root, deps: dependenciesOf(rootPkg, true, production) }];
    // The workspaces in the order of their names, as Bun takes them (which version gets the top level depends on it).
    for (const w of [...workspaces].sort((a, b) => (a.pkg.name < b.pkg.name ? -1 : a.pkg.name > b.pkg.name ? 1 : 0))) {
        const node = workspaceNode(w, root);
        root.children.set(node.name, node);
        level.push({ node, deps: dependenciesOf(w.pkg, true, production) });
    }
    while (level.length) {
        // The packuments this level needs, fetched together.
        const wanted = [];
        for (const { node, deps } of level) {
            for (const d of deps) {
                const [real, range] = aliasOf(d.name, rangeFor(node, d));
                const seen = node.visible(d.name);
                if (workspaceMeets(seen, range) || range.startsWith('workspace:')) continue;
                if (!kUnsupported.test(range) && !(seen && semver.satisfies(seen.meta.version, range)))
                    wanted.push(real);
            }
        }
        const packuments = new Map(), asking = [];
        for (const name of new Set(wanted)) {
            const p = registry.packument(name);
            packuments.set(name, p);
            if (p instanceof Promise) asking.push(p.then((pk) => packuments.set(name, pk), (e) => packuments.set(name, e)));
        }
        if (asking.length) {
            if (!ahead) goAhead();
            await Promise.all(asking);
        }
        const next = [];
        for (const { node, deps } of level) {
            const placed = [];
            for (const d of deps) {
                const [real, range] = aliasOf(d.name, rangeFor(node, d));
                const seen = node.visible(d.name);
                if (workspaceMeets(seen, range)) continue;
                if (range.startsWith('workspace:'))
                    throw new InstallError(`error: Workspace dependency "${d.name}" not found`);
                if (kLocal.test(range)) {
                    if (seen && seen.meta.local && seen.meta.spec === range.slice(range.indexOf(':') + 1)) continue;
                    // Only the root's and the workspaces' own: as Bun, a path is read from their directory.
                    const fromDir = node.meta && node.meta.workspace ? node.meta.dir : node.meta && node.meta.local ? node.meta.dir : rootDir || process.cwd();
                    const home = !root.children.get(d.name) ? root : node;
                    if (home.children.has(d.name)) continue;
                    const child = localNode(d.name, range, home, fromDir);
                    home.children.set(d.name, child);
                    placed.push(child);
                    continue;
                }
                if (kUnsupported.test(range))
                    throw new InstallError(`error: ${d.name}@${range}: dependencies of this kind are not supported yet`);
                if (seen && seen.meta.realName === real && semver.satisfies(seen.meta.version, range)) continue;
                const packument = packuments.get(real);
                if (packument instanceof Error) {
                    if (d.kind === 'optional') continue;
                    throw packument;
                }
                const version = pick(packument, range);
                if (!version) {
                    if (d.kind === 'optional') continue;
                    throw new InstallError(`error: No version matching "${range}" found for specifier "${real}" (but package exists)`);
                }
                const meta = metaOf(packument, version);
                meta.realName = real;
                if (!platformOk(meta.info)) continue;
                // As high as it goes: the top, when the top has no package of that name; else under the one that needs it.
                const top = root.children.get(d.name);
                let home = !top ? root : node;
                if (home === root && node !== root && meta.info.peerDependencies) {
                    // As Bun: a package stays under the one that needs it when a peer of it is met there and not
                    // at the top (the top has another version of the peer).
                    const optional = meta.info.optionalPeers || [];
                    for (const p of Object.keys(meta.info.peerDependencies)) {
                        if (optional.includes(p)) continue;
                        const r = String(meta.info.peerDependencies[p]);
                        const atTop = root.children.get(p), here = node.visible(p);
                        if (atTop && here && here !== atTop && atTop.meta && here.meta && semver.validRange(r) !== null &&
                            !semver.satisfies(atTop.meta.version, r) && semver.satisfies(here.meta.version, r)) {
                            home = node;
                            break;
                        }
                    }
                }
                if (home.children.has(d.name)) continue;  // two ranges of one package wanted here: the first stays
                const child = new Node(d.name, home, meta);
                home.children.set(d.name, child);
                placed.push(child);
            }
            for (const child of placed) next.push({ node: child, deps: dependenciesOf(child.meta.info, false, production) });
        }
        if (settled) settled(next.map((n) => n.node));
        level = next;
    }
    return root;
}

function allNodes(root) {
    const list = [];
    const walk = (n) => {
        for (const c of [...n.children.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
            list.push(c);
            walk(c);
        }
    };
    walk(root);
    return list;
}

// ---- bun.lock ----
/// JSON with comments and trailing commas (bun.lock). One pass of a regular expression over the text: a string is
/// kept as it is, a comment goes, and a comma that only white space separates from a closing bracket goes.
function parseJsonc(text) {
    return JSON.parse(text.replace(kJsoncPart, (part, string) => (string !== undefined ? string : '')));
}
const kJsoncPart = /("(?:[^"\\]|\\[^])*")|\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|(,)(?=\s*[}\]])/g;

const kFieldOrder = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'optionalPeers'];

function lockText(rootPkg, root, workspaces) {
    const j = (v) => JSON.stringify(v);
    const object = (o, indent) => {
        const keys = Object.keys(o);
        if (!keys.length) return '{}';
        return '{\n' + keys.map((k) => `${indent}  ${j(k)}: ${j(o[k])},\n`).join('') + `${indent}}`;
    };
    let s = '{\n  "lockfileVersion": 2,\n  "configVersion": 1,\n  "workspaces": {\n    "": {\n';
    if (rootPkg.name) s += `      "name": ${j(rootPkg.name)},\n`;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        if (rootPkg[field] && Object.keys(rootPkg[field]).length) s += `      ${j(field)}: ${object(sortKeys(rootPkg[field]), '      ')},\n`;
    }
    s += '    },\n';
    for (const w of workspaces || []) {
        s += `    ${j(w.path)}: {\n      "name": ${j(w.pkg.name)},\n`;
        if (w.pkg.version) s += `      "version": ${j(w.pkg.version)},\n`;
        if (w.pkg.bin) s += `      "bin": ${typeof w.pkg.bin === 'string' ? j(w.pkg.bin) : object(w.pkg.bin, '      ')},\n`;
        for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
            if (w.pkg[field] && Object.keys(w.pkg[field]).length) s += `      ${j(field)}: ${object(sortKeys(w.pkg[field]), '      ')},\n`;
        s += '    },\n';
    }
    s += '  },\n';
    if (rootPkg.trustedDependencies && rootPkg.trustedDependencies.length) s += `  "trustedDependencies": [\n${rootPkg.trustedDependencies.map((t) => `    ${j(t)},\n`).join('')}  ],\n`;
    const overrides = overridesOf(rootPkg);
    if (Object.keys(overrides).length) s += `  "overrides": ${object(overrides, '  ')},\n`;
    s += '  "packages": {\n';
    // As Bun orders them: the top level first, then each deeper level, by name within one.
    const depth = (n) => { let d = 0; for (let x = n; x.parent; x = x.parent) d++; return d; };
    const nodes = allNodes(root).map((n) => ({ n, depth: depth(n), key: n.key }))
        .sort((a, b) => a.depth - b.depth || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    nodes.forEach(({ n, key }, i) => {
        if (n.meta.workspace) {
            s += `    ${j(key)}: [${j(`${n.meta.realName}@workspace:${n.meta.workspace}`)}],\n`;
            if (i + 1 < nodes.length) s += '\n';
            return;
        }
        const info = n.meta.info;
        if (n.meta.local) {
            const parts = [];
            for (const f of kFieldOrder) if (info[f] && Object.keys(info[f]).length) parts.push(`${j(f)}: ${inline(sortKeys(info[f]))}`);
            if (info.bin) parts.push(`"bin": ${inline(info.bin)}`);
            s += `    ${j(key)}: [${j(`${n.meta.realName}@${n.meta.local}:${n.meta.spec}`)}, ${parts.length ? `{ ${parts.join(', ')} }` : '{}'}],\n`;
            if (i + 1 < nodes.length) s += '\n';
            return;
        }
        const parts = [];
        for (const f of kFieldOrder) if (info[f] && (Array.isArray(info[f]) ? info[f].length : Object.keys(info[f]).length)) parts.push(`${j(f)}: ${inline(f === 'optionalPeers' ? info[f] : sortKeys(info[f]))}`);
        if (info.bin) parts.push(`"bin": ${inline(info.bin)}`);
        if (info.os) parts.push(`"os": ${j(info.os.length === 1 ? info.os[0] : info.os)}`);
        if (info.cpu) parts.push(`"cpu": ${j(info.cpu.length === 1 ? info.cpu[0] : info.cpu)}`);
        const infoText = parts.length ? `{ ${parts.join(', ')} }` : '{}';
        // The tarball's URL when it is not where npm's registry keeps it (as Bun writes it); else "".
        const npmUrl = `https://registry.npmjs.org/${n.meta.realName}/-/${n.meta.realName.replace(/^@[^/]+\//, '')}-${n.meta.version}.tgz`;
        const resolved = n.meta.tarball && n.meta.tarball !== npmUrl ? n.meta.tarball : '';
        s += `    ${j(key)}: [${j(`${n.meta.realName}@${n.meta.version}`)}, ${j(resolved)}, ${infoText}, ${j(n.meta.integrity || '')}],\n`;
        if (i + 1 < nodes.length) s += '\n';
    });
    s += '  }\n}\n';
    return s;
}

function sortKeys(o) {
    const out = {};
    for (const k of Object.keys(o).sort()) out[k] = o[k];
    return out;
}
function inline(v) {
    if (Array.isArray(v)) return `[${v.map((x) => JSON.stringify(x)).join(', ')}]`;
    const keys = Object.keys(v);
    return keys.length ? `{ ${keys.map((k) => `${JSON.stringify(k)}: ${JSON.stringify(v[k])}`).join(', ')} }` : '{}';
}

/// The tree a lockfile describes, when it still fits package.json; null otherwise.
function treeFromLock(lock, rootPkg, production, config, workspaces, rootDir) {
    const ws = lock.workspaces && lock.workspaces[''];
    if (!ws || (lock.lockfileVersion !== 1 && lock.lockfileVersion !== 2)) return null;
    const sameDeps = (pkg, entry) => ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].every((field) => {
        const a = pkg[field] || {}, b = entry[field] || {};
        const ka = Object.keys(a), kb = Object.keys(b);
        return ka.length === kb.length && !ka.some((k) => a[k] !== b[k]);
    });
    if (!sameDeps(rootPkg, ws)) return null;
    if (JSON.stringify(overridesOf(rootPkg)) !== JSON.stringify(lock.overrides || {})) return null;
    workspaces = workspaces || [];
    if (Object.keys(lock.workspaces).length !== workspaces.length + 1) return null;
    const byPath = new Map();
    for (const w of workspaces) {
        const entry = lock.workspaces[w.path];
        if (!entry || entry.name !== w.pkg.name || !sameDeps(w.pkg, entry)) return null;
        byPath.set(w.path, w);
    }
    const root = new Node('', null, null);
    const keys = Object.keys(lock.packages || {}).sort((x, y) => x.split('/').length - y.split('/').length || (x < y ? -1 : 1));
    const byKey = new Map([['', root]]);
    for (const key of keys) {
        const [spec, resolved, info, integrity] = lock.packages[key];
        const at = spec.lastIndexOf('@');
        const realName = spec.slice(0, at), version = spec.slice(at + 1);
        if (version.startsWith('file:') || version.startsWith('link:')) {
            const names = [];
            const parts = key.split('/');
            for (let i = 0; i < parts.length; i++) names.push(parts[i][0] === '@' ? parts[i] + '/' + parts[++i] : parts[i]);
            const name = names.pop();
            const parent = byKey.get(names.reduce((acc, n) => (acc ? acc + '/' + n : n), ''));
            if (!parent) return null;
            let node;
            try { node = localNode(name, version, parent, rootDir || process.cwd()); } catch { return null; }
            parent.children.set(name, node);
            byKey.set(key, node);
            continue;
        }
        if (version.startsWith('workspace:')) {
            const w = byPath.get(version.slice(10));
            if (!w) return null;
            const node = workspaceNode(w, root);
            root.children.set(node.name, node);
            byKey.set(key, node);
            continue;
        }
        // The key is names joined by "/"; a scoped name has a "/" of its own.
        const names = [];
        const parts = key.split('/');
        for (let i = 0; i < parts.length; i++) names.push(parts[i][0] === '@' ? parts[i] + '/' + parts[++i] : parts[i]);
        const name = names.pop();
        const parent = byKey.get(names.reduce((acc, n) => (acc ? acc + '/' + n : n), ''));
        if (!parent) return null;
        const meta = { version, info: info || {}, integrity, realName, tarball: resolved || tarballUrl(config, realName, version) };
        const node = new Node(name, parent, meta);
        parent.children.set(name, node);
        byKey.set(key, node);
    }
    if (production) {
        // Only what the production dependencies reach.
        const keep = new Set();
        const visit = (node, deps) => {
            for (const d of deps) {
                const c = node.visible(d.name);
                if (c && !keep.has(c)) {
                    keep.add(c);
                    visit(c, dependenciesOf(c.meta.info, false, true));
                }
            }
        };
        visit(root, dependenciesOf(rootPkg, true, true));
        for (const c of root.children.values()) if (c.meta.workspace) { keep.add(c); visit(c, dependenciesOf(c.meta.pkg, true, true)); }
        const prune = (n) => {
            for (const [k, c] of n.children) if (!keep.has(c)) n.children.delete(k); else prune(c);
        };
        prune(root);
    }
    return root;
}

function tarballUrl(config, name, version) {
    const base = name.replace(/^@[^/]+\//, '');
    return `${registryFor(config, name)}${name}/-/${base}-${version}.tgz`;
}

// ---- installing ----
/// Windows has no symbolic link without privilege, and runs no shebang: <link>.cmd starts the binary with the program
/// its shebang names (for node and bun, pechka itself).
function binShim(link, target) {
    const m = /^#!\s*(?:\S*\/)?(?:env\s+(?:-S\s+)?)?([^\s\/]+)/.exec(fs.readFileSync(target, 'utf8').split('\n', 1)[0]);
    const runner = !m ? '' : /^(node|bun)$/.test(m[1]) ? `"${process.execPath}" ` : `${m[1]} `;
    fs.writeFileSync(link + '.cmd', `@${runner}"%~dp0${path.relative(path.dirname(link), target)}" %*\r\n`);
}

function linkBins(root, nodes) {
    for (const n of nodes) {
        const bin = n.meta.info.bin;
        if (!bin) continue;
        const pkgDir = n.dir(root);
        // The node_modules that holds the package (a scoped one is a level deeper in it).
        const binDir = path.join(n.parent.parent ? path.join(n.parent.dir(root), 'node_modules') : path.join(root, 'node_modules'), '.bin');
        for (const name of Object.keys(bin)) {
            const target = path.join(pkgDir, bin[name]);
            const link = path.join(binDir, name);
            try {
                fs.mkdirSync(binDir, { recursive: true });
                if (process.platform === 'win32') { binShim(link, target); continue; }
                try { fs.unlinkSync(link); } catch {}
                fs.symlinkSync(path.relative(binDir, target), link);
                fs.chmodSync(target, 0o755);
            } catch {}
        }
    }
}

function runScript(dir, pkg, name, root) {
    const script = pkg.scripts && pkg.scripts[name];
    if (!script) return;
    const env = Object.assign({}, process.env, {
        PATH: [path.join(dir, 'node_modules/.bin'), path.join(root, 'node_modules/.bin'), process.env.PATH || ''].join(path.delimiter),
        npm_lifecycle_event: name, npm_package_name: pkg.name || '', npm_package_version: pkg.version || '',
    });
    const { spawnSync, shellOf } = require('node/child_process');
    const sh = shellOf(process.platform === 'win32' ? undefined : 'sh', script);
    const r = spawnSync(sh.file, sh.args, { cwd: dir, env, stdio: 'inherit', windowsVerbatimArguments: sh.verbatim });
    if (r.status !== 0) throw new InstallError(`error: ${name} script from "${pkg.name || 'root'}" exited with ${r.status}`);
}

function removeStale(root, tree) {
    // Packages in node_modules that the tree no longer has.
    const walk = (dir, node) => {
        let names;
        try { names = fs.readdirSync(dir); } catch { return; }
        for (const entry of names) {
            if (entry === '.bin' || entry === '.cache' || entry.startsWith('.')) continue;
            const full = path.join(dir, entry);
            if (entry[0] === '@') {
                let inner;
                try { inner = fs.readdirSync(full); } catch { continue; }
                for (const e of inner) check(path.join(full, e), entry + '/' + e, node);
                continue;
            }
            check(full, entry, node);
        }
    };
    const check = (full, name, node) => {
        const child = node.children.get(name);
        if (!child) {
            fs.rmSync(full, { recursive: true, force: true });
            return;
        }
        walk(path.join(full, 'node_modules'), child);
    };
    walk(path.join(root, 'node_modules'), tree);
}

// ---- the commands ----
function readPackageJson(root) {
    const file = path.join(root, 'package.json');
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch {
        throw new InstallError('error: package.json not found');
    }
    let pkg;
    try { pkg = JSON.parse(text); } catch (e) {
        throw new InstallError(`error: package.json: ${e.message}`);
    }
    return { pkg, text, oneLine: singleLineArrays(pkg, text) };
}

/// The arrays of a value that its JSON text has on one line: Bun writes those on one line again.
function singleLineArrays(value, text) {
    const found = new Set(), open = [];
    let at = value, key = null;
    const enter = () => { if (key !== null) at = at[key]; };
    // `at` follows the text: a container, and the key of the member that comes next.
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{},:\n]|[^\s"[\]{},:]+/g)) {
        const top = open[open.length - 1];
        if (token === '\n') { if (top) top.lines = true; }
        else if (token === '[' || token === '{') {
            enter();
            open.push({ value: at, array: token === '[', lines: false });
            key = token === '[' ? 0 : null;
        } else if (token === ']' || token === '}') {
            open.pop();
            if (top.array && !top.lines) found.add(top.value);
            at = open.length ? open[open.length - 1].value : value;
        } else if (token === ',') key = top.array ? (top.next = (top.next || 0) + 1) : null;
        else if (token[0] === '"' && top && !top.array && key === null) key = JSON.parse(token);
    }
    return found;
}

/// JSON as Bun prints a package.json: an object has a line for each member, and an array too unless it is in `oneLine`.
function printJson(value, indent, oneLine, prefix = '') {
    if (typeof value !== 'object' || value === null) return JSON.stringify(value);
    const inner = prefix + indent;
    if (Array.isArray(value)) {
        if (value.length === 0) return '[]';
        if (oneLine.has(value)) return '[' + value.map((v) => printJson(v, indent, oneLine, prefix)).join(', ') + ']';
        return '[\n' + value.map((v) => inner + printJson(v, indent, oneLine, inner)).join(',\n') + '\n' + prefix + ']';
    }
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    return '{\n' + keys.map((k) => inner + JSON.stringify(k) + ': ' + printJson(value[k], indent, oneLine, inner)).join(',\n') + '\n' + prefix + '}';
}

/// Writes the package.json that readPackageJson gave, with its indentation and its end.
function writePackageJson(root, { pkg, text, oneLine }) {
    const indent = /\n([ \t]+)"/.exec(text);
    fs.writeFileSync(path.join(root, 'package.json'), printJson(pkg, indent ? indent[1] : '  ', oneLine) + (text.endsWith('\n') ? '\n' : ''));
}

function parseArgs(args) {
    const o = { production: false, frozen: false, dev: false, optional: false, exact: false, packages: [], force: false, ignoreScripts: false };
    for (const a of args) {
        switch (a) {
            case '--production': case '-p': o.production = true; break;
            case '--frozen-lockfile': o.frozen = true; break;
            case '-d': case '-D': case '--dev': case '--development': o.dev = true; break;
            case '--optional': o.optional = true; break;
            case '--exact': case '-E': o.exact = true; break;
            case '--force': case '-f': o.force = true; break;
            case '--ignore-scripts': o.ignoreScripts = true; break;
            case '--silent': silent = true; break;
            case '--save': case '--no-save': case '--no-progress': case '--verbose': break;
            default:
                if (a.startsWith('-')) throw new InstallError(`error: unknown option ${a}`);
                o.packages.push(a);
        }
    }
    return o;
}

function splitSpec(spec) {
    const at = spec.indexOf('@', spec[0] === '@' ? 1 : 0);
    return at < 0 ? [spec, null] : [spec.slice(0, at), spec.slice(at + 1)];
}

// ---- the state of the last install (internal/install_check reads it before this module is loaded) ----
function saveState(root, opts, total) {
    const { stateText, kStateFile } = require('internal/install_check');
    try {
        const text = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).workspaces ? null : stateText(root, opts.production, total);
        if (text === null) fs.rmSync(root + kStateFile, { force: true });
        else fs.writeFileSync(root + kStateFile, text);
    } catch {}
}

async function run(command, args) {
    const started = native.now();
    const root = process.cwd();
    const opts = parseArgs(args);
    out(`pechka ${command} ${kVersionLine()}\n`);
    const config = loadConfig(root);
    const registry = new Registry(config);
    const file = readPackageJson(root);
    const { pkg } = file;
    const addedNames = [];

    if (command === 'remove') {
        if (!opts.packages.length) throw new InstallError('error: no packages given to remove');
        const removed = [];
        for (const name of opts.packages) {
            let found = false;
            for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
                if (pkg[field] && pkg[field][name] !== undefined) {
                    delete pkg[field][name];
                    found = true;
                }
            }
            if (found) removed.push(name);
        }
        if (!removed.length) {
            out(`\nerror: No packages were removed\n`);
            return 1;
        }
        writePackageJson(root, file);
        const before = native.now();
        saveState(root, opts, (await installFrom(root, pkg, registry, config, opts, true)).total);
        out(`\n${removed.map((r) => `- ${r}`).join('\n')}\n${removed.length} package${removed.length === 1 ? '' : 's'} removed [${(native.now() - before).toFixed(2)}ms]\n`);
        return 0;
    }

    if (command === 'add') {
        if (!opts.packages.length) throw new InstallError('error: no package specified to add');
        const field = opts.dev ? 'devDependencies' : opts.optional ? 'optionalDependencies' : 'dependencies';
        for (const spec of opts.packages) {
            const [name, range] = splitSpec(spec);
            const packument = await registry.packument(name);
            const version = pick(packument, range || 'latest');
            if (!version) throw new InstallError(`error: No version matching "${range}" found for specifier "${name}" (but package exists)`);
            for (const f of ['dependencies', 'devDependencies', 'optionalDependencies']) if (f !== field && pkg[f]) delete pkg[f][name];
            pkg[field] = pkg[field] || {};
            const keep = range && !packument.tags[range] ? range : opts.exact ? version : `^${version}`;
            pkg[field][name] = keep;
            pkg[field] = sortKeys(pkg[field]);
            addedNames.push([name, version]);
        }
        writePackageJson(root, file);
    }

    const result = await installFrom(root, pkg, registry, config, opts, command === 'add');
    saveState(root, opts, result.total);
    const ms = (native.now() - started).toFixed(2);
    if (command === 'add') {
        out('\n' + addedNames.map(([n, v]) => `installed ${n}@${v}\n`).join(''));
        out(`\n${result.installed} package${result.installed === 1 ? '' : 's'} installed [${ms}ms]\n`);
        return 0;
    }
    if (!result.installed && !result.removed) {
        out(`\nChecked ${result.total} install${result.total === 1 ? '' : 's'} across ${result.total + 1} packages (no changes) [${ms}ms]\n`);
        return 0;
    }
    out('\n');
    for (const line of result.direct) out(line + '\n');
    out(`\n${result.installed} package${result.installed === 1 ? '' : 's'} installed [${ms}ms]\n`);
    if (result.blocked) out(`\nBlocked ${result.blocked} postinstall${result.blocked === 1 ? '' : 's'}. Run \`bun pm untrusted\` for details.\n`);
    return 0;
}

async function installFrom(root, pkg, registry, config, opts, changing) {
    let savedLock = false;
    const lockFile = path.join(root, 'bun.lock');
    let lock = null;
    let lockBefore = null;
    try { lock = parseJsonc(lockBefore = fs.readFileSync(lockFile, 'utf8')); } catch {}
    const workspaces = findWorkspaces(root, pkg);
    let tree = lock && !opts.force ? treeFromLock(lock, pkg, opts.production, config, workspaces, root) : null;
    // A tree read from the lockfile writes that lockfile again: no new text to make and compare.
    const fromLock = tree !== null && !changing;
    if (!lock) lockBefore = null;
    // Each package unpacked once in the cache, then its files hard-linked into node_modules, on many threads. (A `file:`
    // directory is copied, as Bun does.)
    const fresh = !fs.existsSync(path.join(root, 'node_modules'));
    const given = new Map();  // package -> its number in what `linkDone` gives
    const link = (list) => {
        for (const n of list) given.set(n, given.size);
        native.zip.linkLater(list.map((n) => [n.meta.local ? n.meta.dir : registry.cacheDir(n.meta.realName, n.meta.version), n.dir(root), Boolean(n.meta.local),
            !opts.ignoreScripts && !n.meta.hasInstallScript]));  // (whether to look for install scripts in it)
    };
    // Where there is no node_modules yet, that begins while the rest is resolved and fetched: as soon as a package has its
    // place and the cache its files. (Not with workspaces: what is below one goes through its link, made first.)
    let early = fresh && !workspaces.length;
    const settled = (placed) => {
        const list = placed.filter((n) => !n.meta.local);
        const present = registry.hasEach(list);
        list.forEach((n, i) => {
            if (!present[i]) registry.ensure(n.meta.realName, n.meta.version, n.meta).then(() => { if (early) link([n]); }, () => {});
        });
        link(list.filter((n, i) => present[i]));
    };
    const giveUp = (e) => {
        early = false;
        native.zip.linkDone();
        if (fresh) fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
        throw e;
    };
    if (!tree) {
        if (opts.frozen) throw new InstallError('error: lockfile had changes, but lockfile is frozen');
        err('Resolving dependencies\n');
        tree = await resolveTree(pkg, registry, opts.production, workspaces, root, early ? settled : null).catch(giveUp);
    } else if (early) {
        settled(allNodes(tree));
    }
    registry.forget();  // what resolution needed; the rest of the work does not
    const nodes = allNodes(tree);
    // The lockfile keeps every dependency, dev ones too, even for --production.
    const lockTree = opts.production && !lock ? await resolveTree(pkg, registry, false, workspaces, root).catch(giveUp) : opts.production ? null : tree;
    if (lockTree && !fromLock) {
        const text = lockText(pkg, lockTree, workspaces);
        if (text !== lockBefore) {
            if (opts.frozen) giveUp(new InstallError('error: lockfile had changes, but lockfile is frozen'));
            fs.writeFileSync(lockFile, text);
            savedLock = true;  // said after what was extracted, as Bun says it
        }
    }

    // What is missing or of another version on disk; and what is inside a package that is made again.
    // A workspace is a link at the top of node_modules to its directory; it is made, never unpacked.
    const workspaceNodes = nodes.filter((n) => n.meta.workspace || n.meta.local === 'link');
    for (const n of workspaceNodes) {
        const at = n.dir(root);
        // (On Windows a junction, which needs no privilege; it holds the absolute path.)
        const win = process.platform === 'win32';
        const target = win ? path.resolve(n.meta.dir) : path.relative(path.dirname(at), n.meta.dir);
        let current = null;
        try { current = fs.readlinkSync(at); } catch {}
        if (current === target) continue;
        fs.rmSync(at, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.symlinkSync(target, at, win ? 'junction' : undefined);
    }
    // (The version each package has on disk, all read in one native call: most runs find nothing to do.)
    const packages = nodes.filter((n) => !n.meta.workspace && n.meta.local !== 'link');
    const onDisk = fresh ? [] : native.zip.packageVersions(packages.map((n) => path.join(n.dir(root), 'package.json')));
    const todoSet = new Set(packages.filter((n, i) => onDisk[i] !== n.meta.version));
    for (const n of nodes) for (let p = n.parent; p && p.parent; p = p.parent) if (todoSet.has(p)) { todoSet.add(n); break; }
    const todo = nodes.filter((n) => todoSet.has(n));
    let removed = 0;
    if (!fresh) try {
        const before = fs.existsSync(path.join(root, 'node_modules')) ? countPackages(path.join(root, 'node_modules')) : 0;
        removeStale(root, tree);
        removed = Math.max(0, before - (fs.existsSync(path.join(root, 'node_modules')) ? countPackages(path.join(root, 'node_modules')) : 0));
    } catch {}
    let linked;  // for each of `todo`, whether it may have an install script
    if (todo.length) {
        const rest = todo.filter((n) => !n.meta.local && !given.has(n)), present = registry.hasEach(rest);
        const missing = rest.filter((n, i) => !present[i]);
        if (missing.length) await Promise.all(missing.map((n) => registry.ensure(n.meta.realName, n.meta.version, n.meta))).catch(giveUp);
        early = false;
        if (!fresh) for (const n of todo) fs.rmSync(n.dir(root), { recursive: true, force: true });
        link(todo.filter((n) => !given.has(n)));
        const results = native.zip.linkDone();
        linked = todo.map((n) => results[given.get(n)]);
        linked.forEach((r, i) => {
            if (typeof r === 'string') throw new InstallError(`error: installing ${todo[i].meta.realName}@${todo[i].meta.version}: ${r}`);
        });
        err(`Resolved, downloaded and extracted [${todo.length}]\n`);
        if (savedLock) err('Saved lockfile\n');
        savedLock = false;
        linkBins(root, todo);
    }
    if (savedLock) err('Saved lockfile\n');
    linkBins(root, workspaceNodes);
    // Lifecycle scripts: those of trusted dependencies that have them, then the root's.
    let blocked = 0;
    if (!opts.ignoreScripts) {
        const trusted = new Set(pkg.trustedDependencies || []);
        for (let i = 0; i < todo.length; i++) {
            const n = todo[i];
            if (!n.meta.hasInstallScript && (!linked[i] || !hasScripts(n.dir(root)))) continue;
            if (!trusted.has(n.meta.realName)) {
                blocked++;
                continue;
            }
            const dpkg = JSON.parse(fs.readFileSync(path.join(n.dir(root), 'package.json'), 'utf8'));
            for (const s of ['preinstall', 'install', 'postinstall']) runScript(n.dir(root), dpkg, s, root);
        }
        if (todo.length || changing) for (const s of ['preinstall', 'install', 'postinstall', 'prepare']) runScript(root, pkg, s, root);
    }
    // The direct dependencies, as Bun lists them: dev ones first.
    const direct = [];
    const order = [...dependenciesOf(pkg, true, opts.production)].sort((a, b) => (a.kind === 'dev' ? 0 : 1) - (b.kind === 'dev' ? 0 : 1));
    for (const d of order) {
        const n = tree.children.get(d.name);
        if (!n || !todo.includes(n)) continue;
        const latest = n.meta.latest && semver.compare(n.meta.latest, n.meta.version) > 0 ? ` (v${n.meta.latest} available)` : '';
        direct.push(`+ ${d.name}@${n.meta.local ? n.meta.spec : n.meta.version}${latest}`);
    }
    return { installed: todo.length, total: nodes.length, direct, blocked, removed };
}

function hasScripts(dir) {
    try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts || {};
        return Boolean(s.preinstall || s.install || s.postinstall);
    } catch { return false; }
}

function countPackages(dir) {
    let n = 0;
    let names;
    try { names = fs.readdirSync(dir); } catch { return 0; }
    for (const e of names) {
        if (e.startsWith('.')) continue;
        if (e[0] === '@') {
            try { n += fs.readdirSync(path.join(dir, e)).length; } catch {}
        } else {
            n++;
        }
    }
    return n;
}

/// `install` for a project whose package.json another command changed.
async function installPackages(root, pkg) {
    const config = loadConfig(root);
    const opts = parseArgs([]);
    saveState(root, opts, (await installFrom(root, pkg, new Registry(config), config, opts, true)).total);
}

async function cli(command, args) {
    try {
        return await run(command, args);
    } catch (e) {
        if (e instanceof InstallError) {
            err(e.message + '\n');
            return 1;
        }
        throw e;
    }
}

module.exports = {
    cli, findWorkspaces, parseJsonc, lockText, resolveTree, Registry, loadConfig, pick, readPackageJson, writePackageJson, printJson,
    singleLineArrays, InstallError, runScript, linkBins, linkedDir, linkedNode, installPackages,
};
