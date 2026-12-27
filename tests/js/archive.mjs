// Bun.Archive as Bun 1.5 makes it: tar layout, gzip, files(), extract(), write() and the errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const A = Bun.Archive;
process.umask(0o22);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));
const d = (name) => path.join(tmp, name);
let dirs = 0;
const fresh = () => d('out' + dirs++);

const t = async (label, fn) => {
    try { console.log(label, await fn()); } catch (e) { console.log(label, 'ERR', e.name, e.message, e.code); }
};
const str = (b) => Buffer.from(b).toString('latin1').replace(/\0+$/, '');
const keys = async (archive, glob) => JSON.stringify([...(await archive.files(glob)).keys()]);

// Lists the tree under a directory: modes, sizes and link targets.
const walk = (dir, base = dir) => {
    const out = [];
    for (const name of fs.readdirSync(dir).sort()) {
        const p = path.join(dir, name);
        const st = fs.lstatSync(p);
        const rel = path.relative(base, p).split(path.sep).join('/');
        if (st.isDirectory()) out.push(rel + '/ ' + (st.mode & 0o777).toString(8), ...walk(p, base));
        else if (st.isSymbolicLink()) out.push(rel + ' -> ' + fs.readlinkSync(p));
        else out.push(rel + ' ' + (st.mode & 0o777).toString(8) + ' ' + st.size);
    }
    return out;
};

// Prints each header of a tar. The time is not stable, so it prints only that the checksum is right.
const dump = (bytes) => {
    const b = Buffer.from(bytes);
    const out = ['size=' + b.length];
    for (let i = 0; i + 512 <= b.length; i += 512) {
        const h = b.subarray(i, i + 512);
        if (h.every((x) => x === 0)) continue;
        let sum = 256;
        for (let j = 0; j < 512; j++) if (j < 148 || j >= 156) sum += h[j];
        const size = parseInt(h.toString('latin1', 124, 135), 8);
        out.push(JSON.stringify({
            at: i, name: str(h.subarray(0, 100)), prefix: str(h.subarray(345, 500)), mode: h.toString('latin1', 100, 108),
            uid: h.toString('latin1', 108, 116), gid: h.toString('latin1', 116, 124), size: h.toString('latin1', 124, 136),
            time: /^[0-7]{11} $/.test(h.toString('latin1', 136, 148)), sum: h.toString('latin1', 148, 156) === sum.toString(8).padStart(6, '0') + '\0 ',
            type: h.toString('latin1', 156, 157), magic: h.toString('latin1', 257, 265), dev: h.toString('latin1', 329, 345),
            rest: h.subarray(157, 257).some((x) => x) || h.subarray(265, 329).some((x) => x) || h.subarray(500).some((x) => x),
        }));
        if (size) out.push('data ' + JSON.stringify(b.toString('latin1', i + 512, i + 512 + Math.min(size, 260))));
        i += Math.ceil(size / 512) * 512;
    }
    return out.join('\n');
};

// Makes a raw ustar archive. Entries are [name, data, type, mode, linkname, mtime].
const mk = (entries, end = 1024) => {
    const blocks = [];
    for (const [name, data = '', type = '0', mode = 0o644, link = '', mtime = 1e9] of entries) {
        const h = Buffer.alloc(512);
        const body = Buffer.from(data);
        h.write(name, 0, 100, 'utf8');
        h.write(mode.toString(8).padStart(7, '0'), 100);
        h.write('0000000', 108);
        h.write('0000000', 116);
        h.write(body.length.toString(8).padStart(11, '0'), 124);
        h.write(mtime.toString(8).padStart(11, '0'), 136);
        h.write('        ', 148);
        h.write(type, 156, 'latin1');
        h.write(link, 157, 100, 'utf8');
        h.write('ustar\0' + '00', 257, 'latin1');
        let sum = 0;
        for (const x of h) sum += x;
        h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
        blocks.push(h, body, Buffer.alloc((512 - body.length % 512) % 512));
    }
    blocks.push(Buffer.alloc(end));
    return Buffer.concat(blocks);
};
const rec = (key, value) => {
    const rest = ' ' + key + '=' + value + '\n';
    let n = Buffer.byteLength(rest) + 1;
    while (String(n).length + Buffer.byteLength(rest) !== n) n = String(n).length + Buffer.byteLength(rest);
    return n + rest;
};

// The class.
console.log(typeof A, A.name, A.length, typeof A.write, A.write.length, A.write.name);
console.log(JSON.stringify(Object.getOwnPropertyNames(A.prototype)), A.prototype[Symbol.toStringTag], Object.prototype.toString.call(new A({})));
for (const k of ['blob', 'bytes', 'extract', 'files']) {
    const p = Object.getOwnPropertyDescriptor(A.prototype, k);
    console.log(k, typeof p.value, p.value.length, p.writable, p.enumerable, p.configurable);
}
console.log(JSON.stringify(Object.getOwnPropertyDescriptor(A, 'write')), JSON.stringify(new A({ a: 'x' })), JSON.stringify(Object.keys(new A({ a: 'x' }))), String(new A({})));
await t('no new', () => A({}));
await t('subclass', async () => { class B extends A {} const b = new B({ a: 'x' }); return [b instanceof A, b instanceof B, b.constructor.name, (await b.bytes()).length].join(); });

