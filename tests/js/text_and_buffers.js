const b = Buffer.from('héllo wörld');
console.log(b.length, b.toString('hex'), b.toString('base64'), b.subarray(0, 2), b.readUInt16BE(0));
console.log(Buffer.from('aGk=', 'base64').toString(), Buffer.from('6869', 'hex').toString('utf8'), Buffer.byteLength('€'));
console.log(Buffer.concat([Buffer.from('a'), Buffer.from('bc')]).toString(), Buffer.compare(Buffer.from('a'), Buffer.from('b')));
console.log(b.indexOf('wö'), b.includes('xyz'), Buffer.alloc(3, 'ab').toString(), Buffer.from([256, 1]).toJSON());
const w = Buffer.alloc(8); w.writeDoubleLE(1.5); console.log(w.readDoubleLE(0), w.writeUInt32BE(0xdeadbeef, 0), w.toString('hex'));
const te = new TextEncoder(), td = new TextDecoder();
console.log(te.encode('€'), td.decode(te.encode('ü✓')), td.decode(new Uint8Array([0xff, 0x61])), new TextDecoder('utf-16le').decode(new Uint8Array([0x61, 0])));
const dst = new Uint8Array(4); console.log(te.encodeInto('a€b', dst), dst);
console.log(btoa('hi'), atob('aGk='));
try { atob('*'); } catch (e) { console.log(e.name); }
const u = new URL('https://user:pw@Example.COM:443/a/../b/./c?x=1&y=2#frag');
console.log(u.href, u.host, u.pathname, u.searchParams.get('y'), u.origin);
u.searchParams.append('z', 'a b');
console.log(u.search, new URL('../d', 'http://h/a/b/c').href, URL.canParse('nope'), new URL('file:///tmp/x y').pathname);
console.log(new URLSearchParams({ a: '1', b: 'x&y' }).toString(), [...new URLSearchParams('a=1&a=2&b=%20')]);
const path = require('path').posix;
console.log(path.join('/a/b', '../c', './d'), path.resolve('/x', 'y', '..', 'z'), path.relative('/a/b/c', '/a/d'), path.parse('/home/u/f.tar.gz'));
console.log(path.extname('a.b.c'), path.basename('/x/y.js', '.js'), path.dirname('/a/b/'), path.normalize('a//b/../c/'));
