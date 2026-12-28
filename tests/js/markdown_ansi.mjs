// Bun.markdown.ansi: every construct, with and without its options. The output is shown as JSON, so that each byte counts.
const docs = [
 "- a\n  1. b\n     - [x] c\n\n       para **bold `code` *em***\n  2. d\n\n> - q *a*\n>   ```ts\n>   type X = string;\n>   ```\n> 1. z",
 "# T\n\nText with [a link](https://example.com/path) and ![image](pic.png) and `code span` plus ~~old~~ words that go on and on until the line is full enough to wrap around the edge.\n\n| Name | Value | Note |\n|:-----|------:|:----:|\n| alpha | 1 | first |\n| beta | 22 | second one is longer |\n\n***\n\n1. one\n2. two\n   - nested with a long line of text that will need to wrap when the columns are few\n3. three",
 "| h |\n|-|\n| b aaaaaaaaaaaa |\n| bbbbbbb aaaaaaaaaaaa |\n| bb cc aaaaaaaaa dd |\n| **bb cc dd ee** |",
 "aa [bbbb cccc dddd eeee ffff](u) g\n\n**bold [link text long long long](u) x**\n\naaaa bbbb cccc dd <http://ex.com>\n\n![alt text that is long enough to wrap](u.png) t",
 "bbbbbbbbbbbbbbbbbb aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
 "bbbbbbbbbbbbbbbb aaaaaaaaaaaaaaaaaaaa",
 "aaaa `cc cc cc cc cc cc cc cc cc cc` d",
 "*aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa* b",
 "Setext\n======\n\nSub\n---\n\n\\*not em\\* &amp; &#35; text<br/>more",
 "- a\n- b\n\n1. c\n2. d\n\n- [ ] e",
 "> a\n> b\n>\n> c\n\n> d",
 "~~~python\nprint(\"x\")\n~~~\n\n```TS\nlet x: number = 1;\n```"
];
const options = [undefined, { columns: 20 }, { colors: false }, { colors: false, columns: 24 }, { light: true, hyperlinks: true }, { columns: 0, kittyGraphics: true }];
for (const o of options) {
    console.log('==', JSON.stringify(o));
    for (const d of docs) console.log(JSON.stringify(Bun.markdown.ansi(d, o)));
}
// Many small documents: one hash for each set of options.
const small = ["# H1","## H2","### H3","#### H4","##### H5","###### H6","*em* **strong** ~~del~~ `code`","[link](http://x.y \"t\")","![img](a.png \"t\")","<http://auto.link>","www.example.com and https://ex.com","---","> quote\n> more","- [ ] todo\n- [x] done","```\ncode\n```","    indented","| a | b |\n|---|:-:|\n| 1 | 2 |","line1  \nline2","<b>html</b>","<div>block</div>","","&amp; &lt;","- a\n  - b\n    - c\n      - d\n- e","9. a\n10. b\n11. c","- a\n\n- b\n\n  para2\n- c","- a\n\n  ```\n  code\n  ```\n- b","> # h\n> - a\n> - b\n>\n> > nested\n> > q2","# *em* `code` [l](u) long heading","<!-- c -->\n\ntext\n\n<div>\n*x*\n</div>\n\nafter","a <br> b &copy; \\* <span class=\"x\">y</span>","***both*** **a *b* c** ~~**x**~~ `` a`b ``","[*em* link](http://x) [ref][r]\n\n[r]: http://ref.example \"T\"","![a *b*](x.png) text ![](y.png)","foo@bar.com <foo@bar.com> http://x.y/z?a=1.","```js\n// comment\n/* block */ let x = \"str\" + 's2' + `tpl ${a+1} end`;\n```","```ts\nfunction foo(a, b) { return a.b(c) => {}; }\nclass A extends B { static #x = 1.5e3; async *m() { await this.y; yield null; } }\nif (a === true || !b && c != undefined) { for (const k of o) throw new Error(`x`); }\nimport x from \"y\"; export default 0x1F; var r = /re+g/gi; a?.b ?? c; x++; typeof x; void 0; delete a[0]; 1n; NaN; Infinity\ntype A = { a: string; b?: number }; interface I<T> extends J { }\nconst x: A = <any>y as unknown; enum E { A } declare module \"x\"; abstract class Q { private readonly z!: bigint }\nnew Foo() new a.B() `a ${`b ${c} d`} e` f 0xabcdef 1e-3 1_000 .5 import {a as b} from y; type = Foo; a.b().c().d\n```","```jsx\nconst e = <div a=\"b\">{x}</div>\n```","```json\n{\"a\": 1}\n```","```js\n/* a\nb */ let x = `t\n${y} z`; \"s\nlet\n\tfoo.bar(\"x\")\n```","aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bb cc","aa `bbbb cccc dddd eeee ffff` gggg hhhh","aa [bbbb cccc dddd](http://example.com/long) gggg hhhh","日本語 日本語 日本語 日本語 日本語 日本語","**aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa** b","aaaa bbbb cc**dd**eeeeee ffff","| aaaa bbbb cccc dddd | b |\n|---|--:|\n| 1 | 2 |\n| *x* `y` | [l](u) |\n| only |","1. a\n   - b\n10. c\n    - d\n    1. e","<div>\n  <p>x</p>\n</div>","> ---\n\n- ---\n\n- # head\n- ```\n  c\n  ```\n-\n- x","# ![i](x.png) **b** t","p\n```\nc\n```\n> q\n- l\n---\n| a |\n|-|\n\n<div>\n</div>\n# h"];
for (const o of [...options, { columns: 30 }, { columns: 30.7 }, { columns: -1 }, { columns: '30' }, { hyperlinks: true, colors: false }]) {
    const h = new Bun.CryptoHasher('sha256');
    for (const d of small) h.update(Bun.markdown.ansi(d, o) + '\0');
    console.log(JSON.stringify(o), h.digest('hex'));
}
console.log(Bun.markdown.ansi.name, Bun.markdown.ansi.length, Object.keys(Bun.markdown));
console.log(JSON.stringify(Bun.markdown.ansi(new TextEncoder().encode('# h')) ), JSON.stringify(Bun.markdown.ansi('x', null)), JSON.stringify(Bun.markdown.ansi('x', 1)));
for (const f of [() => Bun.markdown.ansi(), () => Bun.markdown.ansi(1)]) {
    try { f(); } catch (e) { console.log(e.constructor.name, e.code, e.message); }
}
// Wiki links, code that has no line, spaces at the end of HTML, letters beyond ASCII in code.
for (const [s, o] of [['a [[w]] b'], ['a [[w|label *em* x]] b'], ['# h [[w]] x'], ['**b [[w]] c**'], ['aaaa bbbb [[cc dd ee ff gg]] h', { columns: 12 }], ['[[w]]', { colors: false }],
  ['a [[w|l]]', { colors: false }], ['*[[a|**x**]] y*'], ['![[w]]'], ['aaaa [[wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww]] b', { columns: 12 }], ['| a |\n|--|\n| x [[w z]] y |', { columns: 12 }],
  ['```\n```'], ['> ```\na'], ['<div>  \nx  '], ['<!-- \n\n -->'], ['aaaa bbbb \n|', { columns: 10 }], ['aaaa bbbbb \n|', { columns: 10 }], ['_x@y.zz_', { columns: 9 }],
  ...['\u65e51', '\u00e91 a', '\u65e5return', 'new \u65e5(', 'type \u00e9 = 1', '.a\u65e5('].map((c) => ['```js\n' + c + '\n```'])]) console.log(JSON.stringify(Bun.markdown.ansi(s, o)));
