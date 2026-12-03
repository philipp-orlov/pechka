// Bun.FileSystemRouter: route order, every route kind, query and params, options, errors, reload.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));
const pages = path.join(dir, 'pages');
const show = (v) => JSON.stringify(v, (k, x) => (typeof x === 'string' && x.includes(dir) ? x.split(dir).join('<dir>').split(path.sep).join('/') : x));
const mk = (f) => {
    const p = path.join(pages, f);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'export default 1;\n');
};
const t = (label, f) => {
    let out;
    try { out = show(f()); } catch (e) { out = 'THROW ' + e.name + ' ' + e.code + ' ' + show(e.message); }
    console.log(label + ' => ' + out);
};
const D = (m) => m && [m.kind, m.name, m.pathname, m.filePath, m.src, m.scriptSrc, m.params, m.query];

for (const f of [
    'index.tsx', 'about.tsx', 'b.js', 'c.jsx', 'd.ts', 'e.mjs', 'f.cjs', 'g.mts', 'a.css', 'CAP.TSX', 'd.d.ts', 'x.y.tsx',
    '_hidden.tsx', '.dot.tsx', '.hid/x.tsx', 'node_modules/x.tsx', 'sp ace.tsx', 'index/index.tsx', 'idx/Index.tsx',
    'blog/index.tsx', 'blog/[slug].tsx', 'blog/[slug]/comments.tsx', 'docs/[...all].tsx', 'opt/[[...rest]].tsx',
    '[user]/[repo].tsx', 'Upper/Case.tsx', 'Upper/[Id].tsx', 'posts/[id]/[...rest].tsx', 'static/foo.tsx',
    'static/[id].tsx', 'deep/a/b/c/d.tsx', 'q/[x].tsx', 'q/[x]/[y].tsx', 'q/[...z].tsx', 'pre-[id].tsx',
    'mid/[a]-[b].tsx', 'z/[a]b.tsx', 'z2/a]b.tsx', 'z3/[a][b].tsx', 'z5/[a]/[a].tsx', 'z16/[...a]/index.tsx',
    'w/[a]/x/y.tsx', 'w/[a]/x/[b].tsx', 'v/[a]/[[...b]].tsx', 'k/[id]/index.tsx', 'one/[id]/x.tsx',
]) mk(f);

const FSR = Bun.FileSystemRouter;
const r = new FSR({ style: 'nextjs', dir: pages });

console.log('# shape');
t('typeof', () => [typeof FSR, FSR.name, FSR.length, Object.prototype.toString.call(r), Object.keys(r), r instanceof FSR]);
t('proto', () => Object.getOwnPropertyNames(FSR.prototype).map((k) => {
    const d = Object.getOwnPropertyDescriptor(FSR.prototype, k);
    return [k, d.enumerable, d.configurable, typeof d.get, typeof d.set, typeof d.value === 'function' ? d.value.length : -1];
}));
t('getters', () => [r.style, r.origin, r.assetPrefix, r.routes === r.routes]);
t('routes', () => r.routes);
t('route names', () => Object.keys(r.routes));
{
    const m = r.match('/blog/hello?x=1');
    const proto = Object.getPrototypeOf(m);
    t('match shape', () => [Object.prototype.toString.call(m), Object.keys(m), Object.getOwnPropertyNames(proto), m.constructor.name]);
    t('match proto', () => Object.getOwnPropertyNames(proto).map((k) => {
        const d = Object.getOwnPropertyDescriptor(proto, k);
        return [k, d.enumerable, d.configurable, typeof d.get, typeof d.set];
    }));
    t('match cache', () => [m.params === m.params, m.query === m.query, m.params === m.query]);
    t('match fields', () => ({ filePath: m.filePath, kind: m.kind, name: m.name, pathname: m.pathname, src: m.src, scriptSrc: m.scriptSrc, params: m.params, query: m.query }));
    t('getter on other object', () => Object.getOwnPropertyDescriptor(proto, 'params').get.call({}));
}

