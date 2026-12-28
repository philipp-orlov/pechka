// A file with no import or export may declare `module`, `exports`, `require`, `__filename` or `__dirname` at its top level: it is an ES
// module then. A CommonJS file (by its extension, or by the "type" of its package) may not.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'own-names-'));
const write = (name, text) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const run = (...args) => {
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: dir });
    return r.stdout.trim().replaceAll('\n', ' ') + (r.stderr.includes('SyntaxError') ? 'SyntaxError' : r.stderr.trim());
};
for (const [folder, type] of [['plain', undefined], ['esm', 'module'], ['cjs', 'commonjs']]) {
    write(folder + '/package.json', JSON.stringify({ name: folder, type }));
    fs.mkdirSync(path.join(dir, folder, 'node_modules'));
    for (const ext of ['mjs', 'mts', 'js', 'ts', 'cjs', 'cts']) {
        const out = [];
        for (const [i, source] of [
            'const module = 3; console.log(module);', 'let exports = 3; console.log(exports);', 'const require = 3; console.log(require);',
            'class __filename {} console.log(typeof __filename);', 'const { a: __dirname } = { a: 3 }; console.log(__dirname);',
            'var module = 3; console.log(module);', '{ const module = 3; console.log(module); }',
        ].entries()) out.push(run(write(`${folder}/${i}.${ext}`, source)));
        console.log(folder, ext, out.join(', '));
    }
}
console.log('two', spawnSync(process.execPath, [write('plain/two.js', 'const module = 3; const module = 4;')]).status);
console.log('require is there', run(write('plain/r.mjs', "const module = 3; console.log(typeof require, require('node:path').basename(__filename));")));
console.log('-e', run('-e', 'const module = 3; console.log(module)'), 'no extension', run(write('plain/bare', 'const exports = 3; console.log(exports)')));
write('plain/dep.js', "const module = 3; console.log('dep');");
console.log('import', run(write('plain/main.mjs', "import * as dep from './dep.js'; console.log(Object.keys(dep).length);")));
console.log('require', run(write('plain/main.cjs', "console.log(Object.keys(require('./dep.js')).length);")));
// In a bundle each file has names of its own.
for (const [name, source] of [['b1.mjs', "import './dep.js'; import './own.cjs'; console.log('end');"], ['b2.js', 'const module = 3; exports.a = 1; console.log(module, exports.a);']]) {
    write('plain/own.cjs', 'const module = 4; console.log(module);');
    const file = write('plain/' + name, source), out = path.join(dir, 'plain/out', name + '.js');
    for (const minify of [[], ['--minify']]) {
        const r = spawnSync(process.execPath, ['build', file, '--target=bun', '--outfile=' + out, ...minify], { encoding: 'utf8' });
        console.log('build', name, ...minify, r.status, run(out));
    }
}
fs.rmSync(dir, { recursive: true });
