// URLPattern: the pattern strings, their normal forms, test and exec.
const tr = (f) => { try { return f(); } catch (e) { return e.constructor.name + ': ' + e.message; } };
const names = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'];
const show = (p) => names.map((n) => p[n]).join(' | ') + (p.hasRegExpGroups ? ' (regexp)' : '');
const groups = (r) => r === null ? null : names.filter((n) => Object.keys(r[n].groups).some((k) => k !== '0' || r[n].groups[k] !== r[n].input)).map((n) => n + '=' + JSON.stringify(r[n].groups)).join(' ') || 'match';

console.log(URLPattern.length, URLPattern.name, Object.prototype.toString.call(new URLPattern()), Object.keys(new URLPattern()));
for (const k of [...names, 'hasRegExpGroups', 'test', 'exec']) { const d = Object.getOwnPropertyDescriptor(URLPattern.prototype, k); console.log(k, typeof d.get, typeof d.value, d.value && d.value.length, d.enumerable, d.configurable); }

// Constructor strings.
for (const s of ['https://example.com/books/:id', 'https://example.com/books/:id?q=*#h', 'https://*.example.com:8080/*', 'http{s}?://{*.}?example.com/:product/:endpoint', 'https://user:pass@example.com/', 'https://example.com:443/', 'http://example.com:80/x', 'https://example.com:80/', 'https://example.com/a?b#c', 'https://example.com?q', 'https://example.com#frag', 'https://example.com',
  'data\\:text/plain,*', 'about\\:blank', 'https://example.com/:a(\\d+)/:b?/*', 'https://[\\:\\:1]:8080/', 'https://example.com/caf\u{e9}/:x', 'https://xn--caf-dma.example/', 'https://EXAMPLE.com/Path', 'https://example.com/a/../b/./c', 'https://example.com/a b?c d#e f', 'https://example.com/foo/{bar}?', 'https://example.com/{foo}', 'https://example.com/*.png', 'https://example.com/:name.:ext', 'https://example.com/(\\d+)x', 'https://example.com/:id+', 'https://example.com/:id*', 'https://{:sub.}?example.com/', 'https://example.com/a{/:b}*', 'https://example.com/:a-:b', 'https://example.com/:a{-:b}?', 'https://example.com/{:a}b', 'https://example.com/:a\\b', 'https://example.com/(.*)', 'https://example.com/*?', 'https://example.com/:x(.*)', 'https://example.com/([^\\/]+?)', 'https://example.com/:x([^\\/]+?)', 'https://example.com/a/(.*)/b', 'https://example.com/{a:x}', 'https://example.com/:x:y', 'https://example.com/:x(a)(b)', 'https://example.com/**', 'https://example.com/{}+', '/rel', '://x', 'not a url', 'https://exa mple.com/', 'https://(', 'https://[::1]/'])
  console.log(JSON.stringify(s), '=>', tr(() => show(new URLPattern(s))));
for (const [s, base] of [['/books/:id', 'https://example.com'], ['../x/:y', 'https://example.com/a/b/c?q#h'], ['?q=:v', 'https://example.com/p'], ['#:h', 'https://example.com/p?q'], [':rel', 'https://example.com/dir/file'], ['*', 'https://example.com/dir/file'], ['{/a}?', 'https://example.com/dir/file'], ['/x', 'nope'], ['https://other.org/y', 'https://example.com/'], ['/a+b', 'https://example.com/x+y/z']])
  console.log(JSON.stringify(s), JSON.stringify(base), '=>', tr(() => show(new URLPattern(s, base))));