console.log('# match');
for (const p of [
    '/', '', '/index', '/index/', '/index/index', '/.', '/./', '/about', '/about/', '/about//', '//about', '/ABOUT', 'about',
    '  /about', '/about ', '/about.tsx', '/about#h', '/nope', '/a', '/b', '/c', '/d', '/e', '/f', '/g', '/cap', '/d.d', '/x.y',
    '/_hidden', '/.dot', '/.hid/x', '/node_modules/x', '/sp ace', '/sp%20ace', '/idx', '/idx/index', '/idx/Index',
    '/blog', '/blog/', '/blog/index', '/blog/index/index', '/blog/hello', '/blog/Hello', '/blog/hello/', '/blog/x/index',
    '/blog/hello/comments', '/BLOG/hello', '/blog/hello%20world', '/blog/%E4%BD%A0', '/blog/%2541', '/blog/a%2Fb',
    '/blog/a%3Fb', '/blog/%3Fx=1', '/blog/%zz', '/blog/%4', '/blog/%ff%41', '/blog/..', '/blog/../about', '/./about',
    '/docs', '/docs/', '/docs/a', '/docs/a/b/c', '/docs/a/b/c/', '/docs/a//b', '/docs/A/B', '/opt', '/opt/', '/opt/a',
    '/opt/a/b', '/u/r', '/u', '/u/r/x', '/Upper/Case', '/upper/case', '/UPPER/CASE', '/Upper/case', '/upper/XyZ',
    '/Upper/x', '/posts/1', '/posts/1/a/b', '/static/foo', '/static/Foo', '/static/bar', '/Static/FOO', '/deep/a/b/c/d',
    '/q/1', '/q/1/2', '/q/1/2/3', '/pre-5', '/pre-', '/pre-[id]', '/mid/1-2', '/z/xb', '/z/[a]b', '/z2/a]b', '/z3/12',
    '/z5/1/2', '/z16/1/2', '/z16', '/w/1/x/2', '/w/1/x/y', '/w/1/x', '/w/1/q/2', '/w/1', '/v', '/v/1', '/v/1/2/3',
    '/k', '/k/5', '/k/5/', '/one/5', '/one/5/x', '/%PUBLIC_URL%/about', '/about%PUBLIC_URL%',
]) t('match ' + JSON.stringify(p), () => D(r.match(p)));

console.log('# query');
for (const p of [
    '/about?x=1&y=2', '/about?x=1#h', '/about?x=1?y=2', '/?x=1', '?x=1', '/blog/a?', '/blog/a??', '/blog/a?=', '/blog/a/?x=1',
    '/blog/hello?slug=q&z=1', '/blog/a?slug=1&slug=2', '/blog/a?slug', '/q/1?x=2&y=3', '/docs/a/b?all=z', '/z5/1/2?a=3&b=4',
    '/blog/a?a=1&a=2', '/blog/a?a=1&b=2&a=3&a=4', '/blog/a?x=1&x', '/blog/a?x&x=1', '/blog/a?x=&x=', '/blog/a?x[]=1&x[]=2',
    '/blog/a?a=b+c&d=%20e&f&=g&h=', '/blog/a?x==1', '/blog/a?a=1=2&b', '/blog/a?&&x=1&&', '/blog/a?x=1;y=2',
    '/blog/a?x=1&amp;y=2', '/blog/a?x=A%2fB', '/blog/a?%61=1', '/blog/a?x=%E4%BD%A0', '/blog/a?x=%ff', '/blog/a?x=%2541',
    '/blog/a?x=%25zz&y=1', '/blog/a?%2561=1', '/blog/a?a%3D1=2', '/blog/a?a%261=2', '/blog/a?x=1%26y=2',
    '/about?x=a%26b&y=%zz', '/a.b?c.d=1', '/blog/a?__proto__=1&constructor=2&toString=3',
]) t('match ' + JSON.stringify(p), () => D(r.match(p)));

