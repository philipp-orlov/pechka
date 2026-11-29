const inputs = ['http://localhost:3000/x?y=1', 'http://LOCALHOST/A', 'HTTP://a.b/', 'http://a..b/', 'http://a./', 'http://.a/', 'http://a:80/', 'https://a:443/p', 'https://a:444/p',
 'http://a:65535/', 'http://a:65536/', 'http://a:123456/', 'http://1.2.3.4/', 'http://1.2.3/', 'http://0x7f.1/', 'http://a.1/', 'http://xn--nxasmq6b/', 'http://a/./b', 'http://a/b/../c', 'http://a/%2e/x',
 'http://a/b?c#d', "http://a/b?c'd", "http://a/b'c", 'http://a/b c', 'ws://a/', 'wss://a:1/', 'http://a', 'http://a?x', 'http://a#f', 'http://a/b#f?g#h', 'http://user@a/', 'http://a/%zz', 'http://a-b.c-d/e', 'http://a/b//c', 'http://-a/', 'http://a/?'];
for (const s of inputs) {
  try { const u = new URL(s); console.log(s, '=>', u.href, u.host, u.pathname, u.search, u.hash, u.port); } catch (e) { console.log(s, '=> throws'); }
}
const a = new URL('http://h/p/q?x');
a.pathname = '/z'; console.log(a.href, a.pathname);
const b = new URL('http://h/p/q?x'); console.log(b.pathname, b.href);
b.host = 'k:81'; console.log(b.href, b.pathname);
b.protocol = 'https'; console.log(b.href);
b.search = '?n=1'; b.hash = 'h'; console.log(b.href, b.pathname);
const c = new URL('http://h/p/q?x'); c.searchParams.set('x', '2'); console.log(c.href, new URL('http://h/p/q?x').href);
