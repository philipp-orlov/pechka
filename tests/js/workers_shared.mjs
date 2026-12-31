import { Worker, isMainThread, parentPort, workerData, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import v8 from 'node:v8';

if (isMainThread) {
    const show = (...a) => console.log(...a);
    // workerData: the worker adds to the same memory, with Atomics.
    const sab = new SharedArrayBuffer(16);
    const cells = new Int32Array(sab);
    const N = 4, each = 20000;
    const workers = [];
    for (let i = 0; i < N; i++) workers.push(new Worker(new URL(import.meta.url), { workerData: { cells, each, tag: 'add' } }));
    await Promise.all(workers.map((w) => new Promise((done) => w.on('exit', done))));
    show('added', Atomics.load(cells, 0), N * each);

    // postMessage both ways; Atomics.wait in the worker, Atomics.notify here; Atomics.waitAsync here.
    const w = new Worker(new URL(import.meta.url), { workerData: { tag: 'wait' } });
    const flag = new Int32Array(new SharedArrayBuffer(8));
    const reply = new Promise((done) => w.once('message', done));
    w.postMessage({ flag, again: flag.buffer });
    const first = await reply;
    show('worker saw', first.same, first.kind, first.length);
    const asyncWait = Atomics.waitAsync(flag, 1, 0, 5000);
    show('waitAsync', asyncWait.async);
    while (Atomics.load(flag, 0) !== 1) await new Promise((r) => setTimeout(r, 1));  // the worker is about to wait
    await new Promise((r) => setTimeout(r, 20));
    const made = new Promise((done) => w.once('message', done));
    Atomics.store(flag, 0, 2);
    Atomics.notify(flag, 0);
    show('woken', await asyncWait.value, Atomics.load(flag, 1));
    const back = await made;
    show('worker made', back.made instanceof SharedArrayBuffer, new Uint8Array(back.made)[3]);
    new Uint8Array(back.made)[4] = 9;
    w.postMessage('check');
    show('worker reads', await new Promise((done) => w.once('message', done)));
    await new Promise((done) => w.on('exit', done));

    // A MessageChannel in one thread, structuredClone, and bytes that are no message.
    const { port1, port2 } = new MessageChannel();
    port1.postMessage(sab);
    const got = receiveMessageOnPort(port2).message;
    new Int32Array(got)[2] = 77;
    show('port', got !== sab, cells[2]);
    port1.close();
    const clone = structuredClone({ a: cells });
    clone.a[3] = 5;
    show('structuredClone', clone.a.buffer !== sab, clone.a.buffer instanceof SharedArrayBuffer, cells[3]);
    try { v8.serialize(sab); show('v8 no throw'); } catch (e) { show('v8', e.name); }
    show('timeout', await Atomics.waitAsync(flag, 0, 2, 10).value);

    // A SharedArrayBuffer goes with its messages: none is kept when nobody listens, and each of many listeners gets it.
    const alone = new BroadcastChannel('alone');
    const before = process.memoryUsage().rss;
    for (let i = 0; i < 50; i++) {
        const big = new SharedArrayBuffer(16 << 20);
        new Uint8Array(big).fill(1);
        alone.postMessage(big);
        if (i % 5 === 4) Bun.gc(true);
    }
    Bun.gc(true);
    show('broadcast to nobody keeps nothing', process.memoryUsage().rss - before < 200 << 20);
    alone.close();
    const from = new BroadcastChannel('three'), listeners = [1, 2, 3].map(() => new BroadcastChannel('three'));
    const all = listeners.map((c) => new Promise((done) => { c.onmessage = (e) => done(e.data); }));
    from.postMessage({ s: new Uint8Array(new SharedArrayBuffer(1 << 20)).fill(7) });
    Bun.gc(true);
    const three = await Promise.all(all);
    three[0].s[9] = 8;
    show('three listeners', three.map(({ s }) => s.buffer instanceof SharedArrayBuffer && s.length === 1 << 20 && s[5] === 7 && s[9] === 8));
    for (const c of [from, ...listeners]) c.close();
} else if (workerData.tag === 'add') {
    for (let i = 0; i < workerData.each; i++) Atomics.add(workerData.cells, 0, 1);
} else {
    parentPort.once('message', ({ flag, again }) => {
        parentPort.postMessage({ same: flag.buffer === again, kind: flag.constructor.name, length: flag.length });
        Atomics.store(flag, 0, 1);
        const r = Atomics.wait(flag, 0, 1, 5000);
        Atomics.store(flag, 1, r === 'ok' ? 42 : -1);
        Atomics.notify(flag, 1);
        const made = new SharedArrayBuffer(8);
        new Uint8Array(made)[3] = 7;
        parentPort.postMessage({ made });
        parentPort.once('message', () => { parentPort.postMessage(new Uint8Array(made)[4]); });
    });
}
