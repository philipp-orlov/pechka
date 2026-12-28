// A port that is sent to a worker is at home there as soon as the worker has the message: what the worker writes to it at once arrives.
import { Worker, MessageChannel } from 'node:worker_threads';
const w = new Worker(`const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ i, p }) => { p.postMessage(i * 2); p.close(); });`, { eval: true });
let sum = 0;
for (let i = 0; i < 400; i++) {
    const { port1, port2 } = new MessageChannel();
    const answer = new Promise((done) => { port1.once('message', done); port1.once('close', () => done(-1)); });
    w.postMessage({ i, p: port2 }, [port2]);
    sum += await answer;
}
console.log(sum);
await w.terminate();
