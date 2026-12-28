// Random documents of the pieces of Markdown: what html, render and react make of them, as a number for each hundred.
let seed = 1;
const next = (n) => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) % n; }, pick = (a) => a[next(a.length)];
const frag = ['# ', '## ', '###### ', '####### ', ' #', ' ##  ', '> ', '>', '- ', '* ', '+ ', '1. ', '2) ', '10. ', '1234567890. ', '  ', '    ', '\t', ' ', '\n', '\n', '\n', '\n\n', '\r\n', '\r', '***', '---', '___', '- - -', '===', '--', '```', '```js\n', '~~~', '~~~ ts x', '`', '``', '*', '**', '***', '_', '__', '~', '~~', '~~~', '[', ']', '![', '](', ')', '[a]', '[a]: /u "t"\n', '[É]: <x y> \'z\'\n', '[é]', '[a][]', '[b][a]', '[[w]]', '[[w|l]]', '![[w]]', '(/u)', '(/u "t")', '(<a b>)', "('", '|', '| a | b |\n', '|---|:-:|\n', '| :-- | --: |\n', '\\|', '\\', '\\*', '\\\n', '&amp;', '&copy;', '&#65;', '&#x1F600;', '&#0;', '&bogus;', '&', '<', '>', '<a href="x">', '</a>', '<div>', '</div>', '<!-- c -->', '<!--', '-->', '<?p ?>', '<script>', '</script>', '<b c=d>', '<b c=\'d\' e/>', '<title>', '<![CDATA[x]]>', '<!X y>', '<https://x.y/z>', '<m@n.o>', 'https://ex.com/a_b?c=d&e=f#g', 'www.ex.com', 'a.b-c@ex.co', 'http://a.b.', '*www.a.b*', '_x@y.zz_', 'word', 'word', 'two words', 'type X = 1;', "const a = `x${b}` // c", 'é', '“', '”', '€', '\u00a0', '\u2028', '日本', '😀', '\ud800', '\0', '- [ ] ', '- [x] ', '[ ]', 'a', 'b', '.', ':', '!', '"', "'", '  \n', '   \n'];
const opts = [undefined, { headings: true }, { autolinks: true }, { autolinks: true, headings: { ids: true } }, { wikiLinks: true }, { tagFilter: true }, { permissiveAtxHeaders: true }, { noIndentedCodeBlocks: true }, { noHtmlBlocks: true, noHtmlSpans: true }, { tables: false, strikethrough: false, tasklists: false }, { wikiLinks: true, autolinks: { url: true, email: true }, tagFilter: true }];
const callbacks = Object.fromEntries(['heading', 'paragraph', 'blockquote', 'code', 'list', 'listItem', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'html', 'strong', 'emphasis', 'link', 'image', 'codespan', 'strikethrough', 'text'].map((k) => [k, (c, m) => `<${k}${m ? JSON.stringify(m) : ''}>${c}</>`]));
let sum = 7;
const add = (s) => { for (let i = 0; i < s.length; i++) sum = (sum * 31 + s.charCodeAt(i)) | 0; };
for (let i = 1; i <= 2000; i++) {
  let s = '';
  for (let k = next(40) + 1; k > 0; k--) s += pick(frag);
  const o = pick(opts);
  add(Bun.markdown.html(s, o));
  add(Bun.markdown.render(s, callbacks, o));
  add(JSON.stringify(Bun.markdown.react(s, undefined, o)));
  if (i % 100 === 0) console.log(i, sum);
}