// Inits.
for (const init of [{}, { pathname: '/users/:id' }, { protocol: 'https:', hostname: 'Example.COM', port: '443' }, { protocol: 'http', port: '80' }, { protocol: 'http{s}?', port: '80' }, { hostname: '*.example.com' }, { hostname: '{*.}?example.com' }, { hostname: 'caf\u{e9}.example' }, { hostname: '[\\:\\:1]' }, { hostname: '[zz]' }, { hostname: 'a b' }, { port: '8080' }, { port: 'abc' }, { port: '99999' }, { port: ':p' }, { pathname: 'rel/:x' }, { pathname: '/a/./b/../c' }, { pathname: '/caf\u{e9} x' }, { pathname: '/%41' }, { protocol: 'data', pathname: 'a b/:x' }, { protocol: 'data', pathname: '/a/../b' }, { protocol: 'foo', pathname: '/a/./b/:x/../c d' }, { protocol: 'foo', pathname: 'x y/caf\u{e9}' }, { search: '?q=:v&x=*' }, { search: 'a b' }, { hash: '#x y' }, { username: 'us er', password: 'p:w' }, { protocol: 'ht tp' }, { baseURL: 'https://example.com/a/b?q#h' }, { baseURL: 'https://example.com/a/b?q#h', pathname: 'c' }, { baseURL: 'https://example.com/a/b?q#h', pathname: '/c' }, { baseURL: 'https://example.com/a+b/c', pathname: ':d' }, { baseURL: 'https://example.com/a/b?q#h', search: 'z' }, { baseURL: 'https://u:p@example.com:8080/a', hostname: 'other' }, { baseURL: 'data:text/plain,x', pathname: 'y' }, { baseURL: 'nope' }, { pathname: '/:id(\\d+)' }, { pathname: '/:a/:a' }, { pathname: '/(' }, { pathname: '/{a' }, { pathname: '/:' }, { pathname: '/(?:x)' }, { pathname: '/((x))' }, { pathname: '/\\' }, { pathname: '/(caf\u{e9})' }, { pathname: '/+' }, { pathname: '/()' }, { pathname: '/(a' }, { pathname: '/([)' }])
  console.log(JSON.stringify(init), '=>', tr(() => show(new URLPattern(init))));

// Arguments.
console.log(tr(() => show(new URLPattern('https://a.com', 5))), '|', tr(() => show(new URLPattern('https://a.com', null))), '|', tr(() => show(new URLPattern(null))), '|', tr(() => new URLPattern({}, 'https://a.com')), '|', tr(() => new URLPattern({ pathname: '/A' }, undefined, { ignoreCase: true })), '|', tr(() => show(new URLPattern('/x', undefined))));
console.log(new URLPattern({ pathname: '/A', search: 'Q', hash: 'H', hostname: 'ex.com' }, { ignoreCase: true }).test('https://EX.com/a?q#h'), new URLPattern({ pathname: '/A' }).test({ pathname: '/a' }), new URLPattern('/A', 'https://a.com', { ignoreCase: true }).test('https://a.com/a'), new URLPattern({ protocol: 'HTTPS' }, { ignoreCase: true }).test('https://a.com/'), new URLPattern('https://a.com/A', { ignoreCase: true }).test('https://a.com/a'));

