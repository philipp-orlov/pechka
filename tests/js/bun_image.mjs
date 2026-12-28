// Bun.Image: the shape of the class, what each input and member takes, and the pixels. A PNG the pipeline writes is
// decoded here and its pixels hashed (the compressed bytes are the encoder's own); a baseline JPEG is hashed whole.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const I = Bun.Image;
const fx = (name) => path.join(import.meta.dir, 'fixtures/image', name);
const hash = (bytes) => crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 12);

/// The pixels of an 8-bit PNG with no interlace: { width, height, type, data }.
function png(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16), height = view.getUint32(20), type = bytes[25];
    const parts = [];
    let palette = 0;
    for (let at = 8; at < bytes.length;) {
        const length = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
        if (name === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + length));
        if (name === 'PLTE') palette = length / 3;
        at += 12 + length;
    }
    const raw = zlib.inflateSync(Buffer.concat(parts));
    const bpp = type === 6 ? 4 : 1, stride = width * bpp;
    const data = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? data[y * stride + x - bpp] : 0, b = y > 0 ? data[(y - 1) * stride + x] : 0;
            const c = x >= bpp && y > 0 ? data[(y - 1) * stride + x - bpp] : 0;
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            const predicted = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
            data[y * stride + x] = raw[y * (stride + 1) + 1 + x] + predicted;
        }
    }
    return { width, height, type, palette, data };
}
/// A line for a picture the pipeline gives as PNG: its size and the hash of its pixels.
async function pixels(label, image) {
    try {
        const p = png(await image.png().bytes());
        console.log(label, p.width + 'x' + p.height, hash(p.data), image.width, image.height);
    } catch (e) {
        console.log(label, 'rejected', e.code);
    }
}
async function outcome(label, f) {
    try {
        let v = f();
        const promised = v instanceof Promise;
        if (promised) v = await v;
        console.log(label, promised ? 'resolved' : 'returned', v instanceof I ? 'Image' : v instanceof Uint8Array ? v.constructor.name : v);
    } catch (e) {
        console.log(label, 'threw', e.name, e.code, e.message);
    }
}

// ---- the class ----
const describe = (o) => Object.getOwnPropertyNames(o).sort().map((k) => {
    const d = Object.getOwnPropertyDescriptor(o, k);
    return k + ':' + (d.get ? 'get' : '') + (d.set ? 'set' : '') + (typeof d.value === 'function' ? 'fn' + d.value.length : '') +
        (d.writable ? 'W' : '') + (d.enumerable ? 'E' : '') + (d.configurable ? 'C' : '');
}).join(' ');
console.log(typeof I, I.name, I.length);
console.log(describe(I));
console.log(describe(I.prototype));
console.log(Object.prototype.toString.call(I.prototype), typeof Blob.prototype.image, Blob.prototype.image.length);
console.log(I.backend, I.clipboardChangeCount(), I.fromClipboard(), I.hasClipboardImage());
await outcome('backend = x', () => { I.backend = 'x'; });
await outcome('backend = 5', () => { I.backend = 5; });
I.backend = 'system'; console.log(I.backend); I.backend = 'bun';

// ---- the constructor ----
const noise = fs.readFileSync(fx('noise420.jpg'));
const rgba = fs.readFileSync(fx('rgba.png'));
await outcome('no new', () => I());
await outcome('no input', () => new I());
await outcome('null', () => new I(null));
await outcome('number', () => new I(5));
await outcome('object', () => new I({}));
await outcome('URL', () => new I(new URL('file:///x.png')));
await outcome('shared', () => new I(new SharedArrayBuffer(8)));
await outcome('resizable', () => new I(new ArrayBuffer(8, { maxByteLength: 16 })));
await outcome('data: text', () => new I('data:,abc'));
await outcome('data: bad', () => new I('data:image/png;base64,!!!'));
await outcome('empty path', () => new I(''));
console.log(new I(rgba));
{
    const image = new I(rgba);
    console.log(String(image), Object.keys(image), image.width, image.height, JSON.stringify(image));
    console.log(image.resize(10) === image, image.rotate(90) === image, image.flip() === image, image.flop() === image,
        image.modulate({}) === image, image.png() === image, image.jpeg() === image, image.webp() === image,
        image.heic() === image, image.avif() === image);
}
await outcome('this', () => I.prototype.bytes.call({}));
await outcome('this of a getter', () => Object.getOwnPropertyDescriptor(I.prototype, 'width').get.call({}));

