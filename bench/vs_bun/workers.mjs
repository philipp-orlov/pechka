// 8 workers, 20,000 round trips each with a small object (node:worker_threads); each ends by terminate().
import { Worker } from 'node:worker_threads';
const N = 8, M = 20000;
let done = 0;
for (let k = 0; k < N; k++) {
    const w = new Worker('const { parentPort } = require("worker_threads"); parentPort.on("message", (m) => parentPort.postMessage({ v: m.v + 1, s: m.s }));', { eval: true });
    let left = M;
    w.on('message', (m) => {
        if (--left > 0) { w.postMessage(m); return; }
        w.terminate().then(() => { if (++done === N) console.log('done'); });
    });
    w.postMessage({ v: 0, s: 'payload' });
}
