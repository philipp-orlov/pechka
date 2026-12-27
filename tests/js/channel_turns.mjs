// A port that always has a message leaves time for the others.
import fs from 'node:fs';
const { port1, port2 } = new MessageChannel();
const { promise: ended, resolve: end } = Promise.withResolvers();
let count = 0, immediate = false, timer = false, file = false;
setImmediate(() => { immediate = true; });
setTimeout(() => { timer = true; }, 1);
fs.readFile(import.meta.filename, () => { file = true; });
port2.onmessage = () => {
    count++;
    if (immediate && timer && file || count > 5e6) {
        console.log(count < 5e6);
        port1.close();
        end();
    } else {
        port1.postMessage(count);
    }
};
port1.postMessage(0);
await ended;

// Messages come in the order they were posted, each with the microtasks of its own.
const order = [];
const { port1: a, port2: b } = new MessageChannel();
b.onmessage = ({ data: m }) => {
    order.push(m);
    queueMicrotask(() => order.push('micro ' + m));
    process.nextTick(() => order.push('tick ' + m));
    if (m === 3) { setImmediate(() => { console.log(order.join()); b.close(); }); }
};
a.postMessage(1); a.postMessage(2); a.postMessage(3);
