// Bun.sliceAnsi, Bun.wrapAnsi and Bun.color: the values and formats of Bun 1.4.5, and what Bun 1.5 added to
// Bun.color: channels as plain numbers and percentages, calc(), relative colors, color-mix(), names in any case.
const E = '\x1b';
const show = (v) => typeof v === 'string' ? JSON.stringify(v) : v === undefined ? 'undefined' : JSON.stringify(v);
const run = (label, fn) => {
    let out;
    try { out = show(fn()); } catch (e) { out = 'throws ' + e.name + ' ' + (e.code || '-') + ' ' + e.message; }
    console.log(label + ' => ' + out);
};

console.log(typeof Bun.sliceAnsi, typeof Bun.wrapAnsi, typeof Bun.color);

// sliceAnsi
const red = E + '[31mhello' + E + '[39m world';
const nested = E + '[1m' + E + '[31mnested' + E + '[39m' + E + '[22m tail';
const link = E + ']8;;http://x.y' + E + '\\link text' + E + ']8;;' + E + '\\ after';
const cjk = '\u{4e2d}\u{6587}\u{5b57}\u{7b26}';
const family = '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}ab';
const sliceCases = [
    [red], [red, 0], [red, 1], [red, 1, 3], [red, 3, 8], [red, 5, 8], [red, 6], [red, -3], [red, -8, -2], [red, 0, -2], [red, 3, 1],
    [red, 100], [red, 0, 100], [red, 2, 2], [red, 1.7, 4.2], [red, '1', '4'], [red, NaN, 4], [red, undefined, 4], [red, null, 4],
    [red, 1, null], [red, 1, Infinity], [red, -Infinity, 3], [red, true, 3], [], [123, 1, 2], [null, 1, 2], ['', 0, 2],
    ['hello world', 0, 5, '...'], ['hello world', 0, 5, '\u{2026}'], ['hello world', 2, 8, '\u{2026}'], ['hello world', 2, undefined, '\u{2026}'],
    ['hello world', 0, 5, true], ['hello world', 0, 5, {}], ['hello world', 0, 5, { ellipsis: '..' }], ['hello world', 0, 5, { ellipsis: 5 }],
    ['hello world', 2, 5, '...'], ['hello world', 2, 9, '...'], ['hello world', 10, 30, '.'], ['hello world', 11, 30, '.'], ['hello world', 0, 1, '.'],
    ['hello world', -5, -1, '.'], ['hello', 0, 5, '...'], ['hello', 0, 2, '...'], ['hello', 0, 3, '\u{4e2d}'], ['ab', 1, 5, '...'],
    [red, 2, 8, '.'], [red, 0, 4, E + '[2m.' + E + '[22m'], [nested, 1, 8, '.'], [nested, 3, 9, '~'], [nested, 6, 9, '~'], [nested, 2, 9],
    [link, 2, 6], [link, 2, 6, '~'], [link, 0, 9, '~'], [link, 9, 14, '~'], [link, 5], [link, 0, 4],
    [cjk, 0, 3], [cjk, 1, 3], [cjk, 1, 4], [cjk, 2, 4], [cjk, 0, 3, '.'], [cjk, 1, 6, '.'], ['a\u{4e2d}b', 0, 2], ['a\u{4e2d}b', 2, 3],
    ['\u{1F600}\u{1F601}x', 0, 2], ['\u{1F600}\u{1F601}x', 1], ['e\u{301}a\u{308}o', 1, 2], [family, 0, 2], [family, 2, 3],
    ['\u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7}', 0, 2], ['\u{1F1E9}\u{1F1EA}\u{1F1EB}\u{1F1F7}', 2, 4], ['\u{1F44D}\u{1F3FB}x', 0, 2],
    ['1\u{FE0F}\u{20E3}x', 0, 2], ['\u{263A}\u{FE0F}x', 0, 2], ['\u{915}\u{94d}\u{937}x', 0, 1], ['\u{ac00}\u{11a8}x', 0, 2],
    ['a\u{200b}b\u{200b}c', 1, 2], ['a\tb\nc', 1, 4], ['ab\r\ncd', 1, 3], ['\u{a1}\u{a7}x', 0, 2], ['\u{a1}\u{a7}x', 0, 2, { ambiguousIsNarrow: false }],
    ['\u{a1}\u{a7}x', 0, 2, undefined, false], ['abcdef', 0, 3, '\u{a7}', false], ['abcdef', 0, 3, { ellipsis: '\u{a7}' }, false],
    [E + '[38;2;1;2;3mab' + E + '[0mcd', 1, 3], [E + '[38;5;9;1;4mabcd', 1, 3], [E + '[1;31;42mabcd', 1, 3], [E + '[mabcd' + E + '[1m', 1, 3],
    [E + '[58;5;3mabcd', 1, 3], [E + '[21mab' + E + '[53mcd', 1, 3], [E + '[99mab' + E + '[999mcd', 1, 3], [E + '[38:5:9mabcd', 1, 3],
    [E + '[1ma' + E + '[2mb' + E + '[22mc', 1, 3], [E + '[31mab' + E + '[1;39mcd', 0, 2], [E + '[31mab' + E + '[0;1mcd', 0, 2],
    ['a' + E + '[2Kb', 1, 2], ['a' + E + '[2Kb', 0, 2], ['a' + E + 'Pxyz' + E + '\\b', 1, 2], ['a' + E + ']0;title\x07b', 1, 2], ['a\x9b31mb\x9b39mc', 1, 2],
    ['a' + E + '[31m\u{301}b', 0, 1], [E + ']8;;http://a\x07abc' + E + ']8;;http://b\x07def', 2, 5], ['ab' + E + ']8;;http://a\x07cd' + E + ']8;;\x07', 0, 2],
];
for (const c of sliceCases) run('sliceAnsi ' + show(c), () => Bun.sliceAnsi(...c));
run('sliceAnsi symbol', () => Bun.sliceAnsi(Symbol(), 0, 2));

