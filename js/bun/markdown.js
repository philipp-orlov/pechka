// Bun.markdown as Bun makes it: CommonMark and GFM. The parser, HTML and the text for a terminal are native
// (src/native/markdown.cpp, markdown_ansi.cpp); render with callbacks and react elements are here, of the parser's events.
'use strict';

const kReplacement = String.fromCharCode(0xFFFD);

const rePunct = /[\p{P}\p{S}]/u;
const isPunctuation = (c) => rePunct.test(String.fromCodePoint(c));
const fold = (label) => label.toLowerCase().toUpperCase();

// ---- Options ----

const kAutolinks = 512 | 1024 | 2048;

/// A boolean option. Bun also reads the snake_case name.
function truthy(o, camel, snake, def) {
    let v = o[camel];
    if (v === undefined) v = o[snake];
    return v === undefined ? def : Boolean(v);
}

/// The options of a Bun.markdown call as a number, a bit each in the order of `md::Options` (src/native/markdown.hpp). Bun 1.4.5 accepts underline, latexMath,
/// hardSoftBreaks and collapseWhitespace but they change nothing, so they are not read here.
function parseOptions(o) {
    if (o === null || (typeof o !== 'object' && typeof o !== 'function')) o = {};
    let bits = 0;
    if (truthy(o, 'tables', 'tables', true)) bits |= 1;
    if (truthy(o, 'strikethrough', 'strikethrough', true)) bits |= 2;
    if (truthy(o, 'tasklists', 'tasklists', true)) bits |= 4;
    if (truthy(o, 'wikiLinks', 'wiki_links', false)) bits |= 8;
    if (truthy(o, 'permissiveAtxHeaders', 'permissive_atx_headers', false)) bits |= 16;
    if (truthy(o, 'noIndentedCodeBlocks', 'no_indented_code_blocks', false)) bits |= 32;
    if (truthy(o, 'noHtmlBlocks', 'no_html_blocks', false)) bits |= 64;
    if (truthy(o, 'noHtmlSpans', 'no_html_spans', false)) bits |= 128;
    if (truthy(o, 'tagFilter', 'tag_filter', false)) bits |= 256;
    const a = o.autolinks;
    if (a === true) bits |= kAutolinks;
    else if (a !== null && typeof a === 'object') {
        if (a.url) bits |= 512;
        if (a.www) bits |= 1024;
        if (a.email) bits |= 2048;
    }
    const h = o.headings;
    if (h === true) bits |= 4096 | 8192;
    else if (h !== null && typeof h === 'object') {
        if (h.ids) bits |= 4096;
        if (h.autolink) bits |= 8192;
    }
    return bits;
}

/// The markdown source as a string. Buffers decode as UTF-8, whatever their element size.
function toSource(input) {
    if (typeof input === 'string') return input;
    if (input instanceof String) return String(input);
    if (ArrayBuffer.isView(input)) return new TextDecoder().decode(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && input instanceof SharedArrayBuffer)) return new TextDecoder().decode(new Uint8Array(input));
    const e = new TypeError('Expected a string or buffer to render');
    e.code = 'ERR_INVALID_ARG_TYPE';
    throw e;
}

// The events: `md::Events` of src/native/markdown.hpp.
const T_QUOTE = 1, T_LIST = 2, T_PARA = 4, T_HEADING = 5, T_CODE = 6, T_HTML = 7, T_HR = 8, T_TABLE = 9;
const I_CODE = 17, I_HTML = 18, I_BR = 19, I_SOFT = 20, I_EM = 21, I_STRONG = 22, I_DEL = 23, I_LINK = 24, I_IMAGE = 25, I_WIKI = 26, I_NUL = 27;
const kAlign = [undefined, 'left', 'right', 'center'];

// ---- render() with callbacks ----

