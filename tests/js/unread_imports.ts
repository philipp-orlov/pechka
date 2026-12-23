// Imports in TypeScript whose names no code reads are types: they go, and so does a module only they ask for.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'unread-'));
const run = async (name: string, text: string) => {
    writeFileSync(join(dir, name + '.mjs'), `console.log("${name} is loaded"); export default 1; export const U = 2;`);
    writeFileSync(join(dir, name + '.ts'), text.replaceAll('@', `./${name}.mjs`));
    await import(join(dir, name + '.ts'));
};
await run('type_only', 'import x, { T, U } from "@"; import * as n from "@"; let a: T; type Q = typeof U; const q = 1 as any as n.V;');
await run('inline_type', 'import { type T } from "@";');
await run('no_file', 'import { T } from "./missing"; let a: T;');
await run('unread_script', 'import x from "@"; import "@";');
await run('empty', 'import {} from "@";');
await run('star', 'import x from "@"; export * from "@";');
await run('passed_on', 'import { U } from "@"; export { U };');
await run('default_export', 'import { U } from "@"; export default U;');
await run('shorthand', 'import { T, U } from "@"; console.log({ U });');
await run('in_a_function', 'import { T, U } from "@"; const f = (n: T = U) => `${U}`; console.log(f());');
await run('in_an_enum', 'import { U } from "@"; enum E { A = U } console.log(E.A);');
await run('in_a_class', 'import { U } from "@"; class A { [U] = 1; } console.log(Object.keys(new A()));');
rmSync(dir, { recursive: true });

const source = 'import x, { a, type T } from "a"; import { y } from "b"; import "c"; import { type U } from "f"; y();';
for (const trimUnusedImports of [undefined, true]) {
    const t = new Bun.Transpiler({ loader: 'ts', trimUnusedImports });
    console.log(t.scanImports(source).map((i) => i.path).join(), t.transformSync(source).includes('{ a }'));
}
console.log(new Bun.Transpiler({ loader: 'js', trimUnusedImports: true }).transformSync('import x from "a"; import { y } from "b"; y();').includes('"a"'));
