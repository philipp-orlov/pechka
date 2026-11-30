// Bun.JSONC, Bun.JSON5 and Bun.JSONL: values, output formats and error messages as Bun 1.4.5 makes them.
const show = (v) => v === undefined ? 'undefined' : JSON.stringify(v, (k, x) =>
    typeof x === 'number' && (!Number.isFinite(x) || Object.is(x, -0)) ? 'num:' + (Object.is(x, -0) ? '-0' : x) : x);
const t = (label, f) => {
    try {
        console.log(label, '=>', show(f()));
    } catch (e) {
        console.log(label, 'THROW', e.constructor.name, JSON.stringify(e.message), e.code === undefined ? '' : e.code);
    }
};
const all = (name, f, list) => { for (const s of list) t(name + ' ' + JSON.stringify(s), () => f(s)); };
const surrogate = String.fromCharCode(0xd83d);

console.log('== shape');
for (const n of ['JSONC', 'JSON5', 'JSONL']) {
    const o = Bun[n];
    console.log(n, typeof o, Object.prototype.toString.call(o), Object.keys(o).map((k) => k + '/' + o[k].name + '/' + o[k].length).join(' '),
        Object.keys(o).map((k) => Object.getOwnPropertyDescriptor(o, k).configurable).join(' '));
}
console.log(JSON.stringify(Object.getOwnPropertyDescriptor(Bun.JSONL, Symbol.toStringTag)));

console.log('== JSONC.parse');
all('jsonc', Bun.JSONC.parse, [
    '{"a":1}', '{"a":1,}', '[1,2,]', '// c\n{"a":/* x */1}', '[\n1, // one\n2 /* two */,\n]', 'null', 'true', '-0', '- 1', '-.5', '5.', '.5',
    '0x10', '0XfF', '0b101', '0o17', '010', '089', '1_000', '1.5_5', '1e3', '1E+2', '1e999', '12345678901234567890',
    "'a'", "{'a':1}", '"\\x41\\u00e9\\v\\/\\8"', '"\\ud83d\\ude00"', '{"a":1} x', '1 2', '[1]]', '[1] @', '"a"@', '{"a":1}//x',
    '{"b":2,"a":1,"1":0}', '{"a":1,"b":2,"a":3}', '{"__proto__":1}', '\n\t\r 1', '\xa01', '[1\u{2028}]', '//\r1', '/**/1',
    '', '   ', '//', '{a:1}', '[1,,2]', '[,]', '{,}', 'tru', 'truex', 'true@', 'NaN', 'Infinity', 'undefined', '+1', '#c\n1', '@', ';', '~', '\`a\`',
    '{"a":', '[', '{', '[1,', '[1,2', '{"a":1', '{"a"', '{"a"}', '{"a":1,', '{"a":}', '{"a":,}', '{1:2}', '{"a" 1}', '{"a":1 "b":2}',
    '[1 2]', '[1 -2]', '[1 - 2]', '[1 "abc]', '[1 0x]', '[1 @]', '[1}', '{"a":1]', '[{]', '[}', '{@}', '{"a"@}', '{"a":@}',
    '"abc', '"abc\\', '"nl\nhere"', '"tab\there"', '"\\q"', "'\\''", '"\\0"', '"\\u{41}"', '"\\u12"', '"\\x4"', '"a\\\nb"', '"a\\\r\nb"',
    '/* unterminated', '/*/', '/', '1/', '[1] /', '[a/b]', '[a/**/b]', '[a//x\nb]', '[true/**/]', '<!-- x\n1',
    '0x', '0b12', '0_1', '1__0', '1_', '1n', '1a', '1$', '1e', '1e+', '.', '00.5', '07.5', '1.2.3', '5..', '1-', '1-2', '1?', '1(', '1@', '1;', '1\x00',
    '-', '--1', '- -1', '-true', '- true', '-"a"', '-[1]', '-x', '-@', '- @', '-.', '-1?', '- 1?', '[-]',
    '[a b]', '[a.b]', '[()=>1]', '[x(y) z]', '[\\x]', '[\\u0041]', '\x01', '1\x7f', '\x85', '{a;b:1}', '{"a";}', 'é1 x', '1é',
]);
t('jsonc no argument', () => Bun.JSONC.parse());
t('jsonc null', () => Bun.JSONC.parse(null));
t('jsonc number', () => Bun.JSONC.parse(123));
t('jsonc object', () => Bun.JSONC.parse({}));
t('jsonc Buffer', () => Bun.JSONC.parse(Buffer.from('{"a":1}')));
t('jsonc Uint8Array', () => Bun.JSONC.parse(new Uint8Array([91, 93])));
t('jsonc toString', () => Bun.JSONC.parse({ toString() { return '[2]'; } }));
t('jsonc symbol', () => Bun.JSONC.parse(Symbol('x')));
t('jsonc reviver ignored', () => Bun.JSONC.parse('[1]', (k, v) => v * 2));
t('jsonc deep 1000', () => { let v = Bun.JSONC.parse('/**/' + '['.repeat(1000) + ']'.repeat(1000)), n = 0; while (Array.isArray(v)) { v = v[0]; n++; } return n; });
t('jsonc deep 200000', () => Bun.JSONC.parse('/**/' + '['.repeat(200000)));
{
    const o = Bun.JSONC.parse('{"__proto__":{"x":1},"a":1,}');
    console.log(Object.getPrototypeOf(o) === Object.prototype, Object.keys(o).join(), o.x);
}

