// The zip archives of Bun.Archive as Bun 1.5 makes and reads them: writing, reading, passwords, encodings, unsafe and
// ambiguous archives, and the limits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const A = Bun.Archive;
process.umask(0o22);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));
const d = (name) => path.join(tmp, name);
let dirs = 0;
const fresh = () => d('out' + dirs++);
const t = async (label, fn) => {
    try { console.log(label, await fn()); } catch (e) { console.log(label, 'ERR', e.name, e.code, e.message); }
};
const list = async (archive, glob) => { const out = []; for (const [k, v] of await archive.files(glob)) out.push(JSON.stringify(k) + ':' + v.size); return out.join(' '); };
const walk = (dir, base = dir) => {
    const out = [];
    for (const name of fs.readdirSync(dir).sort()) {
        const p = path.join(dir, name), st = fs.lstatSync(p), rel = path.relative(base, p).split(path.sep).join('/');
        if (st.isDirectory()) out.push(rel + '/ ' + (st.mode & 0o777).toString(8), ...walk(p, base));
        else if (st.isSymbolicLink()) out.push(rel + ' -> ' + fs.readlinkSync(p));
        else out.push(rel + ' ' + (st.mode & 0o777).toString(8) + ' ' + st.size);
    }
    return out;
};
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const field = (id, ...data) => { const b = Buffer.concat(data); return Buffer.concat([u16(id), u16(b.length), b]); };
const DEC25 = 25 | 12 << 5 | 40 << 9;

// Makes a raw archive. 'local' overrides fields in the local header, 'to' the size that is told.
const mk = (entries, { before = '', after = '', comment = '', zip64 = false, count = entries.length } = {}) => {
    const parts = [Buffer.from(before)], central = [];
    const base = parts[0].length;
    let at = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name), raw = Buffer.from(e.data ?? '');
        const body = e.body ?? (e.method === 8 ? Buffer.from(Bun.deflateSync(raw)) : raw);
        const h = { flags: 0, method: 0, time: 0x6000, crc: Bun.hash.crc32(raw), packed: body.length, size: raw.length, extra: Buffer.alloc(0), ...e, name };
        const header = (x) => Buffer.concat([u16(20), u16(x.flags), u16(x.method), u16(x.time), u16(DEC25), u32(x.crc), u32(x.packed), u32(x.size), u16(x.name.length), u16(x.extra.length)]);
        const l = { ...h, ...e.local };
        l.name = Buffer.from(l.name);
        const place = e.at ?? at;
        const block = Buffer.concat([Buffer.from('PK\x03\x04'), header(l), l.name, l.extra, body, e.descriptor ?? Buffer.alloc(0)]);
        parts.push(block);
        at += block.length;
        central.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, e.host ?? 3]), header(h), u16(0), u16(0), u16(0), u32(e.dos ?? (e.mode === undefined ? 0 : e.mode * 65536)), u32(place), name, h.extra]));
    }
    const index = Buffer.concat(central);
    parts.push(index);
    if (zip64) parts.push(Buffer.from('PK\x06\x06'), u64(44), u16(45), u16(45), u32(0), u32(0), u64(count), u64(count), u64(index.length), u64(at), Buffer.from('PK\x06\x07'), u32(0), u64(at + index.length), u32(1));
    parts.push(Buffer.from('PK\x05\x06'), u16(0), u16(0), u16(zip64 ? 0xffff : count), u16(zip64 ? 0xffff : count), u32(zip64 ? 0xffffffff : index.length), u32(zip64 ? 0xffffffff : at), u16(comment.length), Buffer.from(comment), Buffer.from(after));
    return Buffer.concat(parts);
};
// Reads both headers of each entry of an archive without extra data.
const dump = (bytes) => {
    const b = Buffer.from(bytes), out = [];
    for (let at = b.indexOf('PK\x01\x02'); b.toString('latin1', at, at + 4) === 'PK\x01\x02';) {
        const n = b.readUInt16LE(at + 28), x = b.readUInt16LE(at + 30), local = b.readUInt32LE(at + 42);
        const same = b.subarray(at + 6, at + 32).equals(b.subarray(local + 4, local + 30));
        out.push([b.toString('utf8', at + 46, at + 46 + n), 'flags=' + b.readUInt16LE(at + 8).toString(16), 'method=' + b.readUInt16LE(at + 10), 'size=' + b.readUInt32LE(at + 24), 'extra=' + x, 'mode=' + (b.readUInt32LE(at + 38) >>> 16).toString(8), 'dos=' + b[at + 38], same].join(' '));
        at += 46 + n + x;
    }
    return out.join('\n  ');
};

