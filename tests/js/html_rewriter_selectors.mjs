// The selectors that lol-html takes, what each matches and the error of each one that it does not take.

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

{
const sels = ['5', 'p,', 'p, div', 'p + a', 'p ~ a', 'p >', '> p', 'p:hover', 'p::before', 'p:last-child', 'p:nth-last-child(1)', 'p:only-child', 'p:empty', 'p:root', ':root', 'p:not(a b)', 'p:not(a, b)', 'p:not(:not(a))', 'p:is(a)', 'p:where(a)', 'p:has(a)', 'p[', 'p[a=]', 'p[a="x" q]', 'p]', '#', '.', 'p..a', 'p#', '*|p', 'svg|p', '|p', 'p:nth-child()', 'p:nth-child(x)', 'p:nth-child(2n+1)', 'p:nth-child(odd)', 'p:nth-child(even)', 'p:nth-child(-n+3)', 'p:nth-child(2 of a)', 'p:last-of-type', 'p:only-of-type', 'p:nth-last-of-type(1)', '   ', ' p ', 'P', 'p:first-child:not(.a)', 'a:link', 'a:visited', ':active', ':checked', ':disabled', ':enabled', ':focus', ':target', ':lang(en)', ':dir(ltr)', 'p!', '@', 'p /* c */ a', 'p:not()', ':not(*)', 'p:FIRST-CHILD', 'p[a=b]', 'p[a=1]', 'p[a="x"s]', 'p[A]', '\\31 a', 'p:nth-child(n)', 'p:nth-child( 2 )', 'p:nth-of-type(3n)', '&', 'p:scope', ':any-link', 'p:read-only', ':host', 'p:nth-col(1)', '::selection', 'p:first-line', 'a|b', '[a|b]', '[*|a]', 'p:not(p > a)', 'p >> a', 'p || a', 'p:matches(a)', ':-moz-any(a)', 'p:not(::before)', 'undefined', '-a', '--a', 'a-b', '_a', 'p:first-child ', 'ö'];
for (const s of sels) { try { new HTMLRewriter().on(s, {}); console.log(JSON.stringify(s), 'ok') } catch (e) { console.log(JSON.stringify(s), 'THROW', e.name, '|', e.message, '|', e.code, e.constructor.name, e instanceof Error, Object.prototype.toString.call(e)); } }
try { new HTMLRewriter().on(5, {}) } catch (e) { console.log(e.message) }
try { new HTMLRewriter().on(undefined, {}) } catch (e) { console.log(e.message) }
try { new HTMLRewriter().on(true, {}) } catch (e) { console.log(e.message) }
try { new HTMLRewriter().on(['p'], {}) } catch (e) { console.log(e.message) }
try { new HTMLRewriter().on({}, {}) } catch (e) { console.log(e.message) }
}
{
const t = (label, html, sel, h, doc) => { try { const r = new HTMLRewriter(); if (sel) r.on(sel, h); if (doc) r.onDocument(doc); console.log(label, '=>', J(r.transform(html))); } catch (e) { console.log(label, 'THROW', e?.name, '|', e?.message, '|', e?.code); } };
for (const h of ['<select><textarea>x</textarea></select>', '<select><script>x</script><style>y</style><title>t</title><xmp>q</xmp><plaintext>', '<select><option><template><script>x</script></template></select>', '<frameset><noframes>x</noframes><script>y</script><style>z</style></frameset>', '<table><textarea>x</textarea><script>y</script></table>', '<template><textarea><b></textarea></template>', '</select><textarea><b></textarea>', '<select></select><textarea><b></textarea>', '<select><select><textarea>', '<frameset></frameset><textarea><b>', '<svg/><title><b>x</b></title>', '<svg><title/><p>x</p><style>a<b></style>', '<math><mi/><b>x</b><style>a<b></style>', '<svg><svg><p>x</p><style>a<i></style></svg><style>b<i></style></svg><style>c<i></style>', '<svg><foreignObject><svg><p>x</p><textarea><i></textarea></svg></foreignObject><a/></svg>', '<svg><font color=red>x</font><font>y</font><a/>', '<svg><desc/><a/><TITLE></TITLE><ForeignObject><textarea><b></textarea></FOREIGNOBJECT><a/>', '<math><annotation-xml encoding="TEXT/HTML"><textarea><b></textarea></annotation-xml><a/><annotation-xml encoding="application/xhtml+xml"><i/></annotation-xml><annotation-xml><i/></annotation-xml></math>', '<math><mo><math><mn><a/></mn><a/></math><a/></mo><a/></math><a/>', '</svg><svg></math><a/></svg><a/>', '<svg></title><a/></svg>', '<svg><title><svg></title><a/>', '<svg><br/><a/>', '<svg><img><a/>', '<div><svg><b></div><a/>']) run(h);
t('remove then append', '<p>x</p>!', 'p', { element(e) { e.remove(); e.append('E'); e.prepend('P'); e.after('A') } });
t('remove + endtag ops', '<p>x</p>!', 'p', { element(e) { e.remove(); e.onEndTag(t => { t.before('b'); t.after('a') }) } });
t('unclosed remove after', '<p>x', 'p', { element(e) { e.before('B'); e.after('A'); e.remove(); } });
t('implied order', '<ul><li id=1>a<li id=2>b</ul>z', 'li', { element(e) { const id = e.getAttribute('id'); e.append('[A' + id + ']').after('[F' + id + ']'); e.onEndTag(t => { console.log('end for', id); t.before('[' + id + ']'); }) } });
t('implied order 2', '<ul><li id=1>a<li id=2>b</ul>z', 'li', { element(e) { const id = e.getAttribute('id'); if (id === '1') e.append('[A' + id + ']'); e.onEndTag(t => { t.before('[' + id + ']'); }) } });
t('implied order 3', '<ul><li id=1>a<li id=2>b</ul>z', 'li', { element(e) { const id = e.getAttribute('id'); if (id === '2') e.append('[A' + id + ']'); e.onEndTag(t => { t.before('[' + id + ']'); }) } });
t('implied only inner removed', '<ul><li id=1>a<li id=2>b</ul>z', 'li', { element(e) { if (e.getAttribute('id') === '2') e.remove() } });
t('implied only outer removed', '<ul><li id=1>a<li id=2>b</ul>z', 'li', { element(e) { if (e.getAttribute('id') === '1') e.removeAndKeepContent() } });
t('implied rename', '<ul><li id=1>a<li id=2>b</ul>z', 'li', { element(e) { e.tagName = 'x' + e.getAttribute('id') } });
t('rename+endtag name', '<p>x</p>', 'p', { element(e) { e.tagName = 'q'; e.onEndTag(t => { console.log(t.name); }) } });
t('rename after onEndTag', '<p>x</p >', 'p', { element(e) { e.onEndTag(t => { console.log(t.name); t.name = 'z' }); e.tagName = 'q'; } });
t('text nested', '<p>a<b>c</b>d</p>e', 'p', { text(x) { if (x.text) x.replace('[' + x.text + ']') }, comments(c) {} });
t('sel list both', '<p class=a>x</p>', 'p, .a', { element(e) { e.before('!') } });
t('nth', '<ul><li>1</li>t<br><li>2</li><!--c--><li>3</li><b>4</b><li>5</li></ul>', 'li:nth-child(2n+1), b:nth-of-type(1), li:nth-of-type(4)', { element(e) { e.setAttribute('m', '') } });
t('first-child root', '<a>1</a><a>2</a>', 'a:first-child', { element(e) { e.setAttribute('m', '') } });
t('case', '<DIV CLASS="Foo" ID="Bar" data-X="Y">x</DIV><svg><linearGradient viewBox=1/></svg>', 'div.Foo#Bar[DATA-x="Y"], lineargradient[viewbox], [class="foo" i]', { element(e) { e.setAttribute('m', '') } });
t('case2', '<DIV CLASS="Foo" ID="Bar">x</DIV><svg><linearGradient/></svg>', 'div.foo, div#bar, linearGradient', { element(e) { e.setAttribute('m', '') } });
t('attr ops', '<a t="a-b c" u="">x</a>', '[t~="c"], [t|="a"], [t^="a-"], [t$=" c"], [t*="b"], [u=""], [u^=""], [u~=""]', { element(e) { e.before('1') } });
t('attr ops neg', '<a t="a-b c" u="">x</a>', '[u^=""], [u$=""], [u*=""], [u~=""], [t~="a-b c"], [t|="a-b"], [t|="b"]', { element(e) { e.before('1') } });
t('not', '<p class=a>1</p><p>2</p><div><p>3</p></div>', 'p:not(.a):not(div p), :not(p):not(div)', { element(e) { e.setAttribute('m', '') } });
t('child', '<div><p><span>1</span></p><span>2</span></div><span>3</span>', 'div > span, div span', { element(e) { e.before('!') } });
t('child2', '<a><b><a><c><b><d>', 'a > b d, a b > d, a > c > d, a > b > c d', { element(e) { e.before('!') } });
}
{
const J = JSON.stringify;
const t = (html, sel) => { try { let n = 0; const out = new HTMLRewriter().on(sel, { element(e) { e.setAttribute('m', String(++n)) } }).transform(html); console.log(J(sel), '=>', out); } catch (e) { console.log(J(sel), 'THROW', e.message); } };
const A = '<DIV CLASS="Foo" ID="Bar" data-X="Y">x</DIV><svg><linearGradient viewBox=1></linearGradient></svg>';
for (const s of ['div.Foo', 'div#Bar', '[DATA-x="Y"]', '[data-x="y"]', '[data-x="y" i]', 'lineargradient[viewbox]', '[class="foo" i]', '[class="foo"i]', '[class=foo i]', '[class="foo" I]', '[class="Foo" s]', 'DIV', 'LINEARGRADIENT', '[CLASS]', '[viewBox]', '[class=Foo]', '[class="foo" i], div', 'a, [class="foo" i]', '[class="foo" i] ', '[ class = "Foo" ]', '[class="Foo"][id]', '[x|=a]', '[x |= a]','[x| =a]', '[x|y=a]']) t(A, s);
const B = '<a t="a-b c" u="" v=" x  y ">x</a>';
for (const s of ['[u^=""]', '[u$=""]', '[u*=""]', '[u~=""]', '[t~="a-b c"]', '[t|="a-b"]', '[t|="b"]', '[u|=""]', '[u=""]', '[t|="a"]', '[t|=""]', '[v~="x"]', '[v~="y"]', '[v~=""]', '[v~=" "]', '[t~="a-b"]', '[t^="A" i]', '[T="a-b c"]']) t(B, s);
const C = '<p class=a>1</p><p>2</p><div><p>3</p><i><p>4</p></i></div><b>5</b>';
for (const s of ['p:not(.a)', 'p:not(div p)', ':not(p)', ':not(p):not(div)', 'p:not(.a):not(div p)', 'p:not(div > p)', 'p:not(.a, div p)', ':not(div) > p', 'div :not(i) p', 'div:not(.x) p', ':not(:not(p))', 'p:not(:first-child)', ':not(p, div, i)', 'p:not(p)', 'div p:not(div > p)', ':not(*)', '*:not(b)']) t(C, s);
const D = '<ul><li>1<li>2</ul><ol><li>3</li><li>4</li><li>5</li></ol>';
for (const s of ['li:nth-child(2)', 'li:first-child', 'li:nth-child(n+2)', 'li:nth-child(-n+2)', 'li:nth-child(2n)', 'li:nth-child(0)', 'li:nth-child(+1)', 'li:nth-child(-1)', 'li:nth-child(0n+1)', 'li:nth-child(1n)', 'li:nth-child(-2n+3)', 'li:nth-child(2N + 1)', 'li:nth-child(ODD)', 'li:nth-child(+n)', 'li:nth-child(- n)', 'li:nth-child(n + 1)', 'li:nth-child(n+ 1)', 'li:nth-child(n +1)', 'li:nth-child(2n1)', 'li:nth-child(1.5)', 'li:nth-child(n-1)', 'li:nth-child(n- 1)', 'li:nth-child(n -1)', 'ol li:first-of-type', ':nth-of-type(2)', 'ol > :nth-child(3)']) t(D, s);
for (const s of ['p 5', 'p >', 'p,,a', ',p', 'p > > a', '[=a]', '[]', '[ ]', '[a', '[a=', '[a="x"', '[a="x" i', '[a~]', '[a!=b]', '[5]', '["a"]', 'p:', 'p::', ':', '::', 'p:not(', 'p:not(a', 'p:nth-child(', 'p:nth-child(2', ':not(a))', 'p)', '(p)', 'p(', '#1', '#-', '#a', '.1', '.-a', '. a', 'p .', 'p#a#b', 'p.a.b', 'a b c > d', 'a>b', 'a> b', 'a >b', '*', '**', '*a', 'a*', 'p:not(a) b', ':not(a):not(b)', 'p:nth-child(2):hover', 'p:hover:not(', 'p:first-child()', 'p:not', ':nth-child', 'P:NOT(A)', 'a\\.b', 'a\\ b', '"a"', "p 'x'", 'p + ', '+ p', '~', 'p ~', '|', '*|', '*|*', '|*', 'a|', 'p[a|=b i]', 'p[a=b I ]', 'p[a = b s ]', 'p[a=b x]', 'p[a=b i x]', 'p[a="b"c]', 'p[a=b,c]', 'p:not(a,)', 'p:not(,a)', 'p:not(a b >)', 'p:not(> a)', ':not(p + a)', ':not(:hover)', ':not(svg|a)', ':not([a|b])', '!', 'p;', 'p{', 'p}', 'p$', 'a/**/b', 'a/*', '/* x */', '\\', 'p\\', '<p>', 'p>', '>', 'p &', 'p & a', 'a\n\tb', 'a\f>\rb', 'é', 'a-', '-', '--', 'a--b', '1a', 'p:nth-child(2)a', 'p:not(a)b', 'p[a]b', 'p.a b', '#a.b[c]:first-child', '.a#b', '[a].b', ':first-child.a', 'p:first-child:first-of-type']) t('<p>x</p>', s);
}
{
const J = JSON.stringify;
const t = (html, sel) => { try { let n = 0; const out = new HTMLRewriter().on(sel, { element(e) { e.setAttribute('m', String(++n)) } }).transform(html); console.log(J(sel), '=>', out); } catch (e) { console.log(J(sel), 'THROW', e.message); } };
const C = '<p class=a>1</p><p>2</p><div class=x><p>3</p><i><p>4</p></i></div><div>5</div><b id=q class="a x">6</b>';
for (const s of [':not(div.x)', ':not(.a.x)', ':not(:not(p)):not(div)', 'p:not(:not(.a))', ':not(:not(:not(p)))', ':not(p + a)', ':not(a ~ p)', ':not(p > *)', ':not(* > p)', 'div:not(p div)', ':not(#q)', ':not([class])', ':not([class~=x])', ':not(:first-child)', ':not(:nth-of-type(2))', ':not(p:first-child)', ':not(*|p)', ':not(|p)', '|p', '*|p', '*|*', '*|*.a', '|*', ':not(p, :not(div))', ':not(:not(div), p)', 'p:not(*)', ':not(.a):not(.x)', ':not(.a, .x)', ':not(div):not(:not(b))', ':not(b:not(.a))', ':not(:not(b).a)']) t(C, s);
for (const s of ['p +', 'p + 5', 'p ~ a b', 'p + a >', ':not(p +)', ':not(+ p)', '[a', '[a ', '[a=b', '[a=b i', '[a=b i ', '[a~', '[a~=', '[', '[ ', 'p:not(a, b', 'p:not(a,', 'p:nth-child(2n', 'p:nth-child(2n+', 'p:nth-child(odd', ':not(:nth-child(2', ':not([a', 'p:first-child(', ':not(p', ':not(p) a', 'a :not(p', '::x', 'p::x', ':x', 'p:x(', 'p:x(y)', '[a|=b', '[A]', '[A=b]', '[a=B]', '[aB~=c]', '[\\41]', '[\\41=b]', 'P.A', '#A']) t('<p a=b>x</p>', s);
}
