// Array push and pop of every kind of value in hot code, with frees and scans between: the optimized code takes a cell out of
// an array in place. The expected output is the one of Bun 1.5.0.
function run(n, make) { const a = []; let h = 0; for (let i = 0; i < n; i++) { a.push(make(i)); a.push(make(i + 1)); const x = a.pop(); h = (h * 31 + key(x)) | 0; if (a.length > 40) while (a.length > 3) h = (h * 31 + key(a.pop())) | 0; } return h + ':' + a.length + ':' + a.map(key).join(); }
function key(x) { return typeof x === 'object' && x !== null ? (x.v === undefined ? x.length : x.v) : typeof x === 'string' ? x.length : typeof x === 'function' ? x() : typeof x === 'symbol' ? 5 : typeof x === 'bigint' ? Number(x & 1023n) : x === undefined ? 7 : +x | 0; }
const shared = { v: 9 }, sym = Symbol('s');
const kinds = { fresh: (i) => ({ v: i }), shared: () => shared, str: (i) => 's' + i, lit: () => 'abc', arr: (i) => [i, i], fn: (i) => () => i, sym: () => sym, big: (i) => BigInt(i) * 7n, und: () => undefined, mixed: (i) => i % 5 === 0 ? { v: i } : i % 5 === 1 ? i : i % 5 === 2 ? i + .5 : i % 5 === 3 ? 'x' + i : null };
for (const k in kinds) { const f = new Function('run', 'key', 'make', 'return (' + run.toString() + ')(60000, make)'); console.log(k, f(run, key, kinds[k])); }
// the value outlives the array and what it was the last holder of
function keep(n) { const out = []; for (let i = 0; i < n; i++) { const a = [{ v: { v: i } }, { v: { v: -i } }]; const p = a.pop(); a.length = 0; const q = p.v; if (i % 1000 === 0) out.push(q); for (let k = 0; k < 3; k++) ({ v: k }); } let s = 0; for (const q of out) s += q.v; return s; }
console.log(keep(200000));
function twice(n) { let s = 0; for (let i = 0; i < n; i++) { const o = { v: i }, a = [o, o]; const x = a.pop(), y = a.pop(); s += x === y && x.v === i ? 1 : 0; } return s; }
console.log(twice(200000));
