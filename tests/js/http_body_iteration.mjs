// node:http: the body of a request in every way to read it, whether it came with the head or after it; and the header
// functions of a response.
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

const tick = () => new Promise((r) => setTimeout(r, 5));
const iterate = async (req) => { let s = '', kinds = new Set(); for await (const c of req) { s += c; kinds.add(typeof c === 'string' ? 'string' : c.constructor.name); } return s + ' ' + [...kinds]; };
const handlers = {
    iterate,
    async late(req) { await tick(); return iterate(req); },
    async microtask(req) { await null; await null; return iterate(req); },
    async encoding(req) { req.setEncoding('latin1'); return iterate(req); },
    async twice(req) { const a = await iterate(req); let b; try { b = await iterate(req); } catch (e) { b = e.code; } return a + '|' + b; },
    async events(req) { let s = '', n = 0; req.on('data', (c) => { s += c; n++; }); await once(req, 'end'); return s + ' ' + (n > 0); },
    async readable(req) { let s = ''; req.on('readable', () => { let c; while ((c = req.read()) !== null) s += c; }); await once(req, 'end'); return s; },
    async stops(req) { for await (const c of req) { await tick(); return c + ' ' + req.destroyed; } return 'empty'; },
    async states(req) { const a = [req.complete, req.readableEnded, req.readableFlowing]; const s = await iterate(req); return s + ' ' + [...a.slice(1), req.complete, req.readableEnded, req.readable].join(); },
    async iterator(req) { const it = req[Symbol.asyncIterator](), log = []; for (let r; !(r = await it.next()).done;) log.push(String(r.value)); log.push(JSON.stringify(await it.next())); return log.join(); },
    async pipes(req) { let s = ''; await pipeline(req, new Writable({ write(c, e, done) { s += c; done(); } })); return s; },
    async toArray(req) { return Buffer.concat(await req.toArray()).toString(); },
    async ignored() { return 'not read'; },
    async headers(req, res) {
        res.setHeader('X-One', 1); res.setHeader('x-Two', ['a', 'b']); res.setHeader('X-ONE', 'again'); res.appendHeader('x-two', 'c'); res.setHeader('X-Gone', 'x'); res.removeHeader('x-gone');
        const seen = [res.getHeader('x-one'), res.getHeader('X-TWO').join('+'), res.hasHeader('X-Gone'), res.getHeaderNames().join(), JSON.stringify(res.getHeaders())];
        for (const bad of [() => res.setHeader('a b', 1), () => res.setHeader('x', 'a\nb'), () => res.setHeader('x')]) try { bad(); } catch (e) { seen.push(e.code); }
        res.writeHead(201, 'Made', { 'X-Head': 'h', 'x-one': 'last' });
        try { res.setHeader('late', 1); } catch (e) { seen.push(e.code); }
        res.write('first ');
        return seen.join('; ');
    },
};
const server = http.createServer(async (req, res) => {
    let text;
    try { text = await handlers[req.url.slice(1)](req, res); } catch (e) { text = 'threw ' + (e.code ?? e.message); }
    res.write('<' + text); res.end('>');
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const { port } = server.address();

/// The answer to raw requests whose pieces are written with a pause between them: its first line, the headers that a
/// handler has set, and the body.
async function send(pieces) {
    const socket = net.connect(port, '127.0.0.1'); let s = '';
    socket.on('data', (c) => { s += c; }); socket.on('error', () => {});
    const closed = once(socket, 'close');
    for (const p of pieces) { socket.write(p); await tick(); }
    await closed;
    const at = s.indexOf('\r\n\r\n'), head = s.slice(0, at).split('\r\n');
    const chunks = []; let rest = s.slice(at + 4);
    for (;;) { const e = rest.indexOf('\r\n'), n = parseInt(rest.slice(0, e), 16); if (!n) break; chunks.push(rest.slice(e + 2, e + 2 + n)); rest = rest.slice(e + 4 + n); }
    return [head[0], ...head.filter((h) => /^x-/i.test(h)), chunks.join('')].join(' | ');
}
const head = (name, more) => `POST /${name} HTTP/1.1\r\nHost: a\r\nConnection: close\r\n${more}\r\n\r\n`;
for (const name of Object.keys(handlers)) {
    const bodies = {
        together: [head(name, 'Content-Length: 5') + 'hello'],
        after: [head(name, 'Content-Length: 5'), 'hello'],
        chunked: [head(name, 'Transfer-Encoding: chunked') + '5\r\nhello\r\n0\r\n\r\n'],
        none: [head(name, 'Content-Length: 0')],
    };
    for (const [how, pieces] of Object.entries(bodies)) console.log(name, how, await send(pieces));
}
// Two requests in one piece: each has its own body.
console.log(await new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1'); let s = '';
    socket.on('data', (c) => { s += c; }); socket.on('close', () => done(s.match(/<[^>]*>/g).join(' ')));
    socket.write(head('iterate', 'Content-Length: 3').replace('Connection: close\r\n', '') + 'one' + head('iterate', 'Content-Length: 3') + 'two');
}));
server.close();
