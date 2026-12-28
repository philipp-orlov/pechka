// node:querystring.
'use strict';

function qsEscape(str) { return encodeURIComponent(str); }
function qsUnescape(str) {
    try { return decodeURIComponent(str); } catch { return bufferOf(str).toString(); }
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
    let out = '';
    for (const k of Object.keys(obj)) {
        const v = obj[k];
        const ks = encode(k) + eq;
        if (Array.isArray(v)) for (const x of v) out += (out === '' ? ks : sep + ks) + encode(stringifyPrimitive(x));
        else out += (out === '' ? ks : sep + ks) + encode(stringifyPrimitive(v));
    }
    return out;
}
const escaped = /%[0-9a-fA-F]{2}/;
/// `sure`: the name before this value began with an escape, which node takes for one in the value too.
function decoded(text, decode, custom, sure) {
    if (text === '') return '';
    const at = text.indexOf('+') !== -1 ? text.replaceAll('+', custom ? '%20' : ' ') : text;
    if (!custom && (at.indexOf('%') === -1 || (!sure && !escaped.test(at)))) return at;
    try { return decode(at); } catch { return module.exports.unescape(at); }
}
function parse(qs, sep, eq, options) {
    const obj = Object.create(null);
    if (typeof qs !== 'string' || qs.length === 0) return obj;
    if (!sep) sep = '&';
    if (!eq) eq = '=';
    const { unescape } = module.exports;
    const decode = options && typeof options.decodeURIComponent === 'function' ? options.decodeURIComponent : unescape;
    const custom = decode !== qsUnescape;
    let left = options && typeof options.maxKeys === 'number' ? options.maxKeys : 1000;
    if (!(left > 0)) left = -1;  // (no limit)
    sep = String(sep);
    eq = String(eq);
    for (let from = 0; from < qs.length;) {
        let end = qs.indexOf(sep, from);
        if (end === -1) end = qs.length;
        if (end > from) {
            const part = qs.slice(from, end), i = part.indexOf(eq);
            const name = i >= 0 ? part.slice(0, i) : part;
            const k = decoded(name, decode, custom, false);
            const v = i >= 0 ? decoded(part.slice(i + eq.length), decode, custom, name.charCodeAt(0) === 37 && escaped.test(name.slice(0, 3))) : '';
            const now = obj[k];
            if (now === undefined) obj[k] = v;
            else if (typeof now === 'string') obj[k] = [now, v];
            else now.push(v);
        }
        if (--left === 0) break;
        from = end + sep.length;
    }
    return obj;
}
const bufferOf = (s) => Buffer.from(unescapeBuffer(String(s)), 'latin1');
module.exports = { stringify, parse, escape: qsEscape, unescape: qsUnescape, encode: stringify, decode: parse, unescapeBuffer: bufferOf };