console.log('== JSON5.parse');
all('json5', Bun.JSON5.parse, [
    '{a:1}', '{"a":1,}', "{'a':'b'}", '[1,2,]', 'null', '+1', '-1', '+Infinity', '-Infinity', 'NaN', '-NaN', 'Infinity', '0x1F', '-0x1f', '-0x0', '.5', '5.', '+.5',
    '1e3', '1E-3', '1.e5', '-0', '0', '1e999', '0xffffffffffffffff', '0x0000000000000000000000001',
    '"a\\\nb"', '"a\\\r\nb"', "'it\\'s'", '"\\x41\\u0041\\0\\v\\q\\a"', '"tab\there"', '"ls\u{2028}x"', '"\\ud83d\\ude00"', '"\\0a"',
    '{a:1,a:2}', '{$a_1:1,_b:2,\\u0061b:3,ünï:4}', '{true:1,null:2,Infinity:3,NaN:4}', '{__proto__:1}', '{a:Infinity,b:-NaN}',
    '/* x */ 1 // y', '1//x', '1/*x*/', '\u{feff}1', '\xa01\xa0', '\u{3000}1', '\v\f1', '//c\u{2028}1', '[/*c*/1/*d*/,/*e*/]', '{/*c*/a/*d*/:/*e*/1/*f*/}',
    '{"a":{"b":[1,{c:2}]}}', '{a\u{200c}b:1}',
    '', '  ', '// c', '/**/', 'tru', 'nulll', 'Infinityx', 'undefined', 'true x', '{a:1} x', '1 2', '[1]]', '1a', '0x1g', '1.5.5',
    '[1,,2]', '[,]', '{,}', '{a:1,,}', '{1:2}', '{.5:1}', '{a-b:1}', '{+a:1}', '{"a" 1}', '{a 1}', '{a,}', '{a:}', '{a', '{', '[', '[1', '{a:1', '{a:1,', '[1,',
    '[1 2]', '[1 "a"]', '{a:1 b:2}', '[1:2]', '[1}', '{a:1]', '{a:1:}', '}', ']', ':', ',',
    '"abc', "'abc", '"nl\nhere"', '"\\\n\rx"', '"\\01"', '"\\1"', '"\\08"', '"\\u{41}"', '"\\x4"', '"\\u12"', '{\\u{61}:1}', '{a\\u0020b:1}', '{\\u0031:1}', '{a\\x:1}',
    '/* x', '1 /* x', '/*/', '/', '/1', '1/', '#', '@', '\`a\`', '(1)', '{a:1;}', '\x00', '1\x00', '{\u{200c}a:1}',
    '0x', '0x10000000000000000', '01', '00', '-01', '0b11', '1_0', '1n', '1e', '1e+', '0e', '.', '. 5', '.e1', '1.e', '1..',
    '-', '+', ' +', '\n-', '- 1', '+ ', '[+]', '[-', '1 +', '1+', '{a:+', '++1', '+-1', '+Inf', '-N', '+Infinityx', '-Infinity x', '-\x00 1',
]);
t('json5 no argument', () => Bun.JSON5.parse());
t('json5 null', () => Bun.JSON5.parse(null));
t('json5 number', () => Bun.JSON5.parse(123));
t('json5 object', () => Bun.JSON5.parse({}));
t('json5 Buffer', () => Bun.JSON5.parse(Buffer.from('{a:"é"}')));
t('json5 Uint8Array', () => Bun.JSON5.parse(new Uint8Array([91, 93])));
t('json5 BOM bytes', () => Bun.JSON5.parse(new Uint8Array([0xef, 0xbb, 0xbf, 0x31])));
t('json5 bad bytes', () => Bun.JSON5.parse(new Uint8Array([0x22, 0xff, 0x22])));
t('json5 Uint16Array', () => Bun.JSON5.parse(new Uint16Array([0x315b, 0x5d20])));
t('json5 ArrayBuffer', () => Bun.JSON5.parse(new Uint8Array([91, 49, 93]).buffer));
t('json5 DataView', () => Bun.JSON5.parse(new DataView(new Uint8Array([91, 49, 93]).buffer)));
t('json5 empty bytes', () => Bun.JSON5.parse(new Uint8Array(0)));
t('json5 symbol', () => Bun.JSON5.parse(Symbol('x')));
t('json5 deep 1000', () => { let v = Bun.JSON5.parse('['.repeat(1000) + '+1' + ']'.repeat(1000)), n = 0; while (Array.isArray(v)) { v = v[0]; n++; } return n; });
t('json5 deep 200000', () => Bun.JSON5.parse('{a:'.repeat(200000)));
{
    const o = Bun.JSON5.parse('{__proto__:{x:1},a:1}');
    console.log(Object.getPrototypeOf(o) === Object.prototype, Object.keys(o).join(), o.x);
}

