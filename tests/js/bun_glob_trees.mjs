// Bun.Glob over a tree with hidden names, links, broken links and names with special letters: each kind of pattern with each option.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glob-')); const w = (p) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), 'x'); };
for (const p of ['a.js', 'b.ts', '.hid', '.dir/x.js', 'src/a.js', 'src/b.ts', 'src/.h.js', 'src/deep/c.js', 'src/deep/er/d.tsx', 'lib/index.js', 'lib/x.min.js', 'node/üñ.js', 'node/{b}.js', 'node/a[1].js', 'e f/g h.js', 'src/deep/er/node/z.js']) w(p);
fs.mkdirSync(root + '/empty'); fs.symlinkSync('src', root + '/link'); fs.symlinkSync('a.js', root + '/la.js'); fs.symlinkSync('gone', root + '/broken.js'); fs.symlinkSync('..', root + '/src/up');
const patterns = ['*', '**', '**/*', '*.js', '**/*.js', 'src/*', 'src/**', 'src/**/*.js', '*/*.js', '**/deep/**', '**/node/*', '{a,b}.*', '**/*.{js,ts}', 'src/{deep,x}/*.js', '*.min.js', '**/*.min.js', './*.js', './src/*.js', 'src/', 'src', 'a.js', '', '*/', 'nope/*', 'a.js/*', '*.*', '**/*.*', '.*', '**/.*', 'link/*', 'link/**', 'e f/*', '**/ü*', '***', '**/**/*.js', 'src//a.js', 'src/***', '*a*', 'src/../a.js', '**/up/*.js', '{src,lib}/**/*.js', '?.js', '[ab].js', '!a.js', '**/er/**/*.js', 'src/**/er/*', 'src/deep/er', '**/er'];
const optionsList = [{}, { dot: true }, { onlyFiles: false }, { absolute: true }, { followSymlinks: true }, { dot: true, onlyFiles: false }, { throwErrorOnBrokenSymlink: true }];
const show = (p) => p.replaceAll(root, 'ROOT').replaceAll(path.dirname(root), 'TMP');
for (const p of patterns) for (const o of optionsList) {
    if (o.followSymlinks && /\*\*/.test(p)) continue;
    let r; try { r = [...new Bun.Glob(p).scanSync({ cwd: root, ...o })].map(show).sort().join(' '); } catch (e) { r = 'throws ' + show(String(e.message)); }
    let q; try { q = []; for await (const x of new Bun.Glob(p).scan({ cwd: root, ...o })) q.push(show(x)); q = q.sort().join(' '); } catch (e) { q = 'throws ' + show(String(e.message)); }
    console.log(JSON.stringify(p), JSON.stringify(o), r, q === r ? '' : 'ASYNC ' + q);
}
for (const cwd of [root + '/nonexist', root + '/a.js', '.', root + '/', '']) for (const p of ['*.js', '**/*.js', 'a.js', '*']) for (const f of ['scanSync', 'scan']) { process.chdir(root); let r; try { r = []; for await (const x of new Bun.Glob(p)[f]({ cwd })) r.push(show(x)); r = r.sort().join(' '); } catch (e) { r = `throws ${e.name} ${e.code} ${show(e.message)} ${e.syscall}`; } console.log(JSON.stringify(show(cwd)), p, f, r); }
{ process.chdir(root); console.log([...new Bun.Glob('*.js').scanSync()].sort().join(), [...new Bun.Glob('*.js').scanSync('src')].sort().join(), [...new Bun.Glob('*.js').scanSync(root + '/lib')].sort().join()); }
fs.rmSync(root, { recursive: true });
{
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'glob-')), root = top + '/in'; const w = (p) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), 'x'); };
for (const p of ['a.js', '.hid', '.dir/x.js', '.dir/.y.js', 'src/a.js', 'src/deep/c.js', 'src/.h/q.js', '../side.js', '../sib/z.js']) w(p);
fs.symlinkSync('src', root + '/link'); fs.symlinkSync('a.js', root + '/la.js'); fs.symlinkSync('gone', root + '/broken.js'); fs.symlinkSync('../..', root + '/src/deep/up');
const show = (p) => p.replaceAll(root, 'ROOT').replaceAll(top, 'TOP');
for (const p of ['../*', '../*/*.js', '../in/*.js', root + '/*.js', root + '/src/a.js', root + '/src/*', './src/../*.js', './', '.', '..', '../', './.', '.dir/*', '.dir/x.js', '.hid', './.hid', '.*', '**/.*', '.*/*', '.dir/**', 'src/.h/*', 'src/**/.h/*', '*', 'broken.js', 'la.js', 'link', 'link/', '*/deep/*', 'link/deep/*', './**/*.js', './**', 'src/./a.js', 'src/deep/../*.js', '{.,src}/*.js', 'src/deep/', '//a.js', 'a.js/', './a.js/'])
  for (const o of [{}, { onlyFiles: false }, { dot: true }, { absolute: true }, { followSymlinks: true }, { followSymlinks: true, onlyFiles: false }]) {
    if (o.followSymlinks && /\*\*/.test(p)) continue;
    let r; try { r = [...new Bun.Glob(p).scanSync({ cwd: root, ...o })].map(show).sort().join(' '); } catch (e) { r = `throws ${e.name} ${e.code} ` + show(String(e.message)); }
    console.log(JSON.stringify(show(p)), JSON.stringify(o), r);
  }
fs.rmSync(top, { recursive: true });
}
// The real path of a deep path, of one through links, and of what is not there.
{
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'real-'))); fs.mkdirSync(top + '/a/b/c/d/e', { recursive: true }); fs.writeFileSync(top + '/a/b/c/d/e/f (deleted)', ''); fs.symlinkSync('b/c', top + '/a/link'); fs.symlinkSync('loop', top + '/a/loop');
    for (const p of ['/a/b/c/d/e', '/a/link/d/e/f (deleted)', '/a/link//d/./e/', '/a/loop/x', '/a/b/c/d/gone', '/a/b/c/d/e/f (deleted)/x']) for (const f of [fs.realpathSync, fs.realpathSync.native]) try { console.log(f(top + p).replace(top, 'TOP')); } catch (e) { console.log(e.code); }
    fs.rmSync(top, { recursive: true });
}