function renderCallbacks(all, cb) {
    let at = 0;
    if (cb === null || (typeof cb !== 'object' && typeof cb !== 'function')) cb = {};
    const get = (name) => (typeof cb[name] === 'function' ? cb[name] : null);
    const f = {};
    for (const name of ['heading', 'paragraph', 'blockquote', 'code', 'list', 'listItem', 'hr', 'table', 'thead', 'tbody',
        'tr', 'th', 'td', 'html', 'strong', 'emphasis', 'link', 'image', 'codespan', 'strikethrough', 'text']) f[name] = get(name);

    function call(fn, children, meta) {
        if (fn === null) return children;
        const r = meta === undefined ? fn(children) : fn(children, meta);
        return r === undefined || r === null ? '' : String(r);
    }

    function text(s) {
        return call(f.text, s);
    }

    // Reads up to the 0 that ends the children.
    function inlines(inImage) {
        let out = '';
        for (;;) {
            const x = all[at++];
            if (typeof x === 'string') {
                out += text(x);
                continue;
            }
            switch (x) {
                case 0: return out;
                case I_CODE: out += inImage ? text(all[at++]) : call(f.codespan, text(all[at++])); break;
                case I_HTML: out += text(all[at++]); break;
                case I_BR: case I_SOFT: out += '\n'; break;
                case I_EM: out += inImage ? inlines(true) : call(f.emphasis, inlines(false)); break;
                case I_STRONG: out += inImage ? inlines(true) : call(f.strong, inlines(false)); break;
                case I_DEL: out += inImage ? inlines(true) : call(f.strikethrough, inlines(false)); break;
                case I_LINK: {
                    const href = all[at++], title = all[at++];
                    if (inImage) out += inlines(true);
                    else out += call(f.link, inlines(false), title === undefined ? { href } : { href, title });
                    break;
                }
                case I_IMAGE: {
                    const src = all[at++], title = all[at++];
                    at++;  // (the text of it)
                    if (inImage) out += inlines(true);
                    else out += call(f.image, inlines(true), title === undefined ? { src } : { src, title });
                    break;
                }
                case I_WIKI: at++; out += inlines(inImage); break;
                case I_NUL: out += kReplacement; break;
            }
        }
    }

    function lines() {
        let out = '';
        for (let n = all[at++]; n > 0; n--) {
            const s = all[at++];
            let j = 0;
            for (; s.charCodeAt(j) === 32; j++) out += text(' ');
            out += text(j ? s.slice(j) : s) + text('\n');
        }
        return out;
    }

    function row(align, fn) {
        let out = '';
        for (let i = 0; i < align.length; i++) {
            const children = inlines(false);
            out += call(fn, children, align[i] === undefined ? {} : { align: align[i] });
        }
        return call(f.tr, out);
    }

    function blocks(tight, depth) {
        let out = '';
        for (let kind; (kind = all[at++]) !== 0;) out += block(kind, tight, depth);
        return out;
    }

    function block(kind, tight, depth) {
        switch (kind) {
            case T_PARA: {
                const children = inlines(false);
                return tight ? children : call(f.paragraph, children);
            }
            case T_HEADING: {
                const level = all[at++], id = all[at++];
                return call(f.heading, inlines(false), id === undefined ? { level } : { level, id });
            }
            case T_CODE: {
                const language = all[at++];
                return call(f.code, lines(), language.length ? { language } : undefined);
            }
            case T_HTML: return call(f.html, lines());
            case T_HR: return call(f.hr, '');
            case T_QUOTE: return call(f.blockquote, blocks(false, depth));
            case T_LIST: {
                const ordered = all[at++] === 1, start = all[at++], isTight = all[at++] === 1;
                let out = '';
                for (let index = 0; all[at++] !== 0; index++) {
                    const task = all[at++];
                    const meta = { index, depth, ordered };
                    if (ordered) meta.start = start;
                    if (task >= 0) meta.checked = task === 1;
                    out += call(f.listItem, blocks(isTight, depth + 1), meta);
                }
                return call(f.list, out, ordered ? { ordered: true, start, depth } : { ordered: false, depth });
            }
            case T_TABLE: {
                const align = alignment(), rows = all[at++];
                let out = call(f.thead, row(align, f.th));
                if (rows > 1) {
                    let body = '';
                    for (let i = 1; i < rows; i++) body += row(align, f.td);
                    out += call(f.tbody, body);
                }
                return call(f.table, out);
            }
        }
        return '';
    }
    function alignment() {
        const align = [];
        for (let n = all[at++]; n > 0; n--) align.push(kAlign[all[at++]]);
        return align;
    }

    return blocks(false, 0);
}

// ---- react() ----

