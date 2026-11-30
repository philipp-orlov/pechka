// Bun.YAML.parse and Bun.YAML.stringify: scalars of the YAML 1.2 core schema, block and flow collections, block scalars,
// quoted scalars, anchors, the merge key, tags, explicit keys, documents, errors, and the quoting and layout of stringify.
const Y = Bun.YAML;
const enc = (v) => JSON.stringify(v, (k, x) => (typeof x === 'number' && !Number.isFinite(x) ? 'num:' + x : Object.is(x, -0) ? 'num:-0' : x === undefined ? 'undef' : x));
const p = (...inputs) => {
  for (const s of inputs) {
    let r;
    try { r = enc(Y.parse(s)); } catch (e) { r = e.name + ': ' + e.message; }
    console.log(JSON.stringify(s), '=>', r);
  }
};
const s = (v, ...args) => {
  let r;
  try { r = enc(Y.stringify(v, ...args)); } catch (e) { r = e.name + ': ' + e.message; }
  console.log(r);
};
const B = String.fromCharCode(92);  // a backslash

console.log('# scalars');
p('yes', 'no', 'on', 'off', 'Yes', 'NO', 'y', 'n', 'true', 'True', 'TRUE', 'tRue', 'false', 'False', 'FALSE', 'null', 'Null', 'NULL', '~', 'nUll', '', ' ', '\n', '#c');
p('1', '-1', '+1', '0', '-0', '+0', '007', '0x1F', '0X1F', '0o17', '0O17', '0b101', '017', '1_000', '1.5', '-1.5', '+1.5', '.5', '5.', '1e3', '1E3', '1e+3', '1e-3', '1.5e3');
p('.inf', '.Inf', '.INF', '-.inf', '+.inf', '.nan', '.NaN', '.NAN', '-.nan', '0x', '0o', '0xg', '0o8', '1.2.3', '1e', 'e1', '--1', '12abc', '0x1_F', '1__0', '_1', '1.', '+.5', '-.5', '.', '..', '+');
p('0xFFFFFFFFFFFFFFFF', '9007199254740993', '123456789012345678901234567890', '-0x1F', '+0x1F', '-0o17', '1:30', '2001-01-01', '2001-01-01T00:00:00Z', 'Infinity', 'NaN', '.e3', '1.e3', '1e3.5', '0e0', '1,000', '0.', '.0', '-.0');
p('a: yes\nyes: 1\nno: off\ntrue: 1\nnull: 2\n~: 3\n1: x\n1.5: y\n0x10: z', 'a: 1\nb: 2\na: 3', '__proto__: 1', 'a: {__proto__: {x: 1}}');