// Writing.
const random = crypto.createHash('sha512').update('x').digest();
const files = { mimetype: 'application/epub+zip', 'a/b.txt': 'text '.repeat(200), 'random.bin': random, 'ü.txt': 'x', 'dir/': '', 'run.sh': { data: '#!/bin/sh', mode: 0o755 }, empty: '' };
await t('deflate', async () => '\n  ' + dump(await new A(files, { format: 'zip' }).bytes()));
await t('store', async () => '\n  ' + dump(await new A(files, { format: 'zip', compress: 'store' }).bytes()));
await t('zstd', async () => '\n  ' + dump(await new A(files, { format: 'zip', compress: 'zstd', level: 19 }).bytes()));
await t('levels', async () => { const text = { a: Array.from({ length: 9000 }, (_, i) => ["the archive", "holds", "files", "of text", "and more", "words"][i * i % 17 % 6] + (i % 7 ? " " : i % 90)).join("") }; const [low, high] = await Promise.all([1, 12].map((level) => new A(text, { format: 'zip', level }).bytes())); return low.length > high.length; });
for (const compress of ['deflate', 'store', 'zstd']) await t('read back ' + compress, async () => { const a = new A(files, { format: 'zip', compress }); const f = await new A(await a.blob()).files(); return await list(a) + ' ' + (await f.get('a/b.txt').text() === files['a/b.txt']) + ' ' + random.equals(Buffer.from(await f.get('random.bin').bytes())); });
await t('paths', async () => list(new A({ '/abs': '1', '../up': '1', './x/./y/../z': '1', 'w\\v': '1', './': '' }, { format: 'zip' })));
for (const bad of [{ a: '', './a': '' }, { a: '', 'a/b': '' }, { 'a/b': '', a: '' }, { 'a/': '', a: '' }, { 'a/': 'x' }, { '..': 'x' }, { 'nul\0': 'x' }]) await t('bad paths ' + JSON.stringify(bad), () => new A(bad, { format: 'zip' }));
await t('path too long', () => new A({ ['x'.repeat(65536)]: '' }, { format: 'zip' }));
await t('time of a File', async () => { const time = 1e12 + 1000; const f = await new A({ a: new File(['x'], 'a', { lastModified: time }) }, { format: 'zip' }).files(); return f.get('a').lastModified === time; });
await t('Bun.file()', async () => { fs.writeFileSync(d('disk'), 'on disk', { mode: 0o750 }); fs.utimesSync(d('disk'), 5e8, 5e8); const dir = fresh(); await new A({ f: Bun.file(d('disk')) }, { format: 'zip' }).extract(dir); const st = fs.statSync(path.join(dir, 'f')); return walk(dir) + ' ' + st.mtimeMs; });
await t('65535 entries', async () => { const b = await new A(Object.fromEntries(Array.from({ length: 65535 }, (_, i) => ['f' + i, ''])), { format: 'zip' }).bytes(); return b.indexOf('PK\x06\x06') > 0 && (await new A(b).files()).size; });
const magic = (file) => fs.readFileSync(d(file)).toString('latin1', 0, 4) === 'PK\x03\x04' ? 'zip' : 'not zip';
await t('write', async () => {
    await A.write(d('a.zip'), { a: 'x' });
    await A.write(d('a.ZIP2'), { a: 'x' });
    await A.write(d('b.ZIP'), { a: 'x' }, { compress: 'store' });
    await A.write(d('c.jar'), { a: 'x' }, { format: 'zip' });
    await A.write(d('d.zip'), { a: 'x' }, { compress: 'gzip' });
    await A.write(d('e.zip'), new A({ a: 'x' }));
    await A.write(d('f.zip'), { a: 'x' }, { format: 'tar' });
    return ['a.zip', 'a.ZIP2', 'b.ZIP', 'c.jar', 'd.zip', 'e.zip', 'f.zip'].map(magic).join();
});
await t('write with other compression', async () => { const a = new A({ a: 'x'.repeat(100) }, { format: 'zip' }); await A.write(d('g.zip'), a, { compress: 'store' }); await A.write(d('h.zip'), a); return fs.readFileSync(d('g.zip')).readUInt16LE(8) + ' ' + fs.readFileSync(d('h.zip')).readUInt16LE(8); });
await t('write another format', () => A.write(d('i.zip'), new A({ a: 'x' }), { format: 'zip' }));
await t('Bun.write', async () => { const a = new A({ a: 'x'.repeat(100) }, { format: 'zip', compress: 'zstd' }); const n = await Bun.write(d('j.zip'), a); return n === fs.statSync(d('j.zip')).size && fs.readFileSync(d('j.zip')).readUInt16LE(8); });
await t('Bun.write of a missing file', async () => { fs.writeFileSync(d('k.zip'), 'old'); await Bun.write(d('k.zip'), new A({ a: Bun.file(d('missing')) }, { format: 'zip' })).catch((e) => console.log(e.code)); return fs.readFileSync(d('k.zip'), 'utf8'); });

