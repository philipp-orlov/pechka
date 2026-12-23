// why, link, unlink, pm pkg, pm version and pm pack, without a registry. The expected output is Bun 1.4.5's, but for the
// version lines, the shorter help texts and the times.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pm-tools-')));
const write = (name, text) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), typeof text === 'string' ? text : JSON.stringify(text, null, 2) + '\n'); };
const env = { ...process.env, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home'), BUN_INSTALL: join(dir, 'bi'), NO_COLOR: '1', GIT_CONFIG_GLOBAL: join(dir, 'home/.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const clean = (text) => text.split(dir).join('<dir>').split(sep).join('/').replace(/\[[\d.]+m?s\]/g, '[time]').replace(/^pechka (.*) v[\d.]+$/gm, 'pechka $1 <version>');
let at = 'app';
const run = (...args) => {
    const r = spawnSync(process.execPath, args, { cwd: join(dir, at), encoding: 'utf8', env });
    console.log(`$ ${clean(args.join(' '))}\n${clean(r.stdout + r.stderr).trimEnd()}\n= ${r.status}`);
};
const show = (name) => console.log(readFileSync(join(dir, name), 'utf8'));
write('home/.gitconfig', '[user]\n name = t\n email = t@example.com\n');

// ---- why ----
const lock = (packages, workspaces) => JSON.stringify({ lockfileVersion: 1, workspaces, packages });
write('why/package.json', { name: 'y', version: '1.0.0' });
write('why/bun.lock', lock({
    '@s/d': ['@s/d@3.0.0', '', { dependencies: { b: '^2.0.0', a: '*' } }, 'sha512-AAAA'],
    a: ['a@1.1.0', '', { dependencies: { b: '^1.0.0', e: '1' }, peerDependencies: { c: '*' }, optionalPeers: ['c'] }, 'sha512-AAAA'],
    b: ['b@1.5.0', '', {}, 'sha512-AAAA'],
    c: ['c@2.0.1', '', { optionalDependencies: { e: '^1.0.0' } }, 'sha512-AAAA'],
    e: ['e@1.0.0', '', { dependencies: { a: '1' } }, 'sha512-AAAA'],
    w: ['w@workspace:packages/w'],
    '@s/d/b': ['b@2.2.0', '', {}, 'sha512-AAAA'],
}, { '': { name: 'y', dependencies: { a: '^1.0.0' }, optionalDependencies: { c: '~2.0.0' } }, 'packages/w': { name: 'w', version: '0.0.1', dependencies: { b: '1.x' }, devDependencies: { '@s/d': 'latest' } } }));
at = 'why';
for (const args of [['b'], ['e'], ['e', '--top'], ['e', '--depth', '2'], ['@s/*'], ['w'], ['y'], ['b@2.2.0'], ['nope'], ['b', '--depth', 'x']]) run('why', ...args);
run('pm', 'why', '@s/d');

// ---- pm pkg ----
write('app/package.json', '{\n    "name": "App",\n    "files": ["index.js", "lib"],\n    "many": [\n        1,\n        2\n    ],\n    "scripts": { "x.y": "echo" }\n}');
at = 'app';
run('pm', 'pkg', 'get');
run('pm', 'pkg', 'get', 'name');
run('pm', 'pkg', 'get', 'scripts[x.y]', 'files[1]', 'many.0', 'nope');
run('pm', 'pkg', 'get', 'nope', '__proto__', 'constructor');
run('pm', 'pkg', 'set', 'version=1.0.0', 'files[]=docs', 'many[0]=x', 'a.b.c=1', 'q[]=1', 'eq=a=b');
run('pm', 'pkg', 'set', '--json', 'private=true', 'list=["x",{"y":[1]}]');
for (const bad of ['bad', '=x', 'k=', 'name.x=1', 'files.x=1', 'files[9]=1', '__proto__.polluted=1']) run('pm', 'pkg', 'set', bad);
show('app/package.json');
run('pm', 'pkg', 'delete', 'many[0]', 'a.b', 'eq', 'nope.x', 'list', '__proto__');
run('pm', 'pkg', 'fix');
show('app/package.json');

// ---- pm version ----
write('ver/package.json', '{\n  "name": "ver",\n  "version": "1.0.0",\n  "files": ["a"]\n}\n');
at = 'ver';
for (const kind of ['patch', 'minor', 'major', 'prepatch', 'preminor', 'premajor', 'prerelease', 'major', '3.4.5', '3.4.5', 'bogus']) run('pm', 'version', kind, '--no-git-tag-version');
run('pm', 'version', 'prerelease', '--preid', 'beta', '--no-git-tag-version');
run('pm', 'version', 'prerelease', '--preid', 'beta', '--no-git-tag-version');
run('pm', 'version', 'prerelease', '--preid=rc', '--dry-run');
const git = (...args) => spawnSync('git', args, { cwd: join(dir, 'ver'), encoding: 'utf8', env }).stdout.trim();
if (process.platform !== 'win32') {
    write('ver/package.json', '{\n  "name": "ver",\n  "version": "1.0.0",\n  "scripts": {\n    "preversion": "echo pre $npm_package_version",\n    "version": "echo ver $npm_package_version",\n    "postversion": "echo post $npm_package_version"\n  }\n}\n');
    git('init', '-q'), git('add', '.'), git('commit', '-qm', 'one');
    run('pm', 'version', 'patch');
    run('pm', 'version', 'minor', '-m', 'rel %s');
    console.log(git('log', '--format=%s'), '|', git('tag', '-n1').replace(/ +/g, ' '), '|', git('status', '--short') || 'clean');
    write('ver/new.txt', 'x');
    run('pm', 'version', 'patch');
}

// ---- pm pack ----
write('p/package.json', { name: '@sc/p', version: '2.0.0', bin: { cli: 'bin/cli' }, bundledDependencies: ['dep'], dependencies: { dep: '1.0.0', w: 'workspace:*' }, devDependencies: { w: 'workspace:^' }, workspaces: ['packages/*'], scripts: { prepack: 'echo prepack', postpack: 'echo postpack' } });
write('p/packages/w/package.json', { name: 'w', version: '4.5.6' });
write('p/node_modules/dep/package.json', { name: 'dep', version: '1.0.0' });
for (const f of ['src/a.ts', 'src/deep/b.ts', 'src/deep/skip.log', 'test/t.js', '.hidden/h', '.npmrc', 'bin/cli', 'keep.log', 'drop.log', '._x', '.foo.swp', 'npm-debug.log', 'bun.lock', 'README.md', 'dist/o.js', 'docs/readme.md', 'node_modules/other/i.js', '.git/config']) write('p/' + f, f + '\n');
write('p/.gitignore', '# c\n*.log\n!keep.log\n/test/\ndist\n');
write('p/src/.npmignore', 'deep\n');
chmodSync(join(dir, 'p/bin/cli'), 0o644);
at = 'p';
run('pm', 'pack', '--dry-run');
run('pm', 'pack', '--quiet');
const bytes = readFileSync(join(dir, 'p/sc-p-2.0.0.tgz'));
const files = await new Bun.Archive(bytes).files();
console.log([...files.keys()], await files.get('package/package.json').text());
rmSync(join(dir, 'p/sc-p-2.0.0.tgz'));
run('pm', 'pack', '--quiet', '--ignore-scripts', '--destination', join(dir, 'out'));
console.log('the same bytes', Buffer.compare(bytes, readFileSync(join(dir, 'out/sc-p-2.0.0.tgz'))) === 0);
for (const list of ['["src/**/*.ts","!src/a.ts","docs","test/t.js",".npmrc","../home"]', '["./src/","*.log"]']) {
    run('pm', 'pkg', 'set', '--json', 'files=' + list);
    run('pm', 'pack', '--dry-run', '--ignore-scripts');
}

// ---- link and unlink ----
write('liba/package.json', { name: 'liba', version: '1.2.3', bin: './cli.js' });
write('liba/cli.js', '#!/usr/bin/env bun\nconsole.log("the program of liba")\n');
write('app/package.json', '{\n  "name": "app",\n  "files": ["a"]\n}\n');
at = 'liba';
run('link');
run('link');
at = 'app';
run('link', 'nothere');
run('link', 'liba');
if (process.platform !== 'win32') console.log(readlinkSync(join(dir, 'app/node_modules/liba')), readdirSync(join(dir, 'bi/bin')));
run('x', 'liba');
show('app/package.json');
run('link', 'liba', '--save');
show('app/package.json');
show('app/bun.lock');
run('why', 'liba');
at = 'liba';
run('unlink');
run('unlink');
console.log(readdirSync(join(dir, 'bi/install/global/node_modules')), process.platform === 'win32' ? [] : readdirSync(join(dir, 'bi/bin')));
write('noname/package.json', '{}');
at = 'noname';
run('link');
rmSync(dir, { recursive: true, force: true });