console.log('# block collections');
p('a: 1\nb:\n  c: 2\n  d:\n    - 1\n    - 2', '- a\n- b:\n    c\n- - 1\n  - 2', 'a:\n- 1\n- 2\nb: 3', 'a:\n  b:\n    c: 1\n  d: 2\ne: 3', 'a:\n    b: 1\n    c: 2', '  a: 1\n  b: 2');
p('a:\n  b: 1\n   c: 2', 'a:\n   b: 1\n  c: 2', 'a:\n  b: 1\n c: 2', '  a: 1\nb: 2', '- a\n - b', ' - a\n - b', ' - a\n- b', '- - a\n  - b\n- c', '- - a\n - b', '-  - a\n   - b');
p('a:\n  - b\n  c: d', 'a:\n  b: c\n  - d', '- a: b\n  c: d', '- a: b\n   c: d', '- a: b\n c: d', '- a:\n  - b', '- a:\n  b', '- a:\n   b', '-\n  - a', '-\n- a', '-\n a: 1\n b: 2');
p('- - - a', '-', '- ', '-a', '- -', '-\n  a', 'a: - b', 'a: b: c', 'a: 1\n- b', '- a\nb: 1', 'a: 1\n b: 2', 'a: 1\n  b: 2', 'x: -1', 'x: - 1', 'x: -', 'x: ?', 'x: ?a', '?a: 1');
p('a:1', 'a:\tb', 'a :b', 'a : b', ':a', ': a', ':', 'a::b', 'a:: b', 'a: :b', 'a: ::', 'http://x.y/z', 'a: http://x.y/z', 'a: b,c', 'a,b: c', 'a\n- b', 'a\nb: c', 'a: b\nc');
p('a b c', 'a\nb', 'a\n  b\nc', 'a: b\n  c', 'a: b\n c\nd: e', 'a: b\n\n  c', 'a: b\n\n\n  c\n  d', 'a: b\n  # c\n  d', 'a: b\n  c: d', 'a: b\n  - c', 'key:\n  one\n  two\n\n  three\nk2: v', 'a: 1\n  2', 'a: true\n  x', 'a:\n  b c\n  d: e', 'a:\n  b\n c: 1');
p('a: b # c', 'a: b#c', 'a: #c', 'a #b: c', 'a: "b" # c', 'a: 1 # c\n# d\nb: 2', 'a:\n  # c\n  b: 1', 'a:    1   ', 'a: 1\r\nb: 2\r\n', 'a: 1\rb: 2', String.fromCharCode(0xfeff) + 'a: 1');
p('\ta: 1', 'a:\n\tb: 1', '\ta', '\t- a', '-\ta', '-\t- a', '- \ta', 'a:\t1', 'a: b\tc', 'a: b\t# c', 'a: 1\n\tb: 2', 'a: 1\n\t\nb: 2', 'a: b\n\tc', 'a: b\n \tc', 'a\t: 1', '\t', ' \ta', '? a\t\n:\tb', '? a\n:\t- b');
p('@a', String.fromCharCode(96) + 'a', 'a: @b', '%a', 'a: %b', 'x: a*b', 'x: a&b', 'x: a!b', 'x: a|b', 'x: a>b', 'x: a%b', 'x: {', 'x: }', 'x: ]', 'x: a]', 'x: a{b', 'x: a,b', 'x: a' + B + 'nb');

console.log('# explicit keys');
p('? a\n: b', '? [1,2]\n: b', '? a\n? b', '?', '? a', '? {a: 1}\n: 2', '? - 1\n  - 2\n: 3', '? a: 1\n: 2', '? a\n: - 1\n  - 2', '? a\n:\n  b: 1', '? a\n: b\n? c\n: d\ne: f', 'a: 1\n? b\n: 2', '? a\nb: 1');
p('? 1\n: 2\n? true\n: 3\n? null\n: 4\n? 1.5\n: 5\n? ~\n: 6', '?\n:', '- ? a\n  : b', '- ? a\n- : b', 'a:\n  ? b\n  : c', '? a\n :b', '? a\n : b', '? |\n  x\n: y', '? a\n  b\n: c', '? a\n: b: c', '? a\n: b\n: c', '?\n- a\n:\n- b');
p('? [~, a]\n: 1', '? .inf\n: 1', '? 1e21\n: 1', '? -0\n: 1', '? [1, [2, ~], {a: 1}]\n: 1', '? 1.0\n: 1', '? .nan\n: 1', '? 0o17\n: 1', '? []\n: 1', '? {}\n: 1');

