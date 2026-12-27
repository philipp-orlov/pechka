// node:querystring.
'use strict';

function qsEscape(str) { return encodeURIComponent(str); }
function qsUnescape(str) {
    try { return decodeURIComponent(str); } catch { return unescapeBuffer(str); }
}
function unescapeBuffer(s) {
    return s.replace(/%([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
function stringifyPrimitive(v) {
    if (typeof v === 'string') return v;
    if (typeof v === 'number' && isFinite(v)) return '' + v;
    if (typeof v === 'bigint') return '' + v;
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return '';
}
function stringify(obj, sep = '&', eq = '=', options) {
    const encode = (options && options.encodeURIComponent) || qsEscape;
    if (obj === null || typeof obj !== 'object') return '';
    let out = '', first = true;
    const add = (ks, v) => {
        out += first ? ks : sep + ks;
        out += encode(stringifyPrimitive(v));
        first = false;
    };
    for (const k of Object.keys(obj)) {
        const v = obj[k];
        const ks = encode(k) + eq;
        if (Array.isArray(v)) for (const x of v) add(ks, x);
        else add(ks, v);
    }
    return out;
}
function parse(qs, sep = '&', eq = '=', options) {
    const obj = Object.create(null);
    if (typeof qs !== 'string' || qs.length === 0) return obj;
    const decode = (options && options.decodeURIComponent) || qsUnescape;
    const max = options && typeof options.maxKeys === 'number' ? options.maxKeys : 1000;
    let parts = qs.split(sep);
    if (max > 0 && parts.length > max) parts = parts.slice(0, max);
    for (const part of parts) {
        if (!part) continue;
        const i = part.indexOf(eq);
        const k = decode((i >= 0 ? part.slice(0, i) : part).replace(/\+/g, ' '));
        const v = i >= 0 ? decode(part.slice(i + eq.length).replace(/\+/g, ' ')) : '';
        if (!(k in obj)) obj[k] = v;
        else if (Array.isArray(obj[k])) obj[k].push(v);
        else obj[k] = [obj[k], v];
    }
    return obj;
}
module.exports = { stringify, parse, escape: qsEscape, unescape: qsUnescape, encode: stringify, decode: parse, unescapeBuffer: (s) => Buffer.from(unescapeBuffer(s), 'latin1') };