// ---- inputs and metadata ----
for (const name of ['rgba.png', 'rgba_i.png', 'paltrns.png', 'gray2trns.png', 'rgba16.png', 'rgbtrns.png', 'graya.png', 'flat.png',
    'noise420.jpg', 'noiseprog.jpg', 'q90_422.jpg', 'gray.jpg', 'rst.jpg', 'scans.jpg', 'odd420.jpg', 'o6.jpg', 't.gif']) {
    const image = new I(fx(name));
    const before = [image.width, image.height];
    console.log(name, JSON.stringify(await image.metadata()), before.join(), image.width, image.height);
    await pixels('  pixels', new I(fx(name)));
}
{
    const image = new I(rgba);
    const promise = image.metadata();
    console.log('bytes: the size is there at once', promise instanceof Promise, image.width, image.height);
    await outcome('ArrayBuffer', () => new I(rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + rgba.length)).metadata());
    await outcome('DataView', () => new I(new DataView(rgba.buffer, rgba.byteOffset, rgba.length)).metadata());
    await outcome('Blob', () => new I(new Blob([rgba])).metadata());
    await outcome('Blob.image()', () => new Blob([rgba]).image().metadata());
    await outcome('Bun.file', () => new I(Bun.file(fx('rgba.png'))).metadata());
    await outcome('Bun.file().image()', () => Bun.file(fx('o6.jpg')).image().metadata());
    await outcome('data: URL', () => new I('data:image/png;base64,' + rgba.toString('base64')).metadata());
    await outcome('autoOrient: false', () => new I(fx('o6.jpg'), { autoOrient: false }).metadata());
    await outcome('maxPixels', () => new I(rgba, { maxPixels: 100 }).metadata());
    await outcome('maxPixels, exact', () => new I(rgba, { maxPixels: 48 * 32 }).metadata());
    await outcome('maxPixels in image()', () => new Blob([rgba]).image({ maxPixels: 5 }).bytes());
    await outcome('missing file', () => new I('/nonexistent/x.png').metadata().catch((e) => e.code));
    await outcome('no picture', () => new I(new Uint8Array(10)).bytes());
    await outcome('empty', () => new I(new Uint8Array(0)).metadata());
    await outcome('PNG cut in the header', () => new I(rgba.subarray(0, 20)).metadata());
    await outcome('PNG cut in the pixels: metadata', () => new I(rgba.subarray(0, 200)).metadata());
    await outcome('PNG cut in the pixels', () => new I(rgba.subarray(0, 200)).bytes());
    await outcome('JPEG cut in the tables', () => new I(noise.subarray(0, 300)).png().bytes());
}
// A BMP made here: 24 bits from the bottom up, 32 bits from the top down, and 8 bits (which Bun does not read).
function bmp(depth, topDown) {
    const width = 5, height = 3, bytes = depth / 8, stride = (width * bytes + 3) & ~3;
    const out = Buffer.alloc(54 + stride * height);
    out.write('BM'); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10); out.writeUInt32LE(40, 14);
    out.writeInt32LE(width, 18); out.writeInt32LE(topDown ? -height : height, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(depth, 28);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const at = 54 + (topDown ? y : height - 1 - y) * stride + x * bytes;
        out[at] = x * 50; if (bytes > 1) { out[at + 1] = y * 100; out[at + 2] = x * y * 20; } if (bytes > 3) out[at + 3] = 7;
    }
    return out;
}
await pixels('bmp 24', new I(bmp(24, false)));
await pixels('bmp 32, top down', new I(bmp(32, true)));
await pixels('bmp 8', new I(bmp(8, false)));
await outcome('bmp metadata', () => new I(bmp(24, false)).metadata().then(JSON.stringify));
// The eight EXIF orientations: the fixture's tag, changed in place.
for (let o = 1; o <= 8; o++) {
    const file = Buffer.from(fs.readFileSync(fx('o6.jpg')));
    const tag = file.indexOf(Buffer.from([0x01, 0x12, 0x00, 0x03]));
    file[tag + 9] = o;
    await pixels('orientation ' + o, new I(file));
}
await pixels('orientation 6, autoOrient: false', new I(fx('o6.jpg'), { autoOrient: false }));

