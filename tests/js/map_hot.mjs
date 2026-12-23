// Map and Set with every kind of key, hot: found, not found, deleted, long and joined strings, -0, NaN, bigint, symbols.
const sym = Symbol('s'), obj = {}, long = 'x'.repeat(100), part = 'y'.repeat(60);
const keys = ['a', 'b', '', '1', 1, -1, 0, 1.5, NaN, 2 ** 40, 10n, true, null, undefined, sym, obj, long, part + 'z'];
const m = new Map(keys.map((k, i) => [k, i])), s = new Set(keys);
const asked = [...keys, 'c', 'ab', 2, -0, 2.5, 11n, false, Symbol('s'), {}, 'x'.repeat(99) + (globalThis.no ?? 'x'), 'y'.repeat(60) + 'z', 'y'.repeat(60) + 'q', '1.5', 'NaN'];
const get = (map, k) => map.get(k), has = (map, k) => map.has(k), inSet = (set, k) => set.has(k);
const all = () => asked.map((k) => `${get(m, k)},${has(m, k)},${inSet(s, k)}`).join(' ');
const cold = all();
console.log(cold);
for (let i = 0; i < 5000; i++) if (all() !== cold) throw new Error('hot ' + i);
const joined = (n) => { let c = 0; for (let i = 0; i < n; i++) c += get(m, 'yyyyyyyyyyyyyyyyyyyy' + part.slice(20 + (i & 1)) + 'z') ?? 0; return c; };
console.log(joined(20000));
// Keys that come and go while the loop runs.
const words = Array.from({ length: 200 }, (_, i) => 'w' + (i * 7919) % 1000);
const churn = (n) => { const t = new Map(); let c = 0; for (let i = 0; i < n; i++) { const w = words[i % 200]; if (i % 3 === 0) t.delete(w); else t.set(w, (t.get(w) ?? 0) + 1); if (t.has(words[(i * 7) % 200])) c++; } return [c, t.size, [...t].slice(0, 4).join()].join(' '); };
console.log(churn(200000));
const w = new WeakMap([[obj, 'weak']]); const weak = (k) => w.get(k); let c = 0;
for (let i = 0; i < 20000; i++) c += weak(obj).length; console.log(c, weak({}));
for (let i = 0; i < 2; i++) try { console.log(get(i ? new Set() : {}, 'a')); } catch (e) { console.log(e.name); }
const same = new Map(); for (let i = 0; i < 1000; i++) same.set('k', obj).set('k', i & 1 ? obj : 5); console.log(same.get('k') === obj, same.size);