console.log('# flow collections');
p('[1, 2, 3]', '[1, [2, 3], {a: 1}]', '{a: 1, b: [1,2]}', '{a, b}', '{a: , b: }', '[a: 1, b]', '[,]', '[1,,2]', '{,}', '[1, 2,]', '{a: 1,}', '[', '{', '[1', '{a: 1', '[1 2]', ']', '}', '{a: 1 b: 2}');
p('[ a, b ]: c', '{a: 1}: c', '[a]: 1\n[b]: 2', '{a}: 1\n{b}: 2', '[a]\n: 1', 'a: [b]: c', '{a: 1} x', '[1] x', '{a: 1}\n{b: 2}', '{a: 1}\nb: 2', 'a: {b: 1}\nc: 2', 'a: [1]\n- 2');
p('{\na: 1\n}', '[\n1\n]', 'a: [\n1\n]', 'a: [\n 1\n]\nb: 2', 'a:\n  - [1,\n  2]', 'a:\n  - [1,\n   2]', 'a: {b:\n 1}', 'a: {b\n : 1}', 'a: [b\n c]', 'a: [b\n\n c]', 'key: [a,\nb]', 'a: [1, # c\n 2]', '[a,\n\tb]', 'a: [a,\n\tb]');
p('[a: b: c]', '[a: [b: c]]', '{[a]: b}', '{{a: 1}: b}', '[[a]: b]', '{? a : b}', '[? a : b]', '{? a}', '[? a]', '{?a: 1}', '{a: b, ? c : d, e}', '{"a"}', '{"a":1}', '["a":1]', '[a:1]', '{a:b}', '{a: b:c}', '[::a]', '{ "a":b }', '["a"\n:b]');
p('{: 1}', '[: 1]', '{:1}', '[:]', '{:}', '[a, : 1]', '[a,,]', '[a b: c]', '{a b: c d}', '[1, 2.5, true, null, ~, .inf, 0x10, "s", ' + "'t']", '[ - a]', '[-a]', '[-]', '{-: 1}', '[#]', '[a #b\n]', '[a#b]', '["a"b]', '[a"b"]', '[%a]', '[|]', '[a|b]', '[http://x.y, b]');

console.log('# quoted scalars');
p('"a"', "'a'", '"a' + B + 'nb"', '"a' + B + 'x41' + B + 'u0041' + B + 'U00000041"', '"' + B + 'q"', "'it''s'", "''''", '"a\n  b"', '"a\n\n  b"', '"a' + B + '\n  b"', "'a\n  b'", '"', "'", '"a" b', '"a": 1', "'a': 1", '"a":1', '"a" : 1');
p('a: "x\ny"', 'a: "x\n y"', 'a:\n  "x\n y"', '- "x\ny"', '"x\ny"', "a: 'x\ny'", 'a: "x  \n   y"', 'a: "x\t\n\ty"', 'a: "x' + B + 'n\n   y"', 'a: "x ' + B + '\n   y"', 'a: "\n  x\n  "', 'a: "\n\n  x"', '"\n"', '"a \t\n \t b"');
p('a: "' + ['t', 'e', '0', 'a', 'b', 'v', 'f', 'r', '"', '/', B, 'N', '_', 'L', 'P', ' '].map((c) => B + c).join('') + '"', 'a: "' + B + 'x4"', 'a: "' + B + 'U0010FFFF"', 'a: "' + B + 'U00110000"', 'a: "' + B + 'uD800"', '"' + B + 'ud83d' + B + 'ude00"', '"' + B + 'X41"', '"' + B + '1"', 'x: "a' + B + '"');
p('"a\n---\nb"', '"a\n...\nb"', 'a: "b\n---\nc"', '"a"\n: 1', '"a\n b": 1', '"a"#c', "'a' :b", 'a: "b" c', '"a" "b"', "x: 'a''", 'é: ü', '😀: 😀');

