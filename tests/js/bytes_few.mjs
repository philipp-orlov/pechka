// The ways of Buffer, TextEncoder and TextDecoder for few bytes and short text, on both sides of where they end, in code
// that runs often enough to be compiled.
const N = 3000;
const often = f => { let r; for (let i = 0; i < N; i++) r = f(i); return r; };
const hex = b => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex');
const short = v => typeof v === 'string' && v.length > 60 ? v.length + ':' + v.slice(0, 20) + '..' + v.slice(-8) : v;
const say = (name, v) => console.log(name, short(typeof v === 'object' ? (v.constructor.name + ' ' + v.length + ' ' + short(hex(v))) : v));

const texts = { empty: '', a: 'a', ascii: 'hello, world', rope: 'ab'.repeat(3) + String(7), latin: 'caf\xe9', two: '\u0416\u0443\u043a', cjk: '\u6f22\u5b57', pair: 'x\u{1F600}y', lone: 'a\ud800b', low: '\udc00', zero: 'a\0b',
    at255: 'q'.repeat(255), at256: 'q'.repeat(256), at257: 'q'.repeat(257), long: 'z\xe9'.repeat(200) };
const enc = new TextEncoder(), dec = new TextDecoder();
for (const [name, t] of Object.entries(texts)) {
    say(name + ' from', often(() => Buffer.from(t)));
    say(name + ' utf8', often(() => Buffer.from(t, 'utf8')));
    say(name + ' encode', often(() => enc.encode(t)));
    console.log(name, often(() => Buffer.byteLength(t)), Buffer.byteLength(t, 'utf8'));
    const b = Buffer.from(t);
    say(name + ' back', often(() => b.toString()));
    say(name + ' decode', often(() => dec.decode(b)));
    say(name + ' part', often(() => b.toString('utf8', 1, 5)));
    for (const room of [0, 1, 2, 3, 4, 300]) {
        const to = Buffer.alloc(room + 2, 0x2e), into = new Uint8Array(room);
        console.log(name, room, often(() => to.write(t, 1, room)), short(to.toString('hex')), JSON.stringify(often(() => enc.encodeInto(t, into))), short(hex(into)));
    }
}
{
    const one = Buffer.from('x').subarray(1), whole = Buffer.from('abcdef');
    say('at its end', one);
    const views = [[0], [2], [2, 4], [-2], [-4, -2], [4, 2], [9], [0, 99], [undefined, 3], ['1', '3'], [1.7, 3.2]];
    for (const v of views) say('subarray ' + v, often(() => whole.subarray(...v)));
    const part = whole.subarray(2, 5), again = part.subarray(1);
    again[0] = 0x58;
    console.log(whole.toString(), part.toString(), again.byteOffset - whole.byteOffset, again.buffer === whole.buffer, again instanceof Buffer);
}
for (const n of [0, 1, 7, 8, 9, 100, 4096, 65535, 65536, 65537]) {
    const b = often(() => (Buffer.alloc(n)));
    let sum = 0;
    for (const x of b) sum += x;
    b.fill(1);
    console.log(n, b.length, sum, b.byteLength, b.buffer.byteLength >= n, Buffer.isBuffer(b), Buffer.allocUnsafe(n).length);
}
for (const bad of [-1, 1.5, NaN, '3', undefined, 2 ** 40]) {
    try { console.log('alloc', String(bad), Buffer.alloc(bad).length); } catch (e) { console.log('alloc', String(bad), e.name, e.code); }
}
{
    const b = Buffer.from('the quick brown fox, the end');
    for (const [v, from] of [['the', 0], ['the', 1], ['the', 22], ['', 3], ['', 99], ['q', 0], ['end', 27], ['fox,', -10], ['zzz', 0], ['\xe9', 0], [b.subarray(4, 9), 0], [101, 4]])
        console.log(JSON.stringify(typeof v === 'object' ? '' + v : v), from, often(() => b.indexOf(v, from)), b.includes(v, from), b.lastIndexOf(v));
    console.log(Buffer.from('caf\xe9 \xe9').indexOf('\xe9'), Buffer.from('caf\xe9 \xe9').indexOf('\xe9', 5));
}
{
    // Bytes that are no UTF-8, a mark at the begin, memory that several share or that is gone.
    const cut = Buffer.from([0x61, 0xe2, 0x82]), mark = Buffer.from([0xef, 0xbb, 0xbf, 0x61]);
    console.log(JSON.stringify(often(() => cut.toString())), JSON.stringify(often(() => dec.decode(cut))), JSON.stringify(often(() => mark.toString())), JSON.stringify(often(() => dec.decode(mark))));
    const shared = new Uint8Array(new SharedArrayBuffer(4));
    shared.set([97, 98, 99, 100]);
    console.log(Buffer.from(shared.buffer, 1, 2).toString(), enc.encodeInto('xyz', shared).written, Buffer.from(shared.buffer).toString('latin1'));
    const gone = new Uint8Array([97, 98]);
    structuredClone(gone.buffer, { transfer: [gone.buffer] });
    console.log(gone.length, JSON.stringify(dec.decode(gone)), JSON.stringify(enc.encodeInto('x', gone)));
    const grows = new Uint8Array(new ArrayBuffer(2, { maxByteLength: 8 }));
    grows.fill(97);
    grows.buffer.resize(4);
    console.log(JSON.stringify(dec.decode(grows)), Buffer.from(grows).length, Buffer.from(grows.buffer).subarray(1).length);
}
{
    const list = [Buffer.from('ab'), new Uint8Array([99]), Buffer.alloc(0), Buffer.from('d')];
    for (const total of [undefined, 0, 2, 4, 6]) say('concat ' + total, often(() => Buffer.concat(list, total)));
    say('from array', often(() => Buffer.from([1, 256, -1, 3.9, '7'])));
    say('from bytes', often(i => Buffer.from(new Uint8Array([i, 2]))));
}
