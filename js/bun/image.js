// Bun.Image: a pipeline that decodes a picture, turns, resizes and modulates it, and encodes it again. The members
// only record what to do; a terminal (bytes, blob, write, ...) runs it in native.image, off the loop. pechka has its
// own PNG, JPEG, GIF and BMP codecs and none for WebP, HEIC and AVIF: those reject with ERR_IMAGE_FORMAT_UNSUPPORTED.
'use strict';

const { makeError, uvException, describe } = require('internal/errors');

const kState = new WeakMap();  // Image -> what it was made from and what was recorded

const kFilters = { box: 0, bilinear: 1, linear: 1, lanczos3: 2, mitchell: 3, nearest: 4, cubic: 5, lanczos2: 6, mks2013: 7, mks2021: 8 };
const kFormats = { jpeg: 1, png: 2, webp: 3, heic: 4, avif: 5 };
const kExtensions = { jpg: 1, jpeg: 1, png: 2, webp: 3, heic: 4, avif: 5 };
const kMaxSide = 262143;

function invalid(message) { return makeError(TypeError, 'ERR_INVALID_ARG_TYPE', message); }

function stateOf(image) {
    const s = kState.get(image);
    if (s === undefined) throw makeError(TypeError, 'ERR_INVALID_THIS', 'Expected this to be instanceof Image, but received ' + describe(image));
    return s;
}

function Image() {
    if (new.target === undefined) throw makeError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', "Image constructor cannot be invoked without 'new'");
    const input = arguments[0], options = arguments[1];
    const s = {
        path: null, bytes: null, blob: null,
        maxPixels: 268402689, autoOrient: true,
        turns: 0, flip: false, flop: false,
        resize: null,    // [width, height or 0, inside, withoutEnlargement, filter]
        modulate: null,  // [brightness, saturation]
        format: 0, quality: 80, level: 6, palette: false, colors: 256, dither: false, progressive: false,
        width: -1, height: -1,
    };
    if (input === undefined || input === null) throw invalid('Image() expects a path, ArrayBuffer, TypedArray, Blob or data: URL');
    if (typeof input === 'string') {
        if (input.startsWith('data:')) {
            const comma = input.indexOf(',');
            if (comma < 0 || !input.slice(0, comma).endsWith(';base64')) throw invalid('Image(): only base64 data: URLs are supported');
            const text = input.slice(comma + 1);
            if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw invalid('Image(): invalid base64 in data: URL');
            s.bytes = Buffer.from(text, 'base64');
        } else {
            s.path = input;
        }
    } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input) || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) {
        const buffer = ArrayBuffer.isView(input) ? input.buffer : input;
        if (!(buffer instanceof ArrayBuffer) || buffer.resizable) {
            throw invalid('Image(): resizable / shared ArrayBuffer is not supported; pass a fixed-length view (e.g. buf.slice())');
        }
        s.bytes = ArrayBuffer.isView(input) ? new Uint8Array(buffer, input.byteOffset, input.byteLength) : new Uint8Array(buffer);
    } else if (input instanceof Blob) {
        s.blob = input;
    } else {
        throw invalid('Image() input must be a path string, data: URL, ArrayBuffer, TypedArray or Blob');
    }
    if (options !== null && typeof options === 'object') {
        if (typeof options.maxPixels === 'number') s.maxPixels = options.maxPixels;
        if (typeof options.autoOrient === 'boolean') s.autoOrient = options.autoOrient;
    }
    kState.set(this, s);
}

/// What the native takes, from the state as it is now: a terminal that runs later is not changed by a later member.
function optionsOf(s, mode, format) {
    const r = s.resize, m = s.modulate;
    return [
        mode, s.maxPixels, s.autoOrient ? 1 : 0, s.turns, s.flip ? 1 : 0, s.flop ? 1 : 0,
        r === null ? 0 : r[0], r === null ? 0 : r[1], r !== null && r[2] ? 1 : 0, r !== null && r[3] ? 1 : 0, r === null ? 2 : r[4],
        m === null ? 0 : 1, m === null ? 1 : m[0], m === null ? 1 : m[1],
        format, s.quality, s.level, s.palette ? 1 : 0, s.colors, s.dither ? 1 : 0, s.progressive ? 1 : 0,
    ];
}

function failure(s, error, message) {
    if (typeof error === 'number') return uvException(-error, s.path !== null ? 'open' : 'read', s.path !== null ? s.path : s.blob._path);
    return makeError(Error, error, message);
}

