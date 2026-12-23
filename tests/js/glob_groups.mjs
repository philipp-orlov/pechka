// Bun.Glob's groups and ranges (Bun 1.5). The rows are those of Bun's documentation and of its own tests.
const rows = [
    ['@(a|b).js', ['a.js', 'b.js'], ['c.js', 'ab.js']],
    ['?(a).js', ['.js', 'a.js'], ['aa.js']],
    ['*(a|b).js', ['.js', 'abba.js'], ['abc.js']],
    ['+(a|b).js', ['ab.js'], ['.js']],
    ['!(a|b).js', ['c.js', 'ab.js'], ['a.js']],
    ['!(*.test).ts', ['a.ts'], ['a.test.ts']],
    ['*.!(test).ts', ['a.spec.ts'], ['a.test.ts']],
    ['**/!(*.d).ts', ['a.ts', 'x/y/a.ts'], ['a.d.ts', 'x/a.d.ts']],
    ['@(a/b|c)/d', ['a/b/d', 'c/d'], ['a/d']],
    ['src/@(a|b)/**/*.ts', ['src/a/x/y.ts'], ['src/c/x/y.ts']],
    ['@(a|+(b|c))d', ['bcbd'], ['abd']],
    ['@(*.js|{a,b}.ts)', ['x.js', 'b.ts'], ['c.ts']],
    ['+([0-9]).txt', ['123.txt'], ['12a.txt']],
    ['!(a)', ['b'], ['a', 'b/c']],
    ['!!(a)', ['a'], ['b']],
    ['\\@(a)', ['@(a)'], ['a']],
    ['@(a', ['@(a'], ['a']],
    ['app/(marketing)/**', ['app/(marketing)/x'], ['app/marketing/x']],
    ['**/*.ts?(x)', ['a.ts', 'a/b.tsx'], ['a.tsxx', 'a/b.tsy']],
    ['**(a)', ['', 'a', 'xa', 'aa'], ['a/a']],
    ['{1..3}.txt', ['1.txt', '3.txt'], ['0.txt', '4.txt', '01.txt', '1..3.txt']],
    ['{3..1}.txt', ['1.txt', '3.txt'], ['0.txt']],
    ['{8..12}', ['8', '12'], ['7', '13', '1', '08']],
    ['{01..10}', ['01', '05', '10'], ['1', '00', '11', '010']],
    ['{-2..2}', ['-2', '0', '2'], ['-3', '3', '-0', '-']],
    ['{1..9..2}', ['1', '9'], ['2', '11']],
    ['{9..1..4}', ['9', '5', '1'], ['7', '3']],
    ['{a..e}', ['a', 'e'], ['f', 'A', 'ab', '']],
    ['{a..g..3}', ['a', 'd', 'g'], ['b']],
    ['{{1..2},x}', ['1', '2', 'x'], ['3', '1..2']],
    ['{1..3,x}', ['1..3', 'x'], ['1', '2']],
    ['{1..a}', ['1..a'], ['1', 'a']],
    ['{1..}', ['1..'], ['1']],
    ['{1\\..3}', ['1..3'], ['2']],
    ['*(*(*(a|aa)))b', ['aab', 'b'], ['a'.repeat(200)]],
];
let wrong = 0;
for (const [pattern, yes, no] of rows) {
    const glob = new Bun.Glob(pattern);
    for (const s of yes) if (!glob.match(s)) { wrong++; console.log(pattern, 'has to match', s); }
    for (const s of no) if (glob.match(s)) { wrong++; console.log(pattern, 'must not match', s); }
}
console.log(rows.length, 'patterns,', wrong, 'wrong');
console.log([...new Bun.Glob('glob_!(x).mjs').scanSync(import.meta.dir)]);
