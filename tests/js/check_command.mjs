// `check`, and `--check` of run, test, build and Bun.build.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-')));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const env = { PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH, TMPDIR: process.env.TMPDIR };
const tidy = (text) => text.replaceAll(dir + path.sep, '<dir>/').replace(/\[[\d.]+m?s\]/g, '[time]').trimEnd();
function run(cwd, args, more) {
    const r = spawnSync(process.execPath, args, { cwd: path.join(dir, cwd), encoding: 'utf8', env: { ...env, ...more?.env }, input: more?.input ?? '' });
    console.log(`$ ${args.join(' ')} -> ${r.status}`);
    for (const text of [r.stdout, r.stderr]) if (text) console.log(tidy(text));
}

put('a/tsconfig.json', '{ "compilerOptions": { "types": [], "lib": ["esnext", "dom"], "allowImportingTsExtensions": true, "noEmit": true }, "include": ["*.ts"] }');
put('a/package.json', '{ "scripts": { "hello": "echo hello" } }');
put('a/greet.ts', 'export function greet(user: { name?: string; age: number }) { return user.age; }\n');
put('a/bad.ts', 'import { greet } from "./greet.ts";\nconsole.log(greet({ age: "36" }));\n');
put('a/good.ts', 'import { greet } from "./greet.ts";\nconsole.log(greet({ age: 36 }));\n');
put('a/script', '#!/usr/bin/env bun\nconst n: number = 1;\nconsole.log("script", n);\n');
put('a/page.html', '<script type="module" src="./bad.ts"></script>');
put('a/x.test.js', 'import { test } from "bun:test";\nimport "./bad.ts";\ntest("t", () => {});\n');
put('b/package.json', '{ "scripts": { "check": "pechka check --pretty false", "hi": "echo hi" } }');
put('b/index.ts', 'export const s: string = 1;\n');
put('c/web/tsconfig.json', '{}');
put('d/tsconfig.json', '{ "compilerOptions": { "types": [], "noEmit": true } }');
put('d/one.ts', '\n// two\n\n// four\nexport const s: string = 1;\n  \n// seven\n// eight\n');
put('d/many.ts', 'export const n = [\n' + '  1 as string,\n'.repeat(51) + '];\n');
put('e/node_modules/@scope/names/index.d.ts', 'declare const scoped: number;\n');
put('e/index.ts', 'export const s: string = scoped;\n');
put('e/args', '--pretty false "index.ts"\n');

run('a', ['check']);
run('a', ['check', 'good.ts']);
run('a', ['check', '--target', 'es1']);
run('a', ['check', 'bad.ts', '--pretty']);
run('a', ['check', 'bad.ts'], { env: { AGENT: '1' } });
run('a', ['check', 'bad.ts'], { env: { GITHUB_ACTIONS: 'true' } });
for (const args of [['good.ts'], ['bad.ts'], ['run', 'good.ts'], ['script'], ['page.html'], ['run', 'hello']]) run('a', ['--check', ...args]);
run('a', ['run', '--check', 'bad.ts']);
run('a', ['--check', '-e', 'const n: string = 1; console.log(n)']);
run('a', ['--check', '-p', 'const n: number = 1; n']);
run('a', ['--check', '-'], { input: 'const n: string = 1;' });
run('a', ['-'], { input: 'const n: string = 1 as any; console.log(n)' });
run('a', ['test', '--check', 'x.test.js']);
run('a', ['build', '--check', 'bad.ts', '--outdir', 'out']);
console.log(fs.existsSync(path.join(dir, 'a/out')));
run('b', ['check']);
run('b', ['run', 'check']);
run('b', ['check', '--no-script', 'index.ts']);
run('c', ['check']);
run('d', ['check'], { env: { AGENT: '1' } });
run('d', ['check', '--pretty']);
run('d', ['check', '--pretty', 'one.ts']);
run('e', ['check', '--types', '@scope/names', 'index.ts', '--typeRoots', 'node_modules']);
run('e', ['check', '--types', '@scope/names', '@args']);

const entrypoints = [path.join(dir, 'a/bad.ts')];
const result = await Bun.build({ entrypoints, check: true, throw: false });
console.log(result.success, result.outputs.length);
for (const log of result.logs) console.log(log.name, log.level, tidy(log.position.file), log.position.line, log.position.column, log.message, log.notes.map((n) => n.level + ' ' + n.message));
try { await Bun.build({ entrypoints, check: {} }); } catch (e) { console.log(e.name, e.message, e.errors.length); }
console.log((await Bun.build({ entrypoints: [path.join(dir, 'a/good.ts')], check: true })).success, process.versions.typescript);
