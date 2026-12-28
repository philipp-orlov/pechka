// Many modules at once: they are read and parsed by other threads before the program comes to them, and nothing of that shows.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ahead-')));
const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
};
const run = (title, main, files = {}) => {
    const dir = title.replace(/\W+/g, '-');
    for (const [name, text] of Object.entries(files)) write(`${dir}/${name}`, text);
    write(`${dir}/main.js`, main);
    // (The files are older than the program: a new one is left to the program's own thread.)
    Bun.sleepSync(60);
    const r = spawnSync(process.execPath, [join(root, dir, 'main.js')], { encoding: 'utf8', cwd: join(root, dir) });
    const clean = (s) => s.split(join(root, dir)).join('<dir>');
    console.log(`== ${title}: ${r.status}`);
    if (r.stdout) console.log(clean(r.stdout).trimEnd());
    const error = clean(r.stderr).split('\n').find((l) => /^\w*error: |^\w*Error: /.test(l));
    if (error) console.log(error);
};
const say = (text) => `console.log(${JSON.stringify(text)});\n`;

const many = {}, list = [];
for (let i = 0; i < 120; i++) {
    many[`deep/m${i}.js`] = `const next = ${i % 10 ? 'null' : `require('./sub${i}/index')`};\nconst f${i} = (x) => x + ${i};\nmodule.exports = { f: f${i}, file: __filename.slice(__dirname.length + 1), next };\n`;
    if (i % 10 === 0) many[`deep/sub${i}/index.js`] = `const up = require('../m${(i + 1) % 120}');\nexports.up = up.file;\nexports.text = String(up.f);\n`;
    list.push(`require('./deep/m${i}${i % 3 ? '' : '.js'}')`);
}
run('many', `const all = [${list.join(', ')}];\nconsole.log(all.length, all.reduce((s, m) => s + m.f(1), 0), all[10].file, all[10].next.up, all[0].next.text);`, many);

run('names', `for (const m of [require('./a'), require('./b.js'), require('./c'), require('./folder'), require('./folder/'), require('./own'), require('./lib.v2'),
    require('./data'), require('./both'), require('./sub/../a'), require('./é')]) console.log(JSON.stringify(m.default ?? m));
for (const name of ['./none', './folder/none.js', './a/b', 'no-such-package', './data.txt/x']) try { require(name); } catch (e) { console.log(e.code, e.message.split('\\n')[0]); }`, {
    'a.js': 'module.exports = "a.js";', 'b.ts': 'const b: string = "b.ts"; export default b;', 'c.cjs': 'module.exports = "c.cjs";',
    'folder/index.js': 'module.exports = "folder/index.js";', 'own/package.json': '{"main": "lib/start"}', 'own/lib/start.js': 'module.exports = "own/lib/start.js";',
    'own/index.js': 'module.exports = "wrong";', 'lib.v2/index.js': 'module.exports = "lib.v2/index.js";', 'data.json': '{"data": [1, 2]}',
    'both.ts': 'module.exports = "both.ts";', 'both.js': 'module.exports = "both.js";', 'é.js': 'module.exports = "é.js ünï 💚";', 'data.txt': 'text',
    'node_modules/one/index.js': '',  // (with no such folder Bun asks the registry)
});

run('made while it loads', `const fs = require('fs'), path = require('path');
require('./first'); require('./second');
fs.writeFileSync(path.join(__dirname, 'made.js'), 'module.exports = "made";');
fs.writeFileSync(path.join(__dirname, 'changed.js'), 'module.exports = "after!";');
fs.rmSync(path.join(__dirname, 'gone.js'));
console.log(require('./made'), require('./changed'));
try { require('./gone'); } catch (e) { console.log(e.code); }
fs.mkdirSync(path.join(__dirname, 'node_modules/late'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'node_modules/late/index.js'), 'module.exports = "late";');
console.log(require('late'));
try { require('./new'); } catch (e) { console.log(e.code); }
fs.writeFileSync(path.join(__dirname, 'new.js'), 'module.exports = "new";');
console.log(require('./new'));
fs.writeFileSync(path.join(__dirname, 'first.js'), 'module.exports = "first again";');
delete require.cache[require.resolve('./first')];
console.log(require('./first'));`, { 'first.js': 'require("./changed.js.txt.js");', 'changed.js.txt.js': '', 'second.js': say('second'), 'changed.js': 'module.exports = "before";', 'gone.js': 'module.exports = "gone";', 'node_modules/early/index.js': '' });