console.log('== JSON5.stringify');
const s = (label, ...a) => {
    try {
        const r = Bun.JSON5.stringify(...a);
        console.log(label, '=>', typeof r === 'string' ? JSON.stringify(r) : String(r));
    } catch (e) {
        console.log(label, 'THROW', e.constructor.name, JSON.stringify(e.message));
    }
};
s('no argument'); s('undefined', undefined); s('null', null); s('function', () => 1); s('symbol', Symbol('x')); s('bigint', 10n); s('boxed bigint', Object(1n));
for (const n of [1, -0, NaN, Infinity, -Infinity, 1e21, 1e-7, -1e-7, 0.1, 5e-324, 123456789.123456789, -1.5e+30]) s('number ' + n, n);
s('true', true); s('false', false);
for (const x of ['a', "it's", 'q"q', '\'"', 'a\nb\t\r\b\f\v\0\x01\x7f\x1f\u{2028}\u{2029}\u{e9}\\', '\x001\x00a', '\u{1f600}', 'a' + surrogate + 'b', '']) s('string ' + JSON.stringify(x), x);
s('empty', [{}, [], [[]], [{}]]);
s('keys', { a: 1, 'b-c': 2, 1: 3, '': 4, $x: 5, _y: 6, 'ü': 7, 'a b': 8, true: 9, null: 1, class: 2, '1a': 3, a1: 4, "q'": 5, 'q"': 6, __proto__: 1,
    'a.b': 1, '\u{200c}': 1, 'a\u{200c}b': 1, '\u{2028}': 1, '\u{1d49c}': 1, '\u{1f600}': 1, '-1': 1, '1.5': 1, Infinity: 1, NaN: 1 });
