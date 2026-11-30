// Bun.markdown: html, render and react against the output of Bun 1.4.5.
const md = Bun.markdown;
const show = (label, value) => console.log(label + ': ' + JSON.stringify(value));
const attempt = (label, fn) => {
  try {
    show(label, fn());
  } catch (e) {
    console.log(label + ': throws ' + e.name + ': ' + e.message + (e.code ? ' [' + e.code + ']' : ''));
  }
};

console.log('--- api');
show('typeof', typeof md);
show('keys', Object.getOwnPropertyNames(md));
for (const k of ['html', 'ansi', 'render', 'react']) show(k, [typeof md[k], md[k].length, md[k].name]);

console.log('--- blocks');
const blocks = [
  '# One\n## Two ##\n### Three\n#### Four\n##### Five\n###### Six\n####### seven\n#no space\n#\n# #\n   # indented\n    # code',
  'Setext one\n===\n\nSetext two\nmore\n---\n\n===\n\na\n- - -\n',
  'para one\nstill one\n\npara two  \nhard break\\\nagain\n\n   three spaces\n',
  '***\n---\n___\n * * *\n- - -\n**\n--\n',
  '    indented code\n\n    more <b>\n\ttab code\nnot code\n',
  '```js title="x"\nconst a = 1 < 2 && "s";\n```\n\n~~~\ntilde\n```\n~~~\n\n````\nunclosed\n',
  '``` a\\*b&amp;c d\nx\n```\n\n   ```\n   a\n  b\n     c\n```\n',
  '> quote\ncontinued\n> > nested\n>\n> # heading\n\n>no space\n',
  '- a\n- b\n\n* c\n\n* d\n\n+ e\n  f\n\n  g\n+ h\n',
  '1. one\n2. two\n\n7) seven\n8) eight\n\n0. zero\n\n123456789. big\n1234567890. too big\n',
  '- a\n  - b\n    - c\n\n      deep\n  - d\n- e\n\n1. x\n   1. y\n\n      z\n',
  '-\n  later\n-\n\n  not in the item\n- \n- x\n',
  '- a\n\n- \n\nx\n\n10. \n\n1. loose\n',
  'text\n- interrupts\n1. also\n2. not this\n14. nor this\n',
  '- a\n\n      code in item\n\n1.  b\n\n        code\n',
  '<div class="x">\n*not emphasis*\n\n*emphasis*\n</div>\n\n<!-- comment\n\nstill -->\ntext\n\n<?php\n\necho 1; ?>\n\n<pre>\n\nkeep\n</pre>\n\n<span>x</span>\n\n<b>\ntext\n',
  '[a]: /url "title"\n[b]: <with space> (paren)\n[c]:\n  /multi\n  \'line\'\n[d]: /bad "t" x\n\n[a] [b] [c] [d] [A][] [text][a] [none]\n',
  '[r]: /first\n[r]: /second\n\n[r]\n',
  'a\r\nb\rc\n\r\n# crlf\r\n\r\n- x\r\n- y\r\n',
  'tab\tin\ttext\n\n\tcode\ttab\n\n-\titem\n\n>\tquote\n',
  'nul \0 char &#0; and &#xD800; done',
  '',
  '\n\n  \n',
  'no trailing newline',
];
blocks.forEach((s, i) => show('b' + i, md.html(s)));

