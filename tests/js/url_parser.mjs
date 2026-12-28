// The parser of URL, which is a native: hosts, paths, encode sets, bases and setters, each as Bun has them.
const parts = (u) => [u.href, u.origin, u.protocol, u.username, u.password, u.host, u.hostname, u.port, u.pathname, u.search, u.hash];
const show = (input, base) => { try { console.log(JSON.stringify([input, base]), JSON.stringify(parts(new URL(input, base)))); } catch (e) { console.log(JSON.stringify([input, base]), e.name, e.message, e.code, e.input, e.base); } };
for (const input of [
    'http://a', 'HTTPS://Example.COM:443/A?B#C', ' \t http://a/\n b\t', 'http:a/b', 'http:/a/b', 'http:\\\\a\\b\\..\\c?d\\e', 'http:///a', 'http://', 'http://?x', 'http://:80/', 'x', '', '//a', 'http://a b/', 'http://a%00/',
    'http://u@a/', 'http://u:@a/', 'http://:p@a/', 'http://@a/', 'http://u:p:q@v@a/', 'http://\u00e9:/@a', 'http://a b:"<>^|{}`@h/', 'http://u@/', 'foo://u:p@h:80/x', 'foo://', 'foo:///x', 'foo:x y', 'foo:\u00e9?\u00e9#\u00e9', 'foo:a  ?q', 'foo:/a/../b', 'foo:/..//b', 'mailto:a@b',
    'http://a:0/', 'http://a:00080/', 'http://a:65535/', 'http://a:65536/', 'http://a:/', 'http://a:8a/', 'http://a:-1/', 'wss://a:80/', 'ftp://a:21/',
    'http://127.0.0.1/', 'http://127.1/', 'http://0x7f.1/', 'http://017700000001/', 'http://4294967295/', 'http://4294967296/', 'http://256.1.1.1/', 'http://1.2.3.4.5/', 'http://1.2.3.4./', 'http://a.0x/', 'http://a.09/', 'http://a.1b/', 'http://1..2/', 'http://%31%32%37.1/',
    'http://[::1]/', 'http://[1:0:0:2:0:0:0:3]/', 'http://[1:2:3:4:5:6:7:8]:8080/', 'http://[1:2:3:4:5:6:7::]/', 'http://[::ffff:1.2.3.4]/', 'http://[::1/', 'http://[1::2::3]/', 'http://[12345::]/', 'http://[::1.2.3]/', 'http://[::]a/', 'http://[ABCD:0:0:0::1]/',
    'http://stra\u00dfe.de/', 'http://\uff25x\uff0eCOM/', 'http://\u65e5\u672c\u3002jp/', 'http://a\u00adb.com/', 'http://e\u0301.com/', 'http://xn--bcher-kva.example/', 'http://xn--.com/', 'http://%C3%A9.com/', 'http://%FF.com/', 'http://\ud800/', 'http://a_b-c--d/', 'http://a../', 'foo://\u00e9/', 'foo://a%41B/', 'foo://a<b/',
    'http://a/./b/../c/.', 'http://a/b/..', 'http://a/../..//b', 'http://a/%2e/%2E%2e/x/%2e.', 'http://a/.../b', 'http://a/b c"<>^`{}|\'\u00e9\u{1f600}\ud800', 'http://a/%zz%4', 'http://a/x?a b"<>`{}\'\u00e9#a b"<>`{}\'\u00e9', 'foo://a/x?a\'b', 'http://a?x?y#z#w', 'http://a/?#',
    'file:', 'file:///a/b', 'file://h/x', 'file://localhost/x', 'file:/a', 'file:a', 'file:///C|/x/../..', 'file:///C:/..', 'file://C:/x', 'file:c:\\d\\..\\e', 'file:///a//../b', 'blob:https://a.b:81/x-y', 'blob:foo:x', 'data:text/plain,a b?c d#e f', 'javascript:alert(1)', 'a1+-.:x', '1a:x',
]) show(input);
for (const base of ['http://u:p@h:81/a/b/c?q#f', 'file:///C:/x/y', 'file://h/x/y?q', 'foo://h/a/b', 'foo:/a/b', 'foo:x#y', 'x'])
    for (const input of ['', '#n', '?n', 'n', '/n', '//n/m', '../../../n', './', '..', 'http:n', 'file:n', 'foo:n', '/C|/n', 'D:', '\\n']) show(input, base);
for (const start of ['http://u:p@h:81/a/b?q#f', 'https://h/', 'file:///a/b', 'foo://h/a', 'foo:/a/b', 'foo:x y ?q#f'])
    for (const [part, values] of Object.entries({
        protocol: ['https', 'https:x', 'file', 'foo', 'x y', '', 'WSS'], username: ['', 'a b/:@', '\u00e9'], password: ['', 'x:y'], host: ['k', 'K.L:82', 'k:', 'k:9x', '', 'a b', '[::1]:5', 'localhost'],
        hostname: ['k', 'k:82', '', '1.2', 'k/x'], port: ['82', '', '443', '8a', 'a8', '65536', ' 9', '9\t0'], pathname: ['x/../y', '', '/', '//z', '\\x?y#z', 'C|', 'a\tb'], search: ['', '?', 'a b#c', '??x', '\'"'], hash: ['', '#', 'a b`', '##x'],
        href: ['http://z/', 'z'],
    })) for (const value of values) {
        // (Where the standard and Bun differ, the text has a host and no path, or a file: URL gets a host with a port.)
        if ((start === 'foo://h/a' && part === 'pathname' && !value) || (start.startsWith('file') && part === 'host' && value.includes(':'))) continue;
        const u = new URL(start);
        try { u[part] = value; console.log(start, part, JSON.stringify(value), JSON.stringify(parts(u))); } catch (e) { console.log(start, part, value, e.name, e.message, e.code); }
    }
for (const f of [() => new URL(), () => URL.canParse(), () => URL.parse()]) { try { f(); } catch (e) { console.log(e.name, e.message, e.code); } }
console.log(URL.canParse('x'), URL.canParse('x', 'http://a'), URL.canParse('http://a'), URL.parse('x'), URL.parse('/x', 'http://a').href, URL.length);
console.log(Object.keys(URL.prototype).join(), Reflect.ownKeys(new URL('http://a')).length, Object.keys(URL).join(), Object.prototype.toString.call(new URL('http://a')), JSON.stringify({ u: new URL('http://a') }));
class Mine extends URL { get twice() { return this.href + this.href; } }
console.log(new Mine('http://a').twice, new Mine('http://a') instanceof URL, `${new Mine('x', new URL('http://b'))}`);
