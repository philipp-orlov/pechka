// Bun.Image keeps the color profile of an RGB picture; and pictures large enough for the parts that threads do.
// (The bytes of a progressive JPEG and of a PNG are the encoder's own: these are read again.)
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const W = 700, H = 600;
const pixel = (x, y) => [x * 255 / W, (x ^ y) & 255, 128 + 100 * Math.sin(x / 40) * Math.cos(y / 30)].map(Math.floor);
function bmp() {
    const stride = (W * 3 + 3) & ~3, b = Buffer.alloc(54 + stride * H);
    b.write('BM'); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14); b.writeInt32LE(W, 18); b.writeInt32LE(-H, 22); b[26] = 1; b[28] = 24;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [r, g, l] = pixel(x, y), at = 54 + y * stride + x * 3; b[at] = l; b[at + 1] = g; b[at + 2] = r; }
    return b;
}
const hash = (b) => crypto.createHash('sha1').update(b).digest('hex').slice(0, 12);
// The filtered rows of an RGBA PNG as pixels.
function pixels(b) {
    const parts = [], w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    for (let i = 8; i < b.length;) { const n = b.readUInt32BE(i); if (b.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(b.subarray(i + 8, i + 8 + n)); i += n + 12; }
    const raw = zlib.inflateSync(Buffer.concat(parts)), n = w * 4, out = Buffer.alloc(n * h);
    for (let y = 0; y < h; y++) {
        const type = raw[y * (n + 1)];
        for (let i = 0; i < n; i++) {
            const a = i < 4 ? 0 : out[y * n + i - 4], u = y ? out[(y - 1) * n + i] : 0, c = i < 4 || !y ? 0 : out[(y - 1) * n + i - 4];
            const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c);
            out[y * n + i] = raw[y * (n + 1) + 1 + i] + [0, a, u, (a + u) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? u : c][type];
        }
    }
    return out;
}
const source = bmp(), bytes = async (image) => Buffer.from(await image.bytes()), make = (b = source) => new Bun.Image(b);
const jpeg = await bytes(make().jpeg({ quality: 90 })), png = await bytes(make().png());
console.log('jpeg', hash(jpeg), 'progressive', hash(pixels(await bytes(make(await bytes(make().jpeg({ progressive: true }))).png()))));
const whole = pixels(png);
let wrong = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) wrong += pixel(x, y).some((v, c) => v !== whole[(y * W + x) * 4 + c]);
console.log('png', wrong, 'jpeg read', hash(pixels(await bytes(make(jpeg).png()))), 'png read', hash(await bytes(make(png).jpeg({ quality: 90 }))));
for (let turn = 0; turn < 360; turn += 90) console.log('turn', turn, hash(pixels(await bytes(make().rotate(turn).png()))), hash(pixels(await bytes(make().rotate(turn).flip().png()))));
for (const filter of ['lanczos3', 'bilinear', 'box', 'cubic', 'nearest']) console.log(filter, hash(pixels(await bytes(make().resize(333, 222, { filter }).png()))), hash(pixels(await bytes(make().resize(801, 640, { filter }).modulate({ saturation: 0.5, brightness: 1.2 }).png()))));

// The profile of a file, and how the file holds it.
function profile(b) {
    const parts = [];
    if (b[0] === 0xff) {
        for (let i = 2; b[i + 1] !== 0xda; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] === 0xe2) parts.push(b.subarray(i + 18, i + 2 + b.readUInt16BE(i + 2)));
        return parts.length + ' ' + (parts.length ? hash(Buffer.concat(parts)) : '');
    }
    for (let i = 8; i < b.length;) {
        const n = b.readUInt32BE(i), body = b.subarray(i + 8, i + 8 + n);
        if (b.toString('latin1', i + 4, i + 8) === 'iCCP') return body.toString('latin1', 0, body.indexOf(0)) + ' ' + hash(zlib.inflateSync(body.subarray(body.indexOf(0) + 2)));
        i += n + 12;
    }
    return 'none';
}
const icc = (space, size) => { const b = Buffer.alloc(size, 7); b.writeUInt32BE(size, 0); b.write('mntr' + space + 'XYZ ', 12); b.write('acsp', 36); return b; };
const segments = (p, part = 65519) => {
    const out = [], count = Math.ceil(p.length / part);
    for (let i = 0; i < count; i++) { const body = p.subarray(i * part, (i + 1) * part), head = Buffer.from([0xff, 0xe2, (body.length + 16) >> 8, (body.length + 16) & 255]); out.push(Buffer.concat([head, Buffer.from('ICC_PROFILE\0'), Buffer.from([i + 1, count]), body])); }
    return out;
};
const small = await bytes(make().resize(40, 30).jpeg()), smallPng = await bytes(make().resize(40, 30).png());
const withSegments = (list) => Buffer.concat([small.subarray(0, 2), ...list, small.subarray(2)]);
const withChunk = (name, p) => {
    const body = Buffer.concat([Buffer.from('iCCP' + name + '\0\0'), zlib.deflateSync(p)]), chunk = Buffer.alloc(body.length + 8);
    chunk.writeUInt32BE(body.length - 4, 0); body.copy(chunk, 4); chunk.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return Buffer.concat([smallPng.subarray(0, 33), chunk, smallPng.subarray(33)]);
};
const rgb = icc('RGB ', 700), large = icc('RGB ', 150000);
for (const [name, file] of [
    ['none', small], ['jpeg', withSegments(segments(rgb))], ['jpeg, gray', withSegments(segments(icc('GRAY', 700)))], ['jpeg, large', withSegments(segments(large))],
    ['jpeg, last part first', withSegments(segments(rgb, 200).reverse())], ['jpeg, a part missing', withSegments(segments(rgb, 200).slice(1))], ['jpeg, two', withSegments([...segments(rgb), ...segments(large)])],
    ['png', withChunk('its name', rgb)], ['png, cmyk', withChunk('x', icc('CMYK', 700))], ['png, large', withChunk('x', large)], ['png, no name', withChunk('', rgb)],
]) {
    const out = [];
    for (const image of [make(file).jpeg(), make(file).png(), make(file).resize(9).png({ palette: true }), make(file).rotate(90).jpeg({ progressive: true })]) out.push(profile(await bytes(image)));
    console.log(name + ':', out.join(', '));
}
