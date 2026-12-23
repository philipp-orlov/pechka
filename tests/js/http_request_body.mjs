// The body of a node:http request, read in every way a program reads one: small, in pieces, chunked and none.
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { Transform, Writable, finished, pipeline } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

const watch = (req, names = ['resume', 'pause', 'end', 'close', 'error', 'aborted']) => { const seen = []; for (const n of names) req.on(n, () => seen.push(n)); return seen; };
const ways = {
    async events(req) { const seen = watch(req); let s = ''; req.on('data', (c) => { s += c; }); await once(req, 'end'); const at = [req.complete, req.readableEnded]; await sleep(1); return [s, at, seen, req.destroyed, req.readableEnded]; },
    async plain(req) { let s = ''; req.on('data', (c) => { s += c; }); await new Promise((r) => req.on('end', r)); return [s]; },
    async iterate(req) { let s = ''; for await (const c of req) s += c; return [s, req.readableEnded, req.destroyed, req.complete]; },
    async iterateWatched(req) { const seen = watch(req); let s = ''; for await (const c of req) s += c; return [s, seen]; },
    async iterateLate(req) { await sleep(5); let s = ''; for await (const c of req) s += c; return [s]; },
    async iterateTouched(req) { let s = ''; for await (const c of req) { s += c; void req.readableLength; } return [s, req.readableEnded]; },
    async iterateLeft(req) { let n = 0; for await (const c of req) { n = c.length > 0 ? 1 : 0; break; } return [n, req.destroyed]; },
    async byHand(req) { const it = req[Symbol.asyncIterator](); const p = [it.next(), it.next()]; void p; let s = ''; for (;;) { const r = await (p.shift() || it.next()); if (r.done) break; s += r.value; } return [s, (await it.next()).done]; },
    async late(req) { await sleep(5); let s = ''; req.on('data', (c) => { s += c; }); await once(req, 'end'); return [s]; },
    async paused(req) { let s = '', n = 0; req.on('data', (c) => { s += c; if (n++ === 0) { req.pause(); setTimeout(() => req.resume(), 3); } }); await once(req, 'end'); return [s, req.isPaused()]; },
    async encoding(req) { req.setEncoding('utf8'); let s = '', t = ''; req.on('data', (c) => { s += c; t = typeof c; }); await once(req, 'end'); return [s, t]; },
    async encodingLate(req) { const t = []; req.on('data', (c) => t.push(typeof c)); req.setEncoding('latin1'); await once(req, 'end'); return [[...new Set(t)]]; },
    async readable(req) { let s = ''; req.on('readable', () => { let c; while ((c = req.read()) !== null) s += c; }); await once(req, 'end'); return [s]; },
    async pipe(req) { let s = ''; const w = req.pipe(new Transform({ transform(c, e, cb) { cb(null, String(c).toUpperCase()); } })); for await (const c of w) s += c; return [s]; },
    async pipeline(req) { let s = ''; await new Promise((r, j) => pipeline(req, new Writable({ write(c, e, cb) { s += c; cb(); } }), (e) => (e ? j(e) : r()))); return [s]; },
    async finished(req) { req.resume(); const e = await new Promise((r) => finished(req, (e) => r(e))); return [e]; },
    async resume(req) { const seen = watch(req); req.resume(); await once(req, 'close'); return [seen, req.readableFlowing]; },
    async toArray(req) { return [Buffer.concat(await req.toArray()).toString()]; },
    async unread(req) { return ['', typeof req.on, req.readable]; },
    async unreadWatched(req) { req.on('end', () => {}); return ['']; },
    async twice(req) { let a = 0, b = 0; req.on('data', (c) => { a += c.length; }); req.on('data', (c) => { b += c.length; }); await once(req, 'end'); return [a === b, a]; },
    async once(req) { const [c] = await Promise.race([once(req, 'data'), once(req, 'end').then(() => ['none'])]); return [String(c).slice(0, 3)]; },
    async own(req) { let got = 0; req.on('mine', () => { got++; }); let s = ''; req.on('data', (c) => { s += c; }); await once(req, 'end'); await sleep(2); req.emit('mine'); return [s, got]; },
};
const server = http.createServer(async (req, res) => {
    let out;
    try { out = await ways[req.url.slice(1)](req, res); } catch (e) { out = ['threw', e.code || e.message]; }
    res.end(JSON.stringify(out.map((x) => (typeof x === 'string' && x.length > 40 ? `${x.length}:${x.slice(0, 6)}` : x === undefined ? 'undefined' : x))));
});
server.listen(0);
await once(server, 'listening');
const { port } = server.address();