function renderReact(all, comps, symbol) {
    let at = 0;
    if (comps === null || (typeof comps !== 'object' && typeof comps !== 'function')) comps = {};

    function el(tag, props) {
        const c = comps[tag];
        return { $$typeof: symbol, type: c === undefined || c === null ? tag : c, key: null, ref: null, props };
    }

    // Reads up to the 0 that ends the children.
    function inlines(out) {
        for (;;) {
            const x = all[at++];
            if (typeof x === 'string') {
                out.push(x);
                continue;
            }
            switch (x) {
                case 0: return out;
                case I_CODE: out.push(el('code', { children: [all[at++]] })); break;
                case I_HTML: out.push(all[at++]); break;
                case I_BR: out.push(el('br', {})); break;
                case I_SOFT: out.push('\n'); break;
                case I_EM: out.push(el('em', { children: inlines([]) })); break;
                case I_STRONG: out.push(el('strong', { children: inlines([]) })); break;
                case I_DEL: out.push(el('del', { children: inlines([]) })); break;
                case I_LINK: {
                    const props = { href: all[at++] }, title = all[at++];
                    if (title !== undefined) props.title = title;
                    props.children = inlines([]);
                    out.push(el('a', props));
                    break;
                }
                case I_IMAGE: {
                    const props = { src: all[at++] }, title = all[at++];
                    if (title !== undefined) props.title = title;
                    props.alt = all[at++];
                    out.push(el('img', props));
                    inlines([]);
                    break;
                }
                case I_WIKI: out.push(el('a', { target: all[at++], children: inlines([]) })); break;
                case I_NUL: out.push(kReplacement); break;
            }
        }
    }

    function lines() {
        const out = [];
        for (let n = all[at++]; n > 0; n--) {
            const s = all[at++];
            let j = 0;
            for (; s.charCodeAt(j) === 32; j++) out.push(' ');
            out.push(j ? s.slice(j) : s, '\n');
        }
        return out;
    }

    function row(align, tag) {
        const out = [];
        for (let i = 0; i < align.length; i++) {
            const children = inlines([]);
            out.push(el(tag, align[i] === undefined ? { children } : { align: align[i], children }));
        }
        return el('tr', { children: out });
    }

    function blocks(tight, out) {
        for (let kind; (kind = all[at++]) !== 0;) block(kind, tight, out);
        return out;
    }

    function block(kind, tight, out) {
        switch (kind) {
            case T_PARA:
                if (tight) inlines(out);
                else out.push(el('p', { children: inlines([]) }));
                break;
            case T_HEADING: {
                const level = all[at++], id = all[at++], props = {};
                if (id !== undefined) props.id = id;
                props.children = inlines([]);
                out.push(el('h' + level, props));
                break;
            }
            case T_CODE: {
                const language = all[at++], props = {};
                if (language.length) props.language = language;
                props.children = lines();
                out.push(el('pre', props));
                break;
            }
            case T_HTML: out.push(el('html', { children: lines() })); break;
            case T_HR: out.push(el('hr', {})); break;
            case T_QUOTE: out.push(el('blockquote', { children: blocks(false, []) })); break;
            case T_LIST: {
                const ordered = all[at++] === 1, start = all[at++], isTight = all[at++] === 1;
                const items = [];
                while (all[at++] !== 0) {
                    const task = all[at++], props = {};
                    if (task >= 0) props.checked = task === 1;
                    props.children = blocks(isTight, []);
                    items.push(el('li', props));
                }
                out.push(ordered ? el('ol', { start, children: items }) : el('ul', { children: items }));
                break;
            }
            case T_TABLE: {
                const align = [];
                for (let n = all[at++]; n > 0; n--) align.push(kAlign[all[at++]]);
                const rows = all[at++], children = [el('thead', { children: [row(align, 'th')] })];
                if (rows > 1) {
                    const body = [];
                    for (let i = 1; i < rows; i++) body.push(row(align, 'td'));
                    children.push(el('tbody', { children: body }));
                }
                out.push(el('table', { children }));
                break;
            }
        }
    }

    return { $$typeof: symbol, type: Symbol.for('react.fragment'), key: null, ref: null, props: { children: blocks(false, []) } };
}

// ---- API ----

// The default value keeps html.length at 1, as in Bun.
function html(input, options = undefined) {
    return native.html.markdown(toSource(input), parseOptions(options), isPunctuation, fold);
}

function render(input, callbacks, options) {
    return renderCallbacks(native.html.markdownEvents(toSource(input), parseOptions(options), isPunctuation, fold), callbacks);
}

function react(input, components, options) {
    const events = native.html.markdownEvents(toSource(input), parseOptions(options), isPunctuation, fold);
    // Any number below 19 (NaN too) selects the element symbol of React 18 and older.
    const version = options !== null && typeof options === 'object' ? options.reactVersion : undefined;
    const legacy = typeof version === 'number' && !(version >= 19);
    return renderReact(events, components, Symbol.for(legacy ? 'react.element' : 'react.transitional.element'));
}

/// For the kitty protocol: the path of an image that is a file here, in base64, or null.
function imagePath(src) {
    let p;
    try {
        if (/^file:/i.test(src)) p = require('node/url').fileURLToPath(src);
        else if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return null;
        else p = require('node/path').resolve(decodeURIComponent(src));
    } catch { return null; }
    return native.fs.kind(p) === 1 ? Buffer.from(p).toString('base64') : null;
}

/// The options are not the parser's: links are found in plain text, wiki links too.
function ansi(input, options) {
    const src = toSource(input);
    const o = options !== null && typeof options === 'object' ? options : {};
    let style = o.colors === undefined || o.colors ? 1 : 0;
    if (o.hyperlinks) style |= 2;
    if (o.kittyGraphics) style |= 4;
    if (o.light) style |= 8;
    const columns = typeof o.columns === 'number' ? o.columns : 80;
    const make = () => native.html.markdownAnsi(src, 1 | 2 | 4 | 8 | kAutolinks, isPunctuation, fold, style, columns, imagePath);
    const out = make();
    if (out !== undefined) return out;
    require('bun/ansi_color').textWidth('\u4e00', false, false);  // (sets the widths of characters)
    return make();
}

module.exports = { markdown: { html, ansi, render, react } };
