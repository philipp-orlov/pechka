// The package manager against a registry of its own (Bun.serve): resolution and layout (a conflict nests), bun.lock,
// a bin link, the cache, a frozen lockfile, an integrity failure, add and remove.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// A .tgz of `files` under package/, as npm packs them.
function tgz(files) {
    const blocks = [];
    const enc = new TextEncoder();
    for (const [name, text, mode] of files) {
        const data = enc.encode(text);
        const h = new Uint8Array(512);
        const put = (s, at, len) => h.set(enc.encode(s).subarray(0, len), at);
        put('package/' + name, 0, 100);
        put((mode || 0o644).toString(8).padStart(7, '0'), 100, 8);
        put('0000000', 108, 8);
        put('0000000', 116, 8);
        put(data.length.toString(8).padStart(11, '0'), 124, 12);
        put('00000000000', 136, 12);
        put('        ', 148, 8);
        h[156] = 0x30;
        put('ustar\u000000', 257, 8);
        let sum = 0;
        for (const b of h) sum += b;
        put(sum.toString(8).padStart(6, '0') + '\u0000 ', 148, 8);
        blocks.push(h, data, new Uint8Array((512 - (data.length % 512)) % 512));
    }
    blocks.push(new Uint8Array(1024));
    const total = blocks.reduce((n, b) => n + b.length, 0);
    const tar = new Uint8Array(total);
    let at = 0;
    for (const b of blocks) { tar.set(b, at); at += b.length; }
    return Bun.gzipSync(tar);
}

const largeText = Array.from({ length: 200000 }, (_, i) => `line ${i * 7919 % 100003}\n`).join('');
const packages = {
    'lib-a': { '1.0.0': { deps: { 'lib-b': '^1.0.0' } }, '1.1.0': { deps: { 'lib-b': '^1.0.0' } }, '2.0.0': {} },
    'lib-b': { '1.0.0': {}, '1.2.0': {}, '2.0.0': {} },
    'needs-b2': { '1.0.0': { deps: { 'lib-b': '^2.0.0' } } },
    'tool': { '1.0.0': { bin: { tool: 'cli.js' } } },
    'broken': { '1.0.0': { badIntegrity: true } },
    'deep-broken': { '1.0.0': { deps: { 'lib-a': '^1.0.0', middle: '^1.0.0' } } },
    'middle': { '1.0.0': { deps: { 'lib-b': '^9.0.0' } }, '1.5.0': { deps: { broken: '^1.0.0' } } },
    'odd': { '1.0.0': { deps: { 'lib-b': '^1.0.0' }, bin: { 'a "tool"': 'cli.js' } } },
    // A file larger than what is unpacked at a time, and one with nothing in it.
    'large': { '1.0.0': { files: [['large.txt', largeText], ['empty.txt', '']] } },
    // The right hash of a file that is not whole, or whose checksum is another's.
    'cut': { '1.0.0': { files: [['large.txt', largeText]], damage: (b) => b.subarray(0, b.length >> 1) } },
    'cut-end': { '1.0.0': { damage: (b) => b.subarray(0, b.length - 4) } },
    'bad-sum': { '1.0.0': { damage: (b) => b.with(b.length - 8, b[b.length - 8] ^ 1) } },
    // More packages than one batch of tarballs (32).
    'many': { '1.0.0': { deps: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`leaf-${i}`, '^1.0.0'])) } },
};
for (let i = 0; i < 40; i++) packages[`leaf-${i}`] = { '1.0.0': {} };
const tarballs = new Map();
let port = 0;
function packument(name) {
    const versions = {};
    for (const [v, spec] of Object.entries(packages[name])) {
        const files = [['package.json', JSON.stringify({ name, version: v, dependencies: spec.deps, bin: spec.bin })], ['index.js', `module.exports = '${name}@${v}';`]];
        if (spec.bin) files.push(['cli.js', `#!/usr/bin/env node\nconsole.log('tool ran');\n`]);
        if (spec.files) files.push(...spec.files);
        const bytes = (spec.damage || ((b) => b))(tgz(files));
        tarballs.set(`${name}-${v}.tgz`, bytes);
        const integrity = 'sha512-' + createHash('sha512').update(spec.badIntegrity ? 'other' : bytes).digest('base64');
        versions[v] = { name, version: v, dependencies: spec.deps, bin: spec.bin, dist: { tarball: `http://127.0.0.1:${port}/${name}/-/${name}-${v}.tgz`, integrity } };
    }
    const all = Object.keys(versions);
    return { name, 'dist-tags': { latest: all[all.length - 1] }, versions };
}
// A packument with white space and members that install does not read, compressed and with an ETag; a tarball elsewhere.
const oddAnswers = [];
function odd(req, parts) {
    if (parts[1] === '-') {
        oddAnswers.push(302);
        return new Response(null, { status: 302, headers: { location: `/other/-/${parts[2]}` } });
    }
    const etag = 'W/"a\\b"';
    if (req.headers.get('if-none-match') === etag) {
        oddAnswers.push(304);
        return new Response(null, { status: 304, headers: { etag } });
    }
    oddAnswers.push(200);
    const p = packument('odd');
    p.versions['1.0.0'] = { scripts: { test: 'echo "]}" \\' }, keywords: ['{', [], {}], ...p.versions['1.0.0'], hasInstallScript: false };
    const text = JSON.stringify({ readme: 'a \\" quote \\', time: { created: null }, ...p, versions: p.versions, last: [1.5e3, true] }, null, 4);
    return new Response(Bun.gzipSync(text), { headers: { etag, 'content-encoding': 'gzip' } });
}
let requests = 0;
const server = Bun.serve({
    port: 0,
    fetch(req) {
        requests++;
        const url = new URL(req.url);
        const parts = url.pathname.slice(1).split('/');
        if (parts[0] === 'odd') return odd(req, parts);
        if (parts.length === 1 && packages[parts[0]]) return Response.json(packument(parts[0]));
        if (parts[1] === '-' && tarballs.has(parts[2])) return new Response(tarballs.get(parts[2]));
        return new Response('not found', { status: 404 });
    },
});
port = server.port;