/// Runs the pipeline; resolves [bytes, width, height, format].
function run(s, mode, format = s.format) {
    const options = optionsOf(s, mode, format);
    const start = (input) => new Promise((resolve, reject) => {
        native.image.run(input, options, (error, bytes, width, height, name) => {
            if (error !== null) return reject(failure(s, error, bytes));
            s.width = width;
            s.height = height;
            resolve([bytes, width, height, name]);
        });
    });
    if (s.blob === null) {
        try { return start(s.path !== null ? s.path : s.bytes); } catch (e) { return Promise.reject(e); }
    }
    // A whole file is read by the native, off the loop.
    const b = s.blob;
    if (typeof b._path === 'string' && b._start === 0 && b._end === Infinity) return start(b._path);
    return b.bytes().then(start);
}

function asBuffer(bytes) { return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength); }

/// The format a path's extension names, for a pipeline with no format member.
function formatOfPath(path) {
    const dot = path.lastIndexOf('.');
    return (dot < 0 ? undefined : kExtensions[path.slice(dot + 1).toLowerCase()]) || 0;
}

/// A format member: an option it does not name stays as an earlier call set it.
function setFormat(image, format) {
    const s = stateOf(image);
    s.format = format;
    return s;
}

const methods = {
    avif(_) { setFormat(this, kFormats.avif); return this; },
    blob() {
        const s = stateOf(this);
        return run(s, 1).then(([bytes, , , format]) => new Blob([bytes], { type: 'image/' + format }));
    },
    buffer() { return run(stateOf(this), 1).then((r) => asBuffer(r[0])); },
    bytes() { return run(stateOf(this), 1).then((r) => r[0]); },
    dataurl() {
        return run(stateOf(this), 1).then(([bytes, , , format]) => 'data:image/' + format + ';base64,' + asBuffer(bytes).toString('base64'));
    },
    flip() { stateOf(this).flip = true; return this; },
    flop() { stateOf(this).flop = true; return this; },
    heic(_) { setFormat(this, kFormats.heic); return this; },
    jpeg(options) {
        const s = setFormat(this, kFormats.jpeg);
        if (options !== null && typeof options === 'object') {
            if (typeof options.quality === 'number' && !Number.isNaN(options.quality)) s.quality = Math.min(100, Math.max(1, Math.trunc(options.quality)));
            if (options.progressive !== undefined) s.progressive = !!options.progressive;
        }
        return this;
    },
    metadata() {
        const s = stateOf(this);
        if (s.bytes !== null) {
            // Bytes in memory: the header is read at once, as Bun does (`width` is there when this returns).
            const r = native.image.run(s.bytes, optionsOf(s, 0, 0));
            if (r[0] !== null) return Promise.reject(failure(s, r[0], r[1]));
            s.width = r[2];
            s.height = r[3];
            return Promise.resolve({ width: r[2], height: r[3], format: r[4] });
        }
        return run(s, 0).then(([, width, height, format]) => ({ width, height, format }));
    },
    modulate(options) {
        const s = stateOf(this);
        if (options !== null && typeof options === 'object') {
            const brightness = typeof options.brightness === 'number' ? options.brightness : 1;
            const saturation = typeof options.saturation === 'number' ? options.saturation : 1;
            s.modulate = brightness === 1 && saturation === 1 ? null : [brightness, saturation];
        }
        return this;
    },
    placeholder() {
        return run(stateOf(this), 2).then((r) => 'data:image/png;base64,' + asBuffer(r[0]).toString('base64'));
    },
    png(options) {
        const s = setFormat(this, kFormats.png);
        if (options !== null && typeof options === 'object') {
            if (typeof options.compressionLevel === 'number' && !Number.isNaN(options.compressionLevel)) {
                s.level = Math.min(9, Math.max(0, Math.trunc(options.compressionLevel)));
            }
            if (options.palette !== undefined) s.palette = !!options.palette;
            if (typeof options.colors === 'number' && !Number.isNaN(options.colors)) s.colors = Math.min(256, Math.max(2, Math.trunc(options.colors)));
            if (options.dither !== undefined) s.dither = !!options.dither;
        }
        return this;
    },
    resize(width, height) {
        const s = stateOf(this);
        if (typeof width !== 'number') throw invalid('resize(width, height?, options?)');
        const options = arguments[2];
        let inside = false, without = false, filter = kFilters.lanczos3;
        if (options !== null && typeof options === 'object') {
            const fit = options.fit;
            if (fit !== undefined && fit !== null) {
                if (fit !== 'fill' && fit !== 'inside') throw invalid("fit must be one of 'fill' or 'inside'");
                inside = fit === 'inside';
            }
            const name = options.filter;
            if (name !== undefined && name !== null) {
                if (typeof name !== 'string') throw invalid('filter must be a string');
                if (!Object.hasOwn(kFilters, name)) {
                    throw invalid("filter must be one of 'box', 'bilinear', 'linear', 'lanczos3', 'mitchell', 'nearest', 'cubic', 'lanczos2', 'mks2013' or 'mks2021'");
                }
                filter = kFilters[name];
            }
            without = !!options.withoutEnlargement;
        }
        // A width below one is one; a height that is no number of at least one follows the picture's proportions.
        const w = width >= 1 ? Math.min(kMaxSide, Math.trunc(width)) : 1;
        const h = typeof height === 'number' && height >= 1 ? Math.min(kMaxSide, Math.trunc(height)) : 0;
        s.resize = [w, h, inside, without, filter];
        return this;
    },
    rotate(degrees) {
        const s = stateOf(this);
        if (typeof degrees !== 'number') throw invalid('rotate(degrees) expects 90, 180 or 270');
        const whole = Math.trunc(degrees);
        if (!Number.isFinite(whole) || whole % 90 !== 0) throw invalid('rotate: only multiples of 90 are supported');
        s.turns = ((whole / 90) % 4 + 4) % 4;
        return this;
    },
    toBase64() { return run(stateOf(this), 1).then((r) => asBuffer(r[0]).toString('base64')); },
    toBuffer() { return run(stateOf(this), 1).then((r) => asBuffer(r[0])); },
    webp(_) { setFormat(this, kFormats.webp); return this; },
    write(dest) {
        const s = stateOf(this);
        if (dest === undefined || dest === null) throw invalid('Image.write(dest): expected a path, Bun.file, Bun.s3 or fd');
        // With no format member, the extension of a path names the format.
        const format = s.format === 0 && typeof dest === 'string' ? formatOfPath(dest) : s.format;
        return run(s, 1, format).then((r) => Bun.write(dest, r[0]));
    },
};