s('skipped', { a: undefined, b: () => 1, c: Symbol('x'), d: null, e: NaN, f: new Date(0), g: /x/, h: new Map([[1, 2]]), i: new Set([1]),
    j: new Uint8Array([1, 2]), k: new Error('x'), l: Object(1), m: Object('s'), n: Object(true), o: new Number(NaN), p: Object(Symbol.iterator), q: -0 });
s('array holes', [undefined, () => 1, Symbol('x'), null, , 1, -0, new String("x'")]);
s('toJSON not called', { toJSON() { return { x: 1 }; }, a: { toJSON() { return 1; } }, d: [new Date(NaN)] });
s('nested', { a: { b: { c: [1, { d: 2 }] } } });
s('nested 2', { a: { b: { c: [1, { d: 2 }], e: [], f: {} } }, g: 'x' }, null, 2);
s('nested tab', { a: [1, [2, [3]]], b: { c: undefined } }, null, '\t');
for (const sp of [0, -1, 1.9, 10.9, 20, NaN, Infinity, '', '--', '12345678901234', '\n\t', true, null, {}, [], 1n, new Number(3), new String('x')]) {
    s('space ' + (typeof sp === 'bigint' ? 'bigint' : typeof sp === 'object' && sp !== null ? sp.constructor.name + ' ' + String(sp) : JSON.stringify(sp) + ' ' + String(sp)), { a: [1] }, null, sp);
}
s('scalar with space', 'a', null, 2); s('undefined replacer', { a: 1 }, undefined, 1); s('null with space', null, null, 2);
for (const r of [['a'], (k, v) => v, 1, 0, '', false, {}, []]) s('replacer ' + typeof r + ' ' + String(r).length, { a: 1 }, r);
{
    const c = {}; c.c = c; s('circular object', c);
    const d = []; d.push(d); s('circular array', d);
    const e = { a: {} }; e.a.b = e; s('circular deep', e);
    const shared = {}; s('shared', { a: shared, b: [shared, shared] });
    const A = [1]; A.x = 2; s('array with property', A);
    class P { constructor() { this.x = 1; } get y() { return 2; } }
    s('class instance', new P());
    s('inherited', Object.create({ inh: 1 }, { own: { value: 2, enumerable: true }, hid: { value: 3, enumerable: false } }));
    s('null prototype', Object.assign(Object.create(null), { a: 1 }));
    s('symbol key', { [Symbol('s')]: 1, a: 2 });
    s('getter', { get a() { return 5; } });
    s('getter throws', { get a() { throw new RangeError('g'); } });
    s('proxy', new Proxy({ a: 1 }, {}));
    s('array subclass', new (class extends Array {})(3));
    s('bigint inside', { a: [10n] });
    let deep = {}; let cur = deep; for (let i = 0; i < 200000; i++) { cur.a = {}; cur = cur.a; }
    s('deep 200000', deep);
}
t('round trip', () => Bun.JSON5.parse(Bun.JSON5.stringify({ a: [1, 'two', { 'th-ree': null, f: -Infinity, n: NaN }], "q'": '\n\0' }, null, 2)));

