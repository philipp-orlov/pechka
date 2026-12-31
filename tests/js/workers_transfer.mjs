// ArrayBuffers of a transfer list: their memory goes with the message. BroadcastChannel: large messages to many.
import { Worker, isMainThread, parentPort, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
if (isMainThread) {
    const w = new Worker(new URL(import.meta.url));
    const next = () => new Promise((done) => w.once('message', done));
    await next();
    const u = new Uint8Array(1 << 20).fill(7), shared = new SharedArrayBuffer(8), small = new ArrayBuffer(10);
    w.postMessage({ u, shared, again: u.buffer, small, view: new DataView(u.buffer, 5) }, [u.buffer, small]);
    console.log('sent', u.length, small.byteLength, small.detached, shared.byteLength);
    const back = await next();
    console.log('worker saw', back.n, back.value, back.same, back.small, back.shared, 'and gave', back.reply.byteLength, new Uint8Array(back.reply)[9]);

    const { port1, port2 } = new MessageChannel();
    const twice = new ArrayBuffer(100000);
    port1.postMessage([twice, twice], [twice]);
    const got = receiveMessageOnPort(port2).message;
    console.log('port', got[0] === got[1], got[0].byteLength, twice.detached);
    const apart = new ArrayBuffer(100000);
    port1.postMessage('no buffer in it', { transfer: [apart] });
    console.log('listed only', apart.detached, receiveMessageOnPort(port2).message);
    const stays = new ArrayBuffer(100000);
    try { port1.postMessage([stays, () => 1], [stays]); } catch (e) { console.log('failed', e.name, stays.detached); }
    for (let i = 0; i < 30; i++) {
        const big = new ArrayBuffer(32 << 20);
        new Uint8Array(big).fill(1);
        port1.postMessage(big, [big]);
        if (i % 5 === 4) { while (receiveMessageOnPort(port2)); Bun.gc(true); }
    }
    port1.postMessage(new ArrayBuffer(1 << 20), []);
    port1.close();

    const heard = [], channels = [];
    for (let i = 0; i < 4; i++) {
        const c = new BroadcastChannel('large');
        channels.push(c);
        c.onmessage = (e) => heard.push(e.data.length + ':' + e.data[77777]);
    }
    const from = new BroadcastChannel('large');
    from.postMessage('é'.repeat(100000));
    from.postMessage(new Uint8Array(200000).fill(3));
    while (heard.length < 8) await Bun.sleep(1);
    console.log('broadcast', heard.sort().join(' '));
    for (const c of [...channels, from]) c.close();

    const data = new Uint8Array(50000).fill(4);
    const second = new Worker(`const { workerData, parentPort } = require('worker_threads'); parentPort.postMessage([workerData.length, workerData[49999]])`,
        { eval: true, workerData: data, transferList: [data.buffer] });
    console.log('workerData', data.length, await new Promise((done) => second.once('message', done)));
    w.postMessage('end');
} else {
    parentPort.on('message', (m) => {
        if (m === 'end') return parentPort.close();
        const reply = new ArrayBuffer(65536);
        new Uint8Array(reply)[9] = 9;
        parentPort.postMessage({ n: m.u.length, value: m.u[1000], same: m.u.buffer === m.again && m.view.buffer === m.again, small: m.small.byteLength, shared: m.shared.byteLength, reply }, [reply]);
    });
    parentPort.postMessage('up');
}