console.log('# URL, Request, Response');
for (const p of [
    'http://example.com/about?q=1', 'https://x.y/blog/zz?a=b', 'http://x.y', 'http://x.y/', 'http://x.y?q=1',
    'http://x.y/about?q=1#h', 'http://x.y/about#h', 'http://x.y//about', 'http://x.y/blog/a%20b?c=%20d',
    'https://u:p@x.y:99/about', 'file:///about', 'HTTP://x.y/about', 'ftp://x.y/about', '//host/about',
]) t('match ' + JSON.stringify(p), () => D(r.match(p)));
t('Request', () => D(r.match(new Request('http://localhost:3000/blog/abc?q=1'))));
t('Request 2', () => D(r.match(new Request('http://localhost:3000/Blog/A%20B/?q=1#h'))));
t('Response', () => D(r.match(new Response('x'))));
t('String object', () => D(r.match(new String('/about'))));
t('no argument', () => r.match());
for (const bad of [undefined, null, 1, true, {}, [], new URL('http://a/about')]) t('match ' + show(bad), () => r.match(bad));
t('match on other object', () => FSR.prototype.match.call({}, '/'));
t('reload on other object', () => FSR.prototype.reload.call({}));
t('routes on prototype', () => FSR.prototype.routes);

console.log('# origin and assetPrefix');
for (const origin of [undefined, '', 'https://ex.com', 'https://ex.com/', 'http://o.com:1/base/x?q=1#h', 'ex.com', '//ex.com', 'localhost:3000', 'http://', '/rel', 'file:///x/y', 'HTTP://UP.com', 'http://user:pw@h.com:80/']) {
    for (const assetPrefix of [undefined, '', '_next/static/', '/assets', '/a//b/', 'a/../b/', '../x/', './y/', '/', 'http://cdn.com/p/']) {
        t('origin ' + show(origin) + ' assetPrefix ' + show(assetPrefix), () => {
            const q = new FSR({ style: 'nextjs', dir: pages, origin, assetPrefix });
            const m = q.match('/blog/zz'), n = q.match('/about');
            return [q.origin, q.assetPrefix, m.src, m.scriptSrc, n.src];
        });
    }
}

console.log('# fileExtensions');
for (const fileExtensions of [undefined, [], [''], ['.tsx'], ['.tsx', ''], ['.css', 'ts', '.TSX', '.d.ts'], ['css', '.js'], ['xjs'], ['.'], ['..js'], ['.js', '.js'], ['.mts', '.cjs']]) {
    t('fileExtensions ' + show(fileExtensions), () => Object.keys(new FSR({ style: 'nextjs', dir: pages, fileExtensions }).routes));
}

console.log('# dir');
t('trailing slashes', () => new FSR({ style: 'nextjs', dir: pages + '/blog//' }).routes);
t('dot segments', () => new FSR({ style: 'nextjs', dir: pages + '/blog/../static' }).routes);
t('missing', () => new FSR({ style: 'nextjs', dir: path.join(dir, 'zzz') }));
t('missing with slashes', () => new FSR({ style: 'nextjs', dir: dir + '//zz//' }));
t('a file', () => new FSR({ style: 'nextjs', dir: path.join(pages, 'about.tsx') }));
{
    const cwd = process.cwd();
    process.chdir(dir);
    t('relative', () => Object.keys(new FSR({ style: 'nextjs', dir: 'pages' }).routes).length);
    t('relative 2', () => new FSR({ style: 'nextjs', dir: './pages/blog/' }).routes);
    t('empty', () => Object.keys(new FSR({ style: 'nextjs', dir: '' }).routes));
    t('relative missing', () => new FSR({ style: 'nextjs', dir: 'zzz/q' }));
    t('relative missing 2', () => new FSR({ style: 'nextjs', dir: './zzz/../yy/' }));
    process.chdir(cwd);
}

