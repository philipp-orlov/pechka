// What the tokenizer gives the handlers for documents made from a fixed seed: as one string, and as a body that arrives
// one byte and three bytes at a time. The output is the input, byte for byte.

const J = JSON.stringify;
function logger(log) {
  return new HTMLRewriter().on('*', {
    element(e) { log('E ' + e.tagName + ' ' + J([...e.attributes]) + ' ns=' + e.namespaceURI.split('/').pop() + (e.selfClosing ? ' SC' : '') + (e.canHaveContent ? '' : ' NOCONTENT')); try { e.onEndTag(t => log('/E ' + t.name)); } catch (x) { log('  onEndTag: ' + x.message) } },
    text(t) { log('T ' + J(t.text) + (t.lastInTextNode ? ' LAST' : '')) },
    comments(c) { log('C ' + J(c.text)) },
  }).onDocument({
    doctype(d) { log('D ' + J([d.name, d.publicId, d.systemId])) },
    text(t) { log('dT ' + J(t.text) + (t.lastInTextNode ? ' LAST' : '')) },
    comments(c) { log('dC ' + J(c.text)) },
    end(e) { log('END') },
  });
}
function run(html) {
  const lines = [];
  let out;
  try { out = logger(l => lines.push(l)).transform(html); } catch (e) { out = 'THROW ' + e.name + ': ' + e.message; }
  console.log('=== ' + J(html)); for (const l of lines) console.log(l); console.log('=> ' + J(out));
}
async function runBytes(html, size = 1) {
  const lines = [];
  const bytes = typeof html === 'string' ? new TextEncoder().encode(html) : html;
  const stream = new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); c.close(); } });
  let out;
  try { out = new Uint8Array(await logger(l => lines.push(l)).transform(new Response(stream)).arrayBuffer()); out = Buffer.from(out).toString('latin1'); } catch (e) { out = 'THROW ' + e.name + ': ' + e.message; }
  console.log('=== bytes ' + size + ' ' + J(Buffer.from(bytes).toString('latin1'))); for (const l of lines) console.log(l); console.log('=> ' + J(out));
}


function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const pieces = ['<', '>', '/', '</', '<!', '<!--', '-->', '--', '-', '!', '<p>', '</p>', '<b ', 'a', 'x y', ' ', '\n', '=', '"', "'", 'a=b', ' c="d e"', " f='g'", '<script>', '</script>', '<SCRIPT ', '</ScRiPt >', '<style>', '</style>', '<title>', '</title>', '<textarea>', '</textarea>', '<svg>', '</svg>', '<math>', '</math>', '<![CDATA[', ']]>', ']', '<!DOCTYPE html>', '<!doctype', '<?', '?>', '<br>', '<br/>', '<img src=x />', '<div>', '</div>', '<li>', '<ul>', '</ul>', '&amp;', '\xe9', '<title/>', '<foreignObject>', '</foreignObject>', '<mi>', '</mi>', '<desc>', '<plaintext>', '<xmp>', '</xmp>', '<a href="x>y">', '<i/>', 'script', 'ipt>', '<scr', '</', '</ ', '<p ', '<p/', '<1', '<a<b', '\t', '/>', '<noscript>', '</noscript>', '<iframe>', '</iframe>', '<select>', '<option>', '<table>', '<td>', '<font color=x>', '<annotation-xml encoding="text/html">', '</annotation-xml>', '--!>', '<!-->', '<!--->', '</br>', '</p >', '<!-', '<!d', '<![', '<![CDATA', 'PUBLIC "a" "b"', '<!DOCTYPE'];
function gen(r, n, set = pieces) { let s = ''; for (let i = 0; i < n; i++) s += set[Math.floor(r() * set.length)]; return s; }

