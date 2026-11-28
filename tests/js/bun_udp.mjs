// Bun.udpSocket: data, send, sendMany, a connected socket.
const got = [];
let done; const all = new Promise((r) => (done = r));
const server = await Bun.udpSocket({ hostname: '127.0.0.1', socket: { data(sock, buf, port, addr) { got.push([buf.toString(), addr, Buffer.isBuffer(buf)]); sock.send('ack:' + buf, port, addr); } } });
const client = await Bun.udpSocket({ socket: { data(sock, buf) { got.push(['client ' + buf]); if (got.length === 4) done(); } } });
console.log(typeof server.port, server.address.family, server.hostname, client.closed);
client.send('hello', server.port, '127.0.0.1');
console.log(client.sendMany(['a', server.port, '127.0.0.1']));
await all;
console.log(got.sort());
const conn = await Bun.udpSocket({ connect: { port: server.port, hostname: '127.0.0.1' } });
console.log(conn.remoteAddress.port === server.port, conn.send('x'));
for (const s of [server, client, conn]) s.close();
console.log(server.closed);