// wrapAnsi
const redText = E + '[31mredtext' + E + '[39m';
const wrapCases = [
    [], ['hello world'], ['hello world', 5], ['hello world', '5'], ['hello world', 5.9], ['hello world', 0], ['hello world', -1], ['hello world', NaN],
    ['hello world', Infinity], ['hello world', null], ['hello world', 1], ['hello world', 1, { hard: true }], [12345678, 3, { hard: true }], [null, 3],
    ['hello world', 5, null], ['hello world', 5, 'x'], ['hello world', 3, { hard: 1 }], ['hello world', 3, { hard: 0 }],
    ['  hello   world  ', 5], ['  hello   world  ', 5, { trim: false }], ['  hello   world  ', 5, { trim: 0 }], ['hello world', 3, { wordWrap: false }],
    ['hello world', 3, { wordWrap: 0 }], ['the quick brown fox jumps over the lazy dog', 10], ['the quick brown fox jumps over the lazy dog', 10, { hard: true }],
    ['the quick brown fox jumps over the lazy dog', 4, { hard: true }], ['the quick brown fox jumps over the lazy dog', 4, { wordWrap: false }],
    ['the quick brown fox jumps over the lazy dog', 7, { trim: false }], ['supercalifragilistic word', 6], ['supercalifragilistic word', 6, { hard: true }],
    ['\u{a7}\u{a7}\u{a7}\u{a7}', 2, { hard: true }], ['\u{a7}\u{a7}\u{a7}\u{a7}', 2, { hard: true, ambiguousIsNarrow: false }],
    ['a\tb c\td', 3], ['a\r\nb\rc\n\nd', 3], ['e\u{301}e\u{301}e\u{301}', 2, { hard: true }], [redText + ' ' + redText, 4], [redText + ' ' + redText, 4, { hard: true }],
    [E + '[1m' + redText + ' x' + E + '[22m', 4, { hard: true }], [E + ']8;;http://a\x07link text here' + E + ']8;;\x07', 5],
    [E + ']8;;http://a' + E + '\\link text here' + E + ']8;;' + E + '\\', 5], [E + '[38;5;196mlong colored text' + E + '[39m', 5],
    [E + '[1;31mbold red text here' + E + '[0m', 5], [E + '[41mbg text here' + E + '[49m', 5], [E + '[4mab cd ef' + E + '[24m', 2],
    [E + '[1mab' + E + '[31m cd ef' + E + '[39m gh' + E + '[22m', 2], [E + '[7mab cd' + E + '[m ef gh', 2], ['\x9b31mab cd ef', 2],
    [cjk, 3, { hard: true }], [cjk, 1, { hard: true }], ['a\u{4e2d}\u{6587}', 2, { hard: true }], ['ab \u{1F600}\u{1F601} cd', 3, { hard: true }],
    ['ab ' + family + ' cd', 2, { wordWrap: false }], ['', 5], ['   ', 5], ['   ', 5, { trim: false }], ['\n\n', 5], [' a \n b ', 5],
    ['abc\u{a0}def ghi', 4], ['abc\u{3000}def ghi', 4], ['abc-def ghi', 4], [E + '[1m\t a', 5], ['a \t ', 5], ['a' + E + '[2Ka', 1, { hard: true }],
];
for (const c of wrapCases) run('wrapAnsi ' + show(c), () => Bun.wrapAnsi(...c));
run('wrapAnsi symbol', () => Bun.wrapAnsi(Symbol(), 3));