{
for (const h of [
 '<!DOCTYPE html><html><head><title>a &amp; <b>x</b></title></head><body><p class="a b" id=x data-y=\'q\' hidden>Hello &amp; <b>bold</b> text</p><br><img src=a.png/><hr/></body></html>',
 '<p>a<p>b</p>c</p>d',
 '<ul><li>a<li>b</ul>',
 '<div/>x</div>',
 '<svg><circle r=1 /><title>t<b>x</b></title><![CDATA[ a<b ]]><foreignObject><p>hi</p><![CDATA[x]]></foreignObject></svg><![CDATA[y]]>',
 '<math><mi>x</mi><annotation-xml encoding="text/html"><p>q</p></annotation-xml><style>a<b></style></math>',
 '<script>if (a<b) { x = "</scr" + "ipt>"; } <!-- <script> </script> --> </script>after',
 '<style>p > a { }</style><textarea><b>x</b>&amp;</textarea><xmp><i></xmp><iframe><a></iframe><noembed><a></noembed><noframes><a></noframes><noscript><a>x</a></noscript>',
 '<plaintext><b>x</b></plaintext>',
 '<!-- c1 --><!--><!---><!----><!-- a -- b --><!-- a --!>x<!x><?php x ?></ x><//><!doctype><!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd">',
 'a < b <3 <a<b> </> <1> <\xe9> </\xe9>',
 '<p a=1 a=2 A=3 b = "x" c= d e=\'f"g\' / h=>t</p >',
 '<P CLASS=X>t</P><DiV>u</dIv>',
 '<p>unclosed <b>bold',
 'text<p attr="unterminated',
 'text<!-- unterminated',
 'text<p',
 'text</p',
 'text<',
 'text</',
 'text<!',
 '<script>unterminated',
 '<title>unterminated',
 '<a></b></a></c>',
 '<br>x</br>y',
 '<p></p></p>',
 '<input value="a&quot;b" disabled=""><col><embed><wbr>',
 '<table><tr><td>x</table>',
 '<select><option>a<option>b</select>',
 '<template><p>x</p></template>',
 '\xe9\u{1F600}<p t="\xe9">\xe9</p>',
 '<a\thref=x\n\ttitle="y"\r\n>z</a\n>',
 '<a/b/c=d>',
 '<a b="1"c="2">',
 '<a =b ==c>',
 '<a "b" \'c\'>',
 '<textarea>\n<p></textarea></TEXTAREA>',
 '<script></SCRIPT ><script></script x="y">z',
 '<title>a</titlex></title >b',
 '<svg><script>a<b></script><p>x</p></svg>',
 '<svg><title><p>x</p></title><desc><p>y</p></desc><style>p<a></style><textarea><b></textarea></svg>',
 '<svg><p>break out</p><circle/></svg>',
 '<math><mtext><b>x</b></mtext><mglyph/><b>y</b></math>',
 '<![CDATA[x]]>',
 '<a><!--[if IE]><b><![endif]--></a>',
 '<body><frameset><frame></frameset>',
 '<image><menuitem><keygen><basefont><bgsound><param><source><track><area><base><link><meta><command>',
 '<pre>\n\nx</pre><listing>\nx</listing>',
 '<a b=c/>x<a b="c"/>',
 '<a b= >',
 '<a b=>',
 '<a b',
 '<a b=',
 '<a b="',
 '<!---->x<!-- -- -->y<!--->z-->',
 '<!DOCTYPE><!DOCTYPE  HTML  SYSTEM "x"><!doctype html public \'p\'>',
 '&amp;&lt;&#x41;&bogus;&',
 '\0<p\0q a\0="\0">\0</p>',
]) run(h);
}
{

function chunks(html) { const c = []; new HTMLRewriter().on('script', { text(t) { c.push(t.text + (t.lastInTextNode ? '$' : '')) } }).transform('<script>' + html); return c.join('|'); }
async function chunksN(html, n) { const c = []; const b = new TextEncoder().encode('<script>' + html); await new HTMLRewriter().on('script', { text(t) { c.push(t.text + (t.lastInTextNode ? '$' : '')) } }).transform(new Response(new ReadableStream({ start(k) { for (let i = 0; i < b.length; i += n) k.enqueue(b.slice(i, i + n)); k.close() } }))).text(); return c.join('|'); }
async function show(h) { console.log(JSON.stringify(h)); console.log('   s: ' + chunks(h)); console.log('   1: ' + await chunksN(h, 1)); console.log('   2: ' + await chunksN(h, 2)); console.log('   3: ' + await chunksN(h, 3)); }

for (const h of ['a<b', 'a<!b', 'a<!-b', 'a<!--b', 'a<!--b<c', 'a<!--b<c>d', 'a<!--b</c>d', 'a<!--b<script>d', 'a<!--b<script>d</script>e', 'a<!--b<script>d<e>f', 'a<!--b<script>d</e>f', 'a<!--b-->c', 'a<!--b<script>d-->e', 'a<!--b</script>c', 'a<!--b<scriptx>d</script>e', 'a<!--b<script', 'a<!--b< c', 'a<!--b</ c', 'a<!--b<script>d</scriptx>e</script>f</script>g', 'a<!-->b', 'a<!--->b', 'a<!--b--c->d-->e', 'a<!--<textarea>--</a>]]>', 'a<!--</script>', '<!--!-!< <script>', 'a<!--b<!--c', 'a<!--b<script>d<!--e', 'a<!--b<script>d<script>e', 'a<!--b<SCRIPT/d</sCript e', 'ab-->cd', 'a</b', 'a</', 'a</scrip>b', 'a</script', 'a</script b']) await show(h);
}
{

function chunks(html) { const c = []; new HTMLRewriter().onDocument({ text(t) { c.push(t.text + (t.lastInTextNode ? '$' : '')) } }).transform(html); return c.join('|'); }
async function chunksN(html, n) { const c = []; const b = new TextEncoder().encode(html); await new HTMLRewriter().onDocument({ text(t) { c.push(t.text + (t.lastInTextNode ? '$' : '')) } }).transform(new Response(new ReadableStream({ start(k) { for (let i = 0; i < b.length; i += n) k.enqueue(b.slice(i, i + n)); k.close() } }))).text(); return c.join('|'); }
async function show(h) { console.log(JSON.stringify(h)); console.log('   s: ' + chunks(h)); console.log('   1: ' + await chunksN(h, 1)); console.log('   2: ' + await chunksN(h, 2)); console.log('   3: ' + await chunksN(h, 3)); }

for (const h of ['<svg>a<![CDATA[b]]>c</svg>', '<svg><![CDATA[]]>c', '<svg><![CDATA[b]]]>c', '<svg><![CDATA[b]]', '<svg><![CDATA[b]', '<svg><![CDATA[b]]x]>]]>y', '<svg>a<![CDATA[', '<svg>a<![CDAT', '<svg><![CDATA[a]]><![CDATA[b]]>', '<svg><![CDATA[a]] >b]]>c', 'a<b>c</b>d', 'ab&amp;cd<title>x&y</title>', '<title>a<b</title>', '<textarea>a</b</textarea>c', '<style>a</style x>b', '<xmp>a<!--b--></xmp>', '<plaintext>a<b>c', 'a<!--b-->c', 'ab<', 'ab</', 'ab<!', 'ab<!-', 'ab<a', 'ab</a', 'ab<?', 'a\u{e9}b\u{1F600}c']) await show(h);
}
{
const enc = new TextEncoder();
const one = (s, n) => new Response(new ReadableStream({ start(c) { const b = enc.encode(s); for (let i = 0; i < b.length; i += n) c.enqueue(b.slice(i, i + n)); c.close() } }));
const t = async (html, sel, n) => { const seen = []; const out = await new HTMLRewriter().on(sel, { element(e) { seen.push(e.tagName + ':' + e.namespaceURI.slice(-4)) } }).transform(one(html, n)).text(); console.log(JSON.stringify(html), sel, n, seen.join(',')); };
for (const n of [1, 2, 3, 100]) {
  await t('<svg><title>t</title>', 'title', n);
  await t('<svg><!--c--><title>t</title>', 'title', n);
  await t('<svg></li><title>t</title>', 'title', n);
  await t('<svg><!--c--></li><title>t</title>', 'title', n);
  await t('<svg><!--c--></li><title>t</title>', '*', n);
  await t('<i/><svg><!--c--></li><title>t</title><img src=a />', 'title', n);
  await t('<svg><a></a><title>t</title><p></p>', 'title', n);
  await t('<svg><a></a><title>t</title><p></p>', 'p', n);
  await t('<svg><desc>t</desc><b></b><title></title>', 'b', n);
  await t('<math><mi>t</mi><b></b><title></title>', 'b', n);
  await t('<div><title>t</title><b></b></div>', 'b', n);
  await t('<svg><title>t</title><b></b>', 'b', n);
  await t('<svg></svg><title>t<b></b></title><b></b>', 'b', n);
  await t('<svg><foreignObject><title>t<b></b></title></foreignObject><b></b>', 'b', n);
}
}
{
const t = (html, sel = '*') => { const seen = []; const out = new HTMLRewriter().on(sel, { element(e) { seen.push(e.tagName + ':' + e.namespaceURI.slice(-4).replace('/','')) } }).transform(html); console.log(JSON.stringify(html), sel, '->', seen.join(' ')); };
const tt = (html) => { const seen = []; const out = new HTMLRewriter().on('*', { element(e) { seen.push(e.tagName + ':' + e.namespaceURI.slice(-4).replace('/','')) }, text(x) { if (x.text) seen.push(JSON.stringify(x.text)) } }).transform(html); console.log(JSON.stringify(html), 'LEX ->', seen.join(' ')); };
for (const h of ['<svg></a><title><b></b></title><i></i>', '<svg><a/><title><b></b></title><i></i>', '<svg></a><style><b></b></style><i></i>', '<svg></a><script><b></b></script><i></i>', '<svg></a><textarea><b></b></textarea><i></i>', '<svg></a><g><b></b></g><i></i>', '<svg></a><desc><b></b></desc><i></i>', '<svg></svg><title><b></b></title><i></i>', '<svg></a><foreignObject><title><b></b></title></foreignObject><i></i>', '<math></a><title><b></b></title><i></i>', '<math></a><mi><b></b></mi><i></i>', '</a><title><b></b></title><i></i>', '<svg><g></g><title><b></b></title><i></i>', '<svg><g></g><x></x><title><b></b></title><i></i>', '<svg><g></g>text<title><b></b></title><i></i>', '<svg><g></g><!--c--><title><b></b></title><i></i>', '<svg></a><title></title><title><b></b></title>', '<svg></a><xmp><b></b></xmp><i></i>', '<svg></a><plaintext><b></b>', '<svg></a><iframe><b></b></iframe><i></i>', '<svg><title><b></b></title></a><title><b></b></title><i></i>', '<svg></a><p><title><b></b></title></p><i></i>', '<div><svg></a></svg><title><b></b></title><i></i>', '<svg></a><TITLE><b></b></TITLE><i></i>', '<svg></a><title a=b><b></b></title><i></i>', '<svg></a><title/><b></b><i></i>']) { t(h); tt(h); }
}
{
const t = (html, sel = '*', doc) => { const seen = []; const r = new HTMLRewriter().on(sel, { element(e) { seen.push(e.tagName + ':' + e.namespaceURI.slice(-4).replace('/','') + (e.canHaveContent ? '' : '!')) } }); if (doc) r.onDocument(doc); r.transform(html); console.log(JSON.stringify(html), sel, doc ? Object.keys(doc)[0] : '', '->', seen.join(' ')); };
t('<svg></a><title><g/></title><g/>');
t('<svg></a><title><g/></title><g/>', 'g');
t('<svg><title><g/></title><g/>', 'g');
t('<svg></a><title><g/></title><g/>', '*', { doctype() {} });
t('<svg></a><title><g/></title><g/>', '*', { end() {} });
t('<svg></a><title><g/></title><g/>', '*', { text() {} });
t('<svg></a><title><g/></title><g/>', '*', { comments() {} });
t('<svg></a><font color=x><g/></font><g/>');
t('<svg></a><font><g/></font><g/>');
t('<math></a><annotation-xml encoding="text/html"><g/></annotation-xml><g/>');
t('<math></a><annotation-xml><g/></annotation-xml><g/>');
t('<math></a><mo><g/></mo><g/>');
t('<svg></a><foreignObject><g/></foreignObject><g/>');
t('<svg></a><svg><g/></svg><g/>');
t('<svg></a><math><g/></math><g/>');
t('<svg></a><p><g/></p><g/>');
t('<svg></a><br><g/>');
t('<svg></svg></a><svg><g/></svg>');
t('<div></div><svg><title><g/></title></svg>');
t('<svg><g></g><title><g/></title>', 'title');
t('<svg><g></g><title class=x><g/></title>', '.x');
t('<svg><g></g><title class=x><g/></title>', 'svg > title');
t('<svg><g></g><title class=x><g/></title>', 'svg title[class]');
t('<p></p><svg><title><g/></title></svg>');
t('<svg><p></p><title><g/></title>');
t('<svg><g></g><desc></desc><title><g/></title>');
t('<svg><g></g><title></title><g></g><desc><g/></desc>');
}
{
const t = (html, regs) => { const seen = []; const r = new HTMLRewriter(); for (const [sel, kind] of regs) r.on(sel, kind === 'e' ? { element(e) { seen.push(e.tagName) } } : kind === 't' ? { text(x) {} } : kind === 'c' ? { comments() {} } : kind === 'end' ? { element(e) { seen.push(e.tagName); e.onEndTag(() => {}) } } : kind === 'app' ? { element(e) { seen.push(e.tagName); e.append('x') } } : { element(e) { seen.push(e.tagName); e.setAttribute('q', '1') } }); r.transform(html); console.log(JSON.stringify(html), JSON.stringify(regs), '->', seen.join(' ')); };
t('<svg><g>x</g><title></title>', [['title', 'e'], ['g', 't']]);
t('<svg><g>x</g><title></title>', [['title', 'e'], ['g', 'c']]);
t('<svg><g>x</g><title></title>', [['title', 'e'], ['g', 'end']]);
t('<svg><g>x</g><title></title>', [['title', 'e'], ['g', 'app']]);
t('<svg><g>x</g><title></title>', [['title', 'e'], ['g', 'attr']]);
t('<svg><g>x</g><title></title>', [['title', 'e'], ['g', 'e']]);
t('<svg><g><a></a></g><title></title>', [['title', 'e'], ['g', 't']]);
t('<svg><g><a></a></g><title></title>', [['title', 'e'], ['a', 't']]);
t('<svg><g><a></a></g><title></title>', [['title', 'e'], ['a', 'end']]);
t('<svg><g><a></a></g><title></title>', [['title', 'e'], ['svg', 't']]);
t('<svg><g><a></a></g><title></title>', [['title', 'e'], ['svg', 'end']]);
t('<svg><g><a></g><title></title>', [['title', 'e'], ['a', 'end']]);
t('<svg><g><a></g><title></title>', [['title', 'e'], ['g', 'end']]);
t('<svg></a></b><title></title><desc></desc><a></a><desc></desc>', [['title', 'e'], ['desc', 'e']]);
t('<svg></a><title></title></svg><svg></a><desc></desc>', [['title', 'e'], ['desc', 'e']]);
t('<svg></a><!DOCTYPE x><title></title>', [['title', 'e']]);
t('<svg></a></><title></title>', [['title', 'e']]);
t('<svg></a><title></title><b></b>', [['svg > *', 'e']]);
t('<svg></a><title><i></i><b></b></title><b></b>', [['b:nth-child(2)', 'e'], ['svg > i', 'e'], ['title i', 'e']]);
t('<title><svg></a><title><i></i></title><b></b>', [['*', 'end']]);
}
{
  const r = rng(5);
  const docs = [];
  for (let i = 0; i < 150; i++) docs.push(gen(r, 1 + Math.floor(r() * 20)));
  for (const h of docs) run(h);
  for (const h of docs) await runBytes(h, 1);
  for (const h of docs.slice(0, 60)) await runBytes(h, 3);
}
