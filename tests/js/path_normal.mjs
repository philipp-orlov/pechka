// Paths made normal by path.posix: runs of segments that stay, and ".." across what was put together before.
import path from 'node:path';
const { normalize, join, resolve, relative } = path.posix;
for (const p of ['', '.', './', '..', '../', '/', '//', '/..', '/../a/', 'a', 'a/', '/a/b/c', 'a//b', './a', 'a/.', 'a/..', 'a/../', 'a/b/..', 'a/b/../c', '/a/b/../c/d.js',
    'a/../..', 'a/../../b', '../a/../b', '../../a/b', '../..', 'x/../../y/z/../..', '/x/y/../../z', '...', 'a/.../b', '.a/..b/c..', '/a/./b/./c/', 'a/b/c/../../d/e/../f'])
    console.log(JSON.stringify(p), normalize(p));
console.log(join(), join(''), join('a', '', 'b'), join('/a/b', '../c', 'd.js'), join('..', 'a', '../../b'), join('a/', '/b/', '/'));
console.log(resolve('/a', 'b', '../c'), resolve('/a', '/b', './c/'), resolve('/', '..'), relative('/a/b/c', '/a/d'), relative('/a', '/a/b/'));
// What is no string throws, but not left of an absolute path that `resolve` ends at; a path from the current directory.
for (const f of [() => join('a', 5), () => resolve('a', null), () => resolve(3, 'a'), () => relative('a', 1), () => normalize({})]) {
    try { console.log(f()); } catch (e) { console.log(e.name, e.code); }
}
console.log(resolve(3, '/a'), resolve('q/../r') === process.cwd() + '/r', resolve() === process.cwd(), relative('q/a', 'q/b'), JSON.stringify(relative('q', './q/')));
// Many paths of the segments that matter, and characters past U+00FF: one number for all that is made of them.
let seed = 1, sum = 0;
const random = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const segments = ['', '.', '..', '...', 'a', 'b', 'ab', '.a', 'a.', '..a', 'a..', 'c d', '\u00e9', '\u4e00', 'x'.repeat(300)];
const make = () => {
    let s = random(3) ? '' : '/';
    for (let i = 0, n = random(6); i < n; i++) s += (random(8) === 0 ? '//' : i ? '/' : '') + segments[random(random(20) ? 14 : 15)];
    return random(4) ? s : s + '/';
};
for (let i = 0; i < 20000; i++) {
    const a = make(), b = make(), c = make();
    for (const text of [join(a, b, c), join(a), normalize(b), resolve('/r/s', a, b), resolve('/', a, b, c), relative('/' + a, '/' + b), relative('/' + a, '/' + a + '/' + b)])
        for (let k = 0; k <= text.length; k++) sum = (sum * 31 + (text.charCodeAt(k) || 7)) | 0;
}
console.log(sum);
