// A vm.Script is compiled when it is made and runs as often as it is asked to; util.promisify hands on this and all arguments.
import vm from 'node:vm';
import util from 'node:util';
const t = (n, f) => { try { console.log(n, f()); } catch (e) { console.log(n, e.name); } };
for (const text of ['1 +', 'return 1', 'await 1']) t(text, () => typeof new vm.Script(text));
t('number', () => new vm.Script(5).runInThisContext());
t('none', () => new vm.Script().runInThisContext());
t('object', () => new vm.Script({ toString() { return '7'; } }).runInThisContext());
t('symbol', () => new vm.Script(Symbol('a')));
const s = new vm.Script('var cnt = (globalThis.cnt || 0) + 1; cnt');
t('again', () => [s.runInThisContext(), s.runInThisContext(), s.runInThisContext(), globalThis.cnt]);
t('function', () => { const f = new vm.Script('function ff() {} ff'); return f.runInThisContext() === f.runInThisContext(); });
t('own', () => Reflect.ownKeys(s).length);
t('contexts', () => { const c = vm.createContext({ a: 1 }), d = vm.createContext({ a: 5 }), x = new vm.Script('a += 1; var b = a * 2; b'); return [c, d, c, d, c].map((o) => x.runInContext(o)).join() + ' ' + c.a + d.a; });
t('eval', () => { let sum = 0; const at = (a) => { let b = a + 1; return eval('var d = b * 2; d + a'); }; for (let i = 0; i < 2000; i++) sum += at(i); return sum; });
t('eval names', () => [1, 2, 3].map((x) => eval('typeof late + x')).join() + (() => { var late = 1; return eval('typeof late + 0'); })());

const o = { n: 5, add(a, b, cb) { cb(null, this.n + a + b, 'second'); }, fail(cb) { cb(new Error('no')); }, count(...args) { args.pop()(null, args.length); } };
o.add2 = util.promisify(o.add); o.fail2 = util.promisify(o.fail); o.count2 = util.promisify(o.count);
console.log(await o.add2(1, 2), await o.fail2().catch((e) => e.message), await o.count2(), await o.count2(1, 2, 3), o.add2.name, o.add2.length);
console.log(await util.promisify((cb) => { cb(null, 1); cb(null, 2); })(), await util.promisify(() => { throw new Error('at once'); })().catch((e) => e.message));