// test and exec.
const cases = [
  [{ pathname: '/users/:id' }, 'https://x.com/users/5', 'https://x.com/users/', 'https://x.com/users/5/6', { pathname: '/users/7' }, '/users/8'],
  [{ pathname: '/files/*' }, 'https://x.com/files/a/b.png', 'https://x.com/files', 'https://x.com/files/'],
  [{ pathname: '/:a/:b?' }, 'https://x.com/1', 'https://x.com/1/2', 'https://x.com/1/2/3'],
  [{ pathname: '/:segs+' }, 'https://x.com/1/2/3', 'https://x.com/'],
  [{ pathname: '/:segs*' }, 'https://x.com/1/2/3', 'https://x.com/', 'https://x.com'],
  [{ pathname: '/a{/:b}*' }, 'https://x.com/a', 'https://x.com/a/1/2', 'https://x.com/ab'],
  [{ pathname: '/:name.:ext' }, 'https://x.com/photo.final.png', 'https://x.com/photo'],
  [{ pathname: '/:id(\\d+)' }, 'https://x.com/123', 'https://x.com/abc'],
  [{ pathname: '/(a|b)/:x(c|d)?' }, 'https://x.com/a', 'https://x.com/b/d', 'https://x.com/c'],
  [{ pathname: '/{:a}-{:b}' }, 'https://x.com/1-2', 'https://x.com/1-2-3'],
  [{ pathname: '/caf\u{e9}/:x' }, 'https://x.com/caf%C3%A9/y', 'https://x.com/caf\u{e9}/z'],
  [{ pathname: '/a b' }, 'https://x.com/a%20b', 'https://x.com/a b'],
  [{ hostname: '{:sub.}?example.com' }, 'https://example.com/', 'https://www.example.com/', 'https://a.b.example.com/'],
  [{ hostname: '*.example.com' }, 'https://a.b.example.com/', 'https://example.com/'],
  [{ protocol: 'http{s}?', hostname: 'example.com' }, 'http://example.com/x', 'https://example.com:8443/x', 'ws://example.com/'],
  [{ port: '80{80}?' }, 'http://x.com:8080/', 'https://x.com:80/', 'http://x.com/'],
  [{ search: 'q=:v' }, 'https://x.com/?q=1', 'https://x.com/?q=1&r=2', 'https://x.com/'],
  [{ search: 'a=:a&b=*' }, 'https://x.com/p?a=1&b=2&c=3'],
  [{ hash: ':h' }, 'https://x.com/#top', 'https://x.com/'],
  [{ username: ':u', password: ':p' }, 'https://me:secret@x.com/', 'https://me@x.com/'],
  [{ protocol: 'data', pathname: ':type/:sub,*' }, 'data:text/plain,hello world', 'data:text'],
  ['https://example.com/books/:id', 'https://example.com/books/123', 'https://example.com/books/123?x=1', 'https://example.com:444/books/1', 'http://example.com/books/1'],
  ['https://example.com/books/:id?*', 'https://example.com/books/123?x=1'],
  ['https://*.example.com/*', 'https://a.example.com/x/y?z#w'],
];
for (const [pattern, ...inputs] of cases) {
  const p = new URLPattern(pattern);
  console.log(JSON.stringify(pattern), show(p));
  for (const input of inputs) console.log('  ', JSON.stringify(input), p.test(input), groups(tr(() => p.exec(input))));
}
const p = new URLPattern({ pathname: '/users/:id' });
console.log(p.exec('https://x.com/users/5?a=b#c'));
console.log(JSON.stringify(p.exec('/users/5', 'https://b.com')), JSON.stringify(p.exec({ pathname: '/users/9', baseURL: 'https://c.com/x?y' })));
console.log(new URLPattern({}).exec({ pathname: '/a', hash: 5, baseURL: 'https://x.com', extra: 1 }).inputs, new URLPattern({}).exec('https://x.com/', 'https://y.com').inputs, new URLPattern({}).exec('https://x.com/', null));
console.log(p.test(), p.test(5), p.test('/users/5'), p.test('/users/5', 'https://b.com'), p.test('/users/5', 'nope'), tr(() => p.test({ pathname: '/users/5' }, 'https://b.com')), p.exec('nope'), p.exec({ pathname: '/zzz' }), p.test(new URL('https://x.com/users/1')), p.test({ port: 'zz' }), p.test({ baseURL: 'nope' }));
console.log(new URLPattern().test('https://anything/at?all#x'), new URLPattern({}).hasRegExpGroups, new URLPattern({ pathname: '/:id(\\d+)' }).hasRegExpGroups, new URLPattern({ pathname: '/*' }).hasRegExpGroups, new URLPattern({ hostname: '(a|b).com' }).hasRegExpGroups);
console.log(JSON.stringify(new URLPattern({ pathname: '/:a?/:b(\\d+)?/*?' }).exec({ pathname: '/' }).pathname));