run('errors nobody meets', `require('./a'); if (process.argv.length > 9) { require('./broken'); require('./missing'); } console.log('fine');`, { 'a.js': '', 'broken.js': 'let let = ;' });
run('a syntax error', `require('./a'); try { require('./broken'); } catch { console.log('caught'); } require('./b');`, { 'a.js': say('a'), 'broken.js': 'const x = 1;\nconst x = 2;\n', 'b.js': say('b') });
run('an error thrown', `require('./a'); require('./thrower'); require('./b');`, { 'a.js': say('a'), 'thrower.js': '\n\n  throw new TypeError("thrown");', 'b.js': say('b') });
run('an exit', `require('./a'); require('./exits'); require('./b');`, { 'a.js': say('a'), 'exits.js': 'process.exit(7);', 'b.js': say('b') });
run('a cycle', `const a = require('./a'), b = require('./b'); console.log(a.done, b.done, a.seen, b.seen);`, {
    'a.js': 'exports.done = false; const b = require("./b"); exports.seen = b.done; exports.done = true;',
    'b.js': 'exports.done = false; const a = require("./a"); exports.seen = a.done; exports.done = true;',
});
run('where', `const { here } = require('./a'); require('./b'); console.log(here());`, {
    'a.js': '\n\nexports.here = function () {\n    return new Error("x").stack.split("\\n")[1].replace(/^.*\\//, "").replace(")", "");\n};\n', 'b.js': '',
});
run('texts', `for (const n of ['bom', 'shebang', 'crlf', 'glob', 'macro', 'sloppy', 'jsx']) console.log(n, JSON.stringify(require('./' + n)));
require('./bom'); require('./shebang'); require('./crlf'); require('./glob'); require('./macro'); require('./sloppy');`, {
    'bom.js': '\ufeffmodule.exports = "after the mark";', 'shebang.js': '#!/usr/bin/env node\nmodule.exports = "after the line";', 'crlf.js': 'module.exports = `a\r\nb`;\r\n',
    'glob.js': 'const glob = 1; module.exports = { glob };', 'macro.js': 'module.exports = ["macro", \'macro\'];', 'sloppy.js': 'with ({ v: 1 }) { module.exports = [v, 010, (function () { return typeof this; })()]; }',
    'jsx.js': 'const h = 1; module.exports = [h < 2, h > 0];',
});
run('modules', `import a, { count, more } from './a.mjs'; import * as b from './b.js'; import data from './data.json'; import { name } from './c.cjs'; 
more(); console.log(a, count, Object.keys(b).join(), b.from, data.x, name, import.meta.url.endsWith('main.js'));`, {
    'a.mjs': 'export let count = 1; export const more = () => { count++; }; export default "default of a";', 'b.js': 'export * from "./d.js"; export const own = 1;',
    'd.js': 'export const from = "d.js"; export default 5;', 'c.cjs': 'exports.name = "c.cjs";', 'data.json': '{"x": 3}',
});
write('links/real/index.js', 'module.exports = [__filename, require("./part")];');
write('links/real/part.js', 'module.exports = __filename;');
symlinkSync(join(root, 'links/real'), join(root, 'links/folder'));
symlinkSync(join(root, 'links/real/part.js'), join(root, 'links/file.js'));
run('links', `console.log(require('./folder').join()); console.log(require('./file')); console.log(require('./real') === require('./folder'));`);
run('packages', `console.log(require('one'), require('two/feature'), require('@scope/three'), require('./a'));`, {
    'node_modules/one/package.json': '{"main": "./lib"}', 'node_modules/one/lib/index.js': 'module.exports = ["one", require("four"), require("path").sep];',
    'node_modules/one/node_modules/four/index.js': 'module.exports = "one\'s four";', 'node_modules/four/index.js': 'module.exports = "four";',
    'node_modules/two/package.json': '{"exports": {"./feature": {"import": "./i.mjs", "require": "./r.js"}}}', 'node_modules/two/r.js': 'module.exports = "two by require";',
    'node_modules/@scope/three/index.js': 'module.exports = "three";', 'a.js': 'module.exports = require("four");',
});
run('the cache', `const fs = require('fs'), path = require('path'), file = require.resolve('./a');
const first = require('./a');
console.log(require.cache[file].exports === first, require('./a') === first);
fs.writeFileSync(file, 'module.exports = 2;');
delete require.cache[file];
console.log(require('./a'), module.children.length);
require.cache[file].exports = 'set';
console.log(require('./a'));
require.cache[file] = { exports: 'made up' };
console.log(require('./a'));
(async () => {
    delete require.cache[file];
    console.log((await import('./a.js')).default, require('./a'));
})();`, { 'a.js': 'module.exports = 1;', 'node_modules/one/index.js': '' });
run('a worker', `const { Worker, isMainThread, parentPort } = require('worker_threads'); const all = [require('./a'), require('./b'), require('./c')].join();
if (isMainThread) new Worker(__filename).on('message', (m) => console.log(all, m)); else parentPort.postMessage('worker ' + all);`, {
    'a.js': 'module.exports = 1;', 'b.js': 'module.exports = 2;', 'c.js': 'module.exports = 3;',
});
rmSync(root, { recursive: true });
