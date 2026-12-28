const server = Bun.serve({ port: 0, fetch(request) { return new Response('hello ' + new URL(request.url).pathname); } });
for (let i = 0; i < 20; i++) await (await fetch(server.url + 'a')).text();
const j = await (await fetch(server.url, { method: 'POST', body: JSON.stringify({ a: 1 }) })).text();
server.stop(true);
