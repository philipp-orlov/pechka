// Paths made normal by path.posix: runs of segments that stay, and ".." across what was put together before.
import path from 'node:path';
const { normalize, join, resolve, relative } = path.posix;
for (const p of ['', '.', './', '..', '../', '/', '//', '/..', '/../a/', 'a', 'a/', '/a/b/c', 'a//b', './a', 'a/.', 'a/..', 'a/../', 'a/b/..', 'a/b/../c', '/a/b/../c/d.js',
    'a/../..', 'a/../../b', '../a/../b', '../../a/b', '../..', 'x/../../y/z/../..', '/x/y/../../z', '...', 'a/.../b', '.a/..b/c..', '/a/./b/./c/', 'a/b/c/../../d/e/../f'])
    console.log(JSON.stringify(p), normalize(p));
console.log(join(), join(''), join('a', '', 'b'), join('/a/b', '../c', 'd.js'), join('..', 'a', '../../b'), join('a/', '/b/', '/'));
console.log(resolve('/a', 'b', '../c'), resolve('/a', '/b', './c/'), resolve('/', '..'), relative('/a/b/c', '/a/d'), relative('/a', '/a/b/'));
