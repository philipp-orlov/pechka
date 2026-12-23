// Round trips between a program and 1, 2, 4 and 8 workers with a small object (node:worker_threads), 40,000 with each worker:
// us for each round trip, the workers' start not counted.
import { Worker } from 'node:worker_threads';
const M = 40000;
for (const count of [1, 2, 4, 8]) {
    let best = Infinity;
    for (let run = 0; run < 3; run++) {
        const workers = Array.from({ length: count }, () => new Worker('const { parentPort } = require("worker_threads"); parentPort.on("message", (m) => parentPort.postMessage({ v: m.v + 1, s: m.s }));', { eval: true }));
        const trips = (w, n) => new Promise((done) => {
            w.removeAllListeners('message');
            w.on('message', (m) => { if (--n > 0) w.postMessage(m); else done(); });
            w.postMessage({ v: 0, s: 'payload' });
        });
        await Promise.all(workers.map((w) => trips(w, 2000)));
        const start = performance.now();
        await Promise.all(workers.map((w) => trips(w, M)));
        best = Math.min(best, performance.now() - start);
        await Promise.all(workers.map((w) => w.terminate()));
    }
    console.log(`${count} workers: ${(best * 1000 / (count * M)).toFixed(2)} us`);
}
