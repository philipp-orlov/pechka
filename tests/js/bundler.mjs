// Bun.build, `build` on the command line and Bun.Transpiler: what the bundles do when they run, not their text.
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'bundler-'));
const file = (name, text) => {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
};
file('src/index.ts', `
import { greet, counter, bump } from './greet';
import data from './data.json';
import * as path from 'node:path';
import def, * as all from './cycle-a.mjs';
const cjs = require('./legacy.cjs');
const lazy = await import('./lazy.js');
bump();
export const out = [greet('world'), data.n, path.basename('/a/b.txt'), cjs.value, cjs.self(), counter, def, Object.keys(all).sort().join('+'), lazy.default].join(' ');
export default 'the default';
console.log(out);
`);
file('src/greet.ts', `
export function greet(who: string): string { return \`hello \${who}\`; }
export let counter: number = 1;
export function bump(): void { counter++; }
interface Unused { a: number }
`);
file('src/data.json', '{ "n": 7, "list": [1, 2] }');
file('src/legacy.cjs', `
module.exports = { value: 'cjs', self: () => require('./legacy.cjs').value + '!' };
`);
file('src/cycle-a.mjs', `
import { b } from './cycle-b.mjs';
export function a(n) { return n ? 'a' + b(n - 1) : 'a'; }
export default a(3);
`);
file('src/cycle-b.mjs', `
import { a } from './cycle-a.mjs';
export function b(n) { return n ? 'b' + a(n - 1) : 'b'; }
`);
file('src/lazy.js', `export default 'lazy';`);
file('src/bad.js', `import x from './nope'; console.log(x);`);

// In memory, then run.
const r = await Bun.build({ entrypoints: [join(dir, 'src/index.ts')], target: 'bun' });
console.log(r.success, r.outputs.length, r.logs.length, r.outputs[0].kind, r.outputs[0].path, r.outputs[0].type);
const code = await r.outputs[0].text();
writeFileSync(join(dir, 'mem.mjs'), code);
const ns = await import(join(dir, 'mem.mjs'));
console.log(ns.out === undefined ? 'no out' : 'out ok', ns.default);

// On disk, minified, and as CommonJS.
const r2 = await Bun.build({ entrypoints: [join(dir, 'src/index.ts')], outdir: join(dir, 'out'), minify: true, target: 'bun' });
console.log(r2.success, r2.outputs.map((o) => o.path.slice(dir.length).split(sep).join('/')).join(), existsSync(join(dir, 'out/index.js')));
console.log(spawnSync(process.execPath, [join(dir, 'out/index.js')], { encoding: 'utf8' }).stdout.trim());
const r3 = await Bun.build({ entrypoints: [join(dir, 'src/greet.ts')], outdir: join(dir, 'cjs'), format: 'cjs', target: 'node' });
console.log(r3.success, typeof (await import(join(dir, 'cjs/greet.js'))).default.greet);

// Errors: thrown by default, or reported.
try {
    await Bun.build({ entrypoints: [join(dir, 'src/bad.js')] });
} catch (e) {
    console.log(e.constructor.name, e.message, e.errors.length, e.errors[0].name, e.errors[0].message);
}
const r4 = await Bun.build({ entrypoints: [join(dir, 'src/missing.js')], throw: false });
console.log(r4.success, r4.logs.length, r4.logs[0].level, r4.logs[0].message.replace(dir, '<dir>').split(sep).join('/'));

// The command line.
const cli = spawnSync(process.execPath, ['build', 'src/index.ts', '--outdir', 'cli-out', '--target', 'bun'], { cwd: dir, encoding: 'utf8' });
console.log(cli.status, cli.stdout.replace(/in \d+ms/, 'in Nms').replace(/\d+\.\d+ KB/, 'N KB'));
console.log(spawnSync(process.execPath, ['cli-out/index.js'], { cwd: dir, encoding: 'utf8' }).stdout.trim());
const bad = spawnSync(process.execPath, ['build', 'src/bad.js', '--outdir', 'x'], { cwd: dir, encoding: 'utf8' });
console.log(bad.status, bad.stderr.includes('Could not resolve: "./nope"'));

// Defines: process.env.NODE_ENV is "development" unless given; a global name replaced, a local one not.
file('src/env.js', `const out = [process.env.NODE_ENV, FLAG, BUILD.id]; function f(FLAG) { return FLAG; } console.log(out.join(' '), f('local'));`);
const r5 = await Bun.build({ entrypoints: [join(dir, 'src/env.js')], define: { FLAG: '"on"', 'BUILD.id': '42' } });
writeFileSync(join(dir, 'env.mjs'), await r5.outputs[0].text());
await import(join(dir, 'env.mjs'));
const r6 = await Bun.build({ entrypoints: [join(dir, 'src/env.js')], define: { FLAG: '1', 'BUILD.id': '2', 'process.env.NODE_ENV': '"production"' } });
writeFileSync(join(dir, 'env2.mjs'), await r6.outputs[0].text());
await import(join(dir, 'env2.mjs'));

// Bun.Transpiler: ES module text that runs; scan and scanImports.
const t = new Bun.Transpiler({ loader: 'ts' });
const js = t.transformSync('import type { T } from "y"; export const n: number = 2 ** 3; enum E { A, B } export const e = E.B;');
console.log(js.includes(': number'), js.includes('import type'));
writeFileSync(join(dir, 'tr.mjs'), js);
const tr = await import(join(dir, 'tr.mjs'));
console.log(tr.n, tr.e);
const scanned = t.scan("import { a } from 'x'; import('dyn'); export const b = 1; export default 2; export * from 'z';");
console.log(scanned.exports.join(), scanned.imports.map((i) => i.kind + ':' + i.path).join());
console.log(t.scanImports("import { a } from 'x'; import('dyn'); require('r');").map((i) => i.kind + ':' + i.path).sort().join());
console.log(await t.transform('const z: string = "s";'));

rmSync(dir, { recursive: true, force: true });