// ---- formats with no codec in pechka (WebP) or on Linux (HEIC, AVIF, TIFF): the code ----
const code = (p) => p.then(() => 'resolved', (e) => e.code);
console.log('heic', await code(new I(rgba).heic().bytes()), 'avif', await code(new I(rgba).avif().blob()),
    'avif by the extension', await code(new I(rgba).write(path.join(process.env.TMPDIR, 'x.avif'))));
console.log('tiff', await code(new I(Buffer.from('II*\0\x08\0\0\0\0\0\0\0')).metadata()),
    'avif file', await code(new I(Buffer.from('\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf')).metadata()));
console.log('metadata with avif()', JSON.stringify(await new I(rgba).avif().metadata()));

// ---- the members' arguments ----
const make = () => new I(rgba);
await outcome('resize()', () => make().resize());
await outcome('resize("a")', () => make().resize('a'));
await outcome('resize({})', () => make().resize({ width: 10 }));
await outcome('fit: cover', () => make().resize(10, 10, { fit: 'cover' }));
await outcome('filter: x', () => make().resize(10, 10, { filter: 'x' }));
await outcome('filter: 5', () => make().resize(10, 10, { filter: 5 }));
await outcome('fit: null', () => make().resize(10, 10, { fit: null, filter: undefined }));
await outcome('rotate()', () => make().rotate());
await outcome('rotate("90")', () => make().rotate('90'));
await outcome('rotate(45)', () => make().rotate(45));
await outcome('rotate(NaN)', () => make().rotate(NaN));
await outcome('modulate()', () => make().modulate());
await outcome('jpeg(5)', () => make().jpeg(5));
await outcome('write()', () => make().write());
// The size a resize gives, from 48x32.
const size = async (label, image) => {
    try { await image.jpeg().bytes(); console.log(label, image.width, image.height); } catch (e) { console.log(label, e.code, e.message); }
};
for (const args of [[10], [0], [-1], [1.5], [NaN], [7], [13], [0, 10], [10, 0], [10, 'a'], [10, -5], [10, 7.9], [10, { fit: 'inside' }],
    [200], [200, undefined, { withoutEnlargement: true }], [200, 10, { withoutEnlargement: true }], [20, 100, { withoutEnlargement: true }],
    [30, 30, { fit: 'inside' }], [100, 30, { fit: 'inside' }], [31, 31, { fit: 'inside' }], [5, undefined, { fit: 'inside' }],
    [200, 200, { fit: 'inside' }], [200, 200, { fit: 'inside', withoutEnlargement: true }], [48, 32], [Infinity], [100000, 100000]]) {
    await size('resize(' + JSON.stringify(args).slice(1, -1) + ')', make().resize(...args));
}
await size('rotate(90).resize(10)', make().rotate(90).resize(10));
await size('resize(10).rotate(90)', make().resize(10).rotate(90));
for (const degrees of [0, 90, 180, 270, -90, 360, 450, 90.5]) await size('rotate(' + degrees + ')', make().rotate(degrees));

