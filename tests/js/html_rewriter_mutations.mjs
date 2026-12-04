// Changes by element, text, comment, end tag and document handlers picked from a fixed seed: as one string, and as a
// body that arrives one byte and three bytes at a time.
const J = JSON.stringify;

function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const pieces = ['<', '>', '/', '</', '<!', '<!--', '-->', '--', '-', '!', '<p>', '</p>', '<b ', 'a', 'x y', ' ', '\n', '=', '"', "'", 'a=b', ' c="d e"', " f='g'", '<script>', '</script>', '<SCRIPT ', '</ScRiPt >', '<style>', '</style>', '<title>', '</title>', '<textarea>', '</textarea>', '<svg>', '</svg>', '<math>', '</math>', '<![CDATA[', ']]>', ']', '<!DOCTYPE html>', '<!doctype', '<?', '?>', '<br>', '<br/>', '<img src=x />', '<div>', '</div>', '<li>', '<ul>', '</ul>', '&amp;', '\xe9', '<title/>', '<foreignObject>', '</foreignObject>', '<mi>', '</mi>', '<desc>', '<plaintext>', '<xmp>', '</xmp>', '<a href="x>y">', '<i/>', 'script', 'ipt>', '<scr', '</', '</ ', '<p ', '<p/', '<1', '<a<b', '\t', '/>', '<noscript>', '</noscript>', '<iframe>', '</iframe>', '<select>', '<option>', '<table>', '<td>', '<font color=x>', '<annotation-xml encoding="text/html">', '</annotation-xml>', '--!>', '<!-->', '<!--->', '</br>', '</p >', '<!-', '<!d', '<![', '<![CDATA', 'PUBLIC "a" "b"', '<!DOCTYPE'];
function gen(r, n, set = pieces) { let s = ''; for (let i = 0; i < n; i++) s += set[Math.floor(r() * set.length)]; return s; }


