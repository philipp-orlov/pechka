// forEach, map, filter, reduce and findIndex over arrays of 2 to 4096 numbers: ns for one call (best of 4 rounds).
// Run with pechka, Bun or libscript's tool.
const now = () => performance.now();
const mk = n => { const a = []; for (let i = 0; i < n; i++) a.push(i * 3); return a; };
const out = [];
for (const len of [2, 4, 8, 12, 16, 32, 64, 256, 4096]) { const arr = mk(len); const reps = Math.max(2000, Math.floor(3200000 / len));
  const B = { forEach: n => { let x = 0; for (let i = 0; i < n; i++) arr.forEach(v => { x += v; }); return x; }, map: n => { let x = 0; for (let i = 0; i < n; i++) x += arr.map(v => v + 1).length; return x; }, filter: n => { let x = 0; for (let i = 0; i < n; i++) x += arr.filter(v => v & 1).length; return x; }, reduce: n => { let x = 0; for (let i = 0; i < n; i++) x += arr.reduce((p, q) => p + q, 0); return x; }, find: n => { let x = 0; for (let i = 0; i < n; i++) x += arr.findIndex(v => v < 0); return x; } };
  for (const k in B) { const f = B[k]; f(Math.floor(reps / 10)); let best = 1e9; for (let r = 0; r < 4; r++) { const t = now(); f(reps); const d = (now() - t) * 1e6 / reps; if (d < best) best = d; } out.push(k + ' ' + len + '\t' + best.toFixed(1)); } }
console.log(out.join('\n'));