// ---- the pixels of each operation ----
await pixels('rotate 90', make().rotate(90));
await pixels('rotate 180', make().rotate(180));
await pixels('rotate 270', make().rotate(270));
await pixels('flip', make().flip());
await pixels('flop', make().flop());
await pixels('flip twice', make().flip().flip());
await pixels('rotate twice', make().rotate(90).rotate(180));
await pixels('flip, rotate', make().flip().rotate(90));
await pixels('rotate, flip', make().rotate(90).flip());
await pixels('flop, flip, rotate', make().flop().flip().rotate(270));
await pixels('resize twice', make().resize(10, 30).resize(20, 5));
for (const filter of ['lanczos3', 'lanczos2', 'mitchell', 'cubic', 'mks2013', 'mks2021', 'bilinear', 'linear', 'box', 'nearest']) {
    await pixels(filter + ' down', make().resize(20, 15, { filter }));
    await pixels(filter + ' up', make().resize(70, 51, { filter }));
    await pixels(filter + ' one axis', make().resize(48, 20, { filter }));
}
await pixels('default filter', make().resize(20, 15));
await pixels('rotate, resize, flop', make().flop().resize(31, 17).rotate(90));
for (const options of [{ brightness: 1.2 }, { brightness: 0.5 }, { brightness: 3 }, { saturation: 0 }, { saturation: 2 }, { saturation: 0.5 },
    { brightness: 1.5, saturation: 0.3 }, { brightness: -1 }, { saturation: -1 }, { hue: 90 }, { lightness: 20 }, { brightness: '2' }, {}]) {
    await pixels('modulate ' + JSON.stringify(options), new I(fx('flat.png')).modulate(options));
}
{
    // A color whose luma ends in .5.
    const one = bmp(24, false).subarray(0, 58);
    one.writeInt32LE(1, 18); one.writeInt32LE(1, 22); one[54] = 245; one[55] = 122; one[56] = 244;
    await pixels('modulate at a tie', new I(one).modulate({ saturation: 0 }));
}
await pixels('modulate keeps alpha', make().modulate({ brightness: 0.5, saturation: 0 }));
await pixels('modulate, resize', make().modulate({ saturation: 1.5 }).resize(20));
// A JPEG that becomes smaller is decoded at the fewest eighths of its size that are enough.
const jpeg = () => new I(noise);
await pixels('jpeg to 1/2', jpeg().resize(32, 24));
await pixels('jpeg to 1/4', jpeg().resize(16, 12));
await pixels('jpeg to 1/8', jpeg().resize(8, 6));
await pixels('jpeg below 1/2', jpeg().resize(30, 20));
await pixels('jpeg below 1/8', jpeg().resize(5));
{
    // A scan that names a component two times.
    const twice = fs.readFileSync(fx('rst.jpg'));
    twice[twice.indexOf('\xff\xda', 0, 'latin1') + 7] = 1;
    await pixels('a component twice', new I(twice));
}
await pixels('progressive jpeg to 1/2', new I(fx('noiseprog.jpg')).resize(32, 24, { filter: 'nearest' }));
await pixels('4:2:2 jpeg to 1/4', new I(fx('q90_422.jpg')).resize(12, 8));
await pixels('gray jpeg to 1/8', new I(fx('gray.jpg')).resize(6, 4));
await pixels('odd jpeg to 1/2, turned', new I(fx('odd420.jpg')).rotate(90).resize(15, 19));
{
    const names = ['noise420.jpg', 'q90_422.jpg', 'gray.jpg', 'odd420.jpg', 'rst.jpg', 'noiseprog.jpg', 'o6.jpg'];
    for (const name of names) {
        const file = fs.readFileSync(fx(name)), { width, height } = await new I(file).metadata();
        for (let by = 1; by <= 8; by++)
            await pixels(name + ' to ' + by + '/8', new I(file).resize(Math.ceil(width * by / 8), Math.ceil(height * by / 8), { filter: 'nearest' }));
        for (const filter of ['box', 'nearest', 'lanczos3'])
            for (const [w, h] of [[19], [27, 14], [41, 33], [55, 9]]) await pixels('  ' + filter + ' ' + w + ' ' + h, new I(file).resize(w, h, { filter }));
        const url = await new I(file).placeholder();
        console.log('  placeholder', hash(png(Buffer.from(url.slice(22), 'base64')).data));
        // A file that ends too early: what is missing is gray, or in a progressive one as far as the scans before tell.
        for (const part of [0.95, 0.8, 0.65, 0.5]) {
            const cut = file.subarray(0, file.length * part);
            await pixels('  cut at ' + part, new I(cut));
            await pixels('  cut at ' + part + ', smaller', new I(cut).resize(Math.ceil(width * 3 / 8)));
        }
    }
    // A baseline file with no Huffman tables, as the pictures of a Motion JPEG film, has the standard ones.
    const file = fs.readFileSync(fx('noise420.jpg')), parts = [file.subarray(0, 2)];
    for (let at = 2; ;) {
        const length = file.readUInt16BE(at + 2) + 2;
        if (file[at + 1] === 0xda) { parts.push(file.subarray(at)); break; }
        if (file[at + 1] !== 0xc4) parts.push(file.subarray(at, at + length));
        at += length;
    }
    await pixels('no Huffman tables', new I(Buffer.concat(parts)));
}