// Options.
const one = mk([{ name: 'a', data: 'x' }]), tar = await new A({ a: 'x' }).bytes();
for (const o of [{ format: 'rar' }, { format: 'zip', compress: 'gzip' }, { format: 'zip', level: 13 }, { format: 'zip', compress: 'zstd', level: 23 }, { format: 'zip', compress: 'zstd', level: 22 }, { format: 'zip', compress: 'store', level: 99 }, { password: 'x' }, { encoding: 'cp437' }, { format: 'tar', compress: 'deflate' }]) await t('options ' + JSON.stringify(o), async () => (await new A({ a: 'x' }, o).bytes()).length);
for (const o of [{ format: 'zip', compress: 'store' }, { password: 'x', compress: 'gzip' }, { password: 'x', format: 'tar' }, { password: 1 }, { encoding: 1 }, { encoding: 'nope' }, { encoding: 'utf-16' }, { encoding: 'iso-2022-jp' }, { password: undefined, encoding: undefined }]) await t('options for data ' + JSON.stringify(o), () => list(new A(one, o)));
await t('options of write', () => A.write(d('x.zip'), one, { password: 'x' }));
await t('format zip of a tar', () => new A(tar, { format: 'zip' }).bytes());
await t('format tar of a zip', () => new A(one, { format: 'tar' }).files());
await t('password for a tar', () => new A(tar, { password: 'x' }).files().catch((e) => e.code));

// Reading.
await t('kinds', async () => list(new A(mk([{ name: 'file', data: '1' }, { name: 'dir/' }, { name: 'dosdir', dos: 0x10, host: 0 }, { name: 'link', data: 'file', mode: 0o120777 }, { name: 'device', mode: 0o020644 }, { name: 'stdin', data: 'x', mode: 0o010600 }, { name: 'deflated', data: 'x'.repeat(100), method: 8 }]))));
await t('data in front', () => list(new A(mk([{ name: 'a', data: 'x' }], { before: 'MZ program' }))));
await t('data behind', () => list(new A(mk([{ name: 'a', data: 'x' }], { after: 'signature' }))));
await t('data on both sides', () => list(new A(mk([{ name: 'a', data: 'x' }], { before: 'MZ', after: 'signature' }))));
await t('data on both sides, format zip', () => list(new A(mk([{ name: 'a', data: 'x' }], { before: 'MZ', after: 'signature' }), { format: 'zip' })));
await t('comment', () => list(new A(mk([{ name: 'a', data: 'x' }], { comment: 'words' }))));
await t('empty', async () => await list(new A(mk([]))) + '.' + await new A(mk([])).extract(fresh()));
await t('zip64', () => list(new A(mk([{ name: 'a', data: 'x', size: 0xffffffff, extra: field(1, u64(1)), local: { size: 0xffffffff, packed: 0xffffffff, extra: field(1, u64(1), u64(1)) } }], { zip64: true, before: 'x' }))));
await t('data descriptor', () => list(new A(mk([{ name: 'a', data: 'xyz', flags: 8, local: { crc: 0, packed: 0, size: 0 }, descriptor: Buffer.concat([Buffer.from('PK\x07\x08'), Buffer.alloc(12)]) }, { name: 'b', data: 'y' }]))));
const ntfs = field(0x000a, u32(0), u16(1), u16(24), u64((1234567890123n + 11644473600000n) * 10000n), Buffer.alloc(16));
await t('times', async () => { const f = [...(await new A(mk([{ name: 'dos' }, { name: 'utc', extra: field(0x5455, Buffer.from([1]), u32(1e9)) }, { name: 'ntfs', extra: ntfs }])).files()).values()]; return [f[0].lastModified === new Date(2020, 11, 25, 12).getTime(), f[1].lastModified, f[2].lastModified].join(); });
await t('stored zip in a zip', async () => { const b = await new A({ 'inner.zip': one, z: '' }, { format: 'zip', compress: 'store' }).bytes(); return await list(new A(b)) + ' ' + await list(new A(b.subarray(0, -30))).catch((e) => e.code); });
// The last length code of Deflate64 has 16 extra bits: one 'a', and then 300 more.
const bits = (text) => { const out = Buffer.alloc(Math.ceil(text.length / 8)); [...text].forEach((c, i) => { out[i >> 3] |= Number(c) << (i & 7); }); return out; };
const deflate64 = bits('1' + '10' + (0x30 + 97).toString(2).padStart(8, '0') + (0xc0 + 285 - 280).toString(2) + [...(297).toString(2).padStart(16, '0')].reverse().join('') + '00000' + '0000000');
await t('deflate64', async () => (await (await new A(mk([{ name: 'a', data: 'a'.repeat(301), method: 9, body: deflate64 }])).files()).get('a').text()) === 'a'.repeat(301));
const deflated = Bun.deflateSync(Buffer.from(Array.from({ length: 400 }, (_, i) => i % 7 * i).join()));
await t('deflate64, as deflate', async () => (await (await new A(mk([{ name: 'a', data: Array.from({ length: 400 }, (_, i) => i % 7 * i).join(), method: 9, body: deflated }])).files()).get('a').text()).length);

