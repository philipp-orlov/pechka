// `import source` and `import defer`, static and dynamic, and the order of modules with top-level await.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'phases-'));
const put = (name, text) => writeFileSync(join(dir, name), text);
// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
put('add.wasm', Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]));
put('source.mjs', `import source add from './add.wasm';
import path from './add.wasm';
console.log(add instanceof WebAssembly.Module, new WebAssembly.Instance(add).exports.add(1, 2), typeof path);
console.log(await import.source('./add.wasm') === add);`);
put('other.mjs', 'console.log("other ran");');
put('bad.mjs', 'import source x from "./other.mjs";');
put('unused.ts', 'import source x from "./other.mjs"; import source y from "./add.wasm"; console.log("unused is removed");');
put('leaf.mjs', 'console.log("leaf runs"); export const b = 1, a = 2;');
put('waits.mjs', 'await 0; console.log("waits runs"); export const w = 3;');
put('heavy.mjs', 'import "./leaf.mjs"; import { w } from "./waits.mjs"; console.log("heavy runs"); export { w }; export const h = 4; export default 5;');
put('cjs.cjs', 'console.log("cjs runs"); exports.c = 6;');
put('defer.mjs', `import defer * as heavy from './heavy.mjs';
import defer * as cjs from './cjs.cjs';
console.log('start', Object.prototype.toString.call(heavy), heavy.then);
console.log(heavy.h, heavy.w, heavy.default, Object.keys(heavy), 'h' in heavy, cjs.c);
const again = await import.defer('./heavy.mjs');
console.log(again === heavy);`);
put('throws.mjs', 'throw new Error("at the first use");');
put('lazy.mjs', `const ns = await import.defer('./throws.mjs');
for (let i = 0; i < 2; i++) try { ns.x; } catch (e) { console.log(e.message); }`);
// Two modules that need the same module with top-level await: both wait for it.
put('slow.mjs', 'await new Promise((r) => setTimeout(r, 5)); export const v = 7;');
put('b.mjs', 'import { v } from "./slow.mjs"; console.log("b", v);');
put('c.mjs', 'import { v } from "./slow.mjs"; console.log("c", v);');
put('a.mjs', 'import "./b.mjs"; import "./c.mjs"; console.log("a");');

const run = async (name) => {
    try { await import(join(dir, name)); } catch (e) { console.log(name, e.name, e.code, e.message.replace(/'.*\//, "'")); }
};
for (const name of ['source.mjs', 'bad.mjs', 'unused.ts', 'defer.mjs', 'lazy.mjs', 'a.mjs']) await run(name);
await import.source(join(dir, 'other.mjs')).catch((e) => console.log(e.code));
rmSync(dir, { recursive: true });