// ---- the encoders ----
for (const [label, image] of [['jpeg', make().jpeg()], ['jpeg 50', make().jpeg({ quality: 50 })], ['jpeg 100', make().jpeg({ quality: 100 })],
    ['jpeg 0', make().jpeg({ quality: 0 })], ['jpeg 101', make().jpeg({ quality: 101 })], ['jpeg "a"', make().jpeg({ quality: 'a' })],
    ['jpeg from jpeg', jpeg()], ['jpeg 37x29', new I(fx('odd420.jpg')).jpeg({ quality: 30 })], ['jpeg 1x1', make().resize(1, 1).jpeg()],
    ['jpeg 17x9', make().resize(17, 9, { filter: 'nearest' }).jpeg()], ['jpeg 30x22', make().resize(30, 22).jpeg()], ['jpeg of gray', new I(fx('gray.jpg'))],
    ['jpeg after png', make().png().jpeg({ quality: 50 }).jpeg()]]) {
    const bytes = await image.bytes();
    console.log(label, bytes.constructor.name, hash(bytes), image.width, image.height);
}
{
    const bytes = await make().jpeg({ progressive: true }).bytes();
    console.log('progressive jpeg', bytes[0], bytes[1], bytes.indexOf(Buffer.from([0xff, 0xc2])) > 0, bytes.indexOf(Buffer.from([0xff, 0xc0])) > 0);
    await pixels('  decoded again', new I(bytes));
    const baseline = await make().jpeg().bytes();
    await pixels('  the baseline one', new I(baseline));
}
{
    // From one JPEG to another: of a small one, as on one thread, only some rows of pixels are in memory at once.
    const all = [];
    for (const width of [1, 2, 7, 8, 9, 15, 16, 17, 33])
        for (const height of [1, 8, 9, 15, 16, 17, 31, 33, 50])
            all.push(hash(await new I(await make().resize(width, height, { filter: 'nearest' }).jpeg({ quality: 95 }).bytes()).jpeg({ quality: 70 }).bytes()));
    console.log('jpeg to jpeg', hash(all.join()));
    for (const name of ['noise420.jpg', 'q90_422.jpg', 'gray.jpg', 'odd420.jpg', 'rst.jpg', 'scans.jpg', 'noiseprog.jpg', 'o6.jpg'])
        console.log('  ' + name, hash(await new I(fx(name)).jpeg({ quality: 85 }).bytes()));
    for (const part of [0.95, 0.6, 0.4]) console.log('  cut', hash(await new I(noise.subarray(0, noise.length * part)).jpeg().bytes()));
    // The memory of a large picture goes to the next one.
    const large = [];
    for (const image of [make(), make().modulate({ brightness: 0.5 }), jpeg(), jpeg().flip(), make().rotate(90)])
        large.push(await image.resize(1100, 900).jpeg().bytes());
    console.log('  large', large.map(hash).join(' '), hash(await new I(large[2]).rotate(90).jpeg().bytes()), hash(png(await new I(large[1]).png().bytes()).data));
}
for (const options of [undefined, { compressionLevel: 0 }, { compressionLevel: 9 }, { compressionLevel: -1 }, { compressionLevel: 10 }]) {
    const bytes = await make().png(options).bytes();
    const p = png(bytes);
    console.log('png', JSON.stringify(options), p.type, hash(p.data), options && options.compressionLevel <= 0 ? bytes.length > 48 * 32 * 4 : bytes.length < 2000);
}
for (const [label, image, limit] of [['palette', make().png({ palette: true }), 256], ['palette 8', make().png({ palette: true, colors: 8 }), 8],
    ['palette 8, dither', make().png({ palette: true, colors: 8, dither: true }), 8], ['palette 1', make().png({ palette: true, colors: 1 }), 2],
    ['palette 300', new I(fx('noise420.jpg')).png({ palette: true, colors: 300 }), 256]]) {
    const p = png(await image.bytes());
    console.log(label, p.width + 'x' + p.height, 'type', p.type, 'colors within the limit', p.palette >= 1 && p.palette <= limit, Math.max(...p.data) < p.palette);
}
{
    // A picture with few colors keeps them all.
    const bytes = await new I(fx('flat.png')).png({ palette: true }).bytes();
    const p = png(bytes);
    await pixels('palette of 16 colors: ' + p.type + ' ' + p.palette, new I(bytes));
    await pixels('  the same as', new I(fx('flat.png')));
}

