import http from 'node:http';
const server = http.createServer((request, response) => { if (request.method === 'POST') { let s = ''; request.on('data', (c) => { s += c; }).on('end', () => response.end(s)); } else { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ url: request.url })); } });
await new Promise((r) => server.listen(0, r));
const { port } = server.address();
for (let i = 0; i < 10; i++) await (await fetch(`http://localhost:${port}/${i}`)).json();
await (await fetch(`http://localhost:${port}/`, { method: 'POST', body: 'text' })).text();
await new Promise((resolve) => http.get({ port, path: '/x' }, (r) => r.resume().on('end', resolve)));
server.close();
server.closeAllConnections();