// One connection for all requests of a way, so that a body left over would break the next.
async function ask(way, parts) {
    const socket = net.connect(port, '127.0.0.1');
    let text = '';
    socket.on('data', (c) => { text += c; });
    const answer = async () => { for (let i = 0; i < 400; i++) { const m = /Content-Length: (\d+)\r\n\r\n/.exec(text); if (m && text.length >= m.index + m[0].length + +m[1]) { const at = m.index + m[0].length, b = text.slice(at, at + +m[1]); text = text.slice(at + +m[1]); return b; } if (socket.closed) return 'closed'; await sleep(2); } return 'no answer'; };
    const out = [];
    for (const p of parts) { for (const piece of p) { if (typeof piece === 'number') await sleep(piece); else socket.write(piece); } out.push(await answer()); }
    socket.destroy();
    return out;
}
const head = (way, extra = '') => `POST /${way} HTTP/1.1\r\nHost: x\r\n${extra}\r\n`;
const big = 'z'.repeat(200000);
for (const way of Object.keys(ways)) {
    const out = await ask(way, [
        [head(way, 'Content-Length: 5\r\n') + 'hello'],
        [head(way, 'Content-Length: 6\r\n'), 4, 'abc', 4, 'def'],
        [head(way, 'Transfer-Encoding: chunked\r\n') + '3\r\none\r\n3\r\ntwo\r\n0\r\n\r\n'],
        [`GET /${way} HTTP/1.1\r\nHost: x\r\n\r\n`],
        [head(way, `Content-Length: ${big.length}\r\n`) + big],
    ]);
    console.log(way); for (const o of out) console.log('   ', o);
}
// The peer goes in the middle of a body.
for (const [name, read] of [['events', (req, tell) => { req.on('data', () => {}); req.on('error', (e) => tell('error ' + e.code)); req.on('aborted', () => tell('aborted')); req.on('end', () => tell('end')); req.on('close', () => tell('close')); }],
    ['iterate', async (req, tell) => { try { for await (const c of req) tell('chunk'); tell('done'); } catch (e) { tell('threw ' + e.code); } }]]) {
    const seen = [];
    const s = http.createServer((req) => { read(req, (x) => seen.push(x)); });
    s.listen(0); await once(s, 'listening');
    const c = net.connect(s.address().port, '127.0.0.1');
    c.write(head('x', 'Content-Length: 10\r\n') + 'abc'); await sleep(20); c.destroy(); await sleep(20);
    console.log('gone,', name, seen.join(' ')); s.close();
}
// A pause holds the end back too, however large the pieces are.
{
    let early = 0;
    const s = http.createServer((req, res) => { let resumed = false, first = true; req.on('data', () => { if (first) { first = false; req.pause(); setTimeout(() => { resumed = true; req.resume(); }, 2); } }); req.on('end', () => { if (!resumed) early++; res.end('x'); }); });
    s.listen(0); await once(s, 'listening');
    for (let i = 0; i < 60; i++) { const c = net.connect(s.address().port, '127.0.0.1'); c.write(head('x', `Content-Length: ${big.length}\r\n`) + big); await once(c, 'data'); c.destroy(); }
    console.log('ended while paused', early); s.close();
}
// Two requests in one write.
console.log('pipelined', await ask('plain', [[head('plain', 'Content-Length: 1\r\n') + 'a' + head('iterate', 'Content-Length: 1\r\n') + 'b'], []]));
server.close();
server.closeAllConnections();
