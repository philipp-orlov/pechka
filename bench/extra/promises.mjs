// Promises: each case's time per operation, after a warm-up.
// usage: pechka bench/extra/promises.mjs   (also: bun bench/extra/promises.mjs)
async function bench(name, f, N) { await f(1000); const t = performance.now(); await f(N); console.log(name.padEnd(28), ((performance.now() - t) * 1e6 / N).toFixed(0).padStart(5) + ' ns'); }
let sink;
await bench('new Promise only', async (n) => { for (let i = 0; i < n; i++) sink = new Promise((res) => { sink = res; }); }, 2e6);
await bench('new Promise+resolve+await', async (n) => { for (let i = 0; i < n; i++) await new Promise((res) => res(i)); }, 1e6);
async function leaf(x) { return x + 1; }
async function mid(x) { return await leaf(x) * 2; }
await bench('async call chain (2 deep)', async (n) => { let s = 0; for (let i = 0; i < n; i++) s += await mid(i); sink = s; }, 1e6);
await bench('await non-promise', async (n) => { let s = 0; for (let i = 0; i < n; i++) s += await i; sink = s; }, 2e6);
await bench('then chain x3', async (n) => { for (let i = 0; i < n; i += 1000) { const ps = []; for (let k = 0; k < 1000; k++) ps.push(Promise.resolve(k).then((v) => v + 1).then((v) => v * 2).then((v) => v - 1)); await Promise.all(ps); } }, 1e6);
await bench('Promise.all of 1000', async (n) => { for (let i = 0; i < n; i += 1000) { const ps = new Array(1000); for (let k = 0; k < 1000; k++) ps[k] = Promise.resolve(k); await Promise.all(ps); } }, 2e6);
await bench('withResolvers+resolve+await', async (n) => { for (let i = 0; i < n; i++) { const w = Promise.withResolvers(); w.resolve(i); await w.promise; } }, 1e6);
await bench('queueMicrotask', async (n) => { await new Promise((done) => { let k = 0; const step = () => { if (++k === n) done(); else queueMicrotask(step); }; queueMicrotask(step); }); }, 2e6);