// The members as Bun has them: by name, enumerable, the constructor last.
const proto = {};
const members = {};
for (const name of Object.keys(methods)) members[name] = { value: methods[name], writable: true, enumerable: true, configurable: false };
for (const name of ['width', 'height']) {
    members[name] = {
        get() {
            const s = kState.get(this);
            if (s === undefined) throw new TypeError('The Image.' + name + ' getter can only be used on instances of Image');
            return s[name];
        },
        enumerable: true,
        configurable: false,
    };
}
for (const name of Object.keys(members).sort()) Object.defineProperty(proto, name, members[name]);
Object.defineProperty(proto, 'constructor', { value: Image, writable: true, enumerable: false, configurable: true });
Object.defineProperty(proto, Symbol.toStringTag, { value: 'Image', configurable: true });
Object.defineProperty(Image, 'prototype', { value: proto, writable: false });

// On Linux Bun has one backend, its own codecs ("bun"), and takes "system" with no effect. pechka is the same on
// every platform: the name says that no codec of the system is used.
let backend = 'bun';
Object.defineProperty(Image, 'backend', {
    get() { return backend; },
    set(value) {
        if (typeof value !== 'string') throw invalid('Bun.Image.backend must be a string');
        if (value !== 'system' && value !== 'bun') throw invalid("Bun.Image.backend must be one of 'system' or 'bun'");
        backend = value;
    },
    enumerable: true,
    configurable: false,
});
// The clipboard needs the display server's libraries: as in Bun on Linux, there is none.
const statics = {
    clipboardChangeCount() { return -1; },
    fromClipboard() { return null; },
    hasClipboardImage() { return false; },
};
for (const name of Object.keys(statics)) Object.defineProperty(Image, name, { value: statics[name], writable: true, enumerable: true, configurable: false });

/// Bun shows the members of the prototype, by name.
if (internal.inspectForms === undefined) internal.inspectForms = new WeakMap();
internal.inspectForms.set(proto, (image) => {
    const shown = {};
    for (const name of Object.getOwnPropertyNames(proto)) if (name !== 'constructor') shown[name] = image[name];
    return shown;
});

/// A pipeline as the body of a Response or a Request: encoded at once, on the loop, as Bun does.
internal.imageBody = (value) => {
    const s = kState.get(value);
    if (s === undefined) return null;
    const input = s.blob !== null ? s.blob._bytes() : s.path !== null ? s.path : s.bytes;
    const r = native.image.run(input, optionsOf(s, 1, s.format));
    if (r[0] !== null) throw failure(s, r[0], r[1]);
    s.width = r[2];
    s.height = r[3];
    return { source: r[1], type: 'image/' + r[4] };
};

module.exports = { Image };
