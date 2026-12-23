// `[a, b] = [x, y]` without the array: order, defaults, targets, and a changed array iterator.
const log = (...a) => console.log(...a);
const fib = (n) => { let a = 0, b = 1; for (let i = 0; i < n; i++) [a, b] = [b, (a + b) % 1000007]; return a; };
const swap = (h, n) => { for (let i = 0; i < n; i++) { const p = i % (h.length - 1); [h[p], h[p + 1]] = [h[p + 1], h[p]]; } return h.join(); };
const more = (n) => { let s = 0; for (let i = 0; i < n; i++) { const [a, b = 5, c = 7] = [i, undefined]; let [d] = [1, 2, 3]; const [e, f] = []; s += a + b + c + d + (e === f ? 1 : 0); } return s; };
const typed = (v) => { let [x, y] = [v, v]; [x, y] = [y + 1, x]; return `${x}${y}`; };
const all = () => [fib(50), swap([1, 2, 3, 4, 5], 13), more(5), typed(1), typed('s'), typed(1.5)].join(' ');
const cold = all();
log(cold); log(fib(50000), swap([1, 2, 'x', {}, 5], 50000), more(20000)); for (let i = 0; i < 5000; i++) typed(i); log(all() === cold);
// What each side does, in order; the values are taken before any target is set.
const seen = []; const o = { get g() { seen.push('get'); return o; }, set s(v) { seen.push('set' + v); } }; const f = (x) => (seen.push('f' + x), x);
let i = 0; const arr = [0, 0, 0]; [i, arr[i]] = [2, 9]; log(i, arr.join()); [o.g.s, o.s, i] = [f(1), f(2), f(3)]; log(seen.join(' '), i);
let r = ([i, arr[0]] = [4, 5]); log(r, i, arr[0]);
try { const [q, w] = [w, 1]; log(q); } catch (e) { log(e.name); }
try { const k = 1; [i, k] = [6, 7]; } catch (e) { log(e.name, i); }
class C { #p = 1; x = 2; swap() { [this.#p, this.x] = [this.x, this.#p]; return [this.#p, this.x].join(); } } log(new C().swap());
function* gen() { let a, b; [a, b] = [yield 1, yield 2]; return a + b; } const g = gen(); g.next(); g.next(10); log(g.next(20).value);
var v1, v2; [v1, v2] = [1, 2, log('third')]; log(v1, v2); [globalThis.zz, v1] = ['z', v1 + 1]; log(zz, v1);
// Another iterator: the loop that runs then takes it at once.
const next = Object.getPrototypeOf([][Symbol.iterator]()), own = next.next; let steps = 0;
const patched = (n) => { let a = 1, b = 2; for (let i = 0; i < n; i++) { [a, b] = [b, a]; if (i === n - 5) next.next = function () { steps++; return own.call(this); }; } return a + ',' + b; };
log(patched(20001), steps); next.next = own; log(patched(100), steps); next.next = own;
const iter = Array.prototype[Symbol.iterator]; Array.prototype[Symbol.iterator] = function* () { yield 'p'; yield 'q'; };
{ const [a, b] = [1, 2]; log(a + b, typed(3)); } Array.prototype[Symbol.iterator] = iter; log(all() === cold);
export {};
