// MessageChannel, MessagePort, BroadcastChannel; node:worker_threads' side of them; a port moved to a worker.
import * as wt from 'node:worker_threads';
const tr = (f) => { try { return f(); } catch (e) { return e.constructor.name + ': ' + e.message + ' ' + e.name + ' ' + e.code; } };
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const desc = (C, k) => { const x = Object.getOwnPropertyDescriptor(C.prototype, k); return k + ':' + (x.get ? 'get' + (x.set ? 'set' : '') : 'fn' + x.value.length + '/' + x.value.name) + (x.enumerable ? 'E' : '') + (x.configurable ? 'C' : ''); };
console.log(MessageChannel.length, MessagePort.length, BroadcastChannel.length, Object.getPrototypeOf(BroadcastChannel.prototype) === EventTarget.prototype, MessagePort.prototype instanceof EventTarget);
console.log(['port1', 'port2'].map((k) => desc(MessageChannel, k)).join(' '));
console.log(['onmessage', 'onmessageerror', 'postMessage', 'start', 'ref', 'unref', 'hasRef'].map((k) => desc(MessagePort, k)).join(' '));
console.log(['name', 'onmessage', 'onmessageerror', 'postMessage', 'close', 'ref', 'unref'].map((k) => desc(BroadcastChannel, k)).join(' '));
console.log(String(new MessageChannel()), MessagePort.prototype[Symbol.toStringTag], BroadcastChannel.prototype[Symbol.toStringTag]);
console.log(tr(() => new MessagePort()), '|', tr(() => new BroadcastChannel()));

const mc = new MessageChannel();
const { port1, port2 } = mc;
console.log(mc.port1 === port1, port1 instanceof MessagePort, port1.onmessage, port1.onmessageerror, port1.hasRef());
console.log(tr(() => port1.postMessage()), '|', tr(() => port1.postMessage(() => {})), '|', tr(() => port1.postMessage(1, [port1])), '|', tr(() => port1.postMessage(1, [1])));
port2.onmessage = (e) => { console.log('got', e.constructor.name, e.type, e.data, JSON.stringify(e.origin), JSON.stringify(e.lastEventId), e.source, e.ports, e.target === port2, e.currentTarget === port2); };
console.log(port2.hasRef(), typeof port2.onmessage);
port1.postMessage({ a: 1, m: new Map([[1, 2]]), d: new Date(0), big: 10n, u8: new Uint8Array([1, 2]) });
port1.postMessage('two');
console.log('sync done');
await wait();

// A buffer moves; a port moves and works at the other end.
const ab = new ArrayBuffer(8);
port1.postMessage(ab, [ab]);
console.log(ab.byteLength, ab.detached);
port1.postMessage({ z: 1 }, { transfer: [] });
await wait();
const mc2 = new MessageChannel();
port2.onmessage = (e) => { console.log('ports', e.ports.length, e.ports[0] instanceof MessagePort, e.data.p === e.ports[0]); e.ports[0].postMessage('via the moved port'); };
mc2.port1.onmessage = (e) => { console.log('mc2.port1 got', e.data); };
console.log(tr(() => port1.postMessage(mc2.port2)));
port1.postMessage({ p: mc2.port2 }, [mc2.port2]);
console.log(mc2.port2.postMessage('dropped'));
await wait();
port1.close(); mc2.port1.close();
await wait();

// Messages wait for the start; a listener starts the port.
const mc3 = new MessageChannel();
mc3.port1.postMessage('early');
await wait();
mc3.port2.addEventListener('message', (e) => console.log('listener', e.data));
mc3.port1.postMessage('later');
await wait();
mc3.port2.addEventListener('close', (e) => console.log('close event port2', e.constructor.name, e.type));
mc3.port1.addEventListener('close', () => console.log('close event port1'));
mc3.port1.close(); mc3.port1.postMessage('after close'); mc3.port2.postMessage('x');
await wait();
const mc5 = new MessageChannel();
console.log(mc5.port1.hasRef(), mc5.port1.ref(), mc5.port1.hasRef(), mc5.port1.start(), mc5.port1.hasRef(), mc5.port1.unref(), mc5.port1.hasRef());

// Before the timers.
const mc4 = new MessageChannel(); const order = [];
mc4.port2.onmessage = () => order.push('message');
setTimeout(() => order.push('timeout0'), 0); mc4.port1.postMessage(1);
await wait(); console.log(order.join(' ')); mc4.port1.close();

// BroadcastChannel
const a = new BroadcastChannel('ch'), b = new BroadcastChannel('ch'), c = new BroadcastChannel('other');
console.log(a, a.name, String(a), new BroadcastChannel(5).unref().name, a.onmessage, a.onmessageerror);
a.onmessage = (e) => console.log('a got', e.data);
b.onmessage = (e) => console.log('b got', e.constructor.name, e.data, JSON.stringify(e.origin), e.source, e.ports, e.target === b);
b.addEventListener('message', (e) => console.log('b listener', e.data));
c.onmessage = () => console.log('wrong');
console.log(a.postMessage({ x: 1 }), tr(() => a.postMessage()), '|', tr(() => a.postMessage(() => {})));
await wait();
b.close(); console.log(tr(() => b.postMessage(1)), b.close(), b);
a.postMessage(2);
await wait();
console.log(a.ref(), a.unref() === a);
a.close(); c.close();

