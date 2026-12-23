// Loops in async functions and async generators: hot enough for the optimizing tier, entered again after each await, and
// left by an await, a throw, a break and a return.
const tick = () => new Promise((r) => setImmediate(r));
const out = (name, v) => console.log(name, v);

async function never(n) { let s = 0; for (let i = 0; i < n; i++) s = (s * 31 + i) | 0; return s; }
out('never waits', await never(200000));
async function outer(n, k) { let s = 0, t = ''; const seen = []; for (let r = 0; r < n; r++) { const v = await r; for (let i = 0; i < k; i++) { s += i * v; if (i === k - 1) seen.push(s & 7); } t += seen[r]; } return [s, t.length, t.slice(-20)]; }
out('waits between', await outer(400, 300));
async function sometimes(n) { let s = 0, waits = 0; for (let i = 0; i < n; i++) { s += i % 3.5; if (i % 5000 === 4999) { const x = await Promise.resolve(i); waits++; s -= x; } } return [s, waits]; }
out('waits inside', await sometimes(60000));
async function fails(n, at) {
    const log = []; let i = 0, s = 0;
    for (let r = 0; r < 4; r++) {
        try { for (i = 0; i < n; i++) { s += i; if (i === at + r) throw new RangeError('at ' + i); } log.push('end'); }
        catch (e) { log.push(e.message, i); await null; }
        finally { log.push(s); s = 0; }
    }
    return log.join();
}
out('throws', await fails(20000, 15000));
async function rejected(n) { let caught = 0, s = 0; for (let r = 0; r < n; r++) { try { for (let i = 0; i < 200; i++) s += i & r; await Promise.reject(new Error('no ' + r)); s = -1; } catch (e) { caught += e.message.length; } } return [caught, s]; }
out('rejected', await rejected(300));
async function closures(n) { const fns = []; let sum = 0; for (let r = 0; r < n; r++) { let c = r; for (let i = 0; i < 100; i++) { c += i; if (i === 50) { const at = c; fns.push(() => (sum += at, c++)); } } await null; } for (const f of fns) f(); return [sum, fns.length, fns[3](), fns[3]()]; }
out('closures', await closures(300));
async function leave(rows) { found: for (let r = 0; ; r++) { await null; for (let i = 0; i < 500; i++) { if (i > 400 && r % 2) continue found; if (r === rows && i === 123) break found; } if (r > 1000) return 'no'; } for (let i = 0; ; i++) if (i * i > 1e8) return i; }
out('break', await leave(200));
class Box { constructor() { this.n = 1; this.list = [1, 2.5, 'x', null]; } async add(n, ...more) { for (let r = 0; r < 50; r++) { for (let i = 0; i < n; i++) { this.n += more[i % more.length]; const v = this.list[i & 3]; if (typeof v === 'string') this.n -= 1; } await tick(); } return this.n + arguments.length; } }
out('this', await new Box().add(400, 1, 2, 0.5));
async function* gen(n) { let s = 0; for (let r = 0; r < n; r++) { for (let i = 0; i < 300; i++) s += i ^ r; const x = yield s; if (x) s = x; await null; for (const c of 'abcdef'.repeat(20)) s += c.charCodeAt(0) & 1; } return s; }
{ let s = 0, g = gen(200); for await (const v of g) s += v; out('async generator', s); g = gen(50); await g.next(); out('sent', [(await g.next(5)).value, (await g.return(9)).value, (await g.next()).done]); }
async function kinds(n) { let x = 0, k = 0; for (let r = 0; r < n; r++) { x = r === n - 1 ? 'text' : r > n / 2 ? 0.5 : 1; for (let i = 0; i < 200; i++) k = i & 1 ? x + i : k; await null; } return k; }
out('kinds', await kinds(200));
async function big(n) { const a = new Float64Array(64), b = {}; for (let r = 0; r < n; r++) { for (let i = 0; i < 64; i++) a[i] += Math.sqrt(i + r); if (r % 7 === 0) await null; b['k' + (r % 5)] = a[r & 63]; for (const k in b) if (b[k] > 1e6) return k; } return a.reduce((p, c) => p + c).toFixed(6); }
out('typed array', await big(3000));
out('together', (await Promise.all(Array.from({ length: 20 }, (_, i) => outer(20 + i, 100)))).map((r) => r[0]).join());
