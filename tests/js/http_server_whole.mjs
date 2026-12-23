// node:http responses given in one piece, which go to the socket past the streams: the bytes, the events and the
// streams' fields are those of the long way. The expected output is that of Node 26 except for two lines: Node calls the
// listener for the second pipelined request before the first one is out, and it does not answer the 201 requests.
// (/callback and /hex: the same body in other chunks.)
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { pipeline, finished } from 'node:stream';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const start = async (handler) => {
    const server = http.createServer(handler).listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server;
};
const raw = (server, text, ms = 2000) => new Promise((resolve) => {
    let got = '';
    const c = net.connect(server.address().port, '127.0.0.1', () => c.write(Buffer.from(text, 'latin1')));
    const timer = setTimeout(() => c.destroy(), ms);
    c.on('data', (d) => (got += d.toString('latin1'))).on('error', () => {}).on('close', () => { clearTimeout(timer); resolve(got.replace(/Date: [^\r]*/g, 'Date: D')); });
});
const get = (path, last = true, method = 'GET') => `${method} ${path} HTTP/1.1\r\nHost: x\r\n${last ? 'Connection: close\r\n' : ''}\r\n`;
const flags = (res) => [res.writableEnded, res.writableFinished, res.finished, res.headersSent].join();

const log = [];
const kept = {};
const server = await start((req, res) => {
    const path = req.url;
    if (path === '/utf8') return res.end('é€😀');
    if (path === '/latin1') return res.end('é', 'latin1');
    if (path === '/hex') return res.end('414243', 'hex');
    if (path === '/bytes') return res.end(new Uint8Array([65, 66]));
    if (path === '/header') { res.setHeader('X-L', 'caf\xe9'); return res.end(Buffer.from('h')); }
    if (path === '/chunked') { res.writeHead(200, { 'X-A': 1 }); return res.end('chunked é'); }
    if (path === '/chunked-empty') { res.writeHead(200); return res.end(); }
    if (path === '/length') { res.writeHead(200, { 'Content-Length': 3 }); return res.end('abc'); }
    if (path === '/304') { res.statusCode = 304; return res.end('none'); }
    if (path === '/events') {
        for (const name of ['prefinish', 'finish', 'close']) res.on(name, () => log.push(`${name} ${flags(res)}`));
        log.push(flags(res));
        res.end('events', () => log.push('callback'));
        log.push(flags(res));
        res.on('finish', () => log.push('added after end'));
        res.end(() => {});
        return;
    }
    if (path === '/state') {
        kept.req = req;
        kept.res = res;
        res.end('state');
        log.push(`${flags(res)} ${res.writable} ${res.destroyed}`);
        return;
    }
    if (path === '/finished') { finished(res, (e) => log.push(`finished ${e}`)); return res.end('f'); }
    if (path === '/twice') { res.end('once'); res.on('error', (e) => log.push(e.code)); res.end('twice'); res.write('more'); return; }
    if (path === '/late') { setTimeout(() => res.end('late'), 5); return; }
    if (path === '/request') {
        req.on('end', () => { log.push(`end ${req.complete} ${req.readableEnded}`); res.end('r'); }).on('close', () => log.push('request closed'));
        req.resume();
        return;
    }
    if (path === '/iterate') return (async () => { let n = 0; for await (const c of req) n += c.length; res.end(`${n}`); })();
    if (path === '/pipeline') return pipeline(req, res, (e) => log.push(`pipeline ${e}`));
    if (path === '/subclass') { Object.setPrototypeOf(res, Object.create(http.ServerResponse.prototype)); Object.setPrototypeOf(req, Object.create(http.IncomingMessage.prototype)); return res.end(`${req.headers.host} ${req.readable}`); }
    if (path === '/inherit') { const r = Object.create(res); r.end(`${Object.create(req).headers.host}`); return; }
    if (path === '/patched') {
        const end = res.end, head = res.writeHead;
        res.writeHead = function (...args) { this.setHeader('X-Patched', '1'); return head.apply(this, args); };
        res.end = function (chunk) { return end.call(this, chunk + '!'); };
        return res.end('patched');
    }
    if (path === '/throw') { try { res.setHeader('a b', 1); } catch (e) { log.push(e.code); } try { res.setHeader('a', 'b\nc'); } catch (e) { log.push(e.code); } return res.end(); }
    res.end(path);
});
for (const path of ['/utf8', '/latin1', '/hex', '/bytes', '/header', '/chunked', '/chunked-empty', '/length', '/304', '/finished', '/twice', '/late', '/subclass', '/patched', '/throw'])
    console.log(path, JSON.stringify(await raw(server, get(path))));
