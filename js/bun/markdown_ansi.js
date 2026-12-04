// Bun.markdown.ansi: Markdown for a terminal, as Bun 1.4.5 prints it: styles, box drawing, word wrap at 'columns',
// and the colors Bun gives JavaScript and TypeScript in a code block. js/bun/markdown.js parses; this file writes.
'use strict';

const T_QUOTE = 1, T_LIST = 2, T_PARA = 4, T_HEADING = 5, T_CODE = 6, T_HTML = 7, T_HR = 8, T_TABLE = 9;
const I_CODE = 1, I_HTML = 2, I_BR = 3, I_SOFT = 4, I_EM = 5, I_STRONG = 6, I_DEL = 7, I_LINK = 8, I_IMAGE = 9, I_WIKI = 10, I_NUL = 11;

const E = '\x1b[';
const R = E + '0m';

// ---- the colors of a line of JavaScript or TypeScript ----

const kWords = new Map();
for (const w of ('async await break case catch class const continue debugger default do else export extends finally for function if ' +
    'import in instanceof let new package return static super switch throw try typeof var void while with yield').split(' ')) kWords.set(w, '35');
for (const w of ('abstract any as boolean declare enum implements interface namespace never number object private protected public ' +
    'readonly string symbol type unknown').split(' ')) kWords.set(w, '34');