console.log('# bad options');
const C = (label, o) => t('new ' + label, () => {
    const q = new FSR(o);
    return [q.style, q.origin, q.assetPrefix, Object.keys(q.routes).length];
});
C('undefined', undefined); C('null', null); C('string', 'x'); C('number', 1); C('array', []); C('function', () => {});
C('{}', {}); C('no style', { dir: pages }); C('style undefined', { style: undefined, dir: pages });
C('style null', { style: null, dir: pages }); C('style x', { style: 'x', dir: pages }); C('style 1', { style: 1, dir: pages });
C('style NextJS', { style: 'NextJS', dir: pages }); C('style x, no dir', { style: 'x' }); C('style x, dir 1', { style: 'x', dir: 1 });
C('style x, missing dir', { style: 'x', dir: pages + '/zz' }); C('no dir', { style: 'nextjs' }); C('dir 1', { style: 'nextjs', dir: 1 });
C('dir 1, no style', { dir: 1 }); C('dir null', { style: 'nextjs', dir: null }); C('origin 1', { style: 'nextjs', dir: pages, origin: 1 });
C('origin null', { style: 'nextjs', dir: pages, origin: null }); C('assetPrefix 1', { style: 'nextjs', dir: pages, assetPrefix: 1 });
C('assetPrefix null', { style: 'nextjs', dir: pages, assetPrefix: null });
C('fileExtensions string', { style: 'nextjs', dir: pages, fileExtensions: '.tsx' });
C('fileExtensions null', { style: 'nextjs', dir: pages, fileExtensions: null });
C('fileExtensions [1]', { style: 'nextjs', dir: pages, fileExtensions: [1] });
C('fileExtensions [.js, 1]', { style: 'nextjs', dir: pages, fileExtensions: ['.js', 1] });
C('all bad', { style: 'nextjs', dir: pages, origin: 1, fileExtensions: 1, assetPrefix: 1 });
C('origin and assetPrefix bad', { style: 'nextjs', dir: pages, origin: 1, assetPrefix: 1 });
C('fileExtensions and assetPrefix bad', { style: 'nextjs', dir: pages, fileExtensions: [1], assetPrefix: 1 });
C('missing dir, origin 1', { style: 'nextjs', dir: pages + '/zz', origin: 1 });
C('missing dir, fileExtensions 1', { style: 'nextjs', dir: pages + '/zz', fileExtensions: 1 });
C('undefined options', { style: 'nextjs', dir: pages, origin: undefined, assetPrefix: undefined, fileExtensions: undefined });
t('without new', () => FSR({ style: 'nextjs', dir: pages }));

console.log('# invalid routes');
let n = 0;
for (const f of [
    'bad/[...x]/y', 'bad/[unclosed', 'bad/[]', 'bad/[]/x', 'bad/[', 'bad/[/x', 'bad/[[opt]]', 'bad/[...]', 'bad/[[...]]',
    'bad/[[...a]]/x', 'bad/[[a]', 'bad/[...a]]', 'bad/[. ..a]', 'bad/[..a]', 'bad/[[..a]]', 'bad/[[...a]]x', 'bad/ü',
    'ok/[a b]', 'ok/[a.b]', 'ok/[a-b]', 'ok/b[A]./[', 'ok/[A]/]..a[',
]) {
    // Bun keeps the listing of a directory that it read, so each case has its own directory.
    const one = path.join(dir, 'one' + n++);
    fs.mkdirSync(path.join(one, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(one, f + '.tsx'), '');
    try {
        const q = new FSR({ style: 'nextjs', dir: one });
        console.log(f + ' => ' + show([Object.keys(q.routes), D(q.match('/ok/1')), D(q.match('/ok/b1./x'))]).split(path.basename(one)).join('one'));
    } catch (e) {
        console.log(f + ' => THROW ' + show([e.name, e.message, e instanceof Error, e.level, e.position, Object.prototype.toString.call(e)]).split(path.basename(one)).join('one'));
    }
}

console.log('# reload');
{
    const q = new FSR({ style: 'nextjs', dir: path.join(pages, 'static') });
    const before = q.routes;
    mk('static/new.tsx');
    mk('static/more/[id].tsx');
    fs.rmSync(path.join(pages, 'static/foo.tsx'));
    t('before', () => [D(q.match('/new')), D(q.match('/foo')), D(q.match('/more/1')), q.routes]);
    t('reload', () => [q.reload() === q, q.routes === before, before]);
    t('after', () => [D(q.match('/new')), D(q.match('/foo')), D(q.match('/more/1')), q.routes]);
    mk('static/[bad.tsx');
    t('reload with an invalid route', () => [q.reload() === q, q.routes, D(q.match('/new'))]);
    t('new with an invalid route', () => new FSR({ style: 'nextjs', dir: path.join(pages, 'static') }));
}

fs.rmSync(dir, { recursive: true });