console.log('# block scalars');
p('a: |\n  x\n  y\n', 'a: |-\n  x\n  y\n', 'a: |+\n  x\n  y\n\n\n', 'a: >\n  x\n  y\n\n  z\n', 'a: >-\n  x\n  y\n', 'a: >+\n  x\n\n', 'a: |2\n    x\n   y\n', 'a: |\n  x\n   y\n  z\nb: 1', 'a: >\n  x\n   y\n  z\n', 'a: |\n\n  x\n\n');
p('a: |', 'a: | # c\n  x', '|\n x\n', '>\n x\n y\n', 'a: |1-\n  x', 'a: |-1\n  x', 'a: |\n\tx', 'a: |\n x\ny', 'a: |\n  x\n\n  y\n\n\nb: 1', 'a: |+\n  x\n\nb: 1', 'a: |-\n  x\n\nb: 1', 'a: |\n\n\n', 'a: |+\n\n\n', 'a: >\n\n\n', 'a: |+');
p('a: |\n    x\n  y', 'a: |3\n  x', 'a: |0\n  x', 'a: |10\n  x', 'a: |9\n          x', 'a: |++\n x', 'a: |a\n x', 'a: | x', 'a: |\n  x\n  # not c\n', 'a: |\n  x\n# c\n', 'a: |\n  x  \n  y\t\n', 'a: |\n   \n  x', 'a: |#c\n  x');
p('a: >\n  a\n  b\n\n  c\n\n\n  d\n   e\n  f\n\n   g\n  h\n', 'a: >\n\n  x\n\n\n  y\n   z\n\n  w\n', 'a: >\n  a\n  \tb\n  c', 'a: >\n  a \n  b', 'a: >\n  a\n\n\n', 'a: >+\n  a\n\n\n', '- |\n x\n- y', '- |\nx', '|\nx', '--- |\nx\n--- >\ny\n');
p('a:\n  b: |\n    x\n  c: 1', 'a:\n  b: |\n  x\n  c: 1', 'a: |\r\n  x\r\n  y\r\n', 'a: |\n  x\n---\ny', '|\n x\n...\n', 'a: &a |\n  x\nb: *a', '- |1\n  x', 'a: |\n  x\n    \n', 'a: |-\n  x\n   ', 'a: |\n  \tx', 'a: >\n \n\n  x\n   y\n\n\n  z\n', '- a: |\n  x', '- a: |\n   x');

console.log('# anchors and merge keys');
p('a: &x 1\nb: *x', 'a: &x {b: 1}\nc: *x', 'a: &x [1,2]\nc: *x', 'a: *nope', '*x', '&a a: 1\nb: *a', 'a: &a\nb: *a', '- &a x\n- *a\n- &a y\n- *a', '&x', '&x a', 'a: &x', '[&x a, *x]', '{a: &x 1, b: *x}', '[&x , 1]');
p('&a : 1', '&a\na: 1', '&a\n- 1', 'a: &a\n  b: 1\nc: *a', 'a: &a\n- 1\nc: *a', '&a a: &b b\n*a : *b', '&a a: 1\n*a : 2', '&a a: 1\n*a: 2', 'a: &a 1\nb: *a x', 'a: &a.b-c_d 1\nb: *a.b-c_d', 'a: &a,b 1', '[&a,b 1]', 'a: & b', 'x: &', 'x: *');
p('a: &a &b c', 'a: &a *a', 'a: &a\nb: &a 1\nc: *a', '--- &a 1\n--- *a', 'a: *x\nx: &x 1', 'a:\n  &a\n  b: 1\nc: *a', 'a:\n  &a b: 1\nc: *a', '&a\n&b\nc', '- &a - 1\n- *a', '- &a a: 1\n- *a', '- &a\n  a: 1\n- *a', '&a "k": 1\nb: *a', '&a [k]: 1\nb: *a');
for (const src of ['a: &a [1, *a]', 'a: &a {b: *a}', '&a\n- *a']) {
  const r = Y.parse(src);
  const o = Array.isArray(r) ? r : r.a;
  console.log(JSON.stringify(src), Array.isArray(o) ? o[o.length - 1] === o : o.b === o);
}
{
  const r = Y.parse('a: &x {b: 1}\nc: *x\nd: [*x]');
  console.log(r.a === r.c, r.a === r.d[0]);
}
p('base: &b\n  x: 1\n  y: 2\nd:\n  <<: *b\n  y: 3', 'd:\n  <<: [*a]\n', 'a: &a {x: 1}\nb: &b {y: 2}\nc:\n  <<: [*a, *b]\n  z: 3', 'a: &a {x: 1}\nc:\n  z: 3\n  x: 9\n  <<: *a', '<<: 1', '<<: {a: 1}\nb: 2', 'b: &b {x: 1, y: 2}\nd: {<<: *b, y: 3}');
p('b: &b {x: 1, y: 2}\nd:\n  w: 0\n  <<: *b\n  z: 4', 'b: &b {x: 1, y: 2}\nc: &c {x: 7, q: 8}\nd:\n  <<: *b\n  <<: *c', 'b: &b [1,2]\nd:\n  <<: *b', 'b: &b x\nd:\n  <<: *b', 'd:\n  <<: [{a: 1}, {b: 2, a: 3}]', 'd:\n  <<: [1, {b: 2}]', 'd:\n  "<<": {a: 1}', 'd:\n  <<: null');
p('[<<: {a: 1}]', '<<: [[1]]', '<<: []', '<<: {a: 1, b: 2, c: 3, d: 4}\ne: 5', '<<: [{a: 1, b: 2, c: 3}, {d: 4, e: 5}]', 'x: 0\n<<: {a: 1, b: 2, c: 3}\nb: 9', '<<: {2: a, 1: b, z: c, y: d}', '<<: &a {x: 1}\ny: *a');