for (const w of ['false', 'null', 'this', 'true', 'undefined']) kWords.set(w, '33');
kWords.set('delete', '31');
/// After one of these, a name that is no word of the language is bold blue.
const kNames = new Set(['type', 'interface', 'declare', 'namespace', 'abstract']);
const kHighlighted = new Set(['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'javascript', 'typescript']);

const isIdStart = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36;
const isDigit = (c) => c >= 48 && c <= 57;
const isIdPart = (c) => isIdStart(c) || isDigit(c);

/// One line with Bun's colors. Each line stands alone: a comment or a template that goes on to the next line is plain.
function highlight(s) {
    let out = '';
    let prev = '';  // the last word of the language, while what followed could not end its effect
    const n = s.length;
    let i = 0;
    while (i < n) {
        const c = s.charCodeAt(i);
        if (isIdStart(c)) {
            let j = i + 1;
            while (j < n && isIdPart(s.charCodeAt(j))) j++;
            const word = s.slice(i, j);
            const color = kWords.get(word);
            if (color !== undefined) {
                out += R + E + color + 'm' + word + R;
                // ('as' leaves the word before it in effect.)
                if (word !== 'as') prev = word;
            } else if (prev === 'new' && s.charCodeAt(j) === 40) {
                out += R + E + '1m' + word + R;
                prev = '';
            } else if (kNames.has(prev)) {
                out += R + E + '1m' + E + '34m' + word + R;
                prev = '';
            } else if (prev === 'import') {
                if (word === 'from') { out += R + E + '35m' + word + R; prev = ''; }
                else out += word;
            } else {
                out += word;
                prev = '';
            }
            i = j;
        } else if (isDigit(c)) {
            let j = i + 1, hex = false;
            for (; j < n; j++) {
                const d = s.charCodeAt(j);
                if (d === 110) { j++; break; }  // n ends a BigInt
                if (d === 120 || d === 88) { hex = true; continue; }
                if (isDigit(d) || d === 46 || d === 95 || d === 101 || d === 69 || d === 98 || d === 66 || d === 111 || d === 79) continue;
                if (hex && ((d >= 97 && d <= 102) || (d >= 65 && d <= 70))) continue;
                break;
            }
            out += R + E + '33m' + s.slice(i, j) + R;
            prev = '';
            i = j;
        } else if (c === 34 || c === 39) {
            let j = i + 1;
            while (j < n && s.charCodeAt(j) !== c) j += s.charCodeAt(j) === 92 ? 2 : 1;
            j = Math.min(j + 1, n);
            out += R + E + '32m' + s.slice(i, j) + R;
            prev = '';
            i = j;
        } else if (c === 96) {
            out += R + E + '32m' + '\x60';
            i++;
            for (;;) {
                if (i >= n) { out += R; break; }
                const d = s.charCodeAt(i);
                if (d === 92) { out += s.slice(i, i + 2); i += 2; continue; }
                if (d === 96) { out += '\x60' + R; i++; break; }
                if (d === 36 && s.charCodeAt(i + 1) === 123) {
                    // The code of a substitution goes up to the first brace that closes.
                    const end = s.indexOf('}', i + 2);
                    out += R + '\x24{' + highlight(s.slice(i + 2, end < 0 ? n : end)) + (end < 0 ? '' : '}') + R + E + '32m';
                    i = end < 0 ? n : end + 1;
                    continue;
                }
                out += s[i++];
            }
            prev = '';
        } else if (c === 47 && s.charCodeAt(i + 1) === 47) {
            out += R + E + '2m' + s.slice(i) + R;
            i = n;
        } else if (c === 47 && s.charCodeAt(i + 1) === 42 && s.indexOf('*/', i + 3) >= 0) {
            const end = s.indexOf('*/', i + 3) + 2;
            out += R + E + '2m' + s.slice(i, end) + R;
            prev = '';
            i = end;
        } else if (c === 59) {
            out += R + E + '2m;' + R;
            prev = '';
            i++;
        } else if (c === 60) {
            out += R + '<' + R;
            prev = '';
            i++;
        } else if (c === 46) {
            // A method that is called: the dot and the name, when '(' follows at once.
            let j = i + 1;
            if (s.charCodeAt(j) === 35) j++;
            while (j < n && isIdPart(s.charCodeAt(j))) j++;
            if (j > i + 1 && s.charCodeAt(j) === 40 && s.charCodeAt(j - 1) !== 35) {
                out += R + E + '3m' + E + '1m' + s.slice(i, j) + R;
                i = j;
            } else {
                out += '.';
                i++;
            }
            prev = '';
        } else {
            out += s[i++];
        }
    }
    return out;
}

// ---- the writer ----

let widthOf = null;
/// The columns a text takes.
function width(s) {
    if (/^[\x20-\x7e]*$/.test(s)) return s.length;
    if (widthOf === null) widthOf = require('bun/ansi_color').textWidth;
    return widthOf(s, false, false);
}

function render(doc, parse, options, kit) {
    const o = options !== null && typeof options === 'object' ? options : {};
    const colors = o.colors === undefined ? true : Boolean(o.colors);
    const hyperlinks = colors && Boolean(o.hyperlinks);
    const kitty = colors && Boolean(o.kittyGraphics);
    const light = Boolean(o.light);
    // The width to wrap at; 0: no wrap.
    const columns = typeof o.columns !== 'number' ? 80 : o.columns >= 1 ? Math.floor(o.columns) : 0;
    const codeOpen = light ? E + '48;5;254m' + E + '38;5;124m' : E + '48;5;236m' + E + '38;5;215m';
    const sgr = (codes, text) => (colors ? E + codes + 'm' + text + R : text);

    let out = '';
    let quotes = 0, indent = 0;  // the bars and the spaces that start a line
    let needBlank = false;       // the next block comes after an empty line
    let afterMarker = false;     // a list item's marker ends the output: its first paragraph goes on the same line
    let limit = columns;         // 0 while nothing wraps (a heading)
    let col = 0;
    let inCell = false;          // a table cell: a line there ends its styles
    let base = '';               // a heading's style, given again after each style that ends
    // The inline content of a block, before it is laid out in lines: [kind, text, width or style, atomic].
    const kText = 0, kSpace = 1, kCode = 2, kBreak = 3, kRaw = 4;
    let pieces = [];

    const prefixWidth = () => quotes * 2 + indent;
    function prefix() {
        return (quotes ? (colors ? E + '38;5;242m' + '│ '.repeat(quotes) + E + '39m' : '| '.repeat(quotes)) : '') + ' '.repeat(indent);
    }
    function startLine() {
        out += prefix();
        col = prefixWidth();
    }
    function blank() {
        if (afterMarker) { out += '\n'; afterMarker = false; }
        if (!needBlank) return;
        needBlank = false;
        if (quotes) out += colors ? E + '38;5;242m' + '│ '.repeat(quotes).trimEnd() + E + '39m' : '| '.repeat(quotes).trimEnd();
        out += '\n';
    }

    /// A code of no width. 'style': 1 opens a style that a cut word gives again on its next line, -1 ends the last one.
    function code(s, style = 0) {
        if (colors) pieces.push([kCode, s, style, false]);
    }
    /// A text that is not broken at its spaces: it moves to the next line as a whole, and is cut only when longer than a line.
    function unit(s) {
        pieces.push([kText, s, width(s), true]);
    }
    function text(s) {
        if (limit === 0) { pieces.push([kText, s, width(s), false]); return; }
        let i = 0;
        const n = s.length;
        while (i < n) {
            if (s.charCodeAt(i) === 32) {
                if (pieces.length === 0 || pieces[pieces.length - 1][0] !== kSpace) pieces.push([kSpace, '', 0, false]);
                i++;
                continue;
            }
            let j = s.indexOf(' ', i);
            if (j < 0) j = n;
            const w = s.slice(i, j);
            pieces.push([kText, w, width(w), inCell]);
            i = j;
        }
    }
    const enclosing = [];        // the styles open around the inline being read
    function style(on, off, children) {
        code(on, 1);
        enclosing.push(on);
        inlines(children);
        enclosing.pop();
        code(off, -1);
        code(base);
    }

    /// Writes the pieces as lines: a space becomes a line break when the words up to the next space do not fit.
    function layout() {
        const list = pieces;
        pieces = [];
        const open = [];
        let pending = false, held = [];
        const start = prefixWidth();
        const line = limit - start;
        const flush = () => {
            for (const c of held) {
                out += c[1];
                if (c[2] === 1) open.push(c[1]);
                else if (c[2] === -1) open.pop();
            }
            held = [];
        };
        const newline = (reset) => {
            if (reset && open.length) out += inCell ? R : E + '39m' + E + '49m';
            out += '\n';
            startLine();
            if (reset && open.length) out += open.join('');
        };
        for (let i = 0; i < list.length; i++) {
            const x = list[i];
            switch (x[0]) {
                case kCode:
                    // (A code after a space waits for the word: the line may break in between.)
                    if (pending) held.push(x);
                    else { held.push(x); flush(); }
                    continue;
                case kSpace: flush(); pending = true; continue;
                case kBreak: pending = false; flush(); newline(false); continue;
                case kRaw:
                    if (pending) { out += ' '; pending = false; }
                    flush();
                    out += x[1];
                    col = 0;
                    continue;
            }
            const w = x[2];
            if (limit === 0) {
                if (pending) { out += ' '; col++; pending = false; }
            } else if (pending) {
                pending = false;
                // The words up to the next space stay together when a line can hold them.
                let run = 0, codes = false, j = i;
                for (; j < list.length && list[j][0] !== kSpace && list[j][0] !== kBreak; j++) {
                    if (list[j][0] === kText) run += list[j][2];
                    else codes = true;
                }
                // (In a table cell the space after the words has to fit too.)
                if (inCell && j < list.length && list[j][0] === kSpace) run++;
                if (col + 1 + run <= limit) { out += ' '; col++; }
                else if (col > start && run <= line) newline(inCell || codes);
                else if (col + 1 + w <= limit) { out += ' '; col++; }
                else if (col > start && (w <= line || x[3])) newline(inCell);
                else { out += ' '; col++; }
            } else if (col + w > limit && col > start && (w <= line || x[3])) {
                newline(inCell);
            }
            flush();
            if (x.length > 4) out += x[4];
            if (limit === 0 || col + w <= limit) { out += x[1]; col += w; continue; }
            // Longer than what is left of the line: cut where the line ends.
            for (const ch of x[1]) {
                const cw = width(ch);
                if (col + cw > limit && col > start) newline(true);
                out += ch;
                col += cw;
            }
        }
        flush();
    }

    /// The path of an image that is a file here (for the kitty protocol), or null.
    function localImage(src) {
        let p;
        try {
            if (/^file:/i.test(src)) p = require('node/url').fileURLToPath(src);
            else if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return null;
            else p = require('node/path').resolve(decodeURIComponent(src));
        } catch { return null; }
        return native.fs.kind(p) === 1 ? p : null;
    }

    function inlines(a) {
        for (let i = 0; i < a.length; i++) {
            const x = a[i];
            if (typeof x === 'string') { text(x); continue; }
            switch (x.k) {
                case I_CODE:
                    code(codeOpen, 1);
                    unit(x.s.replace(/\n/g, ' '));
                    code(E + '39m' + E + '49m', -1);
                    code(base + enclosing.join(''));
                    break;
                case I_HTML: code(E + '2m'); text(x.s); code(E + '22m' + base); break;
                case I_SOFT:
                    if (limit === 0) text(' ');
                    else pieces.push([kSpace, '', 0, false]);
                    break;
                case I_BR: pieces.push([kBreak, '', 0, false]); break;
                case I_EM: style(E + '3m', E + '23m', x.c); break;
                case I_STRONG: style(E + '1m', E + '22m', x.c); break;
                case I_DEL: style(E + '9m', E + '29m', x.c); break;
                case I_LINK: {
                    const href = x.p + x.s;
                    const around = enclosing.join('');
                    if (hyperlinks) code('\x1b]8;;' + href + '\x1b\\');
                    code(E + '34m' + E + '4m', 1);
                    inlines(x.c);
                    code(E + '24m' + E + '39m', -1);
                    code(base + around);
                    if (hyperlinks) { code('\x1b]8;;\x1b\\'); break; }
                    // (The space before the bracket is no place for a line break.)
                    // (Each bracket takes its code with it to the next line.)
                    pieces.push([kText, ' (', 2, false, colors ? E + '2m' : '']);
                    unit(href);
                    pieces.push([kText, ')', 1, false, colors ? E + '2m' : '']);
                    code(E + '39m' + E + '22m');
                    code(base + around);
                    break;
                }
                case I_IMAGE: {
                    const file = kitty ? localImage(x.s) : null;
                    if (file !== null) {
                        pieces.push([kRaw, '\x1b_Ga=T,t=f,f=100,q=2;' + Buffer.from(file).toString('base64') + '\x1b\\\n', 0, false]);
                        break;
                    }
                    const alt = kit.plainText(x.c, false, ' ') || '(image)';
                    if (hyperlinks) code('\x1b]8;;' + x.s + '\x1b\\');
                    code(E + '35m');
                    // (The mark and the first word stay on one line.)
                    const mark = colors ? '📷 ' : '[img] ';
                    const space = limit === 0 ? -1 : alt.indexOf(' ');
                    const first = mark + (space < 0 ? alt : alt.slice(0, space));
                    pieces.push([kText, first, width(first), false]);
                    if (space >= 0) text(alt.slice(space));
                    code(R + base);
                    if (hyperlinks) code('\x1b]8;;\x1b\\');
                    break;
                }
                case I_WIKI: inlines(x.c); break;
                case I_NUL: text('�'); break;
            }
        }
    }

    /// A table cell as lines no wider than 'w' (0: one line), with the width of each.
    function cellLines(source, w) {
        const saved = [out, col, limit, quotes, indent];
        out = ''; col = 0; limit = w; quotes = 0; indent = 0; inCell = true;
        const widths = [];
        const lines = [];
        if (source.length) inlines(parse(kit.cellSource(source)));
        layout();
        for (const line of out.split('\n')) {
            lines.push(line);
            widths.push(width(line.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x1b]*\x1b\\/g, '')));
        }
        inCell = false;
        [out, col, limit, quotes, indent] = saved;
        return { lines, widths };
    }

    function table(b) {
        const n = b.align.length;
        const cellOf = (row, i) => (i < row.length ? row[i] : '');
        const w = new Array(n).fill(3);
        for (const row of b.rows)
            for (let i = 0; i < n; i++) w[i] = Math.max(w[i], cellLines(cellOf(row, i), 0).widths[0]);
        if (columns > 0) {
            // Too wide: the widest column gives a column at a time.
            const room = columns - prefixWidth() - (3 * n + 1);
            let total = w.reduce((a, x) => a + x, 0);
            while (total > room) {
                let at = 0;
                for (let i = 1; i < n; i++) if (w[i] > w[at]) at = i;
                if (w[at] <= 3) break;
                w[at]--;
                total--;
            }
        }
        const rule = (l, m, r) => {
            startLine();
            const dash = colors ? '─' : '-';
            const line = (colors ? l : '+') + w.map((x) => dash.repeat(x + 2)).join(colors ? m : '+') + (colors ? r : '+');
            out += sgr('2', line) + '\n';
        };
        const bar = sgr('2', colors ? '│' : '|');
        rule('┌', '┬', '┐');
        b.rows.forEach((row, r) => {
            const cells = [];
            let height = 1;
            for (let i = 0; i < n; i++) {
                cells.push(cellLines(cellOf(row, i), w[i]));
                height = Math.max(height, cells[i].lines.length);
            }
            for (let k = 0; k < height; k++) {
                startLine();
                out += bar;
                for (let i = 0; i < n; i++) {
                    const line = k < cells[i].lines.length ? cells[i].lines[k] : '';
                    const extra = Math.max(0, w[i] - (k < cells[i].lines.length ? cells[i].widths[k] : 0));
                    const left = b.align[i] === 'right' ? extra : b.align[i] === 'center' ? extra >> 1 : 0;
                    const body = ' '.repeat(left) + line;
                    out += ' ' + (r === 0 && colors ? E + '1m' + body + R : body) + ' '.repeat(extra - left) + ' ' + bar;
                }
                out += '\n';
            }
            if (r === 0) rule('├', '┼', '┤');
        });
        rule('└', '┴', '┘');
    }

    function blocks(list, tight) {
        for (const b of list) block(b, tight);
    }

    function block(b, tight) {
        switch (b.t) {
            case T_PARA:
                if (afterMarker) { afterMarker = false; needBlank = false; }
                else { blank(); startLine(); }
                inlines(parse(kit.trimEnd(b.s)));
                layout();
                out += tight || !colors ? '\n' : R + (col > 0 ? '\n' : '');
                needBlank = true;
                return;
            case T_HEADING: {
                blank();
                startLine();
                const start = col;
                limit = 0;
                base = colors ? E + '1m' + E + ['35', '36', '33', '32', '34', '37'][b.level - 1] + 'm' : '';
                out += base;
                inlines(parse(kit.trimEnd(b.s)));
                layout();
                base = '';
                limit = columns;
                out += (colors ? R : '') + '\n';
                if (b.level <= 2) {
                    let w = Math.max(3, col - start);
                    if (columns > 0) w = Math.min(w, columns - prefixWidth());
                    out += prefix() + sgr('2', (colors ? (b.level === 1 ? '═' : '─') : b.level === 1 ? '=' : '-').repeat(w)) + '\n';
                }
                needBlank = true;
                return;
            }
            case T_CODE: {
                blank();
                const lang = kit.language(b.s);
                const hl = colors && kHighlighted.has(lang.toLowerCase());
                if (colors) out += E + '2m' + prefix() + (lang.length ? '┌─ ' + R + E + '2m' + E + '3m' + lang + R : E + '2m┌─' + R) + '\n';
                else out += prefix() + '+-' + (lang.length ? ' ' + lang : '') + '\n';
                for (const line of b.lines) out += prefix() + (colors ? E + '2m│ ' + R : '| ') + (hl ? highlight(line) : line) + '\n';
                out += prefix() + sgr('2', colors ? '└─' : '+-') + '\n';
                needBlank = true;
                return;
            }
            case T_HTML:
                if (afterMarker) { out += '\n'; afterMarker = false; }
                for (const line of b.lines) {
                    // (Each space that starts a line is a text of its own, as the parser gives it.)
                    let j = 0;
                    col = 0;
                    for (; line.charCodeAt(j) === 32; j++) out += colors ? E + '2m ' + E + '22m' : ' ';
                    col = j;
                    if (colors) out += E + '2m';
                    text(j ? line.slice(j) : line);
                    layout();
                    out += colors ? E + '22m' + E + '2m\n' + E + '22m' : '\n';
                }
                needBlank = true;
                return;
            case T_HR: {
                blank();
                const w = (columns > 0 ? Math.min(60, columns) : 60) - prefixWidth();
                out += prefix() + sgr('2', (colors ? '─' : '-').repeat(Math.max(w, 0))) + '\n';
                needBlank = true;
                return;
            }
            case T_QUOTE:
                blank();
                quotes++;
                blocks(b.c, false);
                quotes--;
                needBlank = true;
                return;
            case T_LIST:
                if (afterMarker) { out += '\n'; afterMarker = false; }
                for (let i = 0; i < b.c.length; i++) {
                    const item = b.c[i];
                    const pad = b.ordered ? 3 : 2;
                    let marker, mw;
                    if (item.task !== undefined) {
                        marker = colors ? (item.task ? E + '32m☒ ' : E + '2m☐ ') + R : item.task ? '[x] ' : '[ ] ';
                        mw = colors ? 2 : 4;
                    } else {
                        const m = b.ordered ? (b.level + i) + '. ' : colors ? '• ' : '* ';
                        marker = sgr('36', m);
                        mw = m.length;
                    }
                    out += prefix() + ' '.repeat(pad) + marker;
                    col = prefixWidth() + pad + mw;
                    indent += pad + mw;
                    afterMarker = true;
                    needBlank = true;
                    blocks(item.c, b.tight);
                    if (afterMarker) { out += '\n'; afterMarker = false; }
                    indent -= pad + mw;
                    needBlank = false;
                }
                needBlank = true;
                return;
            case T_TABLE:
                blank();
                table(b);
                needBlank = true;
                return;
        }
    }

    blocks(doc.c, false);
    return out;
}

module.exports = { render };
