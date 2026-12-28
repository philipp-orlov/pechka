// Bodies with a content-encoding: more members, junk after them, a raw stream as deflate, none at all.
import zlib from 'node:zlib';
import net from 'node:net';
const a = zlib.gzipSync('first '), b = zlib.gzipSync('second'), z = Buffer.alloc(5), j = Buffer.from('junk'), d = zlib.deflateSync('zlib'), r = zlib.deflateRawSync('raw'), all = Buffer.concat;
let body, coding; const s = net.createServer((c) => { c.once('data', () => { c.write(`HTTP/1.1 200 OK\r\ncontent-encoding: ${coding}\r\nconnection: close\r\ncontent-length: ${body.reduce((n, x) => n + x.length, 0)}\r\n\r\n`); let i = 0; const next = () => i < body.length ? (c.write(body[i++]), setTimeout(next, 20)) : c.end(); next(); }); c.on('error', () => 0); }).listen(0); await new Promise((r) => s.once('listening', r));
for (const [n, k, p] of [['one', 'gzip', [a]], ['two', 'gzip', [all([a, b])]], ['twoparts', 'gzip', [a, b]], ['zeros', 'gzip', [all([a, z])]], ['junk', 'gzip', [all([a, j])]], ['junkpart', 'gzip', [a, j]], ['deflate', 'deflate', [d]], ['raw', 'deflate', [r]], ['deflate junk', 'deflate', [d, j]], ['empty', 'gzip', []], ['headcut', 'gzip', [a.subarray(0, 4), a.subarray(4)]]]) { body = p; coding = k; try { console.log(n, await (await fetch(`http://127.0.0.1:${s.address().port}/`)).text()); } catch (e) { console.log(n, e.name, e.code, e.message); } }
s.close();
