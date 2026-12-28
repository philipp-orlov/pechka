// Requests of node:http that ask for another protocol: the event 'upgrade', and all that a server can say instead.
import http from 'node:http'; import net from 'node:net'; import { once } from 'node:events'; import https from 'node:https'; import tls from 'node:tls'; import fs from 'node:fs';
const answers = {
    '/up': 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\nX-Two: 1\r\nX-Two: 2\r\n\r\nhead bytes',
    '/early': 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\nHTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n',
    '/no': 'HTTP/1.1 400 Bad Request\r\nContent-Length: 5\r\nX-A: b\r\n\r\nno it',
    '/chunked': 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n3;x=y\r\nefg\r\n0\r\n\r\n',
    '/close': 'HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nuntil the end',
    '/empty': 'HTTP/1.1 204 No Content\r\n\r\n',
    '/bad': 'what is this\r\n\r\n',
};
let seen;
const server = net.createServer((s) => {
    let text = '', open = false;
    s.on('error', () => {});
    s.on('data', (d) => {
        if (open) return s.write('echo:' + d);
        text += d.toString('latin1');
        if (!text.includes('\r\n\r\n')) return;
        seen = text; text = ''; const path = seen.split(' ')[1]; open = path === '/up' || path === '/early';
        const a = answers[path]; if (a === undefined) return s.destroy();
        s.write(a.slice(0, 20)); setTimeout(() => { s.write(a.slice(20)); if (path === '/close') s.end(); }, 5);
    });
}).listen(0); await once(server, 'listening'); const port = server.address().port;
async function go(path, options = {}, listen = true) {
    const log = []; const req = http.request({ port, path, headers: { Connection: 'Upgrade', Upgrade: 'echo', 'X-Mine': 'Yes' }, ...options });
    const end = new Promise((done) => {
        req.on('socket', (s) => log.push('socket ' + (s instanceof net.Socket)));
        if (listen) req.on('upgrade', (res, socket, head) => {
            log.push(`upgrade ${res.statusCode} ${res.statusMessage} ${res.headers.upgrade} ${res.headers['x-two']} ${res.httpVersion} ${res.upgrade} head ${head.toString()} ${req.res === res} ${socket instanceof net.Socket} ${res.rawHeaders.length}`);
            socket.write('hello'); socket.once('data', (d) => { log.push('data ' + d); socket.end(); }); socket.on('close', () => { log.push('socket close'); setTimeout(done, 10); });
        });
        req.on('information', (i) => log.push('information ' + i.statusCode + ' ' + (i.headers.link ?? ''))); req.on('continue', () => log.push('continue'));
        req.on('response', (res) => { let text = ''; log.push(`response ${res.statusCode} ${res.statusMessage} ${res.headers['x-a']}`); res.on('data', (d) => { text += d; }); res.on('end', () => { log.push('end ' + text + ' ' + res.complete); setTimeout(done, 10); }); });
        req.on('error', (e) => { log.push(`error ${e.code} ${e.message}`); setTimeout(done, 10); }); req.on('close', () => { log.push('close'); setTimeout(done, 20); });
    });
    req.end(); await end; console.log(path, JSON.stringify(log)); return req;
}
for (const path of Object.keys(answers)) await go(path);
await go('/gone'); await go('/up', {}, false);
await go('/up', { createConnection: (o) => { console.log('createConnection', o.port === port, o.path); return net.connect(port); } });
console.log(seen.toLowerCase().split('\r\n').slice(1).filter((l) => !l.startsWith('host')).sort().join('|'));
await go('/up', { port: 1 });
const r = http.request({ port, path: '/hang', headers: { Connection: 'Upgrade', Upgrade: 'echo' } }); r.on('error', (e) => console.log('destroyed', e.message)); r.on('close', () => console.log('closed', r.destroyed)); r.end(); r.destroy(new Error('mine'));
await new Promise((d) => setTimeout(d, 30));
// Over TLS.
const f = (name) => fs.readFileSync(new URL('./fixtures/tls/' + name, import.meta.url));
const secure = tls.createServer({ cert: f('server.pem'), key: f('server.key') }, (s) => { s.on('error', () => {}); s.once('data', () => { s.write(answers['/up']); s.on('data', (d) => s.write('echo:' + d)); }); }).listen(0); await once(secure, 'listening');
for (const more of [{ ca: f('ca.pem') }, {}]) {
    const q = https.request({ port: secure.address().port, path: '/up', headers: { connection: 'upgrade', upgrade: 'echo' }, ...more });
    await new Promise((done) => {
        q.on('upgrade', (res, socket, head) => { console.log('tls', res.statusCode, String(head), socket.encrypted, socket.authorized); socket.on('data', (d) => { console.log(String(d)); socket.destroy(); done(); }); socket.write('x'); });
        q.on('error', (e) => { console.log('tls', e.code); done(); });
        q.end();
    });
}
process.exit(0);
