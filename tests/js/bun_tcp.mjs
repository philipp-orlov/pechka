// Bun.listen and Bun.connect: Bun's callbacks over TCP.
const events = [];
const server = Bun.listen({
  hostname: '127.0.0.1', port: 0, data: { kind: 'server' },
  socket: {
    open(s) { events.push('s:open ' + typeof s.remoteAddress + ' ' + s.data.kind); s.data = { n: 0 }; },
    data(s, buf) { events.push('s:data ' + buf.toString() + ' ' + Buffer.isBuffer(buf)); s.data.n++; s.write('echo:' + buf); if (buf.toString().includes('bye')) s.end(); },
    close(s, err) { events.push('s:close ' + err); },
    drain(s) {},
    error(s, e) { events.push('s:error ' + e.message); },
  },
});
console.log(typeof server.port, server.hostname, Object.keys(server).sort());
let done; const fin = new Promise((r) => (done = r));
const client = await Bun.connect({
  hostname: '127.0.0.1', port: server.port,
  socket: {
    open(s) { events.push('c:open'); },
    data(s, buf) { events.push('c:data ' + buf.toString()); },
    close(s) { events.push('c:close'); done(); },
    end(s) { events.push('c:end'); },
    error(s, e) { events.push('c:error ' + e.message); },
  },
});
console.log(client.write('hello'), client.readyState, typeof client.localPort, client.remoteAddress);
await new Promise((r) => setTimeout(r, 30));
client.write('bye');
await fin;
// The two ends open in the order the system reports them: Linux gives the server's first, macOS the client's.
console.log(events.filter((e) => e.includes(':open')).sort(), events.filter((e) => !e.includes(':open')));
try { await Bun.connect({ hostname: '127.0.0.1', port: 1, socket: { data() {} } }); } catch (e) { console.log('refused', e.name, e.code, e.message); }
server.stop(true);
console.log('stopped');
