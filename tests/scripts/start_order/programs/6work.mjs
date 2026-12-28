import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import util from 'node:util';
execFileSync('true');
await new Promise((r) => spawn('true').on('close', r));
await Bun.spawn(['true']).exited;
await Bun.$`echo x`.text();
crypto.createHash('sha256').update('x').digest('hex');
Bun.hash('x');
zlib.gunzipSync(zlib.gzipSync('some text, some text, some text'));
let n = 0;
new EventEmitter().on('x', () => n++).emit('x');
await pipeline(Readable.from(['a', 'b']), async function* (s) { for await (const c of s) yield c; }, async (s) => { for await (const c of s) n += c.length; });
setTimeout(() => {}, 1);
const sorted = Array.from({ length: 3000 }, (_, i) => (i * 7919) % 3001).sort((a, b) => a - b).map((x) => x * 2).filter((x) => x % 3).reduce((a, b) => a + b, 0);
const m = new Map(), s = new Set();
for (let i = 0; i < 3000; i++) { m.set('k' + (i % 100), i); s.add(i); n += 'a,b'.split(',').length + /b(.)/.exec('abc').length; }
console.log(util.inspect({ a: [1, { b: 2 }], c: 'x', m: new Map([[1, 2]]) }), sorted, n, new Date(0).toISOString(), structuredClone({ a: 1 }));
class A { #x = 1; get x() { return this.#x; } static async *g() { yield 1; } }
for await (const v of A.g()) n += v + new A().x;
try { null.x; } catch (e) { n += e.stack.length; }
