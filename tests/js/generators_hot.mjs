// Generators and async functions resumed in optimized code: what they hold across a stop, and what changes meanwhile.
const out = [];
const say = (...a) => out.push(a.join(' '));
const N = 20000;
let glob = 1;
class P { constructor(v) { this.v = v; this.w = 2; } }

// Integers, doubles, objects and strings across a yield; an int that overflows; a sum that turns into a double.
function* kinds(n, step) { let i = 0, d = 0.5, s = '', o = new P(1), big = 2147483000; for (; i < n; i += step) { d += i; o = new P(o.v + 1); s = 'x' + (i & 7); big += 1; yield d + o.v; if (s.length !== 2) throw s; } return [i, d, o.v, s, big]; }
{ let t = 0, r; const g = kinds(N, 1); while (!(r = g.next()).done) t += r.value; say('kinds', t, r.value); }
{ let t = 0, r; const g = kinds(100, 0.5); while (!(r = g.next()).done) t += r.value; say('kinds.5', t, r.value); }

// A property, a global and a captured variable read in the loop, changed by the caller between the steps.
function* reads(o, n) { let t = 0; for (let i = 0; i < n; i++) { const a = o.v; yield a; t += a + o.v + glob; } return t; }
{ const o = new P(3); let r, k = 0; const g = reads(o, N); while (!(r = g.next()).done) { k++; if (k % 3 === 0) o.v++; if (k % 5 === 0) glob++; if (k === 15000) o.v = 1.5; if (k === 17000) o.extra = 1; } say('reads', r.value, glob); }
{ let cap = 0; function* c(n) { for (let i = 0; i < n; i++) { cap += i; yield cap; cap -= 1; } } let t = 0; for (const x of c(N)) { t += x; cap ^= 1; } say('captured', t, cap); }

// An array that grows, and one replaced, between the steps.
function* walk(a) { let t = 0; for (let i = 0; i < a.length; i++) { t += a[i]; yield i; t += a[i]; } return t; }
{ const a = [1, 2, 3]; let r; const g = walk(a); while (!(r = g.next()).done) { if (a.length < N) a.push(a.length); if (r.value === 900) a[900] = 'z'; if (r.value === 5) a[5] = 0.25; } say('walk', String(r.value).length, String(r.value).slice(-20)); }

// What next() sends; throw() and return() into a hot generator, with finally.
function* sent() { let t = 0; for (;;) { let x; try { x = yield t; } catch (e) { t = e; continue; } finally { glob++; } t += x; } }
{ const g = sent(); g.next(); let last; for (let i = 0; i < N; i++) { last = i % 1000 === 999 ? g.throw(i) : g.next(i & 15); } say('sent', last.value, JSON.stringify(g.return(7)), JSON.stringify(g.next(1)), glob); }
function* closing(log) { let i = 0; try { while (true) yield i++; } finally { log.n += i; } }
{ const log = { n: 0 }; for (let k = 0; k < 3000; k++) for (const x of closing(log)) if (x > (k & 7)) break; say('closing', log.n); }
function* thrower(n) { let i = 0; while (true) { yield i; if (++i === n) throw new RangeError('at ' + i); } }
{ let c = 0, m = ''; for (let k = 1; k < 2000; k++) try { for (const x of thrower(k % 17 + 1)) c += x; } catch (e) { m = e.name + e.message; c++; } say('thrower', c, m); }

