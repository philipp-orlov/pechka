// The bundler's module graph walked in native code (src/native/bundle_graph.cpp) against what it must give: the
// expected output is Bun 1.3.0's run of each bundle. Package exports with conditions and patterns, `imports` (#),
// main and module fields, `./x.js` for `./x.ts`, index files, JSON, a builtin, an external, require() and import(),
// a template literal with a line break, JSX with a tsconfig, and a graph that does not resolve (the JavaScript walk
// reports it).
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'bundler-graph-'));
const put = (name, text) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); };
put('package.json', JSON.stringify({ name: 'app', type: 'module', imports: { '#util': './src/util.ts' } }));
put('tsconfig.json', '{ /* a comment */ "compilerOptions": { "jsx": "react", "jsxFactory": "h", }, }');
put('src/index.ts', `
import { util } from '#util';
import cond from 'cond';
import legacy from 'legacy';
import data from './data.json';
import { posix } from 'node:path';
import { view } from './view.jsx';
import ext from 'outside';
const lazy = await import('./lazy.js');
const req = (await import('./cjs.cjs')).default;
console.log(util(), cond, legacy, data.n, posix.join('a', 'b'), view(), typeof ext, lazy.lazy, req.r, String.raw\`x
y\`.length);
`);
put('src/util.ts', 'export const util = (): string => "util";\n');
put('src/lazy.ts', 'export const lazy = "lazy (a .ts for ./lazy.js)";\n');
put('src/cjs.cjs', 'module.exports = { r: require("./dir").d };\n');
put('src/dir/index.js', 'exports.d = "index of a directory";\n');
put('src/data.json', '{ "n": 42 }\n');
put('src/view.jsx', 'const h = (t, p, ...c) => t + ":" + c.join(""); export const view = () => <b>jsx</b>;\n');
put('node_modules/cond/package.json', JSON.stringify({ name: 'cond', exports: { '.': { bun: './bun.js', import: './esm.js', default: './cjs.js' }, './sub/*': './lib/*.js' } }));
put('node_modules/cond/bun.js', 'export default "cond for bun";\n');
put('node_modules/cond/esm.js', 'export default "cond for import";\n');
put('node_modules/cond/lib/x.js', 'export const sub = "pattern";\n');
put('node_modules/cond/lib/sub.js', 'export { sub } from "./x.js";\n');
put('node_modules/legacy/package.json', JSON.stringify({ name: 'legacy', main: 'main.js', module: 'mod.js' }));
put('node_modules/legacy/mod.js', 'export default "module field";\n');
put('node_modules/legacy/main.js', 'module.exports = "main field";\n');
put('src/index2.ts', "import { sub } from 'cond/sub/sub';\nconsole.log(sub);\n");
put('src/bad.ts', "import 'missing-package';\n");

const run = (entry, ...flags) => {
    const out = join(dir, 'out-' + entry.replace(/\W/g, '_'));
    const b = spawnSync(process.execPath, ['build', entry, '--outdir', out, '--target', 'bun', '--external', 'outside', ...flags], { cwd: dir, encoding: 'utf8' });
    if (b.status !== 0) return 'build failed' + (/missing-package/.test(b.stderr + b.stdout) ? ', missing-package named' : '');
    const file = join(out, entry.replace(/^src\//, '').replace(/\.ts$/, '.js'));
    put('node_modules/outside/index.js', 'module.exports = {};');
    const r = spawnSync(process.execPath, [file], { cwd: dir, encoding: 'utf8' });
    return (r.stdout + r.stderr).trim();
};
console.log(run('src/index.ts'));
console.log(run('src/index.ts', '--minify'));
console.log(run('src/index2.ts'));
console.log(run('src/bad.ts'));
rmSync(dir, { recursive: true, force: true });
