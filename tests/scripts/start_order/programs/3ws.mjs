const server = Bun.serve({ port: 0, fetch(request, server) { if (!server.upgrade(request)) return new Response('no'); }, websocket: { message(ws, message) { ws.send(message); } } });
await new Promise((resolve) => { let n = 0; const ws = new WebSocket(`ws://localhost:${server.port}`); ws.onopen = () => ws.send('0'); ws.onmessage = ({ data }) => (++n < 20 ? ws.send(String(n)) : (ws.close(), resolve(data))); });
server.stop(true);