console.log('== JSONL');
const chunk = (r) => JSON.stringify(r.values) + ' read=' + r.read + ' done=' + r.done + ' error=' + (r.error === null ? null : r.error.name + ': ' + r.error.message);
const l = (label, ...a) => {
    let p, c;
    try { p = JSON.stringify(Bun.JSONL.parse(...a)); } catch (e) { p = 'THROW ' + e.constructor.name + ' ' + JSON.stringify(e.message); }
    try { c = chunk(Bun.JSONL.parseChunk(...a)); } catch (e) { c = 'THROW ' + e.constructor.name + ' ' + JSON.stringify(e.message); }
    console.log(label, '=>', p, '|', c);
};
for (const x of [
    '', '\n', '   ', '{"a":1}', '{"a":1}\n', '{"a":1}\n{"b":2}', '{"a":1}\n\n\n{"b":2}\n\n', '{"a":1}\r\n{"b":2}\r\n', '1\n"s"\nnull\ntrue\n[1]', '  {"a":1}  \n\t{"b":2}\t',
    '{"a":\n1}', '[1,\n2]', '1 \r \t\n2', '1\r\r\n2', '[]\t\n\t[]', '"a\\nb"\n"c"', '"\\u00e9\\ud83d\\ude00"', '"\u{e9}"\n"\u{1f600}"\n"x', '{"a":1,"a":2}\n{"__proto__":{"x":1}}',
    '1e5\n1E+2\n1e-2\n-0.0\n123456789012345678901234567890', '-0', '1e999',
    '{"a":1}{"b":2}', '{"a":1} {"b":2}', '1 2', '1\r2', '1\f2', '1,2', '"a""b"', 'truefalse', 'nullx', '1true', '{}x', '01', '1e', '1e+\n', '123\n4.5e\n',
    '[1]\n[2', '{"a":1}\n{"b":', '{"a":1}\n{"b":2', 'nul', '1\nnul', '1\ntru\n', 'xyz', 'xy z', 'x1', 'x-', '"abc', '"abc\n', '"abc\t', '"\\q"', '"\\', '"\\u12',
    '1.', '1.\n', '1.x', '-', '-\n', '-x', '[1,]', '[1,] ', '{"a":1,}', '{,}', '{"a"}', '{"a":}', '{"a":1 "b"}', '[1 2', '[1 2]', '[1}', '{]', '[01]', '[01', '[1e', '[1e]', '[-', '[-]',
    '{bad}', '{bad', '{"a":1}\n{bad}\n{"c":3}', '{"a":1}\n{"a":2,}\n3', "'a'", 'NaN', '// c\n1', '\u{feff}{"a":1}', '\u{a0}1', '\u{e9}', 'x\u{e9}', '(', ')', '.', ';', '=', '@', '+', '1\n=', '1\n+', '1(', '"\x1f"', '"\x7f"',
]) l(JSON.stringify(x), x);
console.log('-- arguments');
l('no argument'); l('null', null); l('number', 123); l('true', true); l('object', {}); l('array', [1]); l('toString', { toString() { return '7'; } }); l('symbol', Symbol('x'));
l('Buffer', Buffer.from('{"a":1}\n2')); l('Uint8Array', new Uint8Array([49, 10, 50])); l('ArrayBuffer', new Uint8Array([49, 10, 50]).buffer);
l('DataView', new DataView(new Uint8Array([49, 10, 50]).buffer)); l('Uint16Array', new Uint16Array([49, 10])); l('Float64Array', new Float64Array(1)); l('empty bytes', new Uint8Array(0));
{
    const ab = new Uint8Array(Buffer.from('xx1\n2\nyy')).buffer;
    l('subarray', new Uint8Array(ab, 2, 4)); l('subarray from 2', new Uint8Array(ab, 2, 4), 2);
}
console.log('-- start and end');
const B = Buffer.from('{"a":1}\n{"b":2}\n{"c":3}\n');
const T = B.toString();
for (const a of [[0, 0], [0, 3], [0, 7], [8], [8, 16], [8, 15], [8, 8], [7], [7, 8], [3], [1.5], [2.9], [23], [24], [25], [100], [1e10], [Infinity], [-1], [-5, 10], [-Infinity],
    [0, 24], [0, 1000], [0, -1], [0, 0.5], [0, 7.9], [0, NaN], [NaN], [8, 4], [16, 8], ['8'], [true], [{}], [undefined, 8], [null, 8], [0, '10'], [0, null], [new Number(8)]]) {
    const label = JSON.stringify(a.map((x) => typeof x === 'number' ? String(x) : x === undefined ? 'undefined' : x));
    console.log(label, 'bytes', chunk(Bun.JSONL.parseChunk(B, ...a)), '| text', chunk(Bun.JSONL.parseChunk(T, ...a)));
}
t('parse ignores start', () => Bun.JSONL.parse(B, 8));
console.log('-- bytes');
const bb = (...x) => Buffer.concat(x.map((v) => Buffer.from(v)));
const BOM = [0xef, 0xbb, 0xbf];
const c = (label, ...a) => console.log(label, chunk(Bun.JSONL.parseChunk(...a)));
c('BOM', bb(BOM, '1\n2')); c('BOM only', bb(BOM)); c('BOM bad', bb(BOM, '{bad')); c('BOM cut', bb(BOM, '[1')); c('BOM start 3', bb(BOM, '1\n2'), 3); c('BOM start 1', bb(BOM, '1\n2'), 1);
c('BOM inside', bb('1\n', BOM, '2')); c('BOM end 2', bb(BOM, '1\n2'), 0, 2); c('BOM end 4', bb(BOM, '1\n2'), 0, 4);
c('utf8', Buffer.from('"\u{e9}"\n"\u{1f600}"\n"x')); c('utf8 then bad', Buffer.from('"\u{e9}"\n1\n{bad}')); c('utf8 start 5', Buffer.from('"\u{e9}"\n"\u{fc}"\n'), 5);
c('utf8 start inside', Buffer.from('"\u{e9}"\n"\u{fc}"\n'), 2); c('utf8 end 7', Buffer.from('"\u{e9}"\n"\u{fc}"\n'), 0, 7); c('text start 4', '"\u{e9}"\n"\u{fc}"\n', 4);
c('utf8 cut in string', Buffer.from([34, 0xe2, 0x82])); c('utf8 outside string', Buffer.from('1\n\u{e9}')); c('bad byte', Buffer.from([49, 10, 0xff]));
c('bad bytes in string', Buffer.from([49, 10, 34, 0xff, 0xfe, 34, 10, 50])); c('utf8 trailing space', Buffer.from('"\u{e9}" \n \n'));
t('parse BOM bad', () => Bun.JSONL.parse(bb(BOM, '{bad')));
t('parse bad byte', () => Bun.JSONL.parse(Buffer.from([0xff])));
console.log('-- result');
{
    const r = Bun.JSONL.parseChunk('1\nx y');
    console.log(Object.keys(r).join(), Object.getPrototypeOf(r) === Object.prototype, r.error instanceof SyntaxError, Object.keys(r.error).length,
        Array.isArray(r.values), Object.getOwnPropertyDescriptor(r, 'read').writable);
    t('deep array 100000', () => { let v = Bun.JSONL.parse('['.repeat(100000) + ']'.repeat(100000))[0], n = 0; while (v.length) { v = v[0]; n++; } return n; });
    t('deep object 100000', () => { let v = Bun.JSONL.parse('{"a":'.repeat(100000) + '1' + '}'.repeat(100000) + '\n2'), n = 0; for (let o = v[0]; typeof o === 'object'; o = o.a) n++; return [n, v[1]]; });
    // A stream cut into small chunks gives the same values as the whole text.
    const lines = []; for (let i = 0; i < 50; i++) lines.push(JSON.stringify({ i, s: 'v\u{e9}' + i, a: [i, [i]], n: null }));
    const whole = Buffer.from(lines.join('\n') + '\n');
    const got = []; let rest = Buffer.alloc(0);
    for (let at = 0; at < whole.length; at += 37) {
        rest = Buffer.concat([rest, whole.subarray(at, at + 37)]);
        const part = Bun.JSONL.parseChunk(rest);
        if (part.error) throw part.error;
        got.push(...part.values);
        rest = rest.subarray(part.read);
    }
    console.log('chunked', got.length, JSON.stringify(got) === JSON.stringify(Bun.JSONL.parse(whole)), JSON.stringify(got) === '[' + lines.join(',') + ']');
}
