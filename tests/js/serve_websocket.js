// Bun.serve with websocket handlers, and the WebSocket client, in one process: server.upgrade with data, pub/sub
// topics, binary echo, close codes from both sides, a refused upgrade answered by the fetch handler's Response,
// a connection that fails, binaryType. Lines from the two sockets are sorted: their order across sockets is timing.
const server = Bun.serve({
    port: 0,
    fetch(req, server) {
        const url = new URL(req.url);
        if (url.pathname === '/chat') {
            if (server.upgrade(req, { data: { name: url.searchParams.get('name') } })) return;
            return new Response('Upgrade failed', { status: 400 });
        }
        if (url.pathname === '/deny') return new Response('no sockets here', { status: 403 });
        return new Response('plain ' + url.pathname);
    },
    websocket: {
        open(ws) { ws.subscribe('room'); server.publish('room', `${ws.data.name} joined`); },
        message(ws, msg) {
            if (msg === 'bye') return ws.close(4000, 'see you');
            if (typeof msg !== 'string') return ws.send(msg);
            ws.publish('room', `${ws.data.name}: ${msg}`);
            ws.send(`you said ${msg}`);
        },
        close(ws, code, reason) { serverLog.push(`server close ${ws.data.name} ${code} ${reason}`); },
    },
});
const serverLog = [];
const log = [];
const base = `ws://127.0.0.1:${server.port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function open(name) {
    return new Promise((resolve) => {
        const ws = new WebSocket(`${base}/chat?name=${name}`);
        ws.binaryType = 'arraybuffer';
        ws.onmessage = (e) => log.push(`${name} got ${typeof e.data === 'string' ? e.data : 'binary ' + e.data.byteLength}`);
        ws.onopen = () => resolve(ws);
    });
}
const a = await open('ann');
const b = await open('bob');
console.log('states', a.readyState, WebSocket.OPEN, a.url.replace(/:\d+/, ':PORT'));
await sleep(50);
a.send('hi');
b.send(new Uint8Array([1, 2, 3]));
await sleep(50);
const closed = new Promise((r) => (a.onclose = (e) => r(`ann closed ${e.code} ${e.reason} ${e.wasClean}`)));
a.send('bye');
const closeLine = await closed;
b.close(1000, 'leaving');
await sleep(50);
console.log(log.sort().join('\n'));
console.log(closeLine);
console.log(serverLog.sort().join('\n'));
console.log((await fetch(`http://127.0.0.1:${server.port}/x`)).status);
const denied = new WebSocket(`${base}/deny`);
await new Promise((r) => { denied.onerror = (e) => { console.log('deny:', e.message.replace(/:\d+\//, ':PORT/')); }; denied.onclose = (e) => { console.log('deny close', e.code); r(); }; });
const nowhere = new WebSocket('ws://127.0.0.1:1/');
await new Promise((r) => { nowhere.onclose = (e) => { console.log('refused close', e.code, nowhere.readyState); r(); }; });
try { a.send('x'); console.log('send after close: ignored'); } catch (e) { console.log(e.name); }
try { new WebSocket('ftp://x/'); } catch (e) { console.log(e.name); }
server.stop();