console.log('# tags');
p('!!str 1', '!!int "1"', '!!float 1', '!!bool yes', '!!null x', '!!binary aGVsbG8=', '!!map {a: 1}', '!!seq [1]', '!!set {a, b}', '!foo bar', '!<tag:x> y', 'a: !!str 1', 'a: !!str true', '!!str', '- !!str', '!!int abc', '! a', '!!str\na: 1');
p('a: !!int 0x10', '!!null', '!!str null', '!!int 1.5', '!!float .inf', '!!bool true', '!!bool "true"', '!foo 1', '!foo true', '!foo null', '!foo', '! 1', '!!str [1]', '!!null ""', '!!bool', '!!int', '!!str |\n 1', '!!str\n  1', 'a: !!str\n  b: 1', '!!str ~', '!!int ~');
p('!!int true', '!!bool 1', '!!null null', '!!null ~', '!!x 1', '!!int null', '!!bool True', '!!float .nan', '!!int +1', '!<tag:yaml.org,2002:int> 1', '!! x', '!!str: 1', '!foo: 1', '!: 1', '!!int 1 2', '!1 x', '!é x');
p('!e!tag x', '!a!b!c x', '!!str&a x', '&a !!str 1', '[!!str 1, !!str]', '{!!str 1: !!str 2}', '!!str a: b', '!!str 1: 2', 'a: !\n b', 'x: !', '!!', '!!x', '!<>', '!<a', '!a,b c', '[!a,b]', '{!!str}', '!!str : 1', '!!int : 1', '!!str\n!!int\n1', '&a\n!!str\n1');
p('%TAG !e! tag:e,2000:\n--- !e!tag 1', '%TAG !e! tag:yaml.org,2002:\n--- !e!str 1', '%TAG !! tag:x,2000:\n--- !!str 1', '%TAG !e! tag:e,2000:\n--- !e!tag 1\n--- !e!tag 1', '- !foo 1\n- !bar\n- !baz ~', '- !!map\n  a: 1', '- !!map a: 1');

console.log('# documents');
p('---\na: 1', '---\na: 1\n...', '--- a', '--- |\n x', '---\n---', '---', '...', 'a\n---\nb', 'a: 1\n---\nb: 2\n---\n- 3', '%YAML 1.2\n---\na: 1', '%TAG ! tag:x,2000:\n---\na: 1', '--- a\n--- b\n', 'a\n...\nb', '---\n...\n---\n...', 'a: 1\n...\n');
p('a: b\n---\nc', 'a: b\n---c', 'a: ---', '---a', '--- a: 1', '--- - 1', '---\t1', '--- # c\na: 1', '--- &a x', '--- !!str 1', '--- [1]', '--- "a"\n--- ' + "'b'", '...\n...', '... a', '...\na', 'a\n... # c\nb', 'a\n...b', 'a\n... b');
p('%YAML 1.2\na: 1', 'a: 1\n%YAML 1.2\n---\nb: 2', '%FOO bar\n--- 1', '%YAML 1.1\n--- yes', '--- 1\n...\n%YAML 1.2\n--- 2', '---\n# c\n---\n1', '- 1\n---\n- 2\n...\n---\n...', 'a\n---', 'a: 1\n---\n---\nb: 2', '[1]\n---\n[2]', 'a\n---\n...\nb', '%YAML', '%\n--- 1', 'a\n%b', '---#c', '--- ---', '--- ...', '- ---', 'a: ...', '[a,\n---\nb]');
p(123, null, true, ['a: 1']);
p('  - x\n - y', 'key: "unterminated', 'a: [1, 2');