// ---- the terminals ----
{
    const image = make().resize(10);
    const a = image.bytes(), b = image.bytes();
    console.log(a === b, (await a) === (await b), (await a).constructor.name, image.width, image.height);
    console.log((await image.buffer()).constructor.name, (await image.toBuffer()).constructor.name, typeof (await image.toBase64()));
    const blob = await image.blob();
    console.log(blob.constructor.name, blob.type, blob.size === (await a).length);
    console.log((await image.jpeg().blob()).type, (await image.dataurl()).slice(0, 27), (await image.png().dataurl()).slice(0, 30));
    console.log(Buffer.from(await image.jpeg().toBase64(), 'base64').equals(await image.buffer()));
    // The pipeline runs again with what is recorded then.
    await image.resize(20).png().bytes();
    console.log(image.width, image.height, JSON.stringify(await image.metadata()), image.width, image.height);
    console.log('formats by the source', (await new I(noise).blob()).type, (await new I(fx('t.gif')).blob()).type, (await new I(bmp(24, false)).blob()).type);
}
{
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR, 'image-'));
    const first = (name) => fs.readFileSync(path.join(dir, name))[0];
    for (const name of ['a.png', 'a.jpg', 'a.jpeg', 'a.JPG', 'a.xyz', 'deep/er/a.jpg']) {
        const n = await make().write(path.join(dir, name));
        console.log('write', name, typeof n, n === fs.statSync(path.join(dir, name)).size, first(name));
    }
    console.log('write png() to .jpg', await make().png().write(path.join(dir, 'b.jpg')) > 0, first('b.jpg'));
    console.log('write to Bun.file', await make().write(Bun.file(path.join(dir, 'c.jpg'))) > 0, first('c.jpg'));
    const fd = fs.openSync(path.join(dir, 'd.bin'), 'w');
    console.log('write to fd', await make().jpeg().write(fd) === fs.fstatSync(fd).size);
    fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true });
}
{
    const response = new Response(make().resize(5));
    console.log(response.headers.get('content-type'), png(await response.bytes()).width);
    console.log(new Response(make().jpeg()).headers.get('content-type'));
}
{
    // The placeholder: a small PNG drawn from the picture's ThumbHash; the recorded operations do not change it.
    const quadrants = (p) => {
        const out = [];
        for (const [x0, y0] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const sum = [0, 0, 0, 0];
            const w = p.width >> 1, h = p.height >> 1;
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) sum[c] += p.data[((y0 * h + y) * p.width + x0 * w + x) * 4 + c];
            out.push(sum.map((s) => Math.round(s / (w * h) / 16) * 16).join());
        }
        return out.join(' ');
    };
    for (const [label, image] of [['rgba', make()], ['jpeg', jpeg()], ['gray', new I(fx('gray.jpg'))], ['turned', jpeg().rotate(90).resize(30, 90)]]) {
        const url = await image.placeholder();
        const p = png(Buffer.from(url.slice(22), 'base64'));
        console.log('placeholder', label, url.slice(0, 22), p.width + 'x' + p.height, image.width, image.height, quadrants(p));
    }
}
