// Bun.plugin at run time: modules by name, files loaded by a callback (plain and async), a path specifier resolved
// by a callback, the loaders, and the errors. The expected output is Bun 1.4.5's.
import { plugin } from 'bun';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-'));
const file = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
file('target.mjs', 'export default "target module";');
for (const ext of ['custom', 'obj', 'later', 'bad', 'tt', 'none', 'thrower']) file('data.' + ext, 'hello ' + ext + '\n');

const r = plugin({
    name: 'p',
    setup(build) {
        console.log('setup', Object.keys(build).sort().join(','));
        build.module('virt:hello', () => ({ exports: { default: 'dflt', named: 42 }, loader: 'object' }));
        build.module('virt:code', () => ({ contents: 'export const x = 1; export default function f() { return "code"; }', loader: 'js' }));
        build.onLoad({ filter: /\.custom$/ }, (args) => {
            console.log('load', path.basename(args.path), Object.keys(args).join(','));
            return { contents: 'export default ' + JSON.stringify(fs.readFileSync(args.path, 'utf8').trim().toUpperCase()), loader: 'js' };
        });
        build.onLoad({ filter: /\.obj$/ }, async () => ({ exports: { a: 1, default: { d: 2 } }, loader: 'object' }));
        build.onLoad({ filter: /\.later$/ }, async (args) => {
            const text = await Promise.resolve(fs.readFileSync(args.path, 'utf8'));
            return { contents: 'export default ' + JSON.stringify(text), loader: 'js' };
        });
        build.onLoad({ filter: /\.bad$/ }, () => ({ contents: 'x', loader: 'text' }));
        build.onLoad({ filter: /\.tt$/ }, () => ({ contents: 'export const n: number = 5; export default n * 2;', loader: 'ts' }));
        build.onLoad({ filter: /\.none$/ }, () => undefined);
        build.onLoad({ filter: /\.thrower$/ }, () => { throw new Error('boom'); });
        build.onResolve({ filter: /\.alias$/ }, (args) => {
            console.log('resolve', args.path, Object.keys(args).join(','), path.basename(args.importer));
            return { path: path.join(dir, 'target.mjs') };
        });
        // As Bun 1.5: bare specifiers too, a namespace of the plugin's own, and an onLoad that leaves the file to others.
        build.onResolve({ filter: /^bare:/ }, () => ({ path: path.join(dir, 'target.mjs') }));
        build.onResolve({ filter: /^@virtual\// }, (args) => ({ path: args.path.slice(9), namespace: 'made' }));
        build.onLoad({ filter: /.*/, namespace: 'made' }, (args) => ({ contents: 'export default ' + JSON.stringify([args.path, args.namespace]), loader: 'js' }));
    },
});
console.log('plugin returned', r);

const a = await import('virt:hello');
console.log(a.default, a.named, Object.keys(a).sort().join(','));
const b = await import('virt:code');
console.log(b.x, b.default());
for (const [label, spec] of [['custom', dir + '/data.custom'], ['obj', dir + '/data.obj'], ['later', dir + '/data.later'], ['bad', dir + '/data.bad'],
    ['tt', dir + '/data.tt'], ['none', dir + '/data.none'], ['thrower', dir + '/data.thrower'], ['alias', './nothing.alias'], ['bare', 'bare:thing'],
    ['namespace', '@virtual/thing'], ['namespace by name', 'made:other'], ['missing', 'virt:none']]) {
    try {
        const m = await import(spec);
        console.log(label, JSON.stringify(m.default).replace(dir, '<dir>'), Object.keys(m).sort().join(','));
    } catch (e) {
        console.log(label, 'ERR', e.name, String(e.message).split(' imported from ')[0], e.code);
    }
}
console.log(require('virt:hello').named, JSON.stringify(require(dir + '/data.obj')));
for (const bad of [{}, { name: 'x' }, null]) {
    try { plugin(bad); } catch (e) { console.log(e.name, e.message); }
}
console.log(typeof plugin.clearAll, Bun.plugin === plugin);

// A specifier that names nothing: Bun's ResolveMessage.
for (const s of ['nope-pkg', './nope.js', '@scope/nope/deep', 'node:nope']) {
    for (const [how, f] of [['import', () => import(s)], ['require', async () => require(s)], ['require.resolve', async () => require.resolve(s)]]) {
        try { await f(); console.log(how, s, 'ok'); } catch (e) {
            console.log(how, s, '|', e.name, e.code, JSON.stringify(String(e.message).split(dir).join('D').replace(/ imported from .*| *- (\/|[A-Z]:\\).*/s, '')), Object.keys(e).length, e.specifier, e.importKind, e.level, e.position);
        }
    }
}
fs.rmSync(dir, { recursive: true });