console.log('--- inlines');
const inlines = [
  '*em* _em_ **strong** __strong__ ***both*** ___both___ **a *b* c** *a **b** c*',
  'a*b*c a_b_c a**b**c a__b__c *a b* * a* _a _ **a ** snake_case_word 2*3*4',
  '*(*a*)* **(**a**)** _(_a_)_ *a**b**c* **a*b*c** ****a**** *a**b',
  '`code` ``a ` b`` ` `` ` `  two  ` `unclosed ```x`` ``` y',
  '`a\nb` and *`*`',
  '[link](/u) [t](/u "title") [e]() [s](<a b>) [p](a(b)c) [q](a\\)b) [n](u \'t\') [m](u (t)) [bad](a b)',
  '[*em* `c` ![i](s)](/u) [a [b](c) d](e) [x](y "a\\"b") [nl](\n/u\n"t"\n)',
  '![alt](/img.png) ![*a* **b** `c` [l](u)](s "t") ![](empty) ![a\nb](s)',
  '<http://a.b/c?d=e&f> <mailto:x@y.z> <x@y.z> <not a link> <a.b> <ftp://x>',
  'a <b>bold</b> <br/> <a href="x">y</a> <!-- c --> <?p?> <![CDATA[x]]> <!DOCTYPE x> <1> < b> </ b>',
  '&amp; &lt; &gt; &quot; &copy; &nbsp;| &#35; &#x41; &#X41; &bogus; &amp &ngE; &#1234567; &#12345678;',
  '\\* \\_ \\\\ \\` \\# \\[ \\] \\( \\) \\! \\& \\< \\a \\\n \\',
  '< > & " \' and "quotes" in text',
  'line one\nline two  \nline three\\\nline four   \n   line five',
  '~~del~~ ~one~ ~~~three~~~ a~~b~~c ~~a~ ~~ a ~~',
  '[x] [ ] [x](y) [a]\\[b] [[c]] ![ ] ] [',
  '**bold *nested _deep_* end** and __under *star* score__',
  '*a `*` b* [a`]`](u) <b a="*">*</b>',
  'emoji 😀 *é* **ü** _日本_ “quotes” a\xa0b',
  '[link with ünï](</path with space/é>) [q](/a?b=c&d=e#f) [pct](/a%20b%zz)',
];
inlines.forEach((s, i) => show('i' + i, md.html(s)));

console.log('--- gfm');
const gfm = [
  '| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n| 4 | 5 |\n| 6 | 7 | 8 | 9 |\nnot a row\n\nafter',
  'a|b\n-|-\n1|2\n\n|x|\n|-|\n\n| h |\n| - - |\n\n|a|b|\n|-|\n',
  '| *em* | `a|b` | a \\| b |\n|---|---|---|\n| [l](u) | **s** | <b>h</b> |',
  'para\n| a |\n|---|\n| b |\n> quote\n\n- | a |\n  |---|\n  | b |\n',
  '|\n|-|\n\nx\n- | y\n',
  '- [x] done\n- [X] also\n- [ ] todo\n- [x]no space\n- [ ]\n-  [x]  spaces\n1. [x] ordered\n\n- [x] loose\n\n  para\n',
  '- [ ] a\n  - [x] b\n\n> - [x] quoted\n\n- \\[x] escaped\n- [xx] not\n- [] not\n',
  '~~strike~~ and ~single~',
  'www.example.com https://example.com x@example.com',
];
gfm.forEach((s, i) => show('g' + i, md.html(s)));