// Damaged, ambiguous and unsupported archives.
const cut = await new A({ a: 'x', b: 'y' }, { format: 'zip' }).bytes();
const damaged = {
    'cut': cut.subarray(0, -1), 'cut index': cut.subarray(0, 90), 'number of entries': mk([{ name: 'a' }], { count: 2 }),
    'crc': mk([{ name: 'a', data: 'x', crc: 1 }]), 'size': mk([{ name: 'a', data: 'xxxx', method: 8, size: 3 }]), 'inflate': mk([{ name: 'a', data: 'x', method: 8, body: Buffer.from('junk') }]),
    'method': mk([{ name: 'a', data: 'x', method: 14 }]), 'strong encryption': mk([{ name: 'a', data: 'x', flags: 0x41 }]), 'split': (() => { const b = Buffer.from(one); b[b.length - 18] = 1; return b; })(),
    'other local name': mk([{ name: 'a', data: 'x', local: { name: 'b' } }]), 'other local size': mk([{ name: 'a', data: 'x', local: { size: 2 } }]), 'other local method': mk([{ name: 'a', data: 'x', local: { method: 8 } }]),
    'overlap': mk([{ name: 'a', data: 'x' }, { name: 'b', data: 'x', at: 0, local: { name: 'a' } }]), 'dot dot behind a name': mk([{ name: 'a/../b', data: 'x' }]), 'directory with contents': mk([{ name: 'a/', data: 'x' }]),
    'null byte': mk([{ name: 'a\0b', data: 'x' }]), 'no name': mk([{ name: 'a' }, { name: '', data: 'x' }]), 'no name first': mk([{ name: '', data: 'x' }]), 'empty and the target': mk([{ name: './' }, { name: 'a', data: 'x' }]),
    'same path': mk([{ name: 'a', data: '1' }, { name: './a', data: '2' }]), 'same name': mk([{ name: 'a', data: '1' }, { name: 'a', data: '22' }]), 'file and symlink': mk([{ name: 'a', data: '1' }, { name: 'a', data: 'b', mode: 0o120777 }]),
    'file and directory': mk([{ name: 'a', data: '1' }, { name: 'a/' }]), 'empty file and directory': mk([{ name: 'a' }, { name: 'a/' }]), 'two indexes': mk([{ name: 'a' }], { comment: mk([{ name: 'b' }]) }),
    'other name in extra': mk([{ name: 'a', extra: field(0x7075, Buffer.from([1]), u32(Bun.hash.crc32('a')), Buffer.from('b')) }]),
};
for (const [label, bytes] of Object.entries(damaged)) {
    await t('read ' + label, () => list(new A(bytes)));
    await t('extract ' + label, async () => { const dir = fresh(); try { return await new A(bytes).extract(dir) + ' ' + walk(dir).join(' | '); } catch (e) { return e.code + ' ' + fs.existsSync(dir); } });
}
await t('a glob leaves out what cannot be read', async () => { const a = new A(mk([{ name: 'ok', data: 'x' }, { name: 'bad', data: 'x', method: 14 }, { name: 'x/../y', data: '1' }])); return await list(a, 'ok') + ' ' + await list(a, 'y').catch((e) => e.code) + ' ' + await list(a, 'x/y').catch((e) => e.code); });

