// node:worker_threads and the Web Worker: structured clones of every kind both ways, the events in node's order,
// terminate of a worker that never yields, nested workers, an error thrown in a worker, process.exit's code.
import { Worker as NodeWorker, isMainThread, threadId } from 'node:worker_threads';
import { inspect } from 'node:util';
const show = (v) => console.log(inspect(v, { depth: 6, breakLength: 120 }));
const once = (w, ev) => new Promise((r) => w.once(ev, r));
console.log('main', isMainThread, threadId);

const shared = { s: 'shared' };
const cyclic = { name: 'cyclic' }; cyclic.self = cyclic;
const buf = new ArrayBuffer(8); new Uint8Array(buf).set([1, 2, 3, 4, 5, 6, 7, 8]);
const value = {
    n: [0, -0, 1.5, -7, 2 ** 40, NaN, Infinity], s: 'héllo 😀', b: [true, false], u: undefined, nul: null, big: [10n, -(2n ** 70n)],
    d: new Date(86400000), re: /a+b/gi, m: new Map([[1, 'one'], ['k', { deep: [1] }]]), set: new Set([1, 'x', shared]),
    arr: [1, , 3], views: [new Uint8Array(buf, 2, 3), new Float64Array([0.5]), new DataView(buf, 4, 2)], buf,
    err: Object.assign(new RangeError('bad range'), { cause: 'why', stack: 'RangeError: bad range\n    at (a fixed stack)' }), wrapped: [Object(1), Object('s'), Object(true)],
    two: [shared, shared], cyclic,
};
value.arr.extra = 'prop';
const w = new NodeWorker(new URL('./workers_echo.cjs', import.meta.url), { workerData: { start: 1 } });
const events = [];
w.on('online', () => events.push('online'));
w.postMessage(value);
const [reply] = await Promise.all([once(w, 'message')]);
const got = reply.got;
show(reply.workerData);
show(got);
console.log('same shared', got.two[0] === got.two[1], 'cycle', got.cyclic.self === got.cyclic, 'views share', got.views[0].buffer === got.buf);
console.log('error', got.err instanceof RangeError, got.err.message, got.err.cause);
w.postMessage('stop');
console.log('exit', await once(w, 'exit'), inspect(events));

const idle = new NodeWorker('void 0', { eval: true });
try { idle.postMessage(() => 1); } catch (e) { console.log(e.name, e.constructor.name); }
await once(idle, 'exit');

const busy = new NodeWorker('for (;;) {}', { eval: true });
await once(busy, 'online');
console.log('terminate', await busy.terminate());

const thrower = new NodeWorker('throw new TypeError("thrown in worker")', { eval: true });
const [err] = await Promise.all([once(thrower, 'error')]);
console.log('error event', err.constructor.name, err.message, 'exit', await once(thrower, 'exit'));

const exiter = new NodeWorker('process.exit(42)', { eval: true });
console.log('process.exit', await once(exiter, 'exit'));

const nested = new NodeWorker(`
    const { Worker, parentPort, threadId } = require('worker_threads');
    const inner = new Worker('require("worker_threads").parentPort.postMessage(require("worker_threads").threadId > 0)', { eval: true });
    inner.on('message', (m) => parentPort.postMessage(['inner says', m, threadId > 0]));
`, { eval: true });
show(await once(nested, 'message'));

const asked = new NodeWorker('require("worker_threads").parentPort.postMessage(Bun.isMainThread)', { eval: true });
console.log('Bun.isMainThread', Bun.isMainThread, await once(asked, 'message'));

const echo = new Worker(new URL('./workers_echo.cjs', import.meta.url).href);
echo.onmessage = (e) => { console.log('web echo', inspect(e.data.got)); echo.postMessage('stop'); };
echo.addEventListener('close', () => console.log('web close'));
echo.postMessage([1, { two: 2 }]);