console.log('--- options');
const optionCases = [
  ['| a |\n|---|\n\n- [x] t\n\n~~s~~', { tables: false }],
  ['| a |\n|---|\n\n- [x] t\n\n~~s~~', { tasklists: false }],
  ['| a |\n|---|\n\n- [x] t\n\n~~s~~', { strikethrough: false }],
  ['Visit www.example.com, https://bun.sh/docs?x=1&y=2. Mail a.b+c@example.org! ftp://f.tp/x (http://in.paren/a_b) HTTP://UP.PER', { autolinks: true }],
  ['www.example.com https://example.com x@example.com', { autolinks: { url: true } }],
  ['www.example.com https://example.com x@example.com', { autolinks: { www: true } }],
  ['www.example.com https://example.com x@example.com', { autolinks: { email: true } }],
  ['www.example.com https://example.com x@example.com', { autolinks: false }],
  ['www.example.com https://example.com x@example.com', { autolinks: 1 }],
  ['http://a http://a.b. www.x www. xwww.a.b "www.a.b" (www.a.b) [www.a.b] *www.a.b* **x http://a.b/c y** www.a.b/c?d=(e)&f#g www.a.b/c), a@b a@b.c, a_b@c.d.', { autolinks: true }],
  ['[www.a.b](u) `www.a.b` <www.a.b> www.a.b&amp;x www.a.b<b> www.a.b/~x/%20/a*b', { autolinks: true }],
  ['# Hello World!\n## Hello World!\n### a *b* `c d` [e](f) ![g](h)\n#### Ünï côde_x-y  z\n# \n#\n\nSetext Title\n===\n\nTwo\nlines\n---\n', { headings: true }],
  ['# Hello World!\n## Hello World!\n# x\n# x\n# x-1\n', { headings: { ids: true } }],
  ['# Hello World!\n', { headings: { autolink: true } }],
  ['# Hello World!\n', { headings: { ids: true, autolink: true } }],
  ['# Hello\n', { headings: false }],
  ['# Hello\n', { headings: 1 }],
  ['[[target]] [[target|label *em*]] [[ spaced ]] [[a\nb]] [[]] [[a]b]] ![[img]] [[a|b|c]] [[[x|y]]] [[a]](u)', { wikiLinks: true }],
  ['[[target]]', {}],
  ['#tight\n##also ##\n#\n####### seven\n', { permissiveAtxHeaders: true }],
  ['    not code\n\n- a\n\n      still not\n\n+     [x] task\n', { noIndentedCodeBlocks: true }],
  ['<div>\n*a*\n</div>\n\nx <b>y</b>\n', { noHtmlBlocks: true }],
  ['<div>\n*a*\n</div>\n\nx <b>y</b> <!-- c --> <http://a.b> <x@y.z>\n', { noHtmlSpans: true }],
  ['<script>x</script>\n\n<div><title>a</title><b><iframe></div>\n\na <style> <XMP> </textarea> <plaintext/> <noembed> <noframes> <b> <scripty>\n', { tagFilter: true }],
  ['__u__ $x$ $$y$$ a\nb c   d', { underline: true, latexMath: true, hardSoftBreaks: true, collapseWhitespace: true }],
  ['#a\n\n[[w]] www.a.b\n', { permissive_atx_headers: true, wiki_links: true }],
  ['a', null],
  ['a', 'string'],
  ['a', 5],
];
optionCases.forEach(([s, o], i) => show('o' + i, md.html(s, o)));

console.log('--- input');
const bytes = new TextEncoder().encode('# buf *x*');
attempt('uint8', () => md.html(bytes));
attempt('buffer', () => md.html(Buffer.from('**b**')));
attempt('arraybuffer', () => md.html(bytes.buffer));
attempt('dataview', () => md.html(new DataView(bytes.buffer, 2)));
attempt('subarray', () => md.html(bytes.subarray(2, 5)));
attempt('uint16', () => md.html(new Uint16Array([0x2023, 0x6120])));
attempt('badutf8', () => md.html(new Uint8Array([0x61, 0xff, 0xc3, 0x28, 0x62])));
attempt('lone surrogate', () => md.html(String.fromCharCode(0x61, 0xd800, 0x62)));
attempt('String object', () => md.html(new String('*s*')));
attempt('undefined', () => md.html());
attempt('null', () => md.html(null));
attempt('number', () => md.html(5));
attempt('object', () => md.html({}));
attempt('array', () => md.html(['a']));
attempt('render undefined', () => md.render());
attempt('react undefined', () => md.react());
attempt('ansi undefined', () => md.ansi());