console.log('HEAD', JSON.stringify(await raw(server, get('/utf8', true, 'HEAD'))));
for (const path of ['/events', '/state', '/request']) {
    log.push(path);
    const got = await raw(server, get(path));
    console.log(path, JSON.stringify(got.slice(got.indexOf('\r\n\r\n') + 4)));
}
await sleep(5);
console.log(log.join('\n'));
{
    const { req, res } = kept;
    console.log('after', flags(res), res.destroyed, res.writable, req.complete, req.readableEnded, req.destroyed, req.rawHeaders.length, req.headers.connection);
    let late = false;
    req.on('end', () => (late = true)).on('close', () => (late = true));
    res.on('finish', () => (late = true));
    await sleep(5);
    console.log('late listeners', late);
}
const post = (path, body, last) => `POST ${path} HTTP/1.1\r\nHost: x\r\n${last ? 'Connection: close\r\n' : ''}Content-Length: ${body.length}\r\n\r\n${body}`;
console.log('posts', JSON.stringify((await raw(server, post('/iterate', 'four') + post('/a', 'unread') + post('/pipeline', 'echo') + get('/end'))).match(/\r\n\r\n[^H]*/g)));
// Many at once on one connection, in order; nothing after the last one is answered.
const many = Array.from({ length: 200 }, (_, i) => get(i % 7 === 3 ? '/late' : `/n${i}`, false)).join('');
const answers = (await raw(server, many + get('/last') + get('/never'))).match(/\r\n\r\n[^H]*/g).map((s) => s.slice(4));
console.log(answers.length, answers.every((a, i) => a === (i === 200 ? '/last' : i % 7 === 3 ? 'late' : `/n${i}`)));
server.close();
{
    // A reader that is slow holds the responses back: the second request waits for the bytes of the first.
    let seen = 0;
    const slow = await start((req, res) => { seen++; res.end(Buffer.alloc(3e7)); });
    const c = net.connect(slow.address().port, '127.0.0.1', () => { c.pause(); c.write(get('/', false) + get('/')); });
    await sleep(100);
    console.log('before reading', seen);
    let size = 0;
    for await (const chunk of c) size += chunk.length;
    console.log(seen, size > 6e7);
    slow.close();
}
{
    // The socket's own 'data' listeners get the bytes too, and a write to the socket keeps its place.
    const own = await start((req, res) => { req.socket.write('HTTP/1.1 102 Processing\r\n\r\n'); res.end('own'); });
    let bytes = 0;
    own.on('connection', (socket) => socket.on('data', (d) => (bytes += d.length)));
    const text = get('/');
    console.log(JSON.stringify(await raw(own, text)), bytes === text.length);
    own.close();
}
{
    // Writes of one turn go out together; what the program does between them keeps its place.
    const parts = await start(async (req, res) => {
        const path = req.url;
        if (path === '/two') { log.push(res.write('é'), res.write(Buffer.from('b'))); return res.end('c'); }
        if (path === '/length') { res.setHeader('Content-Length', 6); res.write('abc'); return res.end('def'); }
        if (path === '/turns') { for (let i = 0; i < 3; i++) { res.write(`${i}`); await sleep(2); } return res.end(); }
        if (path === '/callback') { res.write('a'); res.write('b', () => log.push('written')); return res.end('c', () => log.push('ended')); }
        if (path === '/hex') { res.write('a'); res.write('62', 'hex'); return res.end('c'); }
        if (path === '/flush') { res.flushHeaders(); await sleep(2); res.write(''); return res.end('f'); }
        if (path === '/cut') { res.setHeader('Content-Length', 9); res.write('cut'); return res.socket.end(); }
        if (path === '/large') { res.write('s'); res.write('l'.repeat(1e5)); res.write('t'); return res.end('u'); }
        if (path === '/state') { res.write('a'); log.push(flags(res)); res.write('b'); return res.end(); }
    });
    log.length = 0;
    for (const path of ['/two', '/length', '/turns', '/callback', '/hex', '/flush', '/cut', '/state'])
        console.log(path, JSON.stringify(await raw(parts, get(path))));
    console.log('/two HEAD', JSON.stringify(await raw(parts, get('/two', true, 'HEAD'))));
    const large = await fetch(`http://127.0.0.1:${parts.address().port}/large`);
    console.log('/large', (await large.text()).replace(/l+/, (l) => l.length));
    console.log(log.join());
    parts.close();
}
{
    // Many small writes to a reader that is slow: write() gives false in time, and 'drain' comes.
    const flood = await start(async (req, res) => {
        let waits = 0;
        for (let i = 0; i < 400; i++) { if (!res.write('x'.repeat(50000))) { waits++; await once(res, 'drain'); } else await null; if (i % 8 === 0) await sleep(0); }
        console.log('waits', waits > 0);
        res.end();
    });
    const c = net.connect(flood.address().port, '127.0.0.1', () => { c.pause(); c.write(get('/')); });
    await sleep(100);
    let size = 0;
    for await (const chunk of c) size += chunk.length;
    console.log(size > 2e7);
    flood.close();
}