// The tar layout.
await t('basic', async () => dump(await new A({ 'a.txt': 'hello', 'd/b.txt': new Uint8Array([104, 105]), 'c.bin': new Blob(['blob']), e: Buffer.from('buf'), f: new Uint8Array([65, 66, 67, 68]).buffer }).bytes()));
await t('empty', async () => dump(await new A({}).bytes()));
await t('values', async () => dump(await new A({ n: 1, b: true, u: undefined, nul: null, o: { x: 1 }, arr: [1, 2], big: 12n, fl: 1.5, s: { toString() { return 'custom'; } } }).bytes()));
await t('typed', async () => dump(await new A({ a: new Uint16Array([0x4142, 0x4344]), b: new DataView(new Uint8Array([70, 71, 72]).buffer, 1), c: new Float32Array(1), d: new Uint8Array(new SharedArrayBuffer(3)) }).bytes()));
await t('key order', async () => keys(new A({ b: '1', a: '2', 1: '3', 0: '4', [Symbol('s')]: '5' })));
await t('odd names', async () => dump(await new A({ 'dir/': '', 'dir2/': '', '/abs.txt': 'a', '../up.txt': 'u', './dot.txt': 'd', 'a//b': 'c', 'a\\b': 'w', '': 'skipped', 'cut\0tail': 'n' }).bytes()));
await t('unicode', async () => dump(await new A({ 'ü/日本.txt': 'héllo €', [String.fromCharCode(0xd800) + 'x']: String.fromCharCode(0xd800) + 'y' }).bytes()));
await t('long names', async () => dump(await new A({
    ['d/'.repeat(60) + 'x'.repeat(30) + '.txt']: '1', ['y'.repeat(150)]: '2', ['a'.repeat(101) + '/' + 'b'.repeat(101)]: '3', ['c'.repeat(160) + '/x']: '4',
    ['p/'.repeat(40) + 'é' + 'q'.repeat(120)]: '5', ['z'.repeat(99) + '/']: '', ['z'.repeat(100) + '/']: '', ['k'.repeat(100)]: '8', ['k'.repeat(101)]: '9',
    ['m'.repeat(60) + '/' + 'n'.repeat(60) + '/' + 'o'.repeat(60) + '/' + 'r'.repeat(60) + '/.']: '10', ['é'.repeat(50)]: '11', ['s/'.repeat(120) + 't'.repeat(120)]: '12',
}).bytes()));
await t('long names read', async () => {
    const a = new A({ ['y'.repeat(150)]: '2', ['a'.repeat(101) + '/' + 'b'.repeat(101)]: '3', ['d/'.repeat(60) + 'x.txt']: '1', 'ü/日本.txt': 'u' });
    return [...await a.files()].map(([k, v]) => k.length + ':' + k.slice(-6) + ':' + v.size).join(' ');
});
await t('sizes', async () => { const r = []; for (const n of [0, 1, 511, 512, 513, 8704, 8705, 9216, 9217, 20000]) r.push(n + ':' + (await new A({ a: 'x'.repeat(n) }).bytes()).length); return r.join(' '); });
await t('getter', async () => { const o = { get a() { console.log('get a'); return 'x'; } }; const a = new A(o); console.log('made'); return (await a.bytes()).length; });
await t('getter throws', () => new A({ get a() { throw new RangeError('boom'); } }));
await t('inherited', () => { const o = Object.create({ inherited: 'x' }); o.own = 'y'; return keys(new A(o)); });
await t('array, map, function', async () => [await keys(new A(['x', 'y'])), await keys(new A(new Map([['k', 'v']]))), await keys(new A(() => 1))].join(' '));
await t('copies input', async () => { const u = new Uint8Array([104, 105]); const a = new A({ a: u }); u[0] = 65; return (await a.files()).get('a').text(); });
await t('file blob', async () => { fs.writeFileSync(d('src.txt'), 'on disk'); const f = (await new A({ f: Bun.file(d('src.txt')) }).files()); return f.get('f').size; });
await t('file blob missing', async () => { const a = new A({ g: Bun.file(d('missing')) }); try { await a.bytes(); } catch (e) { return e.code; } });
await t('directory with contents', () => new A({ 'dir/': 'x' }));
for (const bad of [undefined, null, 1, 'str', true]) await t('data ' + String(bad), () => new A(bad));
await t('no args', () => new A());

