// Macros: a call of a function imported with { type: "macro" } is run when the file loads; its result is a literal there.
import { ver, later, resp, txt, undef, count, ident as same } from "./fixtures/macros/m.ts" with { type: "macro" };
import def from "./fixtures/macros/m.ts" with { type: 'macro' };
import * as ns from "./fixtures/macros/m.ts" with { type: "macro" };
console.log(ver(3), later(), resp(), txt(), undef(), def());
console.log(count(), count(), ns.count());
console.log(same({ a: [1, "two"], b: null }), same(`tpl`), same(1 + 2), same("a)b"), same(/* ) */ [1, (2)]));
// The import is no binding, and a call in a string or a comment is not a call: ver(1)
console.log(typeof ver, "ver(2)", typeof ns);
const o = { ver: (n) => 'method ' + n };
console.log(o.ver(4));
for (const file of ['fn', 'boom', 'big', 'alias']) {
    try { await import('./fixtures/macros/' + file + '.ts'); } catch (e) { console.log(file, e.message); }
}
// Bun.registerMacro: the checks of the hook Bun's transpiler calls.
const t = (label, f) => { try { console.log(label, '=>', f()); } catch (e) { console.log(label, 'THROW', e.constructor.name, e.code, e.message); } };
console.log(Bun.registerMacro.name, Bun.registerMacro.length);
t('()', () => Bun.registerMacro()); t('(1)', () => Bun.registerMacro(1)); t('(1,fn)', () => Bun.registerMacro(1, () => {})); t('(0,fn)', () => Bun.registerMacro(0, () => {}));
t('(NaN,fn)', () => Bun.registerMacro(NaN, () => {})); t('("1",fn)', () => Bun.registerMacro('1', () => {})); t('(1.5,fn)', () => Bun.registerMacro(1.5, () => {})); t('(1,{})', () => Bun.registerMacro(1, {}));
