// The memory soak of the server paths (match-bun.md T15-03, short form): Bun.serve with text, JSON and binary
// routes, fetch (one at a time and ten at a time, bodies of many sizes), a WebSocket echo and a worker round trip, in
// rounds. After the warm-up (the first quarter of the rounds) the engine's heap and the resident size without the
// compiled code must not grow. The compiled code is shown apart: the engine compiles what becomes hot for some
// minutes, and its pages are mapped twice (to write and to run), so the resident size counts them twice.
// usage: pechka tests/soak/soak_serve.mjs [rounds] [requests per round]
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';

const rounds = Number(process.argv[2] || 30), perRound = Number(process.argv[3] || 6000);
const sizes = [0, 10, 100, 1000, 4000, 16000, 70000, 300000];
const blobs = sizes.map((n) => new Uint8Array(n).fill(65));
const server = Bun.serve({
    port: 0,
    routes: { '/static': new Response('static text') },
    async fetch(req, s) {
        const url = new URL(req.url);
        if (url.pathname === '/ws') return s.upgrade(req) ? undefined : new Response('no', { status: 400 });
        if (url.pathname === '/json') return Response.json({ path: url.pathname, q: url.searchParams.get('q'), list: [1, 2, 3], when: 'now' });
        if (url.pathname === '/echo') return new Response(await req.arrayBuffer(), { headers: { 'x-len': req.headers.get('content-length') } });
        if (url.pathname.startsWith('/bytes/')) return new Response(blobs[Number(url.pathname.slice(7))]);
        return new Response('hello ' + url.pathname);
    },
    websocket: { message(ws, m) { ws.send(m); } },
});
const base = `http://127.0.0.1:${server.port}`;
const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
await new Promise((ok) => { ws.onopen = ok; });
const wsRound = (n) => new Promise((done) => {
    let left = n;
    ws.onmessage = () => { if (--left === 0) done(); else ws.send('m'.repeat(1 + (left * 37) % 3000)); };
    ws.send('first');
});
const worker = new Worker('const { parentPort } = require("worker_threads"); parentPort.on("message", (m) => parentPort.postMessage({ n: m.n + 1, text: m.text, list: m.list }));', { eval: true });
const workerRound = (n) => new Promise((done) => {
    let left = n;
    worker.removeAllListeners('message');
    worker.on('message', (m) => { if (--left === 0) done(); else worker.postMessage(m); });
    worker.postMessage({ n: 0, text: 'x'.repeat(200), list: [1, 2, 3, { deep: true }] });
});

async function round(i) {
    let bytes = 0;
    for (let k = 0; k < perRound; k++) {
        const pick = (i * 7 + k) % 6;
        if (pick === 0) bytes += (await (await fetch(`${base}/x${k % 50}`)).text()).length;
        else if (pick === 1) bytes += JSON.stringify(await (await fetch(`${base}/json?q=${k}`)).json()).length;
        else if (pick === 2) bytes += (await (await fetch(`${base}/bytes/${k % sizes.length}`)).arrayBuffer()).byteLength;
        else if (pick === 3) bytes += (await (await fetch(`${base}/echo`, { method: 'POST', body: blobs[(k >> 3) % 6] })).bytes()).length;
        else if (pick === 4) bytes += (await (await fetch(`${base}/static`)).text()).length;
        else {
            const rs = await Promise.all(Array.from({ length: 10 }, (_, j) => fetch(`${base}/bytes/${(k + j) % 5}`).then((r) => r.text())));
            bytes += rs.length;
        }
    }
    await wsRound(perRound >> 2);
    await workerRound(perRound >> 2);
    return bytes;
}

const mb = (n) => (n / 1048576).toFixed(1).padStart(7);
/// The resident bytes of the engine's compiled code (one of its two mappings), 0 where /proc has no smaps.
function codeBytes() {
    let text;
    try { text = fs.readFileSync('/proc/self/smaps', 'utf8'); } catch { return 0; }
    let inCode = false, kb = 0;
    for (const line of text.split('\n')) {
        if (/^[0-9a-f]+-[0-9a-f]+ /.test(line)) inCode = / r-x. .*script-vm-code/.test(line);
        else if (inCode && line.startsWith('Rss:')) kb += Number(/(\d+)/.exec(line)[1]);
    }
    return kb * 1024;
}
const warmUp = Math.max(Math.min(5, rounds - 1), rounds >> 2);
let mark = null, last = null, worst = 0;
for (let i = 1; i <= rounds; i++) {
    await round(i);
    Bun.gc(true);
    await new Promise((r) => setTimeout(r, 300));  // idle large blocks give their pages back
    const m = process.memoryUsage();
    m.code = codeBytes();
    m.data = m.rss - 2 * m.code;
    console.log(`round ${String(i).padStart(3)}  rss ${mb(m.rss)} MB  without code ${mb(m.data)} MB  heap ${mb(m.heapUsed)} MB  c++ in use ${mb(m.external)} MB  code ${mb(m.code)} MB`);
    if (i === warmUp) mark = m;
    if (mark && i > warmUp) worst = Math.max(worst, m.data);
    last = m;
}
ws.close();
await worker.terminate();
server.stop(true);
const growth = (a, b) => ((b / a - 1) * 100).toFixed(1) + '%';
console.log(`after the warm-up of ${warmUp} rounds: rss ${growth(mark.rss, last.rss)}, without code ${growth(mark.data, last.data)} (highest ${growth(mark.data, worst || last.data)}), heap ${growth(mark.heapUsed, last.heapUsed)}, c++ in use ${growth(mark.external || 1, last.external || 1)}, code ${mb(last.code - mark.code).trim()} MB more`);
const ok = last.data <= mark.data * 1.02 && last.heapUsed <= mark.heapUsed * 1.02;
console.log(ok ? 'PASS' : 'FAIL: memory other than compiled code grew more than 2 percent after the warm-up');
process.exit(ok ? 0 : 1);