// Options and gzip.
for (const o of [null, undefined, 1, 'x', [], { compress: 'zstd' }, { compress: true }, { compress: 0 }, { compress: 'GZIP' }, { compress: '' }, { compress: null }, { level: 5 }, { level: 'a' },
    { compress: 'gzip', level: 0 }, { compress: 'gzip', level: 13 }, { compress: 'gzip', level: -1 }, { compress: 'gzip', level: 'a' }, { compress: 'gzip', level: NaN },
    { compress: 'gzip', level: null }, { compress: 'gzip', level: 5.5 }, { compress: 'gzip' }, { compress: 'gzip', level: 1 }, { compress: 'gzip', level: 9 }, { compress: 'gzip', level: 12 }]) {
    await t('options ' + JSON.stringify(o), async () => {
        const b = await new A({ a: 'x'.repeat(1000) }, o).bytes();
        return b[0] === 0x1f ? 'gzip ' + Buffer.from(b.subarray(0, 10)).toString('hex') + ' ' + Bun.gunzipSync(b).length : 'tar ' + b.length;
    });
}
await t('options first', () => new A(1, 1));
const plain = await new A({ 'a.txt': 'hello', 'd/b.txt': 'bb', 'd/e/c.js': 'cc' }).bytes();
const zipped = await new A({ 'a.txt': 'hello', 'd/b.txt': 'bb', 'd/e/c.js': 'cc' }, { compress: 'gzip' }).bytes();
// (The deflate stream is the runtime's own: 100 bytes, Bun's is 98.)
await t('gzip default bytes', async () => { const tar = mk([['a', 'hello world '.repeat(20)]]), b = Buffer.from(await new A(tar, { compress: 'gzip' }).bytes()); return [b.toString('hex', 0, 10), b.length <= 100, Bun.gunzipSync(b).length === tar.length].join(' '); });
await t('gzip of tar input', async () => { const b = await new A(plain, { compress: 'gzip' }).bytes(); return b[0] + ' ' + Buffer.from(Bun.gunzipSync(b)).equals(Buffer.from(plain)); });
await t('gzip of gzip input', async () => { const b = await new A(zipped, { compress: 'gzip' }).bytes(); return Buffer.from(Bun.gunzipSync(b)).equals(Buffer.from(zipped)); });
await t('gzip input kept', async () => Buffer.from(await new A(zipped).bytes()).equals(Buffer.from(zipped)));

// bytes() and blob().
await t('bytes', async () => { const a = new A(plain); const x = await a.bytes(), y = await a.bytes(); return [Buffer.isBuffer(x), x instanceof Uint8Array, x.length, x.byteOffset, x.buffer.byteLength, x === y, x.buffer === y.buffer, x.buffer === plain.buffer, Buffer.from(x).equals(Buffer.from(plain))].join(); });
await t('blob', async () => { const b = await new A({ a: 'x' }).blob(); const g = await new A({ a: 'x' }, { compress: 'gzip' }).blob(); const u = new Uint8Array(await g.arrayBuffer()); return [b instanceof Blob, b.size, JSON.stringify(b.type), JSON.stringify(g.type), u[0], Bun.gunzipSync(u).length].join(); });
await t('promises', () => { const a = new A({ a: 'x' }); return [a.bytes(), a.blob(), a.files(), a.extract(fresh()), A.write(d('p.tar'), {})].map((p) => p instanceof Promise).join(); });