// color
const formats = [undefined, 'css', 'hex', 'HEX', 'rgb', 'rgba', 'hsl', 'number', '[rgb]', '[rgba]', '[r,g,b,a]', '{rgb}', '{r,g,b}', '{rgba}',
    'ansi-16', 'ansi_16', 'ansi-256', 'ansi_256', 'ansi256', 'ansi-16m', 'ansi_16m', 'ansi-24bit', 'ansi-truecolor'];
const inputs = ['red', '#f00', '#ff000080', '#abc', '#abcd', '#ABCDEF', 'rebeccapurple', 'transparent', 'gray', 'grey', 'white', 'tan', 'navy', 'aqua',
    'rgb(1,2,3)', 'rgba(1,2,3,0.5)', 'rgb(255 0 0 / 50%)', 'rgb(100%,0%,50%)', 'rgb(300,-5,0)', 'rgb(1.5,2.5,3.5)', 'rgba(10,20,30,0.33)', 'RGB(1,2,3)',
    'hsl(120 50% 50%)', 'hsla(120deg 100% 25% / .3)', 'hsl(0.5turn 50% 50%)', 'hsl(-120 50% 50%)', 'hsl(400 120% 50%)', 'hwb(120 10% 20%)',
    'hwb(120deg 60% 60%)', '  red  ', 'red blue', 'rgb(1,2,3', '/* c */ red', '\\72 ed', 'TRANSPARENT',
    0xff0000, 0, 0x1000000, 0x80ff0000, -1, 1.5, NaN, Infinity, 2 ** 33 + 5,
    [1, 2, 3], [1, 2, 3, 128], [300, -1, 2.7], new Uint8Array([9, 8, 7, 6]), { r: 1, g: 2, b: 3 }, { r: 1, g: 2, b: 3, a: 0.5 }, { r: 300, g: -2, b: 3.7, a: 2 }];
for (const input of inputs) console.log('color ' + show(input instanceof Uint8Array ? [...input] : input) + ' => ' + formats.map((f) => show(Bun.color(input, f))).join(' | '));
for (const input of ['red', '#40bf40', 'rgb(0 0 0 / 0)', [0, 0, 255]]) run('color lab ' + show(input), () => Bun.color(input, 'lab').replace(/\.(\d{2})\d*/g, '.$1'));
const cssOnly = ['lab(50% 20 30)', 'lab(50% 20 30 / .5)', 'lch(50% 30 120)', 'lch(70% 50 1turn)', 'oklab(50% 0.1 0.1)', 'oklch(60% 0.2 120deg / 50%)',
    'lab(50.123456789% 20.987654321 -30.5)', 'lab(-10% 200 300)', 'color(srgb 1 0 0)', 'color(display-p3 1 0 0)', 'color(srgb-linear 0.5 0.5 0.5)',
    'color(xyz-d65 .1 .2 .3)', 'color(xyz-d50 .1 .2 .3)', 'color(srgb 50% 0 0 / 0.5)', 'color(srgb none 0 0)', 'color(rec2020 1 0 0)',
    'color(prophoto-rgb 1 0 0)', 'light-dark(red, blue)', 'light-dark(#fff, rgb(0 0 0 / 50%))', 'currentcolor', 'currentColor', 'Canvas', 'canvastext',
    'ButtonText', 'accentcolor'];
