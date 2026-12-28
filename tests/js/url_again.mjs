// The same URL read again, and a query written through searchParams: every object stays its own.
const show = (u) => [u.href, u.protocol, u.username, u.password, u.host, u.port, u.pathname, u.search, u.hash, [...u.searchParams].join('|')].join(' , ');
const text = 'https://u:p@h.com:81/a/b?x=1&y=2&x=3#f';
const one = new URL(text), two = new URL(text);
one.pathname = '/other';
one.searchParams.append('z', 'a b&=\u00e9\'()~*!');
one.searchParams.delete('y');
console.log(show(one));
console.log(show(two));
console.log(show(new URL(text)));
console.log(URL.canParse('http://q.r/s'), show(new URL(text)));
try { new URL('not a url'); } catch (e) { console.log(e.code, e.input); }
try { new URL('not a url'); } catch (e) { console.log(e.code, e.input); }
console.log(show(new URL(text)), new URL('/c', text).href, new URL(text).href);
for (const s of ['http://a.b/', 'http://a.b/?', 'http://a.b/#', 'http://a.b/?#', 'http://a.b?q#f', 'data:text/plain,a?q=1#f', 'data:text/plain,a  #f', 'custom://h/p?x', 'custom:/p?x#', 'file:///a/b?c', 'blob:http://a.b/c?d=e#f']) {
    const u = new URL(s), v = new URL(s);
    u.searchParams.set('k', 'v w');
    u.searchParams.append('k', '\ud800');
    const set = show(u);
    u.searchParams.delete('k');
    const gone = show(u);
    for (const k of [...u.searchParams.keys()]) u.searchParams.delete(k);
    console.log(s, '->', set, '->', gone, '->', u.href, u.hash, '->', v.href);
}
const p = new URL('http://a.b/?a=1').searchParams, q = new URL('http://a.b/?a=1').searchParams;
p.set('a', '2');
q.append('b', '3');
console.log(String(p), String(q), String(new URL('http://a.b/?a=1').searchParams));