const dir = mkdtempSync(join(tmpdir(), 'install-'));
const cache = join(dir, '.cache');
const env = { ...process.env, NPM_CONFIG_REGISTRY: `http://127.0.0.1:${port}/`, BUN_INSTALL_CACHE_DIR: cache, PECHKA_INSTALL_CACHE_DIR: cache };
// The tool's own name and times are not compared.
const clean = (s) => s.replace(/^(bun|pechka) (\w+) v[^\n]*\n/, '$2\n').replace(/\[[\d.]+ms\]/g, '[t]');
async function run(...args) {
    const p = Bun.spawn([process.execPath, ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout: clean(stdout), stderr };
}
const show = (r) => console.log(`exit ${r.code}\n${r.stdout.trimEnd()}`);
// What a binary of node_modules/.bin leads to: a symbolic link; on Windows a .cmd, which must also run it.
function binTarget(name) {
    const link = join(dir, 'node_modules/.bin', name);
    if (process.platform !== 'win32') return readlinkSync(link);
    const ran = spawnSync(process.env.ComSpec, ['/d', '/c', link + '.cmd'], { encoding: 'utf8' }).stdout.trim();
    return ran === 'tool ran' ? readFileSync(link + '.cmd', 'utf8').match(/%~dp0([^"]+)"/)[1].replace(/\\/g, '/') : ran;
}
const version = (p) => JSON.parse(readFileSync(join(dir, p, 'package.json'), 'utf8')).version;

writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { 'lib-a': '^1.0.0', 'needs-b2': '1.0.0' }, devDependencies: { tool: '*' } }, null, 2));
show(await run('install'));
// Every package of the lockfile is on disk, at its version.
function missing() {
    const lock = readFileSync(join(dir, 'bun.lock'), 'utf8');
    let bad = 0;
    for (const m of lock.matchAll(/^    "([^"]+)": \["(@?[^@"]+)@([^"]+)"/gm)) {
        const p = 'node_modules/' + m[1].replace(/\//g, '/node_modules/');
        try { if (version(p) !== m[3]) bad++; } catch { bad++; }
    }
    return bad;
}
console.log('missing', missing());
console.log(version('node_modules/lib-a'), version('node_modules/lib-b'), version('node_modules/needs-b2/node_modules/lib-b'));
console.log(binTarget('tool'));
console.log(readFileSync(join(dir, 'bun.lock'), 'utf8').replace(/sha512-[A-Za-z0-9+/=]+/g, 'sha512-…').replace(/127\.0\.0\.1:\d+/g, 'registry'));

// Again: nothing to do; then from the lockfile, frozen, with node_modules gone.
show(await run('install'));
rmSync(join(dir, 'node_modules'), { recursive: true });
const before = requests;
show(await run('install', '--frozen-lockfile'));
console.log('requests while frozen with a cache:', requests - before, existsSync(join(dir, 'node_modules/lib-b/index.js')));

