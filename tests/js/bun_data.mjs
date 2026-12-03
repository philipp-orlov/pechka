// Bun.Glob, Bun.TOML, Bun.YAML (parse and stringify), and .toml and .yaml files imported as modules.
import toml, { db } from './fixtures/data.toml';
import yaml from './fixtures/data.yaml';
console.log(toml, db, yaml);
const cases = [
  ['*.ts', 'a.ts'], ['*.ts', 'dir/a.ts'], ['*.ts', '.hidden.ts'], ['**/*.ts', 'a.ts'], ['**/*.ts', 'x/y/a.ts'], ['**/*.ts', '.x/a.ts'],
  ['src/**', 'src'], ['src/**', 'src/a/b'], ['src/**/x.js', 'src/x.js'], ['a?c', 'abc'], ['a?c', 'a/c'], ['[abc].js', 'b.js'],
  ['[!abc].js', 'b.js'], ['[a-c].js', 'c.js'], ['{a,b}.js', 'b.js'], ['{a,b/c}.js', 'b/c.js'], ['*.{js,ts}', 'x.ts'], ['\\*.js', '*.js'],
  ['a/**/b', 'a/b'], ['a/**/b', 'a/x/y/b'], ['**', 'anything/deep'], ['*', ''], ['./a.js', 'a.js'], ['a.js', './a.js'], ['**/node_modules/**', 'x/node_modules/y'],
  ['*/', 'a/'], ['a/*', 'a/b/c'], ['{a,{b,c}}', 'c'], ['[[]', '['], ['!a', 'b'],
];
console.log(cases.map(([p, s]) => (new Bun.Glob(p).match(s) ? 'y' : 'n')).join(''));
const fs = require('fs'), path = require('path');
const root = fs.mkdtempSync(path.join(process.platform === 'win32' ? require('os').tmpdir() : '/tmp', 'globt-'));
for (const f of ['a.ts', 'b.js', '.hid.ts', 'src/x.ts', 'src/deep/y.ts', 'src/deep/z.js', '.git/c.ts', 'node_modules/m/i.ts']) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), ''); }
const g = new Bun.Glob('**/*.ts');
console.log([...g.scanSync(root)].sort());
console.log([...g.scanSync({ cwd: root, dot: true })].sort());
console.log([...new Bun.Glob('src/*').scanSync({ cwd: root, onlyFiles: false })].sort());
console.log([...new Bun.Glob('*.ts').scanSync({ cwd: root, absolute: true })].map((p) => p.replace(root, '<root>').split(path.sep).join('/')));
{ const out = []; for await (const f of new Bun.Glob('src/**/*.{ts,js}').scan(root)) out.push(f); console.log(out.sort()); fs.rmSync(root, { recursive: true }); }

const t = Bun.TOML.parse(`
# comment
title = "TOML \\u00e9 \\"x\\""
lit = 'C:\\path'
multi = """
line1
  line2 \\
  joined"""
mlit = '''
raw \\n'''
int = 1_000
hex = 0xff
oct = 0o17
bin = 0b101
neg = -3
flt = 6.02e23
pinf = inf
nan = nan
yes = true
arr = [1, 2, [3, "a"], ]
inl = { x = 1, y.z = "deep" }
"quoted key" = 1
a.b.c = 2
[server]
host = "h"
[server.tls]
on = false
[[items]]
name = "one"
[[items]]
name = "two"
[[items.sub]]
v = 1
`);
console.log(JSON.stringify(t, null, 1).length, t.nan, t.pinf);
console.log(t);
for (const bad of ['a = ', 'a = 1\na = 2', '[x]\n[x]', 'a = "unterminated']) { try { Bun.TOML.parse(bad); console.log('ok?', bad); } catch (e) { console.log(e.name, e.message); } }
console.log(Object.keys(Bun.YAML));
const doc = `
# comment
name: pechka
version: 1.2
count: 42
hex: 0x1f
oct: 0o17
neg: -3
float: 1.5e3
inf: .inf
nan: .nan
yes: true
no: false
also: yes
nothing: null
tilde: ~
empty:
quoted: "a \\"b\\" \\n c"
single: 'it''s'
date: 2001-12-14
list:
  - one
  - two: 2
    three: 3
  - [a, b, {c: d}]
nested:
  deep:
    deeper: value
flow: {x: 1, y: [1, 2]}
literal: |
  line one
  line two
folded: >
  folded
  text

  para
keep: |+
  kept

strip: |-
  stripped
anchor: &a
  k: v
alias: *a
merge:
  <<: *a
  own: 1
multi word key: value with spaces
"quoted key": 1
`;
console.log(Bun.YAML.parse(doc));
console.log(Bun.YAML.parse('a: 1\n---\nb: 2\n'));
console.log(Bun.YAML.parse('- 1\n- 2'), Bun.YAML.parse('plain'), Bun.YAML.parse('123'), Bun.YAML.parse(''));
for (const bad of ['a: [1, 2', 'a: b: c', '  - x\n - y', 'key: "unterminated']) { try { console.log(Bun.YAML.parse(bad)); } catch (e) { console.log(e.name, e.message); } }
if (Bun.YAML.stringify) console.log(Bun.YAML.stringify({ a: 1, b: [1, 'two', { c: true }], s: 'needs: quoting', n: null, e: '', ml: 'x\ny' }, null, 2));
const show = (v, ...a) => console.log(JSON.stringify(Bun.YAML.stringify(v, ...a)));
show({ a: 1, b: { c: [1, { d: 2, e: [] }], f: {} } });
show([1, [2, 3], { a: 1 }, 'x']);
show('plain'); show('yes'); show('1.5'); show(''); show(' lead'); show('a#b'); show('a #b'); show('- x'); show('k: v'); show('null'); show('~'); show('true');
show(42); show(-0); show(1.5); show(Infinity); show(NaN); show(null); show(undefined); show(true);
show({ y: 1, n: 2, yes: 3, on: 4, Off: 5, '': 6, 'a b': 7, '1': 8, 'x:y': 9 });
show({ a: 1 }, null, 4); show([1, 2], null, 0); show({ a: [1] }, null, '\t');
show('multi\nline\n'); show('tab\there'); show('quote"in'); show("apos'in"); show('é ünïcode'); show('\u0001');
show({ date: new Date(0), re: /x/, fn() {}, sym: Symbol('s') });
const o = { x: 1 }; show({ a: o, b: o });
show({ a: 1, b: { c: [1, { d: 2, e: [] }], f: {} }, g: [[1, 2], []], h: 'x' }, null, 2);
show([1, [2, 3], { a: 1, b: 2 }, 'x', []], null, 2);
show({ s: 'multi\nline', t: 'é', u: 'a: b' }, null, 2);
show({ a: { b: { c: 1 } } }, null, 3);
