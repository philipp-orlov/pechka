// The package ws from inside: a client and a server over real sockets.
import WebSocket, { WebSocketServer, createWebSocketStream, Receiver, Sender } from 'ws';
import ws from 'ws';
import EventEmitter from 'node:events';
console.log(ws === WebSocket, WebSocket.WebSocket === WebSocket, WebSocket.Server === WebSocketServer, WebSocket.WebSocketServer === WebSocketServer, WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED);
console.log(Object.getOwnPropertyNames(WebSocket).sort().join(' '));
console.log(Object.getOwnPropertyNames(WebSocket.prototype).filter((k) => k[0] !== '_').sort().join(' '));
console.log(Object.getOwnPropertyNames(WebSocketServer.prototype).sort().join(' '));
console.log(WebSocket.length, WebSocketServer.length, typeof Receiver, typeof Sender, typeof createWebSocketStream);
const T = (label, f) => { try { console.log(label, f()); } catch (e) { console.log(label, 'throws', e.constructor.name, e.code, e.message); } };
T('server no opts', () => new WebSocketServer());
T('server {}', () => new WebSocketServer({}));
const wss = new WebSocketServer({ port: 0 });
console.log(wss instanceof EventEmitter, wss.clients instanceof Set, typeof wss.options, Object.keys(wss.options).sort().join(' '));
await new Promise((r) => wss.on('listening', r));
const addr = wss.address();
console.log(Object.keys(addr), typeof addr.port);
wss.on('headers', (h, req) => console.log('headers', Array.isArray(h), h[0], typeof req.url));
wss.on('connection', (sock, req) => {
  console.log('connection', sock instanceof WebSocket, sock.readyState, req.url, req.method, req.headers['sec-websocket-protocol'], req.headers.upgrade, wss.clients.size, sock.protocol, sock.url);
  sock.on('message', (data, isBinary) => {
    console.log('server message', data.constructor.name, data.toString(), isBinary);
    if (data.toString() === 'bye') sock.close(4000, 'done');
    else sock.send(isBinary ? data : 'echo:' + data, (err) => console.log('send cb', err));
  });
  sock.on('ping', (d) => console.log('server ping', d.toString()));
  sock.on('close', (code, reason) => console.log('server close', code, reason.constructor.name, reason.toString(), wss.clients.size));
});
const c = new WebSocket('ws://127.0.0.1:' + addr.port + '/path?q=1', ['proto1', 'proto2']);
console.log(c instanceof EventEmitter, c.readyState, c.url.replace(/:\d+/, ':PORT'), c.binaryType, c.protocol, c.extensions, c.bufferedAmount, c.isPaused);
T('send early', () => c.send('x'));
c.on('upgrade', (res) => console.log('upgrade', res.statusCode, typeof res.headers));
c.on('pong', (d) => console.log('client pong', d.constructor.name, d.toString()));
const msgs = [];
await new Promise((r) => c.on('open', function () { console.log('open', this === c, c.readyState, c.protocol, arguments.length); r(); }));
c.on('message', (data, isBinary) => { console.log('client message', data.constructor.name, Buffer.isBuffer(data), data.toString(), isBinary); msgs.push(data); });
c.send('hello');
await new Promise((r) => setTimeout(r, 50));
c.send(Buffer.from([1, 2, 3]));
await new Promise((r) => setTimeout(r, 50));
c.send(new Uint8Array([4, 5]), { binary: true }, (e) => console.log('client send cb', e));
await new Promise((r) => setTimeout(r, 50));
c.ping('p1');
await new Promise((r) => setTimeout(r, 50));
c.binaryType = 'arraybuffer';
c.send(Buffer.from([7]));
await new Promise((r) => setTimeout(r, 50));
console.log(msgs.map((m) => m.constructor.name));
c.binaryType = 'nodebuffer';
// DOM style
c.addEventListener('message', (ev) => console.log('dom message', ev.constructor.name, ev.type, typeof ev.data, ev.data, ev.target === c), { once: true });
c.onclose = (ev) => console.log('onclose', ev.constructor.name, ev.code, ev.reason, ev.wasClean, ev.type);
c.send('dom');
await new Promise((r) => setTimeout(r, 50));
c.on('close', (code, reason) => console.log('client close', code, reason.constructor.name, reason.toString(), c.readyState));
c.send('bye');
await new Promise((r) => setTimeout(r, 100));
T('send after close', () => c.send('x'));
T('send after close cb', () => c.send('x', (e) => console.log('late cb', e?.message)));
await new Promise((r) => setTimeout(r, 20));
// error
const bad = new WebSocket('ws://127.0.0.1:1/');
await new Promise((r) => { bad.on('error', (e) => { console.log('error', e.constructor.name, e.code, e.message); r(); }); bad.on('close', (c2) => console.log('bad close', c2)); });
await new Promise((r) => setTimeout(r, 20));
T('bad url', () => new WebSocket('http//x'));
// terminate + server close
const c2 = new WebSocket('ws://127.0.0.1:' + addr.port);
await new Promise((r) => c2.on('open', r));
c2.on('close', (code, reason) => console.log('c2 close', code, reason.toString()));
c2.terminate();
await new Promise((r) => setTimeout(r, 50));
// stream
const c3 = new WebSocket('ws://127.0.0.1:' + addr.port);
const duplex = createWebSocketStream(c3, { encoding: 'utf8' });
duplex.on('data', (d) => { console.log('stream data', d); duplex.end(); });
duplex.write('via stream');
await new Promise((r) => duplex.on('close', r));
await new Promise((r) => setTimeout(r, 50));
console.log('stream closed');
// A server of node:http shared with the WebSocket server; a path; verifyClient; handleProtocols.
import http from 'node:http';
const httpServer = http.createServer((req, res) => res.end('plain http'));
const shared = new WebSocketServer({ server: httpServer, path: '/ws', verifyClient: (info) => info.req.headers['x-allow'] !== 'no', handleProtocols: (protocols) => [...protocols].pop() });
shared.on('connection', (sock, req) => { sock.send('welcome ' + sock.protocol); sock.on('message', (d) => sock.close(1000, 'ok')); });
await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
const base = '127.0.0.1:' + httpServer.address().port;
console.log(await (await fetch('http://' + base + '/')).text());
await new Promise((r) => {
    const s = new WebSocket('ws://' + base + '/ws', ['a', 'b']);
    s.on('message', (d) => { console.log(d.toString(), s.protocol); s.send('x'); });
    s.on('close', (code, reason) => { console.log('shared close', code, reason.toString()); r(); });
});
for (const [path, headers] of [['/other', {}], ['/ws', { 'x-allow': 'no' }]]) {
    await new Promise((r) => {
        const s = new WebSocket('ws://' + base + path, { headers });
        s.on('error', (e) => console.log('refused:', e.message));
        s.on('close', (code) => { console.log('close', code); r(); });
    });
}
shared.close();
await new Promise((r) => httpServer.close(r));
const loose = new WebSocketServer({ noServer: true });
T('address in noServer', () => loose.address());
const upgradeServer = http.createServer();
upgradeServer.on('upgrade', (req, socket, head) => loose.handleUpgrade(req, socket, head, (sock) => { sock.send('by handleUpgrade'); sock.close(); }));
await new Promise((r) => upgradeServer.listen(0, '127.0.0.1', r));
await new Promise((r) => {
    const s = new WebSocket('ws://127.0.0.1:' + upgradeServer.address().port);
    s.onmessage = (ev) => console.log(ev.data, typeof s.onmessage, s.onopen);
    s.onclose = (ev) => { console.log('noServer close', ev.code, ev.wasClean); r(); };
});
await new Promise((r) => upgradeServer.close(r));
wss.close((e) => console.log('wss closed', e));
await new Promise((r) => wss.on('close', r));
console.log('done');