console.log('# stringify: scalars');
for (const v of ['plain', 'yes', 'no', 'on', 'off', 'y', 'n', 'Y', 'N', 'Yes', 'NO', 'True', 'TRUE', 'true', 'false', 'null', 'Null', 'NULL', '~', '1.5', '1', '-1', '+1', '0x10', '0o7', '0b1', '1e3', '.5', '5.', '1_000', '.inf', '-.inf', '+.inf', '.nan', '.NaN', 'Infinity', 'NaN', '', ' ', ' lead', 'trail ', 'a b', 'a#b', 'a #b', '#a', '- x', '-x', '-', 'k: v', 'k:v', 'k:', 'k :v', ':k', 'a,b', '[a]', '{a}', 'a]', '&a', '*a', '!a', '|a', '>a', '%a', '@a', String.fromCharCode(96) + 'a', "'a'", '"a"', "a'b", 'a' + B + 'b', 'a\nb', 'a\tb', 'a\rb', '---', '--- a', 'a---', 'a--- b', '...', '.. .', '--', '..', '?', '?a', 'a?', 'a::b', '<<', '<a>', '=', 'é', '😀', '1:30', '2001-01-01', '0', '007', '-0', '1e', 'e1', '0x', '0xg', '0x-1', '0x1-2-3', '0o1e+', '12abc', '1.2.3', '1-1', '1--1', '1e1e', '+', '++', '+e', '+.', 'tRue', '.', '$a', 'a/b', '~a', 'x:\ty', 'x\t#y', '1,2', '0O7', '0X1F', '1E5', '1e400', 'a\u{0}b', 'a\u{7}\u{8}\u{b}\u{c}\u{1b}\u{1}\u{1f}b', 'a\u{7f}b', 'a\u{85}b', 'a\u{a0}b', 'a\u{2028}b', 'a\u{2029}b', '\u{feff}a', 'a\u{feff}', '\u{3000}a', 'x'.repeat(100)]) {
  s(v);
  s({ [v]: v }, null, 2);
}
s(undefined); s(null); s(true); s(false); s(1); s(-0); s(1.5); s(1e21); s(1e-7); s(NaN); s(Infinity); s(-Infinity); s(() => 1); s(Symbol('x')); s(10n); s({ a: 1n }); s([1n]);
s(new Date(0)); s(/re/g); s(new Map([[1, 2]])); s(new Set([1])); s(new Error('x')); s(new Uint8Array([1, 2])); s(new String('yes')); s(new Number(5)); s(new Boolean(false)); s(Object.create({ a: 1 }));
s(new (class A { constructor() { this.x = 1; } })()); s({ toJSON() { return { z: 1 }; } }); s([undefined, () => 1, Symbol('x')]); s({ a: undefined, b: () => 1, c: Symbol('x'), d: 1 }); s({ a: undefined }); s([undefined], null, 2); s({ a: undefined, b: () => 1 }, null, 2);
s({ [Symbol('k')]: 1, a: 2 }); s([, 1, , ]); s(Object.assign([1, 2], { x: 1 })); s({ a: new Date(0), b: /x/, c: new Map(), d: new Set() }, null, 2); s({ a: new String('s'), b: new Number(1), c: new Boolean(true) }, null, 2);

