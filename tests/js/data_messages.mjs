// Messages of plain data go in the engine's own bytes, all others by the structured clone in JavaScript: the same results,
// in the order they were sent, between threads and within one.
import { Worker, MessageChannel, BroadcastChannel, receiveMessageOnPort, markAsUncloneable } from 'node:worker_threads';
import { inspect } from 'node:util';
const shared = { v: 1 }, cycle = { name: 'c', shared, list: [shared, shared] };
cycle.self = cycle;
const messages = [
    1, 'text', '', null, undefined, true, -0, NaN, 2 ** 53, 'ä€𝒳', { a: 1, b: { c: [1, 2.5, 'x', null, undefined] } }, [], {}, [[], {}], cycle,
    new Date(5), new Map([['k', { v: 1 }]]), { set: new Set([1]), plain: 1 }, 10n, [1, , 3], new Uint8Array([1, 2]), { 0: 'index', b: 2 },
    { get computed() { return 7; } }, 'x'.repeat(40000), { long: ['y'.repeat(20000), 'ü€'.repeat(3000)] }, Object.create({ inherited: 1 }), /re/g,
];
const keep = '\ud800x';
const show = (v) => { const s = inspect(v, { depth: 9 }); return s.length > 200 ? `${s.length} ${Bun.hash(s)}` : s; };
const w = new Worker('const { parentPort } = require("worker_threads"); parentPort.on("message", (m) => parentPort.postMessage(m));', { eval: true });
const back = [];
await new Promise((done) => {
    w.on('message', (m) => { back.push(m); if (back.length === messages.length) done(); });
    for (const m of messages) w.postMessage(m);
});
for (const m of back) console.log(show(m));
const c = back[14];
console.log(c.self === c, c.list[0] === c.shared, c.list[1] === c.shared, Object.is(back[6], -0), 'computed' in back[22], back[10].b.c.length);
for (const bad of [() => 1, Symbol('s'), { f() {} }, [Symbol()], { deep: [{ f: () => 1 }] }]) try { w.postMessage(bad); console.log('sent'); } catch (e) { console.log(e.name); }
w.postMessage(keep);
console.log(await new Promise((done) => w.once('message', (m) => done(m.charCodeAt(0)))));
await w.terminate();

const { port1, port2 } = new MessageChannel();
for (const m of messages) port1.postMessage(m);
console.log(messages.every((m) => { const got = receiveMessageOnPort(port2); return got !== undefined && show(got.message) === show(structuredClone(m)); }), receiveMessageOnPort(port2));
const got = [];
await new Promise((done) => {
    port2.on('message', (m) => { got.push(m); if (got.length === 4) done(); });
    port1.postMessage(null); port1.postMessage(new Date(1)); port1.postMessage([1]); port1.postMessage({ last: true });
});
console.log(inspect(got));
port1.close();
const a = new BroadcastChannel('ch'), b = new BroadcastChannel('ch'), heard = [];
await new Promise((done) => { b.onmessage = (e) => { heard.push(e.data, e.ports?.length); if (heard.length === 6) done(); }; a.postMessage({ x: 1 }); a.postMessage(new Set([2])); a.postMessage(null); });
console.log(inspect(heard));
a.close(); b.close();
const marked = { plain: 1 };
markAsUncloneable(marked);
const more = new MessageChannel();
try { more.port1.postMessage({ marked }); console.log('sent'); } catch (e) { console.log(e.name); }
more.port1.postMessage({ other: 1 });
console.log(receiveMessageOnPort(more.port2));
process.exit(0);
