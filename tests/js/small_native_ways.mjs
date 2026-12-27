// The short ways of natives for few bytes: an HMAC's handle used again, a cipher's text with no Buffer between, a
// decoder that is kept, small files written and read at once.
import { createHmac, createCipheriv, createDecipheriv } from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Hmac: two at work at the same time, other names, long keys, a second digest.
const mac = (name, key, text, enc) => createHmac(name, key).update(text).digest(enc);
for (const name of ['sha256', 'SHA256', 'md5', 'sha1', 'sha512', 'sha256'])
    for (const key of ['', 'k', 'k'.repeat(64), 'k'.repeat(200)]) console.log(name, key.length, mac(name, key, 'hello', 'hex'), mac(name, key, '', 'base64'));
{
    const a = createHmac('sha256', 'a'), b = createHmac('sha256', 'b');
    a.update('1'); b.update('2'); a.update('3');
    const da = a.digest('hex'), c = createHmac('sha256', 'c'), db = b.digest('latin1').length;
    console.log(da === mac('sha256', 'a', '13', 'hex'), db, c.update('x').digest('hex') === mac('sha256', 'c', 'x', 'hex'), JSON.stringify(a.digest('hex')), a.digest().length);
    try { a.update('more'); console.log('taken'); } catch (e) { console.log(e.code); }
    const d = mac('sha256', 'k', 'x');
    console.log(Buffer.isBuffer(d), d.length, d.toString('hex') === mac('sha256', 'k', 'x', 'hex'));
}

// Ciphers: every form in, every form out.
const key = Buffer.alloc(32, 7), iv = Buffer.alloc(16, 9);
for (const enc of ['hex', 'base64', 'latin1', 'buffer', undefined])
    for (const text of ['', 'short', 'sixteen bytes ok', 'h\u00e9llo \u20ac \u{1f600} a longer text of more than one block']) {
        const c = createCipheriv('aes-256-cbc', key, iv), parts = [c.update(text, 'utf8', enc), c.update(text, undefined, enc), c.final(enc)];
        const all = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, enc) : p)));
        const d = createDecipheriv('aes-256-cbc', key, iv);
        const back = Buffer.concat([d.update(all), d.final()]).toString();
        console.log(enc, parts.map((p) => typeof p + (Buffer.isBuffer(p) ? 'B' : '')).join(), all.toString('hex'), back === text + text);
    }
{
    const c = createCipheriv('aes-128-gcm', key.subarray(0, 16), iv.subarray(0, 12)), out = c.update('6869', 'hex', 'hex') + c.final('hex');
    console.log(out, c.getAuthTag().toString('hex'));
    const d = createDecipheriv('aes-256-cbc', key, iv);
    d.update('00'.repeat(16), 'hex', 'utf8');
    try { d.final('utf8'); } catch (e) { console.log(e.code); }
}

// Inflate: every size, cut data, bytes after the end, two members, a limit.
const why = (f) => { try { const r = f(); return r.length + ':' + r.toString('latin1', 0, 12); } catch (e) { return e.code + ' ' + e.name; } };
for (const size of [0, 1, 100, 5000, 65535, 65536, 65537, 300000]) {
    const data = Buffer.from('some text that repeats, '.repeat(size / 24 + 1)).subarray(0, size);
    const z = { gunzipSync: zlib.gzipSync(data), inflateSync: zlib.deflateSync(data), inflateRawSync: zlib.deflateRawSync(data) };
    for (const [f, b] of Object.entries(z)) {
        console.log(size, f, zlib[f](b).equals(data), why(() => zlib[f](b.subarray(0, b.length - 1))), why(() => zlib[f](b.subarray(0, 5))), why(() => zlib[f](b, { maxOutputLength: 50 })));
        const bad = Buffer.from(b);
        bad[bad.length >> 1] ^= 0xff;
        if (f !== 'inflateRawSync') console.log(why(() => zlib[f](bad)).split(' ')[0].startsWith('Z_') || size === 0);
    }
    const two = Buffer.concat([z.gunzipSync, z.gunzipSync]);
    console.log(zlib.gunzipSync(two).length === size * 2, Bun.gunzipSync(z.gunzipSync).length, Bun.inflateSync(z.inflateRawSync).length);
}
console.log(why(() => zlib.gunzipSync(Buffer.alloc(0))), why(() => zlib.gunzipSync(Buffer.from('not gzip at all, no, not that'))), why(() => zlib.unzipSync(zlib.gzipSync('hi'))));

// Files.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pechka-small-'));
const at = (name) => path.join(dir, name);
try {
    console.log(await Bun.write(at('a'), 'h\u00e9llo'), fs.readFileSync(at('a'), 'utf8'));
    console.log(await Bun.write(at('a'), 'x'), fs.readFileSync(at('a'), 'utf8'), fs.readFileSync(at('a')).length);
    console.log(await Bun.write(at('a'), ''), fs.statSync(at('a')).size);
    console.log(await Bun.write(at('b'), new Uint16Array([1, 2, 3])), [...fs.readFileSync(at('b'))].join());
    console.log(await Bun.write(at('b'), new DataView(new ArrayBuffer(5), 1, 3)), [...fs.readFileSync(at('b'))].join());
    console.log(await Bun.write(at('new/dir/c'), 'made'), fs.readFileSync(at('new/dir/c'), 'utf8'));
    console.log(await Bun.write(at('gone/c'), 'x', { createPath: false }).catch((e) => e.code), await Bun.write(dir, 'x').catch((e) => e.code));
    fs.symlinkSync(at('a'), at('link'));
    console.log(await Bun.write(at('link'), 'through'), fs.readFileSync(at('a'), 'utf8'), fs.lstatSync(at('link')).isSymbolicLink());
    for (const size of [0, 1, 16383, 16384, 16385, 32767, 32768, 32769, 262143, 262144, 262145, (2 << 20) - 1, 2 << 20, (2 << 20) + 1]) {
        const data = Buffer.alloc(size, 'abcdefg');
        const n = await Bun.write(at('s'), data), sync = fs.readFileSync(at('s')), later = await fsp.readFile(at('s')), text = fs.readFileSync(at('s'), 'latin1');
        console.log(n, sync.equals(data), later.equals(data), text.length, (await Bun.file(at('s')).bytes()).length);
    }
    console.log(fs.readFileSync('/proc/self/status', 'utf8').length > 100, fs.readFileSync('/dev/null').length);
    try { fs.readFileSync(dir); } catch (e) { console.log(e.code); }
    // A pipe: its reader gets the bytes.
    spawnSync('mkfifo', [at('pipe')]);
    const reader = fsp.readFile(at('pipe'), 'utf8');
    await Bun.sleep(20);
    console.log(await Bun.write(at('pipe'), 'to the pipe'), await reader);
} finally { fs.rmSync(dir, { recursive: true }); }
