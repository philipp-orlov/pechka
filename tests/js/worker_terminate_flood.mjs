// Workers terminated while messages flow both ways: no message after the exit, no crash and no hang (the mailboxes
// are emptied through raw pointers to the link, natives_worker.cpp).
import { Worker } from 'node:worker_threads';
for (let round = 0; round < 20; round++) {
  const ws = [];
  for (let k = 0; k < 6; k++) {
    const w = new Worker('const { parentPort } = require("worker_threads"); parentPort.on("message", (m) => { for (let i = 0; i < 3; i++) parentPort.postMessage(m); });', { eval: true });
    let n = 0;
    w.on('message', (m) => { if (++n < 300) w.postMessage(m); });
    for (let i = 0; i < 50; i++) w.postMessage({ i, s: 'x'.repeat(i) });
    ws.push(w);
  }
  await new Promise((r) => setTimeout(r, round % 3));
  await Promise.all(ws.map((w) => w.terminate()));
}
console.log('ok');
