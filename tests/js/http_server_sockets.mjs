// node:http and node:https servers over net.Socket and tls.TLSSocket: the bytes on the wire, bodies and answers in
// parts, the times they wait, and what ends a connection.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';

const start = async (options, handler, make = http.createServer) => {
    const server = make(options, handler).listen(0, '127.0.0.1');
    await once(server, 'listening');
    return [server, server.address().port];
};
const close = (server) => new Promise((resolve) => server.close(resolve));
/// Sends the text and gives what comes until the connection ends, or for `ms`.
const raw = (port, text, ms = 3000) => new Promise((resolve) => {
    let got = '';
    const c = net.connect(port, '127.0.0.1', () => c.write(Buffer.from(text, 'latin1')));
    const timer = setTimeout(() => c.destroy(), ms);
    c.on('data', (d) => (got += d)).on('error', () => {}).on('close', () => { clearTimeout(timer); resolve(got.replace(/Date: [^\r]*/g, 'Date: D')); });
});
const show = async (label, promise) => console.log(label, JSON.stringify(await promise));

{
    const [server, port] = await start({}, async (req, res) => {
        req.on('error', () => {});
        if (req.url === '/socket') return res.end([req.socket instanceof net.Socket, req.socket === res.socket, req.socket.encrypted, req.socket.localPort === port, req.socket.bytesRead > 0].join());
        if (req.url === '/head') { res.writeHead(201, 'Made', { 'X-A': ['1', '2'] }); return res.end(`${res.headersSent}`); }
        if (req.url === '/empty') { res.statusCode = 204; return res.end(); }
        if (req.url === '/destroy') return res.destroy();
        let size = 0;
        try { for await (const chunk of req) size += chunk.length; } catch (e) { return console.log(e.code); }
        res.write(`${size} `);
        res.write('');
        await Bun.sleep(5);
        res.end(JSON.stringify(req.trailers) + req.complete);
    });
    const get = (path, rest = '') => `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n${rest}\r\n`;
    await show('socket', raw(port, get('/socket')));
    await show('two requests', raw(port, 'GET /socket HTTP/1.1\r\nHost: x\r\n\r\n' + get('/head')));
    await show('204', raw(port, get('/empty')));
    await show('HEAD', raw(port, get('/head').replace('GET', 'HEAD')));
    await show('1.0', raw(port, 'GET /x HTTP/1.0\r\n\r\n'));
    await show('chunked', raw(port, get('/x', 'Transfer-Encoding: chunked\r\n').replace('GET', 'POST') + '5;e=1\r\nhello\r\nA\r\n0123456789\r\n0\r\nX-T: 1\r\n\r\n'));
    await show('100', raw(port, get('/x', 'Expect: 100-continue\r\nContent-Length: 2\r\n').replace('GET', 'POST') + 'ab'));
    await show('destroy', raw(port, get('/destroy')));
    for (const bad of [get('/\xe9'), 'JUNK\r\n\r\n', 'GET / HTTP/1.1\r\n\r\n', get('/', 'A b: c\r\n'), get('/', 'X: ' + 'a'.repeat(20000) + '\r\n'), get('/x', 'Transfer-Encoding: chunked\r\n') + 'zz\r\n'])
        await show('bad', raw(port, bad));
    const big = await fetch(`http://127.0.0.1:${port}/x`, { method: 'POST', body: new Uint8Array(3e6) });
    console.log(await big.text());
    await close(server);
}
{
    // 'finish' waits for the bytes, and close() for the connections.
    let reading = false;
    const [server, port] = await start({}, (req, res) => {
        res.on('finish', () => console.log('finish', reading)).on('close', () => console.log('response closed'));
        server.close(() => console.log('server closed'));
        res.end(Buffer.alloc(3e7));
    });
    const c = net.connect(port, '127.0.0.1', () => { c.pause(); c.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n'); });
    await Bun.sleep(100);
    reading = true;
    let size = 0;
    for await (const chunk of c) size += chunk.length;
    console.log(size > 3e7);
}
{
    // closeAllConnections() leaves the listener.
    const [server, port] = await start({}, (req, res) => res.end('again'));
    const c = net.connect(port, '127.0.0.1');
    await Promise.all([once(c, 'connect'), once(server, 'connection')]);
    server.closeAllConnections();
    await once(c, 'close');
    console.log(server.listening, await (await fetch(`http://127.0.0.1:${port}`)).text());
    await close(server);
}
{
    // A client that goes away; an error for one that breaks the protocol.
    const [server, port] = await start({}, (req, res) => {
        res.on('finish', () => console.log('never'));
        req.on('aborted', () => console.log('aborted')).on('error', (e) => console.log(e.code, e.message)).on('close', () => console.log('request closed'));
        res.write('part');
    });
    server.on('clientError', (e, socket) => { console.log('clientError', e.name, socket instanceof net.Socket); socket.end('HTTP/1.1 400 Mine\r\n\r\n'); });
    await raw(port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n', 50);
    await show('mine', raw(port, 'JUNK\r\n\r\n'));
    await close(server);
}
{
    // The times: a head, a body, an idle socket.
    const [server, port] = await start({ headersTimeout: 60, requestTimeout: 60, connectionsCheckingInterval: 20 }, (req, res) => req.resume());
    console.log(http.createServer().headersTimeout, http.createServer().requestTimeout);
    await show('no head', raw(port, ''));
    await show('half a head', raw(port, 'GET / HT'));
    await show('half a body', raw(port, 'POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 9\r\n\r\nab'));
    await close(server);
    const [idle, idlePort] = await start({}, () => {});
    idle.setTimeout(30, (socket) => { console.log('timeout', socket instanceof net.Socket); socket.destroy(); });
    await show('idle', raw(idlePort, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n'));
    await close(idle);
}
{
    const dir = new URL('./fixtures/', import.meta.url);
    const cert = readFileSync(new URL('test-cert.pem', dir)), key = readFileSync(new URL('test-key.pem', dir));
    const [server, port] = await start({ cert, key, handshakeTimeout: 60 }, (req, res) => res.end([req.socket instanceof tls.TLSSocket, req.socket.encrypted].join()), https.createServer);
    console.log(server instanceof tls.Server, server instanceof http.Server);
    server.on('tlsClientError', (e) => console.log('tlsClientError', e.code));
    await show('no handshake', raw(port, ''));
    console.log(await (await fetch(`https://127.0.0.1:${port}`, { tls: { rejectUnauthorized: false } })).text());
    await close(server);
    for (const options of [{ cert: 'x', key }, { cert, key: 'x' }, { cert, key: cert }, {}]) try { https.createServer(options); console.log('ok'); } catch (e) { console.log(e.name, e.code); }
}
