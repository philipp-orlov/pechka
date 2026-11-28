// Worker messages of sizes around the receive buffer the two sides reuse (16,384 bytes): each comes back whole.
import { Worker } from 'node:worker_threads';
const w = new Worker('const { parentPort } = require("worker_threads"); parentPort.on("message", (m) => parentPort.postMessage({ n: m.s.length, back: m.s, f: m.f * 2, big: 2n ** 70n, d: new Date(5), a: new Float64Array([1.5, m.f]) }));', { eval: true });
const sizes = [0, 1, 100, 16300, 16370, 16376, 16380, 16384, 16390, 40000, 300000, 5, 16383];
let k = 0;
w.on('message', (m) => {
    const want = sizes[k];
    if (m.n !== want || m.back.length !== want || m.back !== 'é'.repeat(want % 7) + 'x'.repeat(want - want % 7) || m.f !== 0.5 * 2 * (k + 1) || m.big !== 2n ** 70n || m.d.getTime() !== 5 || m.a[1] !== 0.5 * (k + 1)) { console.log('BAD at', want, m.n, m.f); process.exit(1); }
    if (++k === sizes.length) { console.log('worker messages of', sizes.length, 'sizes ok'); w.terminate(); return; }
    send();
});
const send = () => w.postMessage({ s: 'é'.repeat(sizes[k] % 7) + 'x'.repeat(sizes[k] - sizes[k] % 7), f: 0.5 * (k + 1) });
send();
