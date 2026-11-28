// A WebSocket echo server and 50,000 round trips from one client.
const server = Bun.serve({
    port: 0,
    fetch(req, s) { return s.upgrade(req) ? undefined : new Response('no', { status: 400 }); },
    websocket: { message(ws, m) { ws.send(m); } },
});
const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
let left = 50000;
await new Promise((done) => {
    ws.onopen = () => ws.send('ping');
    ws.onmessage = () => { if (--left === 0) { ws.close(); done(); } else ws.send('ping'); };
});
server.stop(true);
console.log('ok');