// Delegation, deep, with a value sent through; delegation to an array and to a plain iterator.
function* leafs(n) { let t = 0; for (let i = 0; i < n; i++) t += (yield i) | 0; return t; }
function* mid(n) { const a = yield* leafs(n); const b = yield* leafs(n >> 1); return a - b; }
function* top3(n) { let t = 0; for (let k = 0; k < 3; k++) t += yield* mid(n); return t; }
{ const g = top3(3000); let r = g.next(), c = 0; while (!r.done) { c += r.value; r = g.next(r.value & 3); } say('delegate', c, r.value); }
function* others(n) { for (let i = 0; i < n; i++) { yield* [i, i + 1]; yield* 'ab'; yield* { [Symbol.iterator]() { let k = 0; return { next: () => ({ done: k++ > 1, value: k }) }; } }; } }
{ let s = 0, t = ''; for (const x of others(2000)) typeof x === 'number' ? s += x : t = x; say('others', s, t); }
function* tree(n) { if (n) { yield* tree(n - 1); yield n; yield* tree(n - 1); } }
{ let h = 0; for (let k = 0; k < 20; k++) for (const x of tree(9)) h = (h * 31 + x) | 0; say('tree', h); }

// Many generators of one function, suspended at different places when it is optimized, then finished.
{ const gs = []; for (let i = 0; i < 300; i++) { const g = kinds(50 + i, 1); for (let k = 0; k < i % 50; k++) g.next(); gs.push(g); } let t = 0; for (const x of kinds(N, 1)) t += x; for (const g of gs) { let r; while (!(r = g.next()).done) t += r.value; t += r.value[0]; } say('many', t); }

// arguments, defaults, destructuring, closures made in the loop, a loop inside that does not stop.
function* args() { for (let i = 0; i < arguments.length; i++) { yield arguments[i]; arguments[i] = 0; } return arguments[0]; }
{ let t = 0; for (let k = 0; k < 3000; k++) for (const x of args(k, 2, 3.5)) t += x; say('args', t); }
function* defs({ a = 1, b } = {}, c = a + 1, ...rest) { yield a; yield b; yield c; yield rest.length; }
{ let t = ''; for (let k = 0; k < 3000; k++) t = [...defs({ b: k }, undefined, 1, 2)].join(); say('defs', t); }
function* closures(n) { for (let i = 0; i < n; i++) { let j = i; yield () => j++; let t = 0; for (let q = 0; q < 20; q++) t += q * j; if (t % 190) throw t; } }
{ let s = 0; for (const f of closures(N)) { f(); s += f(); } say('closures', s); }

// Iterating maps and sets that change meanwhile.
function* pairs(m) { for (const [k, v] of m) yield k + v; }
{ const m = new Map([[0, 1]]); let t = 0; for (const x of pairs(m)) { t += x; if (m.size < N) m.set(m.size, 1); if (x % 7 === 0) m.delete(x); } say('pairs', t, m.size); }

// Async functions and generators.
const tick = x => new Promise(r => queueMicrotask(() => r(x)));
async function mixed(n) { let t = 0, d = 0; for (let i = 0; i < n; i++) { const o = { i }; t += i % 97 === 0 ? await tick(i) : await i; d += o.i / 2; if (i % 501 === 500) try { await Promise.reject(new Error('r' + i)); } catch (e) { t += e.message.length; } } return [t, d]; }
async function callee(x) { if (x & 1) return x; return (await x) + 1; }
async function caller(n) { let t = 0; for (let i = 0; i < n; i++) t += await callee(i); return t; }
async function* agen(n) { let k = 0; try { for (let i = 0; i < n; i++) { k += await i; const x = yield k; if (x) k += x; } } finally { glob++; } }
async function* adel(n) { yield* agen(n); yield* [1, tick(2)]; }
const order = [];
async function inter(name, n) { for (let i = 0; i < n; i++) { order.push(name + i); await null; } }
say('mixed', await mixed(N));
say('caller', await caller(N));
{ let t = 0; for await (const x of adel(N)) t = (t + x) % 1000003; say('adel', t, glob); }
{ const g = agen(1e9); let t = 0; for (let i = 0; i < N; i++) t += (await g.next(i & 1)).value % 11; say('agen', t, JSON.stringify(await g.return(5)), glob); }
await Promise.all([inter('a', 2000), inter('b', 2000), inter('c', 1999)]);
{ let h = 0; for (const x of order) for (let i = 0; i < x.length; i++) h = (h * 31 + x.charCodeAt(i)) | 0; say('order', h, order.length); }
console.log(out.join('\n'));