console.log('--- render');
const doc = '# H *e*\n\npara **s** `c  d` ~~d~~ [l](u "t") ![i *m*](s "t2") <b>h</b> &amp; a\\*  \nbr\nsoft\n\n> bq\n\n```js x\ncode\n\n  two\n```\n\n    ind\n\n1. a\n2. b\n   - [x] n\n   - [ ] m\n\n- loose\n\n- items\n\n---\n\n|a|b|\n|:-|-|\n|1|2|\n\n<div>\n  html\n</div>\n\nSetext\n---\nhttps://x.y www.z.w e@f.g [[wiki|label]] <http://auto> <m@x.y> [ref]\n\n[ref]: </r\\*&amp;> \'T\\*\'\n';
const names = ['heading', 'paragraph', 'blockquote', 'code', 'list', 'listItem', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'html', 'strong', 'emphasis', 'link', 'image', 'codespan', 'strikethrough', 'text'];
const tagAll = (log) => {
  const cb = {};
  for (const n of names) {
    cb[n] = function (...args) {
      if (log) console.log('  ' + n + ' ' + args.length + ' ' + JSON.stringify(args) + ' ' + (this === undefined ? 'undefined' : typeof this));
      return n === 'text' ? '{' + args[0] + '}' : '<' + n + (args.length > 1 ? ' ' + JSON.stringify(args[1]) : '') + '>' + args[0] + '</' + n + '>';
    };
  }
  return cb;
};
show('r none', md.render(doc));
show('r empty', md.render(doc, {}));
show('r all', md.render(doc, tagAll(true)));
show('r all options', md.render(doc, tagAll(false), { autolinks: true, headings: true, wikiLinks: true }));
show('r text', md.render('a *b* c\n\n- d', { text: (t) => t.toUpperCase() }));
show('r null', md.render('a *b* c\n\nd', { emphasis: () => null, paragraph: (c) => '[' + c + ']' }));
show('r undefined', md.render('a *b* c\n\nd', { emphasis: () => undefined, paragraph: () => undefined }));
show('r types', md.render('a *b* **c** `d`', { emphasis: () => 5, strong: () => ({ toString() { return 'OBJ'; } }), codespan: (c) => [c, 1], paragraph: (c) => c + '!' }));
show('r not functions', md.render('a *b*', { emphasis: 5, paragraph: 'x', text: null }));
show('r bad callbacks', [md.render('a *b*', null), md.render('a *b*', 5), md.render('a *b*', 'x')]);
show('r docs', md.render('# Title\n\nHello **world**', {
  heading: (children, { level }) => '<h' + level + ' class="title">' + children + '</h' + level + '>',
  paragraph: (children) => '<p>' + children + '</p>',
  strong: (children) => '<b>' + children + '</b>',
}));
show('r autolink', md.render('Visit www.example.com', { link: (children, { href }) => '[' + children + '](' + href + ')', paragraph: (children) => children }, { autolinks: true }));
attempt('r throws', () => md.render('a', { paragraph: () => { throw new RangeError('boo'); } }));
const more = [
  '- a\n- b\n\n3. x\n\n   y\n\n> - q\n>   - r\n>     1. s\n',
  '| a&amp;b | c\\|d |\n|-|:-:|\n|e  f||\n',
  '```\n\ta\n  b\n\n```\n\n\tind\n\n<p>\n\tx\n\n# h #\n',
  '***a** b* [a *b](c) d* ![x *y* `z` [l](u)](y) \\* &copy; a\0b',
  'a  \nb\\\nc\nd `e\nf`',
  '[u]\n\n[u]: /v\ntitle\n===\n',
];
more.forEach((s, i) => show('r' + i, md.render(s, tagAll(false))));

console.log('--- react');
const ser = (e) => JSON.stringify(e, (k, v) => (typeof v === 'symbol' ? v.toString() : typeof v === 'function' ? 'fn:' + v.name : v));
const el = md.react(doc);
show('x keys', [Object.getOwnPropertyNames(el), Object.getOwnPropertyNames(el.props), Object.isFrozen(el), Object.getPrototypeOf(el) === Object.prototype]);
console.log('x doc: ' + ser(el));
console.log('x options: ' + ser(md.react(doc, undefined, { autolinks: true, headings: true, wikiLinks: true })));
console.log('x 18: ' + ser(md.react('a *b*', undefined, { reactVersion: 18 })));
console.log('x 19: ' + ser(md.react('a', undefined, { reactVersion: 19 })));
console.log('x 17: ' + ser(md.react('a', undefined, { reactVersion: 17 })));
console.log('x empty: ' + ser(md.react('')));
console.log('x overrides: ' + ser(md.react('a *b*\n\n# h\n\n![x](y)\n\n---\n\n- [x] t\n\n**s**', { p: function P() {}, em: 'i', h1: class H {}, img: 'I', hr: 5, li: null, strong: undefined })));
console.log('x bad components: ' + ser([md.react('a', 5), md.react('a', null), md.react('a', {}, 5)]));
console.log('x more: ' + ser(md.react('a <b>x</b> &amp;\n\n<div>\nq\n</div>\n\n3. x\n\n4. y\n\n```\n  c\n```\n\n![a\nb](s)\n\n|a|\n|:-:|\n|b|\n')));