for (const input of cssOnly) run('color css ' + show(input), () => Bun.color(input));
for (const input of ['lab(50% 20 30)', 'lch(50% 30 120 / 0.2)', 'oklab(50% 0.1 0.1)', 'color(srgb 1 0 0)', 'currentcolor', 'light-dark(red, blue)'])
    console.log('color ' + show(input) + ' => ' + ['hex', 'rgb', 'rgba', 'number', '[rgba]', '{rgb}', 'ansi-256'].map((f) => show(Bun.color(input, f))).join(' | '));
const bad = ['RED', 'Red', 'inherit', '#abcde', '#ggg', 'abc', 'ff0000', '', 'var(--x)', 'system-ui', 'lab(50 20 30)', 'lab(50% 50% 50%)', 'lch(50 30 120)',
    'hwb(120 10 20)', 'hsl(120 50 50)', 'rgb(1, 2 3)', 'rgb(10%, 20, 30)', 'rgb(1., 0, 0)', 'rgb(1 2 3 4)', 'color(a98-rgb 1 0 0)', 'color(foo 1 0 0)',
    'color(srgb 1 0)', 'oklab(0.5 0.1 0.1)', '0xff0000', 1n, true, false, null];
for (const input of bad) run('color ' + (typeof input === 'bigint' ? '1n' : show(input)), () => Bun.color(input, 'css'));
run('color()', () => Bun.color());
run('color(undefined, bogus)', () => Bun.color(undefined, 'bogus'));
run('color(red, bogus)', () => Bun.color('red', 'bogus'));
run('color(red, 5)', () => Bun.color('red', 5));
run('color(red, null)', () => Bun.color('red', null));
run('color(red, String)', () => Bun.color('red', new String('hex')));
run('color(symbol)', () => Bun.color(Symbol.iterator));
for (const input of [[], [1, 2], [1, 2, 3, 4, 5], ['1', '2', '3'], [1, 2, 'x'], [1, 2, 3, null], {}, { r: 1 }, { r: 1, g: 2 }, { r: '1', g: 2, b: 3 }, () => 1])
    run('color ' + (typeof input === 'function' ? 'function' : show(input)), () => Bun.color(input, 'hex'));
for (const input of [{ r: 1, g: 2, b: 3, a: NaN }, { r: 1, g: 2, b: NaN }, { r: 1, g: 2, b: 3, a: '0.5' }, { r: 1, g: 2, b: 3, a: 0.999 }, [1, 2, 3, 0.5], [NaN, 0, 0]])
    console.log('color ' + Object.values(input).map(String).join(',') + ' => ' + show(Bun.color(input, '[rgba]')));
const palette = [];
for (let k = 0; k < 216; k += 5) palette.push([k / 36 | 0, (k / 6 | 0) % 6, k % 6].map((q) => q && 55 + 40 * q));
for (let v = 3; v < 256; v += 9) palette.push([v, v, v], [v, 255 - v, 128], [0, v, 40]);
console.log('ansi ' + palette.map((c) => Bun.color(c, 'ansi-256').slice(7, -1) + ':' + Bun.color(c, 'ansi-16').slice(2, -1)).join(' '));
const added = ['rgb(from red r g 128)', 'rgb(from #336699 b g r / 50%)', 'hsl(from red calc(h + 120) s l)', 'hsl(from blue h s calc(l / 2))',
    'hwb(from red h 20% b)', 'rgb(from rgb(1 2 3 / 50%) r g b)', 'rgb(from red r g)', 'rgb(from canvas r g b)', 'rgb(from nothing r g b)',
    'color(from red srgb r g b)', 'oklch(from white l c h)', 'color-mix(in srgb, red, blue)', 'color-mix(in srgb, red 25%, blue)',
    'color-mix(in srgb, red 20%, blue 20%)', 'color-mix(in srgb, red 0%, blue 0%)', 'color-mix(in hsl, red, lime)',
    'color-mix(in hsl longer hue, red, lime)', 'color-mix(in srgb longer hue, red, lime)', 'color-mix(red, blue)',
    'rgb(calc(100 + 28) 0 0)', 'rgb(calc(2 * (10 + 5)) min(4, 9) max(4, 9))', 'rgb(clamp(0, 300, 255) 0 0)', 'rgb(calc(1 +2) 0 0)', 'rgb(calc(1 0 0)',
    'hsl(calc(0.25turn + 30deg) 100% 50%)'];
for (const input of added) run('color ' + show(input), () => [Bun.color(input, 'css'), Bun.color(input, 'hex')]);
