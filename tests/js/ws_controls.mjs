// What a WebSocket does besides messages, on both ends: pause and resume, ping and pong, terminate, the results of send
// and getBufferedAmount, drain, publish, and stop() with a socket open. Values as measured on Bun 1.4.5.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let peer, log = [];
const s = Bun.serve({
    port: 0, fetch(r, s) { return s.upgrade(r) ? undefined : new Response('x'); },
    websocket: {
        open(ws) { peer = ws; }, message(ws, m) { log.push('server got ' + (m.length > 20 ? m.length : m)); },
        drain() { log.push('drain'); }, ping(ws, d) { log.push(`server ping ${d.constructor.name} ${d}`); }, pong(ws, d) { log.push('server pong ' + d); },
        close(ws, c, r) { log.push(`server close ${c} ${r} ${ws.readyState}`); },
    },
});
const open = async () => {
    const c = new WebSocket(s.url.href.replace('http', 'ws'));
    await new Promise((r) => { c.onopen = r; });
    while (!peer) await wait(5);
    for (const t of ['ping', 'pong']) c.addEventListener(t, (e) => log.push(`client ${t} ${e.constructor.name} ${e.data.constructor.name} ${e.data}`));
    c.onmessage = (e) => log.push('client got ' + (e.data.length > 20 ? e.data.length : e.data));
    c.onclose = (e) => log.push(`client close ${e.code} ${e.reason} ${e.wasClean}`);
    return c;
};
const until = async (n) => { for (let i = 0; i < 200 && log.length < n; i++) await wait(10); return show(); };
const show = () => { const l = JSON.stringify([...new Set(log)].sort()); log = []; return l; };
const attempt = (f) => { try { return f(); } catch (e) { return e.name + ': ' + e.message; } };

let c = await open();
console.log('server', peer.isPaused, peer.pause(), peer.isPaused, '| client', c.isPaused, c.pause(), c.isPaused, c.resume(), c.isPaused);
c.send('one'); c.send('two');
await wait(50);
console.log('paused', show(), peer.resume(), peer.isPaused, show());
console.log('resumed', await until(2));
console.log(peer.ping('a'), peer.ping(new Uint8Array([66])), peer.ping(), peer.pong('b'), c.ping('d'), c.pong('e'));
console.log(attempt(() => peer.ping('x'.repeat(126))), '|', attempt(() => c.ping('x'.repeat(126))), '|', attempt(() => peer.ping(5)));
console.log(await until(10));
c.pause();
const results = [];
for (let i = 0; i < 12; i++) results.push(peer.send('x'.repeat(4 << 20)));
console.log('waits', results.at(-2) < 1, 'dropped', results.at(-1), 'buffered', peer.getBufferedAmount() > (16 << 20));
c.resume();
for (let i = 0; i < 300 && !log.includes('drain'); i++) await wait(10);
console.log('drained', show(), peer.getBufferedAmount());
c.terminate();
console.log('client terminate', await until(2), c.readyState, c.pause(), attempt(() => c.ping()), peer.ping('x'), peer.pause(), peer.send('x'));
peer = null; c = await open();
peer.terminate();
console.log('server terminate', await until(2), peer.readyState);
peer = null; c = await open();
peer.pause();
c.close(3001, 'bye');
await wait(50);
console.log('close to a paused server', show());
peer.resume();
console.log('then', await until(2));

// topics
peer = null; const a = await open(); const pa = peer; peer = null; const b = await open(); const pb = peer;
console.log(s.publish('t', 'nobody'), pa.subscribe('t'), pb.subscribe('t'), s.publish('t', 'hello'), pa.publish('t', 'hello'), pa.unsubscribe('t'), pa.unsubscribe('t'), s.publish('t', 'hi'), pb.publish('t', 'not me'));
console.log(attempt(() => pa.send()), '|', attempt(() => pa.sendText(5)), '|', attempt(() => pa.sendBinary('x')), '|', attempt(() => s.publish('t')));
await wait(30); show();
b.close();
console.log('close without a code', await until(2));

const stopping = s.stop();
let done = false;
stopping.then(() => { done = true; });
await wait(30);
console.log('stop with a socket open', done);
a.send('still');
console.log(await until(1), await fetch(s.url).then(() => 'answered', () => 'refused'));
a.close(1000);
console.log(await until(2));
await stopping;
console.log('stopped');
