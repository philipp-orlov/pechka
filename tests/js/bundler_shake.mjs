// Tree shaking by the module (js/bun/build.js `shake`): a module of a package with "sideEffects": false is in the
// bundle only when one of its exports is used. The expected output is Bun 1.4.5's run of each bundle, and Bun leaves
// the same modules out.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'bundler-shake-'));
const put = (name, text) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); };
put('package.json', JSON.stringify({ name: 'app', type: 'module' }));
// A package without side effects: an index of re-exports, in each of the forms.
put('node_modules/lib/package.json', JSON.stringify({ name: 'lib', type: 'module', sideEffects: false, main: 'index.js' }));
put('node_modules/lib/index.js', `
export { used } from './used.js';
export { unused } from './unused.js';
export { renamed as other } from './renamed.js';
export * from './star-used.js';
export * from './star-unused.js';
export * as group from './group.js';
export * as idle from './idle.js';
import { helper } from './helper.js';
export const local = () => helper() + ' MARK_INDEX';
`);
put('node_modules/lib/used.js', "import { dep } from './dep.js'; import { never } from './never-read.js'; export const used = () => 'used ' + dep;\n");
put('node_modules/lib/dep.js', "export const dep = 'dep';\n");
put('node_modules/lib/never-read.js', "export const never = 'MARK_NEVER_READ';\n");
put('node_modules/lib/unused.js', "export const unused = 'MARK_UNUSED';\n");
put('node_modules/lib/renamed.js', "export const renamed = 'renamed';\n");
put('node_modules/lib/star-used.js', "export const fromStar = 'from a star'; export const idleStar = 'same module';\n");
put('node_modules/lib/star-unused.js', "export const nobody = 'MARK_STAR_UNUSED';\n");
put('node_modules/lib/group.js', "export const a = 'group.a'; export const b = 'group.b';\n");
put('node_modules/lib/idle.js', "export const c = 'MARK_IDLE';\n");
put('node_modules/lib/helper.js', "export const helper = () => 'MARK_HELPER';\n");
// A namespace import: only what is read of it stays.
put('node_modules/lib/ns.js', "export { one } from './one.js'; export { two } from './two.js'; export { three } from './three.js';\n");
put('node_modules/lib/one.js', "export const one = 1;\n");
put('node_modules/lib/two.js', "export const two = 2;\n");
put('node_modules/lib/three.js', "export const three = 'MARK_THREE';\n");
// A package that does not say so: its modules run, used or not.
put('node_modules/loud/package.json', JSON.stringify({ name: 'loud', type: 'module', main: 'index.js' }));
put('node_modules/loud/index.js', "export { quiet } from './quiet.js'; export { noisy } from './noisy.js';\n");
put('node_modules/loud/quiet.js', "export const quiet = 'quiet';\n");
put('node_modules/loud/noisy.js', "console.log('noisy runs'); export const noisy = 1;\n");
// A module with side effects that a module without them imports runs only when that one does.
put('node_modules/lib/with-effect.js', "import 'loud/effect.js'; export const withEffect = 'MARK_WITH_EFFECT';\n");
put('node_modules/loud/effect.js', "console.log('MARK_EFFECT');\n");
put('node_modules/lib/all.js', "export { withEffect } from './with-effect.js'; export { one } from './one.js';\n");

put('src/named.js', `
import { used, other, fromStar, group } from 'lib';
import * as ns from 'lib/ns.js';
import { quiet } from 'loud';
import { one } from 'lib/all.js';
import 'lib/unused.js';
console.log(used(), other, fromStar, group.a, ns.one + ns.two, quiet, one);
`);
// All of a namespace: passed on, required, imported at run time.
put('src/whole.js', `
import * as ns from 'lib/ns.js';
const lazy = await import('lib/group.js');
console.log(Object.keys(ns).join(), Object.keys(lazy).join(), typeof require('lib/idle.js').c);
`);
put('src/reexport.js', "export { used } from 'lib'; export * from 'lib/ns.js';\n");
put('src/import-reexport.js', "import * as all from './reexport.js'; console.log(Object.keys(all).join(), all.used());\n");
// The keys of a namespace object are sorted, wherever the exports come from.
put('src/keys-of.js', "export const zeta = 1; export { one } from 'lib/one.js'; export * from 'lib/group.js'; export const Alpha = 2; export default 3; export function beta() {}\n");
put('src/keys.js', "import * as ns from './keys-of.js'; console.log(Object.keys(ns).join(), JSON.stringify(ns));\n");

