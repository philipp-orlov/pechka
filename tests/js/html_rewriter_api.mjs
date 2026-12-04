// The shape of HTMLRewriter and of what the handlers get, the arguments and their errors, the start tag as written again.
{
const d = (n, o) => { console.log(n, typeof o); for (const k of Reflect.ownKeys(o)) { const ds = Object.getOwnPropertyDescriptor(o, k); console.log('  ', String(k), ds.get ? 'get' : '', ds.set ? 'set':'', typeof ds.value === 'function' ? 'fn len=' + ds.value.length + ' name=' + ds.value.name : typeof ds.value, ds.enumerable?'E':'', ds.writable?'W':'', ds.configurable?'C':''); } };
d('HTMLRewriter', HTMLRewriter); d('proto', HTMLRewriter.prototype);
console.log(Object.keys(globalThis).includes('HTMLRewriter'), typeof Object.getOwnPropertyDescriptor(globalThis, 'HTMLRewriter').value);
console.log(HTMLRewriter.length, HTMLRewriter.name);
try { HTMLRewriter() } catch (e) { console.log(e.name, e.message, e.code) }
const r = new HTMLRewriter();
console.log(r, Object.prototype.toString.call(r));
console.log(r.on('p', {}) === r, r.onDocument({}) === r);
const seen = {};
const show = (label, o) => { if (seen[label]) return; seen[label]=1; const p = Object.getPrototypeOf(o); d(label + ' own', o); d(label+' proto', p); console.log(label, o, Object.prototype.toString.call(o), p.constructor?.name, Object.getPrototypeOf(p) === Object.prototype); };
const out = new HTMLRewriter().on('*', {
  element(e) { show('Element', e); e.onEndTag(t => show('EndTag', t)); const it = e.attributes; console.log('attrs', it, typeof it, typeof it[Symbol.iterator], it[Symbol.iterator]?.() === it, Object.prototype.toString.call(it)); d('it', it); d('itp', Object.getPrototypeOf(it)); console.log(it.next()); },
  text(t) { show('Text', t) },
  comments(c) { show('Comment', c) },
}).onDocument({ doctype(x) { show('Doctype', x) }, end(x) { show('DocumentEnd', x) }, text(t){ show('DText', t)}, comments(c){ show('DComment', c)} }).transform('<!DOCTYPE html><p a=1 B="2">hi<!--c--></p>');
console.log(typeof out, out);
console.log(typeof globalThis.Element, typeof globalThis.Comment);
}
{
const R = () => new HTMLRewriter().on('p', { element(e) { e.setAttribute('x', '1') } });
const html = '<p>hi</p>';
const t = async (label, f) => { try { let v = f(); const kind = v === null ? 'null' : typeof v !== 'object' ? typeof v : Object.prototype.toString.call(v); console.log(label, '->', kind); if (v instanceof Response) { console.log('  ', v.status, v.statusText, JSON.stringify([...v.headers]), v.url, v.type, v.ok, v.redirected, v.bodyUsed); console.log('  ', JSON.stringify(await v.text())); } else if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) console.log('  ', v.byteLength, JSON.stringify(new TextDecoder().decode(v))); else if (v instanceof Blob) console.log('  blob', v.type, v.size, await v.text()); else console.log('  ', v); } catch (e) { console.log(label, 'THROW', e?.name, e?.message, e?.code, e?.constructor?.name); } };
await t('string', () => R().transform(html));
await t('String obj', () => R().transform(new String(html)));
await t('ArrayBuffer', () => R().transform(new TextEncoder().encode(html).buffer));
await t('Uint8Array', () => R().transform(new TextEncoder().encode(html)));
await t('Buffer', () => R().transform(Buffer.from(html)));
await t('DataView', () => R().transform(new DataView(new TextEncoder().encode(html).buffer)));
await t('SharedArrayBuffer', () => { const s = new SharedArrayBuffer(9); new Uint8Array(s).set(new TextEncoder().encode(html)); return R().transform(s) });
await t('Blob', () => R().transform(new Blob([html], {type:'text/html'})));
const fileName = (process.env.TMPDIR || '/tmp') + '/html_rewriter_api.html';
await Bun.write(fileName, html);
await t('Bun.file', () => R().transform(Bun.file(fileName)));
await t('File', () => R().transform(new File([html], 'a.html')));
await t('Response', () => R().transform(new Response(html, { status: 201, statusText: 'Yo', headers: { 'content-length': '9', 'content-type': 'text/html', 'x-a': 'b', 'content-encoding': 'identity', etag: 'x' } })));
await t('Response blob', () => R().transform(new Response(new Blob([html], {type:'text/x'}))));
await t('Response file', () => R().transform(new Response(Bun.file(fileName))));
await t('Response null', () => R().transform(new Response(null, {status: 204})));
await t('Response empty', () => R().transform(new Response('')));
await t('Response stream', () => R().transform(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('<p>h')); c.enqueue(new TextEncoder().encode('i</p>')); c.close(); } }))));
await t('Request', () => R().transform(new Request('http://x/', {method:'POST', body: html})));
await t('ReadableStream', () => R().transform(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('<p>h')); c.close(); } })));
await t('number', () => R().transform(5));
await t('undefined', () => R().transform());
await t('null', () => R().transform(null));
await t('symbol', () => R().transform(Symbol('x')));
await t('object', () => R().transform({}));
await t('array', () => R().transform(['<p>']));
await t('bool', () => R().transform(true));
await t('fn', () => R().transform(() => 1));
await t('URLSearchParams', () => R().transform(new URLSearchParams('a=1')));
await t('FormData', () => R().transform(new FormData()));
await t('empty string', () => R().transform(''));
{ const r = new Response(html); const o = R().transform(r); console.log('used', r.bodyUsed, o.bodyUsed, o.body instanceof ReadableStream, o === r); try { await r.text() } catch (e) { console.log(e.name, e.message, e.code) } console.log(await o.text()); }
{ const r = new Response(html); await r.text(); try { R().transform(r) } catch (e) { console.log('used input', e.name, e.message, e.code) } }
{ const r = new Response(html); const o = R().transform(r); console.log(Object.prototype.toString.call(o), await o.arrayBuffer()); }
{ const o = R().transform(new Response(html, {headers: {'content-length': '9'}})); console.log([...o.headers]); const b = await o.bytes(); console.log(b.length); }
{ const rw = R(); console.log(rw.transform('<p>a</p>'), rw.transform('<p>b</p>')); }
// on() argument errors
for (const args of [[], ['p'], ['p', null], ['p', 5], ['p', 'x'], [5, {}], [null, {}], ['', {}], ['p', { element: 5 }], ['p', { text: 'x' }], ['p', {comments: null}], ['p', {element: undefined}], [{toString(){return 'p'}}, {}], ['p', () => {}], ['p', []]]) {
  try { new HTMLRewriter().on(...args); console.log('on ok', args) } catch (e) { console.log('on', args, 'THROW', e.name, e.message, e.code) }
}
for (const args of [[], [null], [5], ['x'], [{ end: 5 }], [{doctype: 'x'}], [{text: {}}], [() => {}]]) {
  try { new HTMLRewriter().onDocument(...args); console.log('onDoc ok', args) } catch (e) { console.log('onDoc', args, 'THROW', e.name, e.message, e.code) }
}
}
{
const J = JSON.stringify;
const t = (label, html, sel, h, doc) => { try { const r = new HTMLRewriter(); if (sel) r.on(sel, h); if (doc) r.onDocument(doc); console.log(label, '=>', J(r.transform(html))); } catch (e) { console.log(label, 'THROW', e?.name, '|', e?.message, '|', e?.code); } };
const tr = (f) => { try { const v = f(); console.log('   ret', typeof v === 'object' ? Object.prototype.toString.call(v) : J(v)); } catch (e) { console.log('   threw', e.name, '|', e.message, '|', e.code); } };
const H = '<div id="a" Class=x>one<b>two</b>three</div>!';
t('before x2', H, 'div', { element(e) { e.before('<1>').before('<2>', {html: true}) } });
t('after x2', H, 'div', { element(e) { e.after('<1>').after('<2>', {html: true}) } });
t('prepend x2', H, 'div', { element(e) { e.prepend('<1>').prepend('<2>', {html: true}) } });
t('append x2', H, 'div', { element(e) { e.append('<1>').append('<2>', {html: true}) } });
t('replace x2', H, 'div', { element(e) { e.replace('<1>').replace('<2>', {html: true}); console.log(e.removed) } });
t('all', H, 'div', { element(e) { e.before('B').after('A').prepend('P').append('E') } });
t('all+replace', H, 'div', { element(e) { e.before('B').after('A').prepend('P').append('E').replace('R') } });
t('all+remove', H, 'div', { element(e) { e.before('B').after('A').prepend('P').append('E').remove(); console.log(e.removed) } });
t('all+removeKeep', H, 'div', { element(e) { e.before('B').after('A').prepend('P').append('E').removeAndKeepContent(); console.log(e.removed) } });
t('all+setInner', H, 'div', { element(e) { e.before('B').after('A').prepend('P').append('E').setInnerContent('<I>&"\'') } });
t('setInner then prepend', H, 'div', { element(e) { e.setInnerContent('I').prepend('P').append('E') } });
t('setInner x2', H, 'div', { element(e) { e.setInnerContent('I').setInnerContent('J', {html:true}) } });
t('remove then replace', H, 'div', { element(e) { e.remove(); e.replace('R'); e.before('B'); } });
t('replace then before/after', H, 'div', { element(e) { e.replace('R'); e.before('B'); e.after('A') } });
t('remove inner handlers', H, '*', { element(e) { console.log('  el', e.tagName, e.removed); if (e.tagName === 'div') e.remove(); else e.before('X') }, text(x) { console.log('  text', J(x.text), x.removed) } });
t('setInner inner handlers', H, '*', { element(e) { console.log('  el', e.tagName); if (e.tagName === 'div') e.setInnerContent('I'); e.onEndTag(t => console.log('  end', t.name)) }, text(x) { console.log('  text', J(x.text), x.removed) } });
t('removeKeep inner', H, 'div', { element(e) { e.removeAndKeepContent(); e.onEndTag(t => { console.log('  end', t.name); t.before('EB'); t.after('EA') }) } });
t('tagName', H, 'div', { element(e) { e.tagName = 'SPAN'; console.log(e.tagName) } });
t('tagName bad', H, 'div', { element(e) { for (const n of ['', 'a b', '1a', 'a>', 'a/', 5, null, 'x-y', 'a\u{e9}', '<a']) tr(() => { e.tagName = n; return e.tagName }) } });
t('attrs', H, 'div', { element(e) { tr(() => e.getAttribute('ID')); tr(() => e.getAttribute('class')); tr(() => e.getAttribute('nope')); tr(() => e.hasAttribute('CLASS')); tr(() => e.hasAttribute('z')); tr(() => e.setAttribute('New', 'v"<>&\'')); tr(() => e.removeAttribute('ID')); tr(() => e.removeAttribute('nope')); } });
t('setAttribute existing', '<a href=x  title = \'t\' Disabled>', 'a', { element(e) { e.setAttribute('TITLE', 'new') } });
t('setAttribute same', '<a href=x  title = \'t\' Disabled>', 'a', { element(e) { e.setAttribute('href', 'x') } });
t('removeAttribute none', '<a href=x  title = \'t\' Disabled>', 'a', { element(e) { e.removeAttribute('zzz') } });
t('removeAttribute', '<A href=x  title = \'t\' Disabled/>', 'a', { element(e) { e.removeAttribute('href') } });
t('remove all attrs', '<A href=x />', 'a', { element(e) { e.removeAttribute('href') } });
t('dup attrs', '<a b=1 b=2 c>', 'a', { element(e) { console.log(e.getAttribute('b')); e.setAttribute('b', '3'); console.log([...e.attributes]) } });
t('dup attrs rm', '<a b=1 b=2 c>', 'a', { element(e) { e.removeAttribute('b'); console.log([...e.attributes]) } });
t('attr arg errors', H, 'div', { element(e) { for (const a of [[], [5], [null], ['a b', 'x'], ['', 'x'], ['a', 5], ['a'], ['a', null], ['a=', 'x'], ['a>', 'x'], ['a"', 'x'], ['a/', 'x'], [{}, 'x'], ['ok', {toString(){return 'ts'}}]]) { tr(() => e.setAttribute(...a)); } for (const a of [[], [5], [null]]) { tr(() => e.getAttribute(...a)); tr(() => e.hasAttribute(...a)); tr(() => e.removeAttribute(...a)); } } });
t('content arg errors', H, 'div', { element(e) { for (const a of [[], [5], [null], [undefined], [{}], ['x', null], ['x', 5], ['x', {html: 1}], ['x', {html: 'yes'}], ['x', {html: 0}], [{toString(){return 'ts'}}], [new String('S')], [['a','b']], [true]]) { tr(() => e.before(...a)); } tr(() => e.setInnerContent()); tr(() => e.replace()); tr(() => e.onEndTag()); tr(() => e.onEndTag(5)); tr(() => e.onEndTag(() => {}) ) } });
t('void ops', '<br>x', 'br', { element(e) { tr(() => e.prepend('P')); tr(() => e.append('A')); tr(() => e.setInnerContent('I')); tr(() => e.removeAndKeepContent()); tr(() => e.before('B')); tr(() => e.after('F')); } });
t('void replace', '<br>x', 'br', { element(e) { e.replace('R') } });
t('void remove', '<br>x', 'br', { element(e) { e.remove() } });
t('selfclosing html ops', '<div/>x</div>', 'div', { element(e) { e.prepend('P').append('A') } });
t('svg selfclosing ops', '<svg><g/>x</svg>', 'g', { element(e) { e.prepend('P').append('A'); e.setInnerContent('I'); e.after('F') } });
t('unclosed append', '<p>x', 'p', { element(e) { e.append('A').after('F').prepend('P'); e.onEndTag(() => console.log('never?')) } });
t('unclosed remove', 'a<p>x<b>y', 'p', { element(e) { e.remove() } });
t('unclosed setInner', 'a<p>x<b>y', 'p', { element(e) { e.setInnerContent('I') } });
t('implied close append', '<ul><li>a<li>b</ul>', 'li', { element(e) { e.append('A').after('F'); e.onEndTag(t => { t.before('[' + t.name + ']'); }) } });
t('implied close remove', '<ul><li>a<li>b</ul>z', 'li', { element(e) { e.remove() } });
t('implied close removeKeep', '<ul><li>a<li>b</ul>z', 'li', { element(e) { e.removeAndKeepContent() } });
t('implied close replace', '<ul><li>a<li>b</ul>z', 'li', { element(e) { e.replace('R') } });
t('endtag', H, 'div', { element(e) { e.onEndTag(t => { tr(() => t.before('<b>')); tr(() => t.before('<c>', {html:true})); tr(() => t.after('<a>')); tr(() => t.after('<d>', {html:true})); t.name = 'SPAN'; console.log(t.name); }) } });
t('endtag name bad', H, 'div', { element(e) { e.onEndTag(t => { for (const n of ['', 'a b', 5, 'a>']) tr(() => { t.name = n; return t.name }) }) } });
t('endtag remove', H, 'div', { element(e) { e.onEndTag(t => { t.before('b'); t.after('a'); tr(() => t.remove()); }) } });
t('endtag x2', H, 'div', { element(e) { e.onEndTag(t => console.log('first')); e.onEndTag(t => console.log('second')); } });
t('endtag raw', '<div>x</DIV  >', 'div', { element(e) { e.onEndTag(t => { t.before('b') }) } });
t('endtag raw2', '<div>x</DIV  >', 'div', { element(e) { e.append('q') } });
t('endtag raw3', '<div>x</DIV  >', 'div', { element(e) { e.tagName = 'p' } });
t('endtag raw4', '<DIV  a=b>x</DIV  >', 'div', { element(e) { e.onEndTag(t => { t.name = 'p' }) } });
t('text ops', '<p>hello</p>', 'p', { text(x) { console.log('  ', J(x.text), x.lastInTextNode); if (x.text) { tr(() => x.before('<b>')); tr(() => x.before('<c>', {html: true})); tr(() => x.after('<a>')); tr(() => x.after('<d>', {html: true})); } else { x.before('LB'); x.after('LA') } } });
t('text replace', '<p>hello</p>', 'p', { text(x) { if (x.text) { x.before('B').after('A').replace('<R>'); console.log(x.removed, J(x.text)) } } });
t('text replace last', '<p>hello</p>', 'p', { text(x) { if (x.lastInTextNode) { x.replace('<R>', {html:true}); } } });
t('text remove', '<p>hello</p>', 'p', { text(x) { if (x.text) { x.before('B').after('A').remove(); console.log(x.removed) } } });
t('text remove replace', '<p>hello</p>', 'p', { text(x) { if (x.text) { x.remove(); x.replace('R'); x.replace('S'); x.before('b') } } });
t('comment ops', '<p><!--c--></p>', 'p', { comments(c) { tr(() => c.before('<b>')); tr(() => c.before('<c>', {html:true})); tr(() => c.after('<a>')); tr(() => c.after('<d>', {html:true})); c.text = 'new <text> &'; console.log(c.text) } });
t('comment text bad', '<p><!--c--></p>', 'p', { comments(c) { for (const v of ['a-->b', 'a--b', '-->', 'x--', 'x-', '>', '--!>', 5, null, undefined, '']) tr(() => { c.text = v; return c.text }) } });
t('comment replace', '<p><!--c--></p>', 'p', { comments(c) { c.before('B').after('A').replace('<R>'); console.log(c.removed) } });
t('comment remove', '<p><!--c--></p>', 'p', { comments(c) { c.before('B').after('A').remove(); console.log(c.removed) } });
t('bogus comment set', '<p><?php x?><!x></p>', 'p', { comments(c) { c.text = 'y' } });
t('bogus comment before', '<p><?php x?><!x></p>', 'p', { comments(c) { c.before('y') } });
t('doctype', '<!DOCTYPE html>x', null, null, { doctype(d) { tr(() => d.remove()); console.log(d.removed); } });
t('end', '<p>x', null, null, { end(e) { tr(() => e.append('<a>')); tr(() => e.append('<b>', {html: true})); tr(() => e.append()); tr(() => e.append(5)) } });
t('doc text', 'a<p>b</p>', null, null, { text(x) { if (x.text) x.replace('[' + x.text + ']') }, comments(c) {} });
let saved, savedT, savedC, savedEnd, savedD, savedDE, savedIt;
t('save', '<!doctype html><div a=b>t<!--c--></div>', 'div', { element(e) { saved = e; savedIt = e.attributes; e.onEndTag(t => { savedEnd = t }) }, text(x) { savedT ??= x }, comments(c) { savedC = c } }, { doctype(d) { savedD = d }, end(e) { savedDE = e } });
for (const f of [() => saved.tagName, () => saved.attributes, () => saved.getAttribute('a'), () => saved.hasAttribute('a'), () => saved.removed, () => saved.namespaceURI, () => saved.selfClosing, () => saved.canHaveContent, () => saved.before('x'), () => saved.setAttribute('a', 'b'), () => saved.remove(), () => saved.onEndTag(() => {}), () => { saved.tagName = 'x' }, () => savedIt.next(), () => [...savedIt], () => savedT.text, () => savedT.lastInTextNode, () => savedT.removed, () => savedT.before('x'), () => savedT.remove(), () => savedC.text, () => savedC.removed, () => savedC.before('x'), () => { savedC.text = 'x' }, () => savedEnd.name, () => savedEnd.before('x'), () => savedEnd.remove(), () => savedD.name, () => savedD.publicId, () => savedD.removed, () => savedD.remove(), () => savedDE.append('x'), () => console.log(saved, savedT, savedC, savedEnd, savedD, savedDE, savedIt)]) tr(f);
}
{
const t = (html, f, sel = '*') => console.log(JSON.stringify(html), '=>', JSON.stringify(new HTMLRewriter().on(sel, { element: f }).transform(html)));
const set = (e) => e.setAttribute('n', '1');
for (const h of ['<g/>', '<g />', '<g a/>', '<g a />', '<g a=b/>', '<g a=b />', '<g a="b"/>', '<br/>', '<svg><g/></svg>', '<svg><g a/></svg>', '<g/ >', '<g a= />', '<g\n/>', '<G/>', '<g  a  =  b  c/>', '<g a=>', '<g a= >', '<g a=b>', '<g a="b"c>', '<g  >', '<g a b >', "<g a='b' />", '<g / a>', '<g a/b>', '<g a / >']) t(h, set);
for (const h of ['<g/>', '<g a/>', '<g a />', '<g a b/>', '<g a="b"/>', '<g a=b />', '<g a b />']) t(h, (e) => e.removeAttribute('a'));
for (const h of ['<g/>', '<g a/>', '<g a />']) t(h, (e) => { e.tagName = 'h' });
}
{
const ops = { before: e => e.before('B'), after: e => e.after('A'), prepend: e => e.prepend('P'), append: e => e.append('E'), setInner: e => e.setInnerContent('I'), replace: e => e.replace('R'), remove: e => e.remove(), removeKeep: e => e.removeAndKeepContent(), onEndTag: e => e.onEndTag(() => {}), setAttr: e => e.setAttribute('n', '1'), rmAttr: e => e.removeAttribute('zz'), tagName: e => { e.tagName = 'h' }, nothing: e => {} };
for (const html of ['<g/>x', '<g a/>x', '<svg><g/>x</svg>', '<br/>x']) for (const [k, op] of Object.entries(ops)) { let sc; const out = new HTMLRewriter().on('g, br', { element(e) { try { op(e) } catch (x) { sc = 'threw' } sc = sc || e.selfClosing; } }).transform(html); console.log(html, k, sc, JSON.stringify(out)); }
for (const [k, op] of Object.entries(ops)) { let sc; const out = new HTMLRewriter().on('g, br', { element(e) { op(e); e.setAttribute('n', '1'); sc = e.selfClosing; } }).transform('<g/>x'); console.log('+attr', k, sc, JSON.stringify(out)); }
}