// A package whose integrity does not match fails, and nothing is half written.
const bad = await run('add', 'broken');
console.log('exit', bad.code, bad.stderr.includes('Integrity check failed'), existsSync(join(dir, 'node_modules/broken')));
writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { 'lib-a': '^1.0.0', 'needs-b2': '1.0.0' }, devDependencies: { tool: '*' } }, null, 2));

// add and remove; a package with 40 dependencies.
show(await run('add', 'many'));
console.log('missing', missing());
show(await run('add', 'lib-a@2'));
console.log(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies['lib-a'], version('node_modules/lib-a'));
show(await run('remove', 'needs-b2'));
console.log(readFileSync(join(dir, 'bun.lock'), 'utf8').match(/^    "[^"]+":/gm).map((k) => k.trim()).join(' '));

// Workspaces: links to their directories, a `workspace:` range, a conflict nested under one; the lockfile as Bun's.
const mono = join(dir, 'mono');
const put = (rel, value) => {
    mkdirSync(join(mono, rel, '..'), { recursive: true });
    writeFileSync(join(mono, rel), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};
put('package.json', { name: 'mono', private: true, workspaces: ['packages/*', 'apps/*'], devDependencies: { 'lib-a': '^1.0.0' } });
put('packages/core/package.json', { name: '@mono/core', version: '1.0.0', main: 'index.js', dependencies: { 'lib-b': '^1.0.0' } });
put('packages/core/index.js', "module.exports = 'core with ' + require('lib-b');");
put('apps/web/package.json', { name: 'web', version: '0.1.0', dependencies: { '@mono/core': 'workspace:*', 'lib-b': '^2.0.0' } });
put('apps/web/index.js', "console.log(require('@mono/core'), '/', require('lib-b'));");
const wsRun = (...args) => {
    const r = spawnSync(process.execPath, args, { cwd: mono, env, encoding: 'utf8' });
    return { code: r.status, stdout: clean(r.stdout) };
};
console.log(wsRun('install').code);
console.log(readFileSync(join(mono, 'bun.lock'), 'utf8').replace(/sha512-[A-Za-z0-9+/=]+/g, 'sha512-…').replace(/127\.0\.0\.1:\d+/g, 'registry'));
console.log(spawnSync(process.execPath, [join(mono, 'apps/web/index.js')], { encoding: 'utf8' }).stdout.trim());
console.log(wsRun('install').stdout.trim().split('\n').pop().replace(/\d+ installs across \d+ packages/, 'N installs'));

// overrides: a range replaced below the root, written in the lockfile.
const ov = join(dir, 'ov');
mkdirSync(ov);
writeFileSync(join(ov, 'package.json'), JSON.stringify({ name: 'ov', dependencies: { 'lib-a': '^1.0.0' }, overrides: { 'lib-b': '2.0.0' } }, null, 2));
console.log(spawnSync(process.execPath, ['install'], { cwd: ov, env, encoding: 'utf8' }).status);
const ovLock = readFileSync(join(ov, 'bun.lock'), 'utf8');
console.log(ovLock.slice(ovLock.indexOf('"overrides"'), ovLock.indexOf('"packages"')).trim());
console.log(JSON.parse(readFileSync(join(ov, 'node_modules/lib-b/package.json'), 'utf8')).version);

// A file: dependency: the directory copied, its own dependencies installed.
const fl = join(dir, 'fl');
mkdirSync(join(fl, 'local'), { recursive: true });
mkdirSync(join(fl, 'app'), { recursive: true });
writeFileSync(join(fl, 'local/package.json'), JSON.stringify({ name: 'local', version: '1.0.0', main: 'index.js', dependencies: { 'lib-b': '^1.0.0' } }));
writeFileSync(join(fl, 'local/index.js'), "module.exports = 'local and ' + require('lib-b');");
writeFileSync(join(fl, 'app/package.json'), JSON.stringify({ name: 'app', dependencies: { local: 'file:../local' } }, null, 2));
console.log(spawnSync(process.execPath, ['install'], { cwd: join(fl, 'app'), env, encoding: 'utf8' }).status);
const flLock = readFileSync(join(fl, 'app/bun.lock'), 'utf8');
console.log(flLock.slice(flLock.indexOf('"packages"')).replace(/sha512-[A-Za-z0-9+/=]+/g, 'sha512-…').replace(/127\.0\.0\.1:\d+/g, 'registry').trim());
console.log(JSON.parse(readFileSync(join(fl, 'app/node_modules/local/package.json'), 'utf8')).version);

// The state of the last install (node_modules/.pechka-install): an unchanged project is seen with nothing parsed, and
// a package that was removed, added by hand or changed is still put right.
{
    const app = join(fl, 'app'), modules = join(app, 'node_modules');
    const install = (...more) => spawnSync(process.execPath, ['install', ...more], { cwd: app, env, encoding: 'utf8' });
    const unchanged = (r) => r.status === 0 && /Checked 2 installs across 3 packages \(no changes\)/.test(r.stdout);
    console.log('state', existsSync(join(modules, '.pechka-install')), unchanged(install()), unchanged(install('--frozen-lockfile')));
    rmSync(join(modules, 'lib-b'), { recursive: true, force: true });
    console.log('removed', unchanged(install()), existsSync(join(modules, 'lib-b/package.json')), unchanged(install()));
    mkdirSync(join(modules, 'stray'));
    writeFileSync(join(modules, 'stray/package.json'), '{"name":"stray","version":"1.0.0"}');
    console.log('stray', unchanged(install()), existsSync(join(modules, 'stray')), unchanged(install()));
    const pj = join(modules, 'lib-b/package.json');
    const other = readFileSync(pj, 'utf8').replace(/"version":\s*"[^"]+"/, '"version": "0.0.1"');
    rmSync(pj);  // (the file is a hard link to the cache's: written in place, the cache would change too)
    writeFileSync(pj, other);
    console.log('changed', unchanged(install()), JSON.parse(readFileSync(pj, 'utf8')).version !== '0.0.1', unchanged(install()));
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', version: '2.0.0', dependencies: { local: 'file:../local' } }, null, 2));
    console.log('package.json', unchanged(install()), unchanged(install()), unchanged(install('--force')), unchanged(install()));
}

// Answers that are not the usual ones: see `odd`.
{
    const app = join(dir, 'odd');
    mkdirSync(app);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', dependencies: { odd: '^1.0.0' } }, null, 2));
    const here = () => ['odd', 'lib-b'].map((n) => JSON.parse(readFileSync(join(app, 'node_modules', n, 'package.json'), 'utf8')).version).join(' ');
    const spawned = async () => (await Bun.spawn([process.execPath, 'install'], { cwd: app, env, stdout: 'ignore', stderr: 'ignore' }).exited);
    console.log('odd', await spawned(), here(), oddAnswers.join(' '));
    // The manifest in the cache is old, and the registry says that it still holds.
    const kept = join(cache, '.manifests/odd.txt');
    writeFileSync(kept, readFileSync(kept, 'utf8').replace(/"fetched":\d+/, '"fetched":1000'));
    rmSync(join(app, 'node_modules'), { recursive: true });
    rmSync(join(app, 'bun.lock'));
    oddAnswers.length = 0;
    console.log('odd', await spawned(), here(), oddAnswers.join(' '), Number(/"fetched":(\d+)/.exec(readFileSync(kept, 'utf8'))[1]) > 1000);
}

// A package is linked while the rest is resolved and fetched: what failed after that leaves nothing behind.
for (const middle of ['1.0.0', '1.5.0']) {
    const app = join(dir, 'fails' + middle);
    mkdirSync(app);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', dependencies: { 'deep-broken': '1.0.0', middle } }, null, 2));
    const p = Bun.spawn([process.execPath, 'install'], { cwd: app, env, stdout: 'ignore', stderr: 'pipe' });
    const text = await p.stderr.text();
    console.log('fails', await p.exited, /No version matching "[^"]*"|Integrity check failed/.exec(text)?.[0], existsSync(join(app, 'node_modules')));
}

// Tarballs are unpacked a part at a time.
for (const name of ['large', 'cut', 'cut-end', 'bad-sum']) {
    const app = join(dir, 'unpack-' + name);
    mkdirSync(app);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', dependencies: { [name]: '1.0.0' } }, null, 2));
    const p = Bun.spawn([process.execPath, 'install'], { cwd: app, env, stdout: 'ignore', stderr: 'pipe' });
    const text = await p.stderr.text();
    const file = (n) => existsSync(join(app, 'node_modules', name, n)) && readFileSync(join(app, 'node_modules', name, n), 'utf8');
    console.log(name, await p.exited, /error: .*/.exec(text)?.[0], file('large.txt') === largeText, file('empty.txt') === '',
        readdirSync(cache).filter((f) => f.startsWith(name)).length);
}

server.stop(true);
rmSync(dir, { recursive: true, force: true });