console.log('# stringify: collections');
s({ a: 1, b: [1, 'two', { c: true }], s: 'needs: quoting', n: null, e: '', ml: 'x\ny' });
s({ a: 1, b: [1, 'two', { c: true, d: [1, 2], e: { f: 1 } }], e: [], f: {}, g: [[1, 2], [3]], h: { i: { j: {} } } }, null, 2);
s([1, [2, 3], { a: 1 }, 'x', [], {}, [[]], [{}], [{ a: 1, b: 2 }, [1, [2, [3]]]]], null, 2);
s([1, [2, 3], { a: 1 }, 'x', [], {}, [[]], [{}], [{ a: 1, b: 2 }, [1, [2, [3]]]]]);
for (const space of [4, '\t', '--', 'ab', 0, 1, 11, 10.9, -1, '12345678901234', '', true, {}, NaN, '2', Infinity, '   ', 0.5, 1.5]) s({ a: { b: [1, { c: 2 }] } }, null, space);
s({ a: 1 }, () => 1); s({ a: 1 }, ['a']); s({ a: 1 }, 'x'); s({ a: 1 }, 1); s({ a: 1 }, {}); s({ a: 1 }, undefined, 2); s({ a: 1 }, null, 2, 3);
s({ a: 'x\ny', b: 'line1\nline2\n', c: '  x\n y', e: 'tab\there' }, null, 2); s(['x\ny'], null, 2); s({ 'multi\nkey': 1 }, null, 2);
s({ a: { b: [] }, c: [{}], d: [[], {}], e: { f: {} } }, null, 2); s([[1, 2], [3, [4, 5]]], null, 2); s([[[1]]], null, 2); s([{ a: [{ b: [{ c: 1 }] }] }], null, 2); s([{ a: 1, b: { c: 2 } }, { d: [1, 2] }], null, 2);
s({ a: [[1, 2], { b: 1 }] }, null, 2); s([[{ a: 1, b: 2 }], [[1], [2]]], null, 3); s({ a: { b: 1 }, c: [1, 2] }, null, 1); s([{ a: { b: { c: [1, { d: 2 }] } } }], null, '\t');
s({ 1: 'a', b: 2, 'x y': 3, '': 4, '-': 5 }, null, 2); s([true, false, null, 0, -1, 1.5, 's'], null, 2); s([], null, 2); s({}, null, 2); s([]); s({}); s([[]]); s([{}]); s({ a: {} }); s({ a: [] }); s('s', null, 2); s(5, null, 2); s(null, null, 2);
s({ a: [undefined, 1], b: { c: undefined }, d: [() => 1] }, null, 2); s({ a: [undefined], b: { c: undefined } });

console.log('# stringify: anchors');
{
  const o = { x: 1 }, q = { x: 2 }, arr = [1], e = {}, ea = [], pp = { y: o }, d = new Date(0), str = new String('s');
  const self = {}; self.self = self;
  const loop = []; loop.push(loop);
  for (const space of [undefined, 2]) {
    s({ a: o, b: o }, null, space); s([arr, arr, arr], null, space); s(self, null, space); s(loop, null, space);
    s({ 'a b': o, 1: pp, c: pp, d: [o, pp] }, null, space); s([e, e], null, space); s({ a: ea, b: ea }, null, space);
    s({ a: { b: o }, b: o, c: { b: o } }, null, space); s({ a: [o], a2: [o] }, null, space); s({ 'é': o, z: o }, null, space); s({ 'a.b': o, z: o }, null, space);
    s({ a: o, b: { a: q }, c: q, d: o }, null, space); s([{ k: o }, { k: o }], null, space); s([str, str], null, space); s([d, d], null, space);
    s({ root: o, r2: o, self }, null, space); s([[o, q], [o, q], { item0: q }], null, space);
  }
}

console.log('# round trip');
{
  const v = { name: 'pechka', list: [1, 2.5, 'three', null, true, { nested: ['x', { y: 'z: w' }] }], empty: [{}, []], text: 'line 1\nline 2', 'key with: colon': '#no comment', num: '123', bool: 'true', off: 'off' };
  for (const space of [undefined, 2, 7]) console.log(JSON.stringify(Y.parse(Y.stringify(v, null, space))) === JSON.stringify(v));
  console.log(Object.keys(Y).sort().join(','), typeof Y.parse, typeof Y.stringify, Y.parse.length, Y.stringify.length);
}
