// Bun.diff (Bun 1.5). The expected results are those that Bun's documentation and tests state.
import { diff } from 'bun';
const M = '\\ No newline at end of file';
let n = 0, wrong = 0;
const show = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));
const same = (name, got, want) => { n++; if (show(got) !== show(want)) { wrong++; console.log('WRONG', name, '\n  got ', show(got), '\n  want', show(want)); } };
const fails = (name, fn, code, message) => {
    n++;
    let e = null;
    try { fn(); } catch (x) { e = x; }
    if (e === null || (code === 'SyntaxError' ? e.name : e.code) !== code || (message !== undefined && e.message !== message)) {
        wrong++;
        console.log('WRONG', name, '\n  got ', e && (e.code || e.name) + ': ' + e.message, '\n  want', code + ': ' + message);
    }
};
const short = (c) => c && c.map((x) => (x.added ? '+' : x.removed ? '-' : '=') + show(x.value) + x.count).join(' ');

// lines, words, chars, arrays
same('shape', diff.lines('a\nb\n', 'a\nc\n'), [{ value: 'a\n', added: false, removed: false, count: 1 }, { value: 'b\n', added: false, removed: true, count: 1 }, { value: 'c\n', added: true, removed: false, count: 1 }]);
for (const [fn, a, b, want] of [
    ['lines', '', '', ''],
    ['lines', 'a\nb', 'a\nb\n', '="a\\n"1 -"b"1 +"b\\n"1'],
    ['lines', '\n\n', '\n\n\n', '="\\n\\n"2 +"\\n"1'],
    ['lines', 'x\na\nb\na\nb\nc\n', 'a\nb\na\nb\na\nb\nc\n', '-"x\\n"1 ="a\\nb\\na\\nb\\n"4 +"a\\nb\\n"2 ="c\\n"1'],
    ['lines', 'a\nb\n', 'b\na\n', '-"a\\n"1 ="b\\n"1 +"a\\n"1'],
    ['words', 'the quick fox', 'the slow fox', '="the "2 -"quick"1 +"slow"1 =" fox"2'],
    ['words', 'a\r\nb', 'a\rb', '="a"1 -"\\r\\n"1 +"\\r"1 ="b"1'],
    ['words', 'f(a);', 'f(a));', '="f(a)"4 +")"1 =";"1'],
    ['words', 'a×bˇc', 'a×bˇd', '="a×bˇ"4 -"c"1 +"d"1'],
    ['words', 'привет мир', 'привет друг', '="привет "2 -"мир"1 +"друг"1'],
    ['words', 'Bun을', 'Node을', '-"Bun"1 +"Node"1 ="을"1'],
    ['words', '世界', '世间', '="世"1 -"界"1 +"间"1'],
    ['chars', 'ABCABBA', 'CBABAC', '-"AB"2 ="C"1 +"B"1 ="AB"2 -"B"1 ="A"1 +"C"1'],
    ['chars', '😀😀a', '😀😀b', '="😀😀"2 -"a"1 +"b"1'],
    ['arrays', [1, 2, 3], [1, 3, 4], '=[1]1 -[2]1 =[3]1 +[4]1'],
    ['arrays', [1, null], ['1', undefined], '-[1,null]2 +["1",null]2'],
    ['arrays', [NaN], [NaN], '-[null]1 +[null]1'],
]) same(fn + ' ' + show(a) + ' ' + show(b), short(diff[fn](a, b)), want);
same('ignoreCase', short(diff.words('The Fox', 'the dog', { ignoreCase: true })), '="the "2 -"Fox"1 +"dog"1');
same('ignoreWhitespace', short(diff.lines('a\n b\nc\n', '\ta \r\nb\nd\n', { ignoreWhitespace: true })), '="\\ta \\r\\nb\\n"2 -"c\\n"1 +"d\\n"1');
same('stripTrailingCr', short(diff.lines('a\r\nb\r\n', 'a\nc\r\n', { stripTrailingCr: true })), '="a\\n"1 -"b\\n"1 +"c\\n"1');
same('maxEditLength', [5, 6].map((maxEditLength) => diff.chars('abc', 'xyz', { maxEditLength }) !== undefined), [false, true]);
fails('maxEditLength', () => diff.chars('a', 'b', { maxEditLength: -1 }), 'ERR_OUT_OF_RANGE', 'The value of "options.maxEditLength" is out of range. It must be an integer >= 0 or Infinity. Received -1');
fails('timeout', () => diff.lines('', '', { timeout: 100 }), 'ERR_INVALID_ARG_VALUE', "The property 'options.timeout' is not supported");
fails('type', () => diff.lines(1, 'a'), 'ERR_INVALID_ARG_TYPE');

