// Fetches at the same time (pechka moves all but the first to a client thread): bodies of many sizes, a streamed
// body read in pieces, an abort, a refused connection and a timeout among them. The expected output is Bun's.
import net from 'node:net';
const big = new Uint8Array(3 << 20).map((_, i) => i % 251);
const server = Bun.serve({
    port: 0,
    async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/big') return new Response(big);
        if (u.pathname === '/slow') { await Bun.sleep(300); return new Response('slow'); }
        if (u.pathname === '/echo') return new Response(await req.text());
        return new Response('n=' + u.searchParams.get('n'));
    },
});
const base = `http://127.0.0.1:${server.port}`;
// A port nothing listens on.
const closed = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
const sum = (u8) => { let x = 0; for (let i = 0; i < u8.length; i += 997) x = (x * 31 + u8[i]) % 1000003; return x; };
const out = [];
const ac = new AbortController();
const jobs = [
    ...Array.from({ length: 20 }, (_, i) => fetch(`${base}/x?n=${i}`).then((r) => r.text())),
    fetch(`${base}/big`).then((r) => r.bytes()).then((b) => `big ${b.length} ${sum(b)}`),
    fetch(`${base}/big`).then(async (r) => { let n = 0, pieces = 0; for await (const c of r.body) { n += c.length; pieces++; } return `streamed ${n} ${pieces > 0}`; }),
    fetch(`${base}/echo`, { method: 'POST', body: 'x'.repeat(100000) }).then((r) => r.text()).then((t) => `echo ${t.length}`),
    fetch(`${base}/slow`, { signal: ac.signal }).then(() => 'not aborted', (e) => `aborted ${e.name}`),
    fetch(`http://127.0.0.1:${closed}/`).then(() => 'connected', (e) => `refused ${e.code || e.name}`),
    fetch(`${base}/slow`, { signal: AbortSignal.timeout(50) }).then(() => 'no timeout', (e) => `timeout ${e.name}`),
];
setTimeout(() => ac.abort(), 20);
for (const r of await Promise.all(jobs)) out.push(r);
console.log(out.join('\n'));
// Afterwards one at a time again, and the process ends on its own.
console.log(await (await fetch(`${base}/x?n=last`)).text());
server.stop(true);
