// Bun.Cookie and Bun.CookieMap as Bun 1.3 makes them.
const c = new Bun.Cookie('name', 'value', { path: '/', maxAge: 60, httpOnly: true, sameSite: 'strict', secure: true });
console.log(c.toString(), c.name, c.value, c.path, c.maxAge, c.httpOnly, c.sameSite, c.secure, c.domain, c.expires, c.partitioned);
console.log(c.serialize(), c.isExpired(), JSON.stringify(c.toJSON()));
const p = Bun.Cookie.parse('a=b; Path=/x; Domain=example.com; Expires=Wed, 21 Oct 2015 07:28:00 GMT; HttpOnly; SameSite=Lax');
console.log(p.name, p.value, p.path, p.domain, p.expires, p.httpOnly, p.sameSite, p.isExpired());
console.log(Bun.Cookie.from('x', 'y', { domain: 'd' }).toString(), new Bun.Cookie('k', 'v;al ue').toString()); try { new Bun.Cookie('sp ace', 'v'); } catch (e) { console.log(e.name, e.message); }
const m = new Bun.CookieMap('a=1; b=2; c=hello%20world');
console.log(m.size, m.get('a'), m.get('c'), m.has('b'), m.get('zz'), [...m.keys()], [...m.entries()]);
m.set('d', '4'); m.set({ name: 'e', value: '5', httpOnly: true }); m.delete('a');
console.log(m.size, m.toJSON(), m.toSetCookieHeaders());
console.log(new Bun.CookieMap({ x: '1', y: '2' }).toSetCookieHeaders(), new Bun.CookieMap([['k', 'v']]).get('k'));