// The pick among the shortest diffs, against the table of distances.
let seed = 1;
const next = (below) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % below;
const similar = (alphabet, max) => {
    const a = Array.from({ length: next(max) }, () => alphabet[next(alphabet.length)]), b = a.slice();
    for (let i = next(max / 2); i > 0; i--) b.splice(next(b.length + 1), next(3), ...Array.from({ length: next(3) }, () => alphabet[next(alphabet.length)]));
    return [a, b];
};
const reference = (a, b) => {
    const t = Array.from({ length: a.length + 1 }, (_, x) => Array.from({ length: b.length + 1 }, (_, y) => x + y));
    for (let x = 1; x <= a.length; x++) for (let y = 1; y <= b.length; y++) t[x][y] = a[x - 1] === b[y - 1] ? t[x - 1][y - 1] : 1 + Math.min(t[x - 1][y], t[x][y - 1]);
    const runs = [];
    for (let x = a.length, y = b.length; x > 0 || y > 0;) {
        const op = y > 0 && t[x][y - 1] < t[x][y] ? '+' : x > 0 && t[x - 1][y] < t[x][y] ? '-' : '=';
        const token = op === '+' ? b[--y] : op === '-' ? a[--x] : (--x, b[--y]);
        if (runs.length && runs[0][0] === op) { runs[0][1] = token + runs[0][1]; runs[0][2]++; } else runs.unshift([op, token, 1]);
    }
    return runs.map(([op, value, count]) => op + show(value) + count).join(' ');
};
for (let i = 0; i < 300; i++) {
    const [a, b] = similar(['a\n', 'b\n', '\n', 'ab\n', '}\n'], i % 25 ? 16 : 200);
    same('pick ' + i, short(diff.lines(a.join(''), b.join(''))), reference(a, b));
}
// Many edits: correct, and the shortest where that is known.
{
    const lines = (f) => Array.from({ length: 10000 }, (_, i) => f(i) + '\n').join('');
    const [a, b] = [lines((i) => i), lines((i) => 9999 - i)];
    same('reversed', diff.lines(a, b).reduce((s, c) => s + (c.added || c.removed ? c.count : 0), 0), 19998);
    const [c, d] = [lines(() => next(30)), lines(() => next(30))];
    same('unrelated', diff.applyPatch(c, diff.createPatch(c, d)) === d, true);
}