// ---- by the statement ----
// A package that says nothing about side effects: what nothing reads of a module goes; what has an effect stays.
put('node_modules/plain/package.json', JSON.stringify({ name: 'plain', type: 'module', main: 'index.js' }));
put('node_modules/plain/index.js', `
import { helper } from './helper.js';
import { never } from './only-declares.js';
import './effect-below.js';
const table = { a: 'table.a' };
const unusedTable = { a: 'MARK_S_TABLE' };
let counter = 0;
function bump() { counter++; return counter; }
function unusedFn() { return never + 'MARK_S_FN'; }
class Unused { m() { return 'MARK_S_CLASS'; } }
class WithEffect { static { console.log('a static block runs'); } }
const made = /* @__PURE__ */ helper('MARK_S_PURE');
const called = helper('called');
export const usedConst = table.a;
export function usedFn() { return bump() + ':' + called; }
export function notImported() { return 'MARK_S_EXPORT'; }
export var late = typeof Object.create === 'function' ? 'MARK_S_COND' : null;
`);
put('node_modules/plain/helper.js', "export function helper(x) { return 'helper(' + x + ')'; }\nexport const idle = 'MARK_S_IDLE';\n");
put('node_modules/plain/only-declares.js', "export const never = 'MARK_S_ONLY_DECLARES';\nexport function f() {}\n");
// A module with nothing but declarations that leads to a module with an effect: the effect runs, in its place.
put('node_modules/plain/effect-below.js', "import './effect.js';\nexport const unusedBelow = 'MARK_S_BELOW';\n");
put('node_modules/plain/effect.js', "console.log('an effect two modules down');\n");
// `export default` of a namespace: who reads only properties of the default export uses only those.
put('node_modules/plain/all.js', "import * as all from './all-of.js';\nexport default all;\nexport * from './all-of.js';\n");
put('node_modules/plain/all-of.js', "export { one } from './one.js';\nexport { heavy } from './heavy.js';\n");
put('node_modules/plain/one.js', "export const one = () => 'one';\n");
put('node_modules/plain/heavy.js', "export const heavy = 'MARK_S_HEAVY';\n");
// What `eval` may read stays.
put('node_modules/plain/evals.js', "const hidden = 'MARK_S_EVAL';\nexport const viaEval = () => eval('hidden');\n");
put('src/statements.js', `
import { usedConst, usedFn } from 'plain';
import all from 'plain/all.js';
console.log(usedConst, usedFn(), usedFn(), all.one());
`);
put('src/evals.js', "import { viaEval } from 'plain/evals.js'; console.log(viaEval());\n");

const marks = ['MARK_INDEX', 'MARK_NEVER_READ', 'MARK_UNUSED', 'MARK_STAR_UNUSED', 'MARK_IDLE', 'MARK_HELPER', 'MARK_THREE', 'MARK_WITH_EFFECT', 'MARK_EFFECT',
    'MARK_S_TABLE', 'MARK_S_FN', 'MARK_S_CLASS', 'MARK_S_PURE', 'MARK_S_EXPORT', 'MARK_S_COND', 'MARK_S_IDLE', 'MARK_S_ONLY_DECLARES',
    'MARK_S_BELOW', 'MARK_S_HEAVY', 'MARK_S_EVAL'];
const run = (entry, ...flags) => {
    const out = join(dir, 'out-' + entry.replace(/\W/g, '_'));
    const b = spawnSync(process.execPath, ['build', entry, '--outdir', out, '--target', 'bun', ...flags], { cwd: dir, encoding: 'utf8' });
    if (b.status !== 0) return 'build failed: ' + b.stderr;
    const file = join(out, entry.replace(/^src\//, ''));
    const text = readFileSync(file, 'utf8');
    const r = spawnSync(process.execPath, [file], { cwd: dir, encoding: 'utf8' });
    return (r.stdout + r.stderr).trim() + '\n  in the bundle: ' + (marks.filter((m) => text.includes(m)).join(' ') || 'none of the marks');
};
console.log(run('src/named.js'));
console.log(run('src/named.js', '--minify'));
console.log(run('src/whole.js'));
console.log(run('src/import-reexport.js'));
console.log(run('src/keys.js'));
console.log(run('src/keys.js', '--minify'));
console.log(run('src/statements.js'));
console.log(run('src/statements.js', '--minify'));
console.log(run('src/evals.js'));
// The walk in JavaScript (taken here with NODE_PATH set) gives the same bundle as the native walk, byte for byte.
const twice = (entry, ...flags) => ['native', 'js'].map((walk) => {
    const out = join(dir, 'walk-' + walk);
    spawnSync(process.execPath, ['build', entry, '--outdir', out, '--target', 'bun', ...flags],
        { cwd: dir, encoding: 'utf8', env: walk === 'js' ? { ...process.env, NODE_PATH: join(dir, 'none') } : process.env });
    return readFileSync(join(out, entry.replace(/^src\//, '')), 'utf8');
});
for (const flags of [[], ['--minify']]) {
    for (const entry of ['src/named.js', 'src/whole.js', 'src/statements.js']) {
        const [a, b] = twice(entry, ...flags);
        if (a !== b) console.log('the two walks differ:', entry, flags.join(' '));
    }
}
console.log('the two walks: done');
rmSync(dir, { recursive: true, force: true });