// Reading.
for (const [label, make] of [['Uint8Array', () => new Uint8Array(plain)], ['ArrayBuffer', () => new Uint8Array(plain).buffer], ['Blob', () => new Blob([plain])], ['DataView', () => new DataView(new Uint8Array(plain).buffer)], ['gzip', () => zipped], ['gzip blob', () => new Blob([zipped])]]) {
    await t('from ' + label, () => keys(new A(make())));
}
await t('input copied', async () => { const u = new Uint8Array(plain); const a = new A(u); u.fill(0); return keys(a); });
await t('files', async () => {
    const f = await new A(mk([['a.txt', 'hello', '0', 0o644, '', 5], ['d/b.bin', 'bb', '0', 0o600, '', 0], ['big', 'x'.repeat(3000), '0', 0o644, '', 2 ** 31]])).files();
    const out = [f instanceof Map, f.size];
    for (const [k, v] of f) out.push(k, v instanceof File, v instanceof Blob, v.name, v.size, JSON.stringify(v.type), v.lastModified, (await v.text()).slice(0, 8));
    return out.join(' ');
});
await t('files fresh', async () => { const a = new A(plain); const x = await a.files(), y = await a.files(); return [x === y, x.get('a.txt') === y.get('a.txt')].join(); });
await t('files now', async () => { const before = Math.floor(Date.now() / 1000) * 1000; const v = (await new A({ a: 'x' }).files()).get('a'); return [typeof v.lastModified, v.lastModified % 1000, v.lastModified >= before, v.lastModified <= Date.now()].join(); });
await t('files types', async () => [...(await new A({ 'a.json': '{}', 'b.html': 'x' }).files()).values()].map((v) => JSON.stringify(v.type)).join());
await t('entry kinds', () => keys(new A(mk([['file', '1'], ['dir/', '', '5'], ['slash/', 'data'], ['dirnoslash', '', '5'], ['link', '', '2', 0o777, 'file'], ['hard', '', '1', 0o644, 'file'], ['fifo', '', '6'], ['chr', '', '3'], ['blk', '', '4'], ['old', 'yy', '\0'], ['contig', 'zz', '7'], ['', 'empty name']]))));
await t('raw names', () => keys(new A(mk([['./a.txt', '1'], ['/abs/q.txt', '2'], ['../../up.txt', '3'], ['x/./y//z.txt', '4'], ['w\\x.txt', '5']]))));
await t('duplicates', async () => { const f = await new A(mk([['a', '1'], ['b', '2'], ['a', '333']])).files(); return JSON.stringify([...f.keys()]) + ' ' + await f.get('a').text(); });
await t('pax and gnu', async () => {
    const f = await new A(mk([['PaxHeader/x', rec('path', 'über/long.txt') + rec('mtime', '1234.5') + rec('size', '3'), 'x'], ['x', 'abc'], ['g', rec('path', 'global'), 'g'], ['y', 'def'], ['././@LongLink', 'gnu/long/name\0', 'L'], ['short', 'ghi']])).files();
    return [...f].map(([k, v]) => k + ':' + v.lastModified + ':' + v.size).join(' ');
});
await t('ustar prefix', () => { const b = mk([['name.txt', '1']]); b.write('pre/fix', 345); b.fill(32, 148, 156); let s = 0; for (let i = 0; i < 512; i++) s += b[i]; b.write(s.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1'); return keys(new A(b)); });
await t('v7', () => { const b = mk([['a', '1']]); b.fill(0, 257, 265); b.fill(32, 148, 156); let s = 0; for (let i = 0; i < 512; i++) s += b[i]; b.write(s.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1'); return keys(new A(b)); });

// Globs.
const names = mk([['./a.txt', '1'], ['./d/b.txt', '2'], ['d/', '', '5'], ['./', '', '5'], ['.', '', '5'], ['d/sub/', '', '5'], ['x/./y//z.txt', '3'], ['/abs/q.txt', '4'], ['../../up.txt', '5'], ['..', '', '5'], ['', '6'], ['.hidden', '7'], ['d/.hid', '8'], ['w\\x.txt', '9']]);
const globs = [undefined, null, '', [], [''], '*.txt', './*.txt', '**/*.txt', 'd/**', 'd/*', 'd', 'd/', '**', '*', '**/', 'x/**', 'abs/**', '/abs/**', 'up.txt', '../../up.txt', '**/.*', '.*', ['**', '!d/**'], ['!**/*.txt'], ['*.txt', '!a.txt'], ['!a.txt', '*.txt', 'a.txt'], '{a,up}.txt', '[ab].txt', '?.txt', './d/b.txt', '**/b.txt', '**/y/**', 'x/y/z.txt', 'x/./y//z.txt', 'w*', 'nomatch', '!!a.txt'];
for (const g of globs) {
    const label = JSON.stringify(g) || 'undefined';
    await t('files glob ' + label, () => keys(new A(names), g));
    await t('extract glob ' + label, async () => { const dir = fresh(); const n = await new A(names).extract(dir, { glob: g }); return n + ' ' + walk(dir).join(' | '); });
}
for (const g of [1, {}, true, [1], ['a', null]]) {
    await t('files bad glob ' + JSON.stringify(g), () => new A(names).files(g));
    await t('extract bad glob ' + JSON.stringify(g), () => new A(names).extract(fresh(), { glob: g }));
}

// Damaged input.
const one = mk([['a', 'x']], 0), two = mk([['a', 'x'], ['b', 'y']], 0), none = mk([['a', '']], 0);
const junk = Buffer.alloc(512, 65);
const damaged = {
    'empty': Buffer.alloc(0), '3 bytes': Buffer.from([1, 2, 3]), 'junk': Buffer.alloc(2000, 65), 'zeros 100': Buffer.alloc(100), 'zeros 512': Buffer.alloc(512), 'zeros 513': Buffer.alloc(513), 'zeros 1024': Buffer.alloc(1024), 'zeros 2048': Buffer.alloc(2048),
    'header only': none, 'no end': two, 'one zero block': Buffer.concat([one, Buffer.alloc(512)]), 'short tail': Buffer.concat([one, Buffer.alloc(100)]), 'end then short tail': Buffer.concat([one, Buffer.alloc(1124)]),
    'end then junk': Buffer.concat([one, Buffer.alloc(1024), junk]), 'junk between': Buffer.concat([one, junk, mk([['b', 'y']])]), 'end then more': Buffer.concat([mk([['a', 'x']]), mk([['b', 'y']])]),
    'zero block between': Buffer.concat([one, Buffer.alloc(512), two]), 'data cut': one.subarray(0, 512), 'padding cut': one.subarray(0, 513), 'big data cut': mk([['a', 'x'.repeat(2000)]]).subarray(0, 1700), 'big padding cut': mk([['a', 'x'.repeat(600)]]).subarray(0, 1112),
    'bad checksum first': (() => { const b = Buffer.from(two); b[0] = 0x63; return b; })(), 'bad checksum later': (() => { const b = mk([['a', 'x'], ['b', 'y'], ['c', 'z']]); b[1024] = 0x63; return b; })(),
    'trailing bytes': Buffer.concat([mk([['a', 'x']]), Buffer.from('garbage')]), 'dir with data': mk([['dd/', 'zzz', '5'], ['b', '2']]), 'gzip magic': Buffer.from([0x1f, 0x8b]), 'gzip header': Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]),
    'gzip cut': Buffer.from(zipped).subarray(0, 40), 'gzip bad crc': (() => { const b = Buffer.from(zipped); b[b.length - 6] ^= 0xff; return b; })(), 'gzip junk body': (() => { const b = Buffer.from(zipped); b[14] ^= 0xff; return b; })(),
    'gzip of text': Bun.gzipSync(Buffer.from('hello world')), 'gzip of nothing': Bun.gzipSync(Buffer.alloc(0)), 'gzip no end': Bun.gzipSync(two), 'gzip members': Buffer.concat([Bun.gzipSync(one), Bun.gzipSync(mk([['b', 'y']]))]),
    'gzip trailing bytes': Buffer.concat([Buffer.from(zipped), Buffer.from('trailing')]), 'deflate': Bun.deflateSync(two),
};
for (const [label, bytes] of Object.entries(damaged)) {
    await t('read ' + label, () => keys(new A(bytes)));
    await t('extract ' + label, async () => { const dir = fresh(); let r; try { r = await new A(bytes).extract(dir); } catch (e) { r = 'ERR ' + e.name + ' ' + e.message + ' ' + JSON.stringify(e); } return r + ' ' + (fs.existsSync(dir) ? '[' + walk(dir).join(' | ') + ']' : 'no directory'); });
    await t('extract glob ' + label, async () => { const dir = fresh(); let r; try { r = await new A(bytes).extract(dir, { glob: '**' }); } catch (e) { r = 'ERR ' + e.name + ' ' + e.message; } return r + ' ' + (fs.existsSync(dir) ? '[' + walk(dir).join(' | ') + ']' : 'no directory'); });
}

// extract().
const ex = async (label, entries, options) => t(label, async () => {
    const dir = fresh();
    let r;
    try { r = await new A(Array.isArray(entries) ? mk(entries) : entries).extract(dir, options); } catch (e) { r = 'ERR ' + e.message; }
    return r + ' ' + (fs.existsSync(dir) ? walk(dir).join(' | ') : 'no directory');
});
const both = async (label, entries) => { await ex(label, entries); await ex(label + ' (glob)', entries, { glob: '**' }); };
await t('extract', async () => { const dir = d('first'); const r = await new A(plain).extract(dir); return typeof r + ' ' + r + ' ' + walk(dir).join(' | ') + ' ' + fs.readFileSync(path.join(dir, 'd/e/c.js'), 'utf8'); });
await t('extract again', async () => { fs.writeFileSync(d('first/keep'), 'k'); fs.writeFileSync(d('first/a.txt'), 'much longer old text'); const r = await new A(plain).extract(d('first')); return r + ' ' + walk(d('first')).join(' | '); });
await t('extract gzip', async () => { const dir = fresh(); return await new A(zipped).extract(dir) + ' ' + walk(dir).join(' | '); });
await t('extract nested target', async () => { const r = await new A(plain).extract(d('n1/n2/n3') + '/'); return r + ' ' + walk(d('n1')).join(' | '); });
await t('extract relative', async () => { const cwd = process.cwd(); process.chdir(tmp); try { return await new A(plain).extract('relative-out') + ' ' + walk(d('relative-out')).length; } finally { process.chdir(cwd); } });
await t('extract no match', async () => { const dir = fresh(); return await new A(plain).extract(dir, { glob: 'nomatch' }) + ' ' + fs.existsSync(dir); });
await t('extract empty archive', async () => { const dir = fresh(); return await new A({}).extract(dir) + ' ' + fs.existsSync(dir) + ' ' + await new A({}).extract(fresh(), { glob: '*' }); });
await both('modes', [['m600', 'a', '0', 0o600], ['m400', 'a', '0', 0o400], ['m000', 'a', '0', 0], ['m777', 'a', '0', 0o777], ['m4755', 'a', '0', 0o4755], ['m755', 'a', '0', 0o755], ['m200', 'a', '0', 0o200],
    ['dm700/', '', '5', 0o700], ['dm500/', '', '5', 0o500], ['dm777/', '', '5', 0o777], ['dm644/', '', '5', 0o644], ['dm444/', '', '5', 0o444], ['dm2755/', '', '5', 0o2755], ['dm700/f', 'x'], ['impl/deep/f', 'y', '0', 0o600]]);
process.umask(0o77);
await both('modes umask 077', [['m644', 'a'], ['m755', 'a', '0', 0o755], ['m400', 'a', '0', 0o400], ['dm755/', '', '5', 0o755], ['dm644/', '', '5', 0o644], ['impl/f', 'y']]);
await t('write umask 077', async () => { await A.write(d('u.tar'), { a: 'x' }); return (fs.statSync(d('u.tar')).mode & 0o777).toString(8); });
process.umask(0);
await both('modes umask 0', [['m644', 'a'], ['m755', 'a', '0', 0o755], ['m400', 'a', '0', 0o400], ['m000', 'a', '0', 0], ['dm755/', '', '5', 0o755], ['dm777/', '', '5', 0o777], ['impl/f', 'y']]);
await t('write umask 0', async () => { await A.write(d('u0.tar'), { a: 'x' }); return (fs.statSync(d('u0.tar')).mode & 0o777).toString(8); });
process.umask(0o22);
await both('unsafe names', new A({ '/abs.txt': 'a', '../up.txt': 'u', './dot.txt': 'd', 'a//b': 'c', 'x/../y.txt': 'y', 'dir/': '', 'dir2/': '', 'ok/../../esc': 'e', 'w\\v.txt': 'w' }));
await both('empty names', [['', '6'], ['.', '7'], ['./', '', '5'], ['/', '8'], ['..', '9'], ['a/..', '10'], ['...', '11'], ['b/.', '12'], ['c/../d', '13'], ['e/', '14'], ['f//', '', '5'], ['g/./', '', '5']]);
await both('links', [['ok', 'data'], ['l1', '', '2', 0o777, 'ok'], ['l2', '', '2', 0o777, '../outside'], ['l3', '', '2', 0o777, '/etc/passwd'], ['sub/l4', '', '2', 0o777, '../ok'], ['sub/l5', '', '2', 0o777, '../../out'],
    ['l6', '', '2', 0o777, 'sub/../ok'], ['l7', '', '2', 0o777, 'nonexist'], ['l8', '', '2', 0o777, ''], ['l9', '', '2', 0o777, './a/./b'], ['a/b/l10', '', '2', 0o777, '../x/../y'], ['l11', '', '2', 0o777, 'a/..'],
    ['l12', '', '2', 0o777, 'a..b'], ['l13', '', '2', 0o777, '..a'], ['a/l14', '', '2', 0o777, '..'], ['a/l15', '', '2', 0o777, '../..'], ['a/b/l16', '', '2', 0o777, '../../x'], ['./s/l17', '', '2', 0o777, '../x'],
    ['l18', '', '2', 0o777, '.'], ['q/l19', '', '2', 0o777, './../x'], ['q/l20', '', '2', 0o777, 'x/../y']]);
await both('other kinds', [['a', 'x'], ['h', '', '1', 0o644, 'a'], ['fifo', '', '6'], ['chr', '', '3'], ['blk', '', '4'], ['contig', 'zz', '7'], ['old', 'yy', '\0']]);
await both('through a link', [['esc', '', '2', 0o777, '..'], ['esc/pwn', 'x'], ['dlink', '', '2', 0o777, 'realdir'], ['realdir/', '', '5', 0o755], ['dlink/inside', 'y']]);
await both('link then file', [['n', '', '2', 0o777, 't'], ['n', 'file']]);
await both('file then link', [['n', 'file'], ['n', '', '2', 0o777, 't']]);
await both('link then link', [['n', '', '2', 0o777, 't'], ['n', '', '2', 0o777, 'u']]);
await both('link then directory', [['n', '', '2', 0o777, 't'], ['n/', '', '5', 0o755]]);
await both('file under file', [['a', 'file'], ['a/b', 'under'], ['z', 'after']]);
await both('directory then file', [['c/', '', '5', 0o755], ['c', 'now file'], ['z', 'after']]);
await both('file then directory', [['c', 'file'], ['c/', '', '5', 0o755]]);
await both('same file twice', [['e', '1'], ['e', '22']]);
await both('same directory twice', [['e/', '', '5'], ['e/', '', '5']]);
await both('pax names', [['PaxHeader/x', rec('path', 'über/long.txt') + rec('linkpath', 'unused'), 'x'], ['x', 'abc'], ['PaxHeader/l', rec('linkpath', 'über/long.txt'), 'x'], ['l', '', '2', 0o777, 'short']]);
await t('extract onto a file', async () => { fs.writeFileSync(d('afile'), 'x'); try { return await new A(plain).extract(d('afile')); } catch (e) { return e.name + ' ' + e.code; } });
await t('extract under a file', () => new A(plain).extract(d('afile/sub')).catch((e) => e.code));
await t('extract to empty path', () => new A(plain).extract(''));
await t('extract read-only file', async () => { const dir = fresh(); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'a'), 'OLD'); fs.chmodSync(path.join(dir, 'a'), 0o444); const r = await new A({ a: 'new' }).extract(dir), n = await new A({ a: 'new' }).extract(dir, { glob: '*' }); return r + ' ' + n + ' ' + walk(dir).join(); });
for (const [label, args] of [['no path', []], ['number path', [1]], ['URL path', [new URL('file:///x')]], ['Buffer path', [Buffer.from('x')]], ['number options', [fresh(), 1]], ['string options', [fresh(), 'x']]]) await t('extract ' + label, () => new A(plain).extract(...args));
for (const o of [null, undefined, [], {}, { glob: undefined }, { glob: null }]) await t('extract options ' + JSON.stringify(o), () => new A(plain).extract(fresh(), o));

// Archive.write().
await t('write', async () => { const r = await A.write(d('w1.tar'), { a: 'x', 'b/c': 'y' }); return r + ' ' + dump(fs.readFileSync(d('w1.tar'))); });
await t('write gzip', async () => { await A.write(d('w2.tar.gz'), { a: 'x' }, { compress: 'gzip' }); const b = fs.readFileSync(d('w2.tar.gz')); return b.subarray(0, 10).toString('hex') + ' ' + Bun.gunzipSync(b).length; });
await t('write, name is not a format', async () => { await A.write(d('w3.tar.gz'), { a: 'x' }); return fs.statSync(d('w3.tar.gz')).size; });
await t('write bytes', async () => { await A.write(d('w4.tar'), plain); return fs.readFileSync(d('w4.tar')).equals(Buffer.from(plain)); });
await t('write blob', async () => { await A.write(d('w5.tar'), new Blob([plain])); return fs.readFileSync(d('w5.tar')).equals(Buffer.from(plain)); });
await t('write bytes gzip', async () => { await A.write(d('w6.tar'), plain, { compress: 'gzip', level: 3 }); return Buffer.from(Bun.gunzipSync(fs.readFileSync(d('w6.tar')))).equals(Buffer.from(plain)); });
await t('write archive', async () => { await A.write(d('w7.tar'), new A({ a: 'x' })); return fs.statSync(d('w7.tar')).size; });
await t('write gzip archive', async () => { await A.write(d('w8.tar'), new A({ a: 'x' }, { compress: 'gzip' })); const b = fs.readFileSync(d('w8.tar')); return b[0] + ' ' + Bun.gunzipSync(b).length; });
await t('write gzip archive, empty options', async () => { await A.write(d('w9.tar'), new A({ a: 'x' }, { compress: 'gzip' }), {}); return fs.readFileSync(d('w9.tar'))[0]; });
await t('write gzip archive with gzip', async () => { await A.write(d('w10.tar'), new A({ a: 'x' }, { compress: 'gzip' }), { compress: 'gzip' }); const b = Bun.gunzipSync(fs.readFileSync(d('w10.tar'))); return b[0] + ' ' + b.length; });
await t('write archive with gzip', async () => { await A.write(d('w11.tar'), new A({ a: 'x' }), { compress: 'gzip' }); return fs.readFileSync(d('w11.tar'))[0]; });
await t('write over', async () => { fs.writeFileSync(d('w12.tar'), Buffer.alloc(30000)); await A.write(d('w12.tar'), { a: 'x' }); return fs.statSync(d('w12.tar')).size; });
await t('write file blob', async () => { await A.write(d('w13.tar'), Bun.file(d('w1.tar'))); return fs.statSync(d('w13.tar')).size; });
await t('write missing directory', async () => { try { await A.write(d('nodir/w.tar'), { a: 'x' }); } catch (e) { return [e.name, e.code, e.syscall, e.errno, path.relative(tmp, e.path).split(path.sep).join('/')].join(); } });
await t('write to a directory', async () => { try { await A.write(tmp, { a: 'x' }); } catch (e) { return [e.name, e.code, e.syscall].join(); } });
for (const [label, args] of [['no args', []], ['no data', [d('x.tar')]], ['number path', [1, {}]], ['file path', [Bun.file(d('x.tar')), {}]], ['string data', [d('x.tar'), 'str']], ['number data', [d('x.tar'), 5]], ['null data', [d('x.tar'), null]],
    ['bad compress', [d('x.tar'), {}, { compress: 'zstd' }]], ['number options', [d('x.tar'), {}, 5]], ['bad level', [d('x.tar'), {}, { compress: 'gzip', level: 99 }]], ['options first', [d('x.tar'), 'str', 5]]]) {
    await t('write ' + label, () => A.write(...args));
}
await t('nothing written', () => fs.existsSync(d('x.tar')));

// Errors: bad arguments throw at the call, bad archives reject.
await t('throws or rejects', () => {
    const a = new A({ a: 'x' });
    const out = [];
    for (const f of [() => a.files(1), () => a.extract(), () => a.extract(fresh(), 1), () => a.extract(fresh(), { glob: 1 }), () => A.write(), () => A.write(d('x.tar'), 's'), () => A.prototype.bytes.call({}),
        () => new A(junk).files(), () => new A(junk).extract(fresh()), () => A.write(d('nodir/z'), { a: 'x' })]) {
        try { const p = f(); p.catch(() => {}); out.push('rejects'); } catch { out.push('throws'); }
    }
    return out.join();
});
class Q {}
for (const [label, v] of [['null', null], ['undefined', undefined], ['number', 1], ['string', 's'], ['object', {}], ['Map', new Map()], ['class', Q], ['instance', new Q()], ['prototype', A.prototype]]) {
    await t('this ' + label, () => A.prototype.bytes.call(v));
}
for (const k of ['blob', 'files', 'extract']) await t('this ' + k, () => A.prototype[k].call({}, 'x'));

// What Bun prints for an archive.
const show = (v) => Bun.inspect(v).replace(/\n\s*/g, ' ');
await t('inspect', () => [new A({}), new A({ a: 'x', b: 'y' }), new A({ a: 'x' }, { compress: 'gzip' }), new A(plain), new A({ a: 'x'.repeat(9000) }), new A({ a: 'x'.repeat(300000) }), new A({ a: 'x'.repeat(2e6) })].map(show).join(' '));
await t('inspect bytes', () => [Buffer.alloc(0), Buffer.alloc(5), Buffer.alloc(511), Buffer.alloc(512), Buffer.alloc(1024), Buffer.alloc(1049), Buffer.alloc(1050), Buffer.alloc(1100), Buffer.alloc(1999), Buffer.alloc(4096, 7), none, one, two, mk([['a', 'x']]), Buffer.concat([one, Buffer.alloc(100)]), Buffer.concat([one, junk, one]), Buffer.from(zipped).subarray(0, 40)].map((b) => show(new A(b))).join(' '));
await t('inspect counts', () => [[['a', '1'], ['d/', '', '5'], ['l', '', '2', 0o777, 'a'], ['a', '2']], [['old', 'yy', '\0'], ['contig', 'zz', '7'], ['fifo', '', '6'], ['h', '', '1', 0o644, 'old'], ['b', '2']], [['e/', '14'], ['b', '2']], [['dd/', 'zzz', '5'], ['b', '2']], [['dirnoslash', '', '5'], ['b', '2']]].map((e) => show(new A(mk(e)))).join(' '));
await t('inspect object with directories', () => show(new A({ 'dir/': '', b: '1', 'dir2/': '', c: '2' })) + ' ' + show(new A({ '': 'x', b: 'y' })));

// Entries with a mode, files on disk, and modification times.
await t('modes of entries', async () => { const b = Buffer.from(await new A({ 'run.sh': { data: '#!', mode: 0o100755 }, 'p/': { data: '', mode: 0o700 }, 'd/': '', f: { data: 'x' } }).bytes()); return [0, 1024, 1536, 2048].map((at) => b.toString('latin1', at + 100, at + 106) + b.toString('latin1', at + 156, at + 157)).join(); });
await t('mode is a string', () => new A({ a: { data: 'x', mode: '755' } }));
await t('file on disk', async () => {
    fs.writeFileSync(d('disk.sh'), 'one', { mode: 0o750 });
    fs.utimesSync(d('disk.sh'), 5, 5);
    const a = new A({ x: Bun.file(d('disk.sh')), y: { data: Bun.file(d('disk.sh')), mode: 0o600 } });
    const dir = fresh();
    await a.extract(dir);
    fs.writeFileSync(d('disk.sh'), 'later');
    const st = fs.statSync(path.join(dir, 'x'));
    return [st.mode & 0o777, st.mtimeMs, fs.statSync(path.join(dir, 'y')).mode & 0o777, await (await a.files()).get('x').text()].join();
});
await t('source on disk is read again', async () => { fs.writeFileSync(d('src.tar'), plain); const a = new A(Bun.file(d('src.tar'))); const before = await keys(a); fs.writeFileSync(d('src.tar'), mk([['other', 'x']])); return before + await keys(a); });
await t('times', async () => {
    const tar = new A(mk([['d/', '', '5', 0o755, '', 10], ['d/f', 'x', '0', 0o644, '', 20], ['d/l', '', '2', 0o777, 'f', 30]]));
    const a = fresh(), b = fresh();
    await tar.extract(a);
    await tar.extract(b, { mtime: false });
    return ['d', 'd/f', 'd/l'].map((n) => fs.lstatSync(path.join(a, n)).mtimeMs + ' ' + (fs.lstatSync(path.join(b, n)).mtimeMs > 1e12)).join();
});

// Symlinks that are there already, and what the archive can do with its own.
const inside = (dir) => { fs.mkdirSync(path.join(dir, 'real'), { recursive: true }); fs.mkdirSync(dir + '-outside'); return dir; };
for (const [label, target] of [['relative', 'real'], ['relative and out', '../out0-outside'], ['up and back', 'real/..'], ['to itself', 'l']]) {
    await t('through a symlink, ' + label, async () => { const dir = inside(fresh()); fs.symlinkSync(target.replace('out0', path.basename(dir)), path.join(dir, 'l')); let r; try { r = await new A({ 'l/f': 'x' }).extract(dir); } catch (e) { r = [e.code, e.path].join(); } return r + ' ' + walk(dir).filter((x) => !x.includes('->')).join(' | ') + ' [' + walk(dir + '-outside') + ']'; });
}
await t('through an absolute symlink', async () => { const dir = inside(fresh()); fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'l')); try { return await new A({ 'l/f': 'x' }).extract(dir); } catch (e) { return [e.code, e.path].join(); } });
await t('file for a symlink', async () => { const dir = inside(fresh()); fs.writeFileSync(path.join(dir + '-outside', 'f'), 'old'); fs.symlinkSync(path.join(dir + '-outside', 'f'), path.join(dir, 'f')); await new A({ f: 'new' }).extract(dir); return walk(dir).join(' | ') + ' ' + fs.readFileSync(path.join(dir + '-outside', 'f'), 'utf8'); });
await both('symlink to the root, then out of it', [['a', '', '2', 0o777, '.'], ['a/b', '', '2', 0o777, '..'], ['c/', '', '5', 0o755], ['c/up', '', '2', 0o777, '..'], ['c/up/e', '', '2', 0o777, '..']]);
await ex('symlinks and a glob', [['src/a', '1'], ['b', '2'], ['src/in', '', '2', 0o777, 'a'], ['src/out', '', '2', 0o777, '../b'], ['src/x', '', '2', 0o777, 'a']], { glob: ['src/**', '!src/x/**'] });
await ex('directory that the glob leaves out', [['p/', '', '5', 0o700], ['p/a.txt', '1'], ['q/', '', '5', 0o700]], { glob: '**/*.txt' });
await t('257 names', () => new A(mk([['PaxHeader/x', rec('path', 'n/'.repeat(256) + 'f'), 'x'], ['f', 'x']])).extract(fresh()).catch((e) => e.code));

// Gzip in gzip.
await t('two layers', () => keys(new A(Bun.gzipSync(Bun.gzipSync(plain)))));
await t('layers past the limit', () => new A(Bun.gzipSync(Bun.gzipSync(Buffer.alloc(80 << 20)))).files());

fs.rmSync(tmp, { recursive: true, force: true });