// hunks and createPatch
same('hunks', diff.hunks('a\nb\nc\n', 'a\nx\nc\n', { context: 1 }), [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' a', '-b', '+x', ' c'] }]);
const text = Array.from({ length: 20 }, (_, i) => i + 1 + '\n').join('');
const changed = (...l) => Array.from({ length: 20 }, (_, i) => (l.includes(i + 1) ? 'x' : i + 1) + '\n').join('');
for (const [b, context, want] of [
    [changed(10), undefined, [[7, 7, 7, 7]]], [changed(10), 0, [[10, 1, 10, 1]]], [changed(10), Infinity, [[1, 20, 1, 20]]],
    [changed(2, 19), 3, [[1, 5, 1, 5], [16, 5, 16, 5]]], [changed(5, 10), 2, [[3, 10, 3, 10]]], [changed(5, 11), 2, [[3, 5, 3, 5], [9, 5, 9, 5]]],
    [text.replace('\n3\n', '\nx\n3\n'), 0, [[3, 0, 3, 1]]], [text.replace('\n3\n', '\n'), 0, [[3, 1, 3, 0]]],
]) same('ranges', diff.hunks(text, b, { context }).map((h) => [h.oldStart, h.oldLines, h.newStart, h.newLines]), want);
const body = '@@ -1 +1 @@\n-a\n+b\n';
for (const [o, want] of [
    [{}, ''], [{ oldFileName: 'o' }, '--- o\n+++ o\n'], [{ oldFileName: 'f', oldHeader: 'é', newHeader: '世' }, '--- f\té\n+++ f\t世\n'],
    [{ oldFileName: 'a b', newHeader: 'x' }, '--- a b\t\n+++ a b\tx\n'], [{ oldFileName: ' a', newFileName: 'b ' }, '--- " a"\t\n+++ "b "\t\n'],
    [{ oldFileName: 'é\t"\\', newFileName: '世' }, '--- "\\303\\251\\t\\"\\\\"\n+++ "\\344\\270\\226"\n'],
]) same('createPatch ' + show(o), diff.createPatch('a\n', 'b\n', o), want + body);
same('empty range', diff.createPatch('', 'a\n'), '@@ -0,0 +1 @@\n+a\n');
same('equal', diff.createPatch('a\n', 'a\n', { oldFileName: 'f' }), '');
fails('header', () => diff.createPatch('a', 'b', { newHeader: '' }), 'ERR_INVALID_ARG_VALUE', "The property 'options.newHeader' requires 'options.oldFileName' or 'options.newFileName'");

// parsePatch
const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] };
const rule = '='.repeat(67);
const sorted = (files) => files.map((f) => Object.fromEntries(Object.entries(f).sort()));
for (const [patch, want] of [
    ['text\n', []],
    ['@@ -1,2 +1,2 @@\n-a\n+b', [{ hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: ['-a', '+b', ''] }] }]],
    ['--- a\t2024-01-01 \tz\n+++ b\n' + body, [{ oldFileName: 'a', oldHeader: '2024-01-01', newFileName: 'b', newHeader: '', hunks: [hunk] }]],
    ['Index: a b \n' + rule + '\n' + body, [{ index: 'a b', hunks: [hunk] }]],
    ['diff -r 9117c6 -r 273ce1 .hgignore\n' + body, [{ index: '.hgignore', hunks: [hunk] }]],
    ['Subject: x\n\n---\n f | 2 +-\n\ndiff --git a/f b/f\n' + body + '-- \n2.43.0\n', [{ isGit: true, oldFileName: 'a/f', newFileName: 'b/f', hunks: [hunk] }]],
    ['diff --git a/x b/y b/z\nsimilarity index 100%\nrename from x b/y\nrename to "z\\n"\ndiff --git a/x b/y b/x b/y\nold mode 100644\nnew mode 100755\n', [
        { isGit: true, isRename: true, oldFileName: 'a/x b/y', newFileName: 'b/z\n', hunks: [] },
        { isGit: true, oldMode: '100644', newMode: '100755', oldFileName: 'a/x b/y', newFileName: 'b/x b/y', hunks: [] }]],
    [body + rule + '\n' + body, [{ hunks: [hunk] }, { hunks: [hunk] }]],
    ['Index: f\n' + rule + '\ndiff --git a/f b/f\n--- a/f\t(revision 1)\n+++ b/f\t(working copy)\n' + body, [
        { index: 'f', isGit: true, oldFileName: 'a/f', oldHeader: '(revision 1)', newFileName: 'b/f', newHeader: '(working copy)', hunks: [hunk] }]],
    ['--- x\n--- o\n+++ n\n' + body, [{ oldFileName: 'o', oldHeader: '', newFileName: 'n', newHeader: '', hunks: [hunk] }]],
    ['Subject: x\n\n' + rule + '\n--- x\ndiff --git a/f b/f\n' + body, [{ isGit: true, oldFileName: 'a/f', newFileName: 'b/f', hunks: [hunk] }]],
]) same('parse ' + show(patch), sorted(diff.parsePatch(patch)), sorted(want));
for (const [patch, message] of [
    ['@@ -1 +1 @@', 'Added line count did not match for hunk at line 1'], ['@@ -1,2 +1 @@\n-a\n+b', 'Removed line count did not match for hunk at line 1'],
    ['@@ -1 +1,2 @@\n-a\n+b\n', 'Hunk at line 1 contained invalid line '], ['\n@@ -1 +1 @@\n-a\né\n', 'Hunk at line 2 contained invalid line é'],
    [body + ' c\n', 'Hunk at line 1 has more lines than expected (expected 1 old lines and 1 new lines)'],
    ['--- f\n+++ f\n-a\n+b\n', 'Hunk at line 3 does not start with "@@ -start,lines +start,lines @@"'],
    ['@@ -2147483648 +1 @@\n-a\n+b\n', 'Hunk at line 1 does not start with "@@ -start,lines +start,lines @@"'],
    ['--- 世\n' + body, 'Missing "+++ ..." file header for 世'], ['+++ b\n' + body, 'Missing "--- ..." file header for b'],
    ['Index: f\n--- f\nIndex: g\n', 'Missing "+++ ..." file header for f'], ['*** o\n--- n\n***************\ndiff --git a/g b/g\n', 'Missing "+++ ..." file header for n'],
]) fails('parse ' + show(patch), () => diff.parsePatch(patch), 'SyntaxError', message);