// node:worker_threads
console.log(Object.keys(wt).sort().join(' '));
console.log(wt.MessageChannel === MessageChannel, wt.MessagePort === MessagePort, wt.BroadcastChannel === BroadcastChannel);
for (const k of ['getEnvironmentData', 'setEnvironmentData', 'isMarkedAsUntransferable', 'markAsUncloneable', 'markAsUntransferable', 'moveMessagePortToContext', 'postMessageToThread', 'receiveMessageOnPort']) console.log(k, wt[k].length, wt[k].name);
console.log(wt.isInternalThread, wt.isMainThread, wt.threadId, JSON.stringify(wt.threadName), wt.parentPort, wt.workerData, wt.resourceLimits);
const n = new wt.MessageChannel();
console.log(n.port1, ['on', 'off', 'once', 'emit', 'addListener', 'removeListener', 'listenerCount', 'eventNames', 'removeAllListeners', 'setMaxListeners', 'getMaxListeners'].map((k) => typeof n.port1[k]).join(' '));
console.log(Object.getOwnPropertyNames(Object.getPrototypeOf(MessagePort.prototype)).sort().join(' '), Object.getPrototypeOf(Object.getPrototypeOf(MessagePort.prototype)) === EventTarget.prototype);
console.log(wt.receiveMessageOnPort(n.port2));
n.port1.postMessage({ a: 1 }); n.port1.postMessage(2);
console.log(wt.receiveMessageOnPort(n.port2), wt.receiveMessageOnPort(n.port2), wt.receiveMessageOnPort(n.port2));
console.log(tr(() => wt.receiveMessageOnPort({})));
const f = (v) => console.log('f', v);
console.log(n.port2.on('message', f) === n.port2, n.port2.hasRef());
n.port2.once('message', (...args) => console.log('once', args));
n.port2.addEventListener('message', (e) => console.log('listener', e.data));
n.port1.postMessage(1); n.port1.postMessage(2);
await wait();
n.port2.off('message', f); n.port1.postMessage(3);
await wait();
n.port2.on('close', (...args) => console.log('on close', args));
n.port1.close();
await wait();
console.log(n.port1, n.port1.hasRef());
wt.setEnvironmentData('k', { v: 1 }); console.log(wt.getEnvironmentData('k'), wt.getEnvironmentData('none'));
const o = new ArrayBuffer(4); console.log(wt.isMarkedAsUntransferable(o), wt.markAsUntransferable(o), wt.isMarkedAsUntransferable(o), wt.isMarkedAsUntransferable(1));
const mc6 = new MessageChannel();
console.log(tr(() => mc6.port1.postMessage(o, [o])), o.byteLength);
console.log(tr(() => wt.moveMessagePortToContext(mc6.port1, {})));
console.log(await wt.postMessageToThread(0, 1).catch((e) => e.code + ' ' + e.message), '|', await wt.postMessageToThread(99, 1).catch((e) => e.code + ' ' + e.message));

// A worker gets one port in its workerData and one in a message; a broadcast reaches it; it has the environment data.
const worker = new wt.Worker(`
const { parentPort, workerData, getEnvironmentData } = require('node:worker_threads');
const first = workerData.port;
const bc = new BroadcastChannel('bus');
first.postMessage('env ' + JSON.stringify(getEnvironmentData('k')) + ' ' + (first instanceof MessagePort));
bc.onmessage = (e) => { bc.postMessage('worker heard ' + e.data); bc.close(); };
parentPort.on('message', (m) => {
  m.port.onmessage = (e) => { m.port.postMessage('pong ' + e.data); if (e.data === 'bye') { m.port.close(); first.close(); parentPort.close(); } };
  first.postMessage('second port here');
});
`, { eval: true, workerData: { port: mc6.port2 }, transferList: [mc6.port2] });
const bus = new BroadcastChannel('bus');
const second = new MessageChannel();
bus.onmessage = (e) => { console.log('bus:', e.data); bus.close(); second.port1.postMessage('bye'); };
mc6.port1.onmessage = (e) => {
  console.log('first:', e.data);
  if (e.data.startsWith('env')) { console.log(tr(() => worker.postMessage({ port: second.port2 }))); worker.postMessage({ port: second.port2 }, [second.port2]); }
  else second.port1.postMessage('hi');
};
second.port1.onmessage = (e) => { console.log('second:', e.data); if (e.data === 'pong hi') bus.postMessage('news'); };
second.port1.addEventListener('close', () => console.log('second closed'));
mc6.port1.addEventListener('close', () => console.log('first closed'));
worker.on('exit', (code) => console.log('worker exit', code));
