// The package ws: pause() stops the reads of the socket, a message over maxPayload ends the connection; and
// Bun.serve's stop(true) closes its WebSockets with 1001.
import WebSocket, { WebSocketServer } from 'ws';
import { once } from 'node:events';

const wss = new WebSocketServer({ port: 0, maxPayload: 1 << 20 });
await once(wss, 'listening');
console.log(new WebSocketServer({ noServer: true }).options.maxPayload);
const client = new WebSocket(`ws://127.0.0.1:${wss.address().port}`);
const [[server]] = await Promise.all([once(wss, 'connection'), once(client, 'open')]);
for (const [name, reader, writer] of [['server', server, client], ['client', client, server]]) {
    let count = 0;
    const on = () => count++;
    reader.on('message', on);
    reader.pause();
    for (let i = 0; i < 20; i++) writer.send(Buffer.alloc(1 << 20));
    await Bun.sleep(50);
    console.log(name, reader.isPaused, count, writer.bufferedAmount > 5e6);
    reader.resume();
    while (count < 20) await Bun.sleep(1);
    console.log(reader.isPaused, writer.bufferedAmount);
    reader.off('message', on);
}
server.on('error', (e) => console.log(e instanceof RangeError, e.code, e.message));
server.on('message', () => console.log('never'));
client.send(Buffer.alloc((1 << 20) + 1));
const [code, reason] = await once(client, 'close');
console.log(code, Buffer.isBuffer(reason));
// The parts of one message count together.
const parts = new WebSocket(`ws://127.0.0.1:${wss.address().port}`);
const [[other]] = await Promise.all([once(wss, 'connection'), once(parts, 'open')]);
other.on('error', (e) => console.log(e.code)).on('message', () => console.log('never'));
const mask = Buffer.from([0, 0, 0, 0]);
for (const first of [2, 0]) parts._socket.write(Buffer.concat([Buffer.from([first, 0xff, 0, 0, 0, 0, 0, 9, 0, 0]), mask, Buffer.alloc(9 << 16)]));
console.log((await once(parts, 'close'))[0]);
wss.close();

const bun = Bun.serve({ port: 0, fetch: (req, s) => (s.upgrade(req) ? undefined : new Response('')), websocket: { message() {}, close(ws, code) { console.log('close', code); } } });
const ws = new globalThis.WebSocket(bun.url.href.replace('http', 'ws'));
await new Promise((resolve) => (ws.onopen = resolve));
bun.stop(true);
console.log(await new Promise((resolve) => (ws.onclose = (e) => resolve([e.code, e.wasClean]))));