// extract().
const ex = (label, entries, options) => t(label, async () => { const dir = fresh(); try { return await new A(mk(entries)).extract(dir, options) + ' ' + walk(dir).join(' | '); } finally { fs.rmSync(d('pwned'), { force: true }); } });
await ex('unsafe names', [{ name: '../pwned', data: 'x' }, { name: '/abs', data: 'x' }, { name: '..\\..\\w\\v', data: 'x' }, { name: '../../e/', data: '' }]);
await ex('unsafe symlinks', [['up', '../pwned'], ['abs', '/etc/passwd'], ['d/ok', '../f'], ['d/up', '../../pwned'], ['d/hidden', 'x/../../../pwned'], ['f', 'f2'], ['none', '']].map(([name, data]) => ({ name, data, mode: 0o120777 })));
await ex('file through a symlink of the archive', [{ name: 'l', data: '..', mode: 0o120777 }, { name: 'l/pwned', data: 'x' }]);
await ex('file through a safe symlink of the archive', [{ name: 'd/' }, { name: 'l', data: 'd', mode: 0o120777 }, { name: 'l/f', data: 'x' }]);
await t('nothing got out', () => fs.readdirSync(tmp).filter((name) => /pwned|passwd|^w$|^e$/.test(name)).length);
await ex('modes', [{ name: 'none', data: 'x', host: 0 }, { name: 'readonly', data: 'x', host: 0, dos: 1 }, { name: 'm600', data: 'x', mode: 0o100600 }, { name: 'm4755', data: 'x', mode: 0o104755 }, { name: 'm000', data: 'x', mode: 0o100000 }, { name: 'd/', host: 0 }, { name: 'p/', mode: 0o040700 }, { name: 'p/f', data: 'x', mode: 0o100644 }]);
await t('a damaged entry does not replace a file', async () => { const dir = fresh(); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'a'), 'old'); return await new A(damaged.crc).extract(dir).catch((e) => e.code) + ' ' + fs.readFileSync(path.join(dir, 'a'), 'utf8'); });
await t('error path', async () => { const dir = fresh(); fs.mkdirSync(path.join(dir, 'a'), { recursive: true }); return new A(one).extract(dir).catch((e) => [e.code, e.path].join()); });

// Passwords. The archives are from bsdtar (AES) and zip (ZipCrypto): each has "secret text" in s.txt, and 'open' is not
// encrypted. The one of AE-1 is made here, from WinZip's specification.
const made = JSON.parse(fs.readFileSync(path.join(import.meta.dir, 'archive_zip.json'), 'utf8'));
for (const [name, base64] of Object.entries(made)) {
    const bytes = Buffer.from(base64, 'base64');
    await t('password ' + name, async () => { const f = await new A(bytes, { password: name === 'bytes' ? Buffer.from([0xe9]) : 'pw' }).files(); return f.size + ' ' + await f.get('s.txt').text(); });
    await t('no password ' + name, () => new A(bytes).files());
    await t('wrong password ' + name, async () => { const dir = fresh(); return await new A(bytes, { password: 'wrong' }).extract(dir).catch((e) => e.code) + ' ' + fs.existsSync(dir); });
}
const aes = (strength, version, data, password) => {
    const key = 8 + strength * 8, salt = Buffer.alloc(key / 2, 7), keys = crypto.pbkdf2Sync(password, salt, 1000, 2 * key + 2, 'sha1');
    // The counter has its low byte first: one block at a time, since OpenSSL counts at the other end.
    const body = Buffer.concat(Array.from({ length: Math.ceil(data.length / 16) }, (_, i) => crypto.createCipheriv(`aes-${key * 8}-ctr`, keys.subarray(0, key), Buffer.concat([u32(i + 1), Buffer.alloc(12)])).update(data.subarray(i * 16, i * 16 + 16))));
    const mac = crypto.createHmac('sha1', keys.subarray(key, 2 * key)).update(body).digest().subarray(0, 10);
    return { data, flags: 1, method: 99, crc: version === 2 ? 0 : Bun.hash.crc32(data), extra: field(0x9901, u16(version), Buffer.from('AE'), Buffer.from([strength]), u16(0)), body: Buffer.concat([salt, keys.subarray(2 * key), body, mac]) };
};
const text = Buffer.from('longer than one block '.repeat(300));
for (const strength of [1, 2, 3]) for (const version of [1, 2]) await t(`AES ${64 + strength * 64}, AE-${version}`, async () => (await (await new A(mk([{ name: 'a', ...aes(strength, version, text, 'pw') }]), { password: 'pw' }).files()).get('a').text()) === String(text));
await t('AES, changed data', () => { const e = aes(3, 2, text, 'pw'); e.body[100] ^= 1; return new A(mk([{ name: 'a', ...e }]), { password: 'pw' }).files(); });

