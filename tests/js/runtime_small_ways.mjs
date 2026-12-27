// The short ways of small operations, next to the general ones: process.env and cwd, writeFile over a longer file,
// file URLs, crc32 of text, querystring, StringDecoder, Bun.stringWidth and deep equality.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import qs from 'node:querystring';
import zlib from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { timingSafeEqual } from 'node:crypto';

const env = process.env;
console.log(env.PK_ONE, env.PK_ONE, 'PK_ONE' in env, env.hasOwnProperty('PK_ONE'), typeof env.toString, 'toString' in env);
env.PK_ONE = 1;
console.log(env.PK_ONE, 'PK_ONE' in env, env.hasOwnProperty('PK_ONE'), Object.keys(env).includes('PK_ONE'));
env.PK_ONE = 'two';
console.log(env.PK_ONE, delete env.PK_ONE, env.PK_ONE, 'PK_ONE' in env);

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'small-')));
const before = process.cwd();
process.chdir(dir);
console.log(process.cwd() === dir, process.cwd() === dir);
process.chdir('..');
console.log(process.cwd() === path.dirname(dir));
try { process.chdir('/no/such/place'); } catch (e) { console.log(e.code, process.cwd() === path.dirname(dir)); }
process.chdir(before);
console.log(process.cwd() === before);

const f = path.join(dir, 'f');
fs.writeFileSync(f, 'a long text');
fs.writeFileSync(f, 'short');
console.log(fs.readFileSync(f, 'utf8'));
await fs.promises.writeFile(f, new Uint8Array([65, 66]));
console.log(fs.readFileSync(f, 'utf8'));
await Bun.write(f, '');
console.log(fs.statSync(f).size);
fs.writeFileSync(f, 'x');
fs.appendFileSync(f, 'y');
try { fs.writeFileSync(f, 'z', { flag: 'wx' }); } catch (e) { console.log(e.code, fs.readFileSync(f, 'utf8')); }
fs.writeFileSync('/dev/null', 'gone');
try { fs.writeFileSync(dir, 'x'); } catch (e) { console.log(e.code, e.syscall); }
try { fs.writeFileSync(path.join(dir, 'no', 'f'), 'x'); } catch (e) { console.log(e.code, e.syscall); }
console.log(fs.readdirSync(dir), (fs.statSync(f).mode & 0o600) === 0o600);

for (const u of ['file:///a/b.c', 'file:///', 'file:///a//b/', 'file:///a/./b', 'file:///a/../b', 'file:///a/.b/..c', 'file:///a%20b', 'file:///a b',
    'file:///a?b=1', 'file:///a#b', 'file:///ä', 'file://localhost/a', 'file:/a/b', 'FILE:///a', 'file:///a\\b', 'file:///a\nb', new URL('file:///x%41')]) console.log(fileURLToPath(u));
for (const u of ['file:///a%2fb', 'file://host/a', 'http://a/b']) try { fileURLToPath(u); } catch (e) { console.log(e.code); }

for (const t of ['', 'hello', 'é€𝒳', '\ud800']) console.log(Bun.hash.crc32(t), zlib.crc32(t), zlib.crc32(Buffer.from(t)));
console.log(qs.stringify({ a: 1, b: ['x y', "it's", true], 'ü(1)': null, c: 'A-_.~!*' }), qs.stringify({ a: [], b: 2 }, ';', ':'), qs.escape(5), qs.escape("(a)'"));
console.log(qs.parse('a=1&b=x+y&a=%C3%BC&&c&=d&e=%zz'));

const d = new StringDecoder();
const euro = Buffer.from('a€b');
console.log([d.write(euro.subarray(0, 1)), d.write(euro.subarray(1, 2)), d.write(euro.subarray(2, 3)), d.write(euro.subarray(3)), d.write(new Uint8Array([104, 105])), d.write(Buffer.alloc(0)), d.end()]);
console.log(d.write(euro.subarray(1, 3)).length, d.lastNeed > 0, d.end(Buffer.from('x')));

for (const s of ['hello', 'a\x1b[31mred\x1b[0m wörld', 'e\u0301a', 'a\u200db', '1\ufe0f\u20e3', '日本 ab', 'a\x1b[38;5;1mb\x1b[2Kc', 'ÿ\u00ad¡x', 'a\nb', '\u0600ab', '🇩🇪é', 'x\x1b]8;;u\x07y\x1b]8;;\x07'])
    console.log(JSON.stringify(s), Bun.stringWidth(s), Bun.stringWidth(s, { countAnsiEscapeCodes: true }), Bun.stringWidth(s, { ambiguousIsNarrow: false }));

const loop = {};
loop.x = loop;
const deep = (n, v) => { for (let i = 0; i < n; i++) v = { v }; return v; };
class A { constructor() { this.a = 1; } }
const pairs = [[{ a: undefined }, {}], [[1, ,], [1]], [[,], [undefined]], [loop, loop], [deep(40, loop), deep(40, loop)], [deep(40, 1), deep(40, 1)], [deep(40, 1), deep(40, 2)],
    [new A(), { a: 1 }], [new A(), new A()], [{ d: new Date(1) }, { d: new Date(1) }], [{ d: new Date(1) }, { d: new Date(2) }], [new Map([[1, { a: 1 }]]), new Map([[1, { a: 1 }]])],
    [{ a: 1 }, { a: '1' }], [NaN, NaN], [{ a: 0 }, { a: -0 }], [[1, 2, 3], [1, 2, 3]], [{ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }], [{ b: 1, a: { c: 1 } }, { a: { c: 1 }, b: 1 }], [{}, []]];
console.log(pairs.map(([a, b]) => +isDeepStrictEqual(a, b)).join(' '));
console.log(timingSafeEqual(Buffer.from('abc'), new Uint8Array([97, 98, 99])), timingSafeEqual(Buffer.from('abc'), Buffer.from('abd')), timingSafeEqual(new Uint16Array([1, 256]), new Uint8Array([1, 0, 0, 1]).buffer));
fs.rmSync(dir, { recursive: true });