const htmlSet = ['<div>', '</div>', '<p class="a b">', '</p>', '<b id=x>', '</b>', 'text', ' ', '<br>', '<img src=a />', '<!--c-->', '<ul>', '<li>', '</ul>', '</li>', '<span a=1 b="2" C=\'3\' d>', '</span>', '<svg>', '</svg>', '<g/>', '<script>s<x></script>', '<title>t</title>', '&amp;', '<i/>', '<a href=x>', '</a>', '<P>', '</P >', '<!DOCTYPE html>', '<input disabled>', '\xe9', '<![CDATA[q]]>', '<textarea>', '</textarea>', '<a', '</'];
const sels = ['*', 'p', 'div', 'b', 'li', 'span', 'ul > li', 'div p', '.a', '#x', '[a]', 'li:first-child', 'p:nth-child(2)', 'span, b', ':not(p)', 'svg *', 'br', 'img', 'g', 'script', 'title', 'a', 'i', 'input', 'li:nth-of-type(2)', 'div > *', 'textarea'];
const elOps = [
  (e, r) => e.before('<B' + r + '>'), (e, r) => e.after('<A' + r + '>'), (e, r) => e.prepend('<P' + r + '>'), (e, r) => e.append('<E' + r + '>'),
  (e, r) => e.before('<b' + r + '>', { html: true }), (e, r) => e.after('<a' + r + '>', { html: true }), (e, r) => e.prepend('<p' + r + '>', { html: true }), (e, r) => e.append('<e' + r + '>', { html: true }),
  (e, r) => e.replace('<R' + r + '>'), (e, r) => e.remove(), (e, r) => e.removeAndKeepContent(), (e, r) => e.setInnerContent('<I' + r + '>'), (e, r) => e.setInnerContent('<i' + r + '>', { html: true }),
  (e, r) => e.setAttribute('n' + r, 'v"' + r), (e, r) => e.setAttribute('class', 'z'), (e, r) => e.removeAttribute('class'), (e, r) => e.removeAttribute('a'), (e, r) => { e.tagName = 'T' + r },
  (e, r) => e.onEndTag((t) => { t.before('[eb' + r + ']'); }), (e, r) => e.onEndTag((t) => { t.after('[ea' + r + ']'); t.name = 'N' + r; }), (e, r) => e.onEndTag((t) => { t.remove(); }),
  (e, r, log) => log('el ' + e.tagName + ' removed=' + e.removed + ' can=' + e.canHaveContent + ' sc=' + e.selfClosing + ' ' + J([...e.attributes]) + ' ' + e.getAttribute('class') + ' ' + e.hasAttribute('a')),
];
const textOps = [(t, r) => t.before('{tb' + r + '}'), (t, r) => t.after('{ta' + r + '}'), (t, r) => t.replace('{tr' + r + '}'), (t, r) => t.remove(), (t, r, log) => log('text ' + J(t.text) + ' ' + t.lastInTextNode + ' ' + t.removed), (t, r) => { if (t.lastInTextNode) t.after('{last' + r + '}') }];
const commentOps = [(c, r) => c.before('{cb' + r + '}'), (c, r) => c.after('{ca' + r + '}'), (c, r) => c.replace('{cr' + r + '}'), (c, r) => c.remove(), (c, r) => { c.text = 'new' + r }, (c, r, log) => log('comment ' + J(c.text) + ' ' + c.removed)];
function build(seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const html = gen(r, 2 + Math.floor(r() * 14), htmlSet);
  const lines = [];
  const log = (l) => lines.push(l);
  const rw = new HTMLRewriter();
  const desc = [];
  const nreg = 1 + Math.floor(r() * 3);
  let id = 0;
  for (let k = 0; k < nreg; k++) {
    const sel = pick(sels);
    const h = {};
    const ne = Math.floor(r() * 4), nt = r() < 0.3 ? 1 + Math.floor(r() * 2) : 0, nc = r() < 0.2 ? 1 : 0;
    if (ne) { const ops = []; for (let i = 0; i < ne; i++) ops.push([pick(elOps), ++id]); h.element = (e) => { for (const [op, n] of ops) { try { op(e, n, log) } catch (x) { log('throw ' + x.message) } } }; }
    if (nt) { const ops = []; for (let i = 0; i < nt; i++) ops.push([pick(textOps), ++id]); h.text = (t) => { for (const [op, n] of ops) op(t, n, log) }; }
    if (nc) { const ops = [[pick(commentOps), ++id]]; h.comments = (c) => { for (const [op, n] of ops) op(c, n, log) }; }
    desc.push(sel + ':' + ne + '/' + nt + '/' + nc);
    rw.on(sel, h);
  }
  if (r() < 0.25) { const n = ++id; const op = pick(textOps); rw.onDocument({ text(t) { op(t, n, log) }, end(e) { e.append('<END>') }, doctype(d) { if (n % 2) d.remove() }, comments(c) { if (n % 3 === 0) c.before('{dc}') } }); desc.push('doc'); }
  return { html, rw, lines, desc };
}
function runOne(seed) {
  const { html, rw, lines, desc } = build(seed);
  let out; try { out = rw.transform(html) } catch (e) { out = 'THROW ' + e.message }
  console.log('#' + seed + ' ' + J(html) + ' ' + desc.join(' | ')); for (const l of lines) console.log('  ' + l); console.log('  => ' + J(out));
}
async function runOneBytes(seed, n) {
  const { html, rw, lines, desc } = build(seed);
  const b = new TextEncoder().encode(html);
  let out; try { out = await rw.transform(new Response(new ReadableStream({ start(k) { for (let i = 0; i < b.length; i += n) k.enqueue(b.slice(i, i + n)); k.close() } }))).text() } catch (e) { out = 'THROW ' + e.message }
  console.log('#' + seed + ' ' + J(html) + ' ' + desc.join(' | ')); for (const l of lines) console.log('  ' + l); console.log('  => ' + J(out));
}

{
for (const s of [285, 335]) { const { html, rw, lines, desc } = build(s); const r2 = new HTMLRewriter().on('*', { element(e) { console.log('E', e.tagName, J([...e.attributes])); e.onEndTag?.((t) => console.log('/E', t.name)) }, text(t) { console.log('T', J(t.text)) } }); try { r2.transform(html) } catch (e) { console.log(e.message) } console.log(J(html), desc.join('|'), J(rw.transform(html)), lines); }
}
for (let s = 1; s < 300; s++) runOne(s);
for (let s = 300; s < 500; s++) await runOneBytes(s, 1);
for (let s = 500; s < 600; s++) await runOneBytes(s, 3);