// The encoding of paths.
const name = (bytes, more = {}) => mk([{ name: Buffer.from(bytes), data: 'x', ...more }]);
await t('UTF-8 without the flag', () => list(new A(name('日本.txt'))));
await t('CP437', () => list(new A(name([0x81, 0x2e, 0xe1]))));
await t('each name on its own', () => list(new A(name([0xc3, 0xbc, 0x2f, 0x81]))));
await t('backslash in Shift JIS', async () => await list(new A(name([0x83, 0x5c, 0x2f, 0x61]))) + ' ' + await list(new A(name([0x83, 0x5c, 0x61]))));
await t('Unicode path', () => list(new A(name([0x81], { extra: field(0x7075, Buffer.from([1]), u32(Bun.hash.crc32(Buffer.from([0x81]))), Buffer.from('ü')) }), { encoding: 'cp866' })));
for (const [encoding, bytes] of Object.entries({ shift_jis: [0x83, 0x5c, 0x5c, 0x93, 0xfa, 0x96, 0x7b], cp932: [0x93, 0xfa], gbk: [0xd6, 0xd0], CP936: [0xce, 0xc4], big5: [0xa4, 0xa4], cp949: [0xc7, 0xd1], 'euc-jp': [0xc6, 0xfc], cp866: [0x8f, 0xe0], cp850: [0x9b], cp852: [0xa5], cp855: [0xa1], cp737: [0x80], ibm857: [0x98], cp775: [0x80], cp862: [0x80], cp720: [0x9f], cp874: [0xa1], cp1258: [0xd5], 'windows-1252': [0x80], 'windows-1251': [0xcf], 'koi8-r': [0xf0], latin2: [0xb1], gb18030: [0x83, 0x36, 0x84, 0x33], macintosh: [0x80], 'utf-8': [0xc3, 0xbc] })) await t('encoding ' + encoding, () => list(new A(name(bytes), { encoding })));
await t('not valid in the encoding', () => new A(name([0x81]), { encoding: 'utf-8' }).files('nothing'));
await t('flag and encoding', () => list(new A(name('ü', { flags: 0x800 }), { encoding: 'cp866' })));
await t('symlink target in an encoding', async () => { const dir = fresh(); await new A(mk([{ name: Buffer.from([0x8f]), data: 'x' }, { name: 'l', data: Buffer.from([0x8f]), mode: 0o120777 }]), { encoding: 'cp866' }).extract(dir); return fs.readlinkSync(path.join(dir, 'l')); });

// The limits.
const zeros = Buffer.alloc(65 << 20);
await t('Deflate stays below the limit', async () => list(new A(await new A({ zeros }, { format: 'zip' }).bytes())));
await t('Zstandard past the limit', async () => new A(await new A({ zeros, small: 'x' }, { format: 'zip', compress: 'zstd' }).bytes()).files());
await t('Zstandard past the limit, with a glob', async () => list(new A(await new A({ zeros, small: 'x' }, { format: 'zip', compress: 'zstd' }).bytes()), 'small'));

const show = (v) => Bun.inspect(v).replace(/\n\s*/g, ' ');
await t('inspect', () => show(new A({ a: 'xy', 'b/': '' }, { format: 'zip' })) + ' ' + show(new A(one)));

fs.rmSync(tmp, { recursive: true, force: true });