// applyPatch
const replace = (oldStart) => ({ oldStart, lines: ['-a', '+b'] });
const at = (oldStart, ...lines) => ({ oldStart, lines });
for (const [source, hunks, want] of [
    ['a\na\na\n', [replace(2)], 'a\nb\na\n'], ['a\nx\na\n', [replace(2)], 'a\nx\nb\n'], ['x\na\nx\nx\na\n', [replace(3)], 'x\nb\nx\nx\na\n'],
    ['x\nx\na\na\na\na\n', [replace(1), replace(3)], 'x\nx\nb\na\nb\na\n'], ['a\nc\n', [at(2, '-c'), replace(5)]], ['c\na\n', [at(1, '-c', ' a'), replace(2)], 'b\n'],
    ['a\nc\n', [at(2, '+b')], 'a\nb\nc\n'], ['a\n\n', [at(2, '-', '+b', M)], 'a\nb'], ['a\n\na\n', [at(3, '-a', '+b', ' ')], 'a\n\nb\n'], ['c\na\nx', [at(1, '-c', ' a', M)], 'a\nx'],
    ['', [at(1, '+a')], 'a\n'], ['a', [at(1, '-a', M, '+a')], 'a\n'], ['a\n', [at(1, '-a', M, '+a')]], ['a\n', [at(1, '-a', '+a', M)], 'a'], ['a', [at(1, '-a', '+a', M)]],
    ['a\r\nc\r\n', [replace(1)], 'b\r\nc\r\n'], ['c\r\na', [at(1, ' c', '-a', M, '+b', M)], 'c\r\nb'], ['a\nc\n', [at(1, '-a\r', '+b\r')], 'b\nc\n'], ['a\r\nc\n', [replace(1)]],
    ['a\r\n', [at(1, '-a\r', '+b')], 'b\n'], ['a\n', [at(4, '+b')], 'a\nb\n'], ['a\nc\n', [at(0, '+b'), at(2, '+b')], 'b\na\nb\nc\n'], ['b\na\n', [replace(1)], 'b\nb\n'],
    ['\na\n', [at(3, '-', '+b')], 'b\na\n'], ['a\n', [at(1, ' a', ' ', '+b')]], ['x\r\na', [at(3, '+b')]], ['y\nx\r\na', [at(3, '-a')]], ['a\r', [at(1, '-a\r', '+b\r')], 'b\r'],
    ['x\na', [at(2, '-a\r', M + '\r', '+b\r', M)], 'x\nb'], ['x\na\r', [at(2, '-a\r', M, '+b\r', M)], 'x\nb\r'], ['a\na\n', [at(1, '-a', '+b', M)], 'a\nb'],
    ['y\na\nx\na\n', [at(2, ' a', '+b')], 'y\na\nx\na\nb\n'], ['a\nx\na', [at(1, ' a', '+b')], 'a\nb\nx\na'], ['c\na\n', [replace(2), at(2, ' a', '+b')]],
]) {
    if (want === undefined) fails('apply ' + show([source, hunks]), () => diff.applyPatch(source, hunks), 'ERR_PATCH_DOES_NOT_APPLY');
    else { let got; try { got = diff.applyPatch(source, hunks); } catch (e) { got = e.message; } same('apply ' + show([source, hunks]), got, want); }
}
for (const [source, hunks, why] of [
    ['x\n', [replace(1)], 'Hunk 1 does not apply: expected "a" at line 1, found "x"'], ['x\na\nc\n', [replace(1), at(2, '-d')], 'Hunk 2 does not apply: expected "d" at line 3, found "c"'],
    ['', [replace(9)], 'Hunk 1 does not apply: expected "a" at line 1, found the end of the source'], ['b\n', [replace(1)], 'Hunk 1 does not apply: the source already has its changes'],
    ['a\nc\n', [at(2, '-c'), at(1, '+b')], 'Hunk 2 does not apply: it goes before the end of the previous hunk'],
    ['a\n', [at(1, '-a', M, '+a')], 'Hunk 1 does not apply: the source does not end as the hunk says'],
    ['a\nb\n', diff.createPatch('a\n', 'a\nb\n'), 'Hunk 1 does not apply: the source already has its changes'],
]) fails('why ' + show(hunks), () => diff.applyPatch(source, hunks), 'ERR_PATCH_DOES_NOT_APPLY', why);
fails('no patch', () => diff.applyPatch('a\n', 'Sorry.'), 'SyntaxError', 'The patch has no line that starts with "@@ -start,lines +start,lines @@"');
fails('two files', () => diff.applyPatch('a\n', 'Index: a\nIndex: b\n'), 'ERR_INVALID_ARG_VALUE', "The argument 'patch' must change one file. Received a patch for 2 files");
fails('binary', () => diff.applyPatch('a', 'diff --git a/f b/f\nBinary files a/f and b/f differ\n'), 'ERR_INVALID_ARG_VALUE', "The argument 'patch' must change a text file. Received a binary patch");
{
    const patch = diff.createPatch('a\n\n\n\nx\n', 'b\n\n\n\nx\n').trim();
    same('trimmed', diff.applyPatch('a\n\n\n\nx\n', patch), 'b\n\n\n\nx\n');
    same('trimmed, CRLF', diff.applyPatch('a\r\n\r\n\r\n\r\n', patch), 'b\r\n\r\n\r\n\r\n');
    const converted = diff.createPatch('a\nc\n', 'b\nc\n').replaceAll('\n', '\r\n').trim();
    same('converted', diff.applyPatch('a\nc\n', converted), 'b\nc\n');
}
for (let i = 0; i < 300; i++) {
    const [a, b] = similar(['a\n', 'b\n', '\n', '-- a\n', '++ b\n', '\\\n', '@@ -1 +1 @@\n', '世\n'], 30).map((l) => l.join('') + ['', 'end'][next(2)]);
    const o = { context: next(4), oldFileName: 'f' }, patch = diff.createPatch(a, b, o), hunks = diff.hunks(a, b, o);
    same('undo, parsed ' + i, diff.parsePatch(patch)[0]?.hunks ?? [], hunks);
    let got;
    try { got = diff.applyPatch(a, patch); } catch (e) { got = e.message; }
    same('undo ' + i + ' ' + show([a, b, o.context]), got, b);
}
console.log(n, 'checks,', wrong, 'wrong');
