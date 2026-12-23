// import.meta.glob (Bun 1.5), the queries of imports, the loaders of files, and the aliases of tsconfig.json. The expected
// results are those that Bun's documentation and tests state.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pechka-glob-')));
const put = (files) => { for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); } };
const module_ = (n) => "export default '" + n + "'; export const name = '" + n + "';";
put({
    'outside.ts': module_('outside'),
    'p/package.json': '{ "name": "p", "type": "module", "imports": { "#lib/*": "./src/lib/*", "#one": "./src/lib/a.ts" } }',
    'p/tsconfig.json': '{ // comments are fine\n "extends": "./base.json", "compilerOptions": { "paths": { "@/*": ["./src/*"], "exact": ["./src/lib/a.ts"], "many/*": ["./nope/*", "./src/other/*"] } } }',
    'p/base.json': '{ "compilerOptions": { "strict": true } }',
    'p/src/lib/a.ts': module_('a'), 'p/src/lib/b.ts': module_('b'), 'p/src/lib/c.ts': module_('c'), 'p/src/lib/Up.ts': module_('Up'),
    'p/src/lib/data.json': '{ "n": 1 }', 'p/src/lib/.dot.ts': module_('dot'), 'p/src/lib/.hid/h.ts': module_('h'),
    'p/src/lib/node_modules/k/i.ts': module_('k'), 'p/src/lib/deep/d.ts': module_('d'), 'p/src/other/o.ts': module_('o'),
    'p/src/[id]/(g)/{x}/p.ts': module_('p'), 'p/src/[id]/(g)/{x}/q.ts': module_('q'),
    'p/src/files/icon.svg': '<svg/>', 'p/src/files/code.ts': 'export default 1;', 'p/src/files/words.txt': 'some words',
    'p/src/loud/one.ts': "console.log('one');", 'p/src/loud/two.ts': "console.log('two');",
});
let n = 0, wrong = 0, made = 0;
const same = (name, got, want) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { wrong++; console.log('WRONG', name, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); } };
const run = async (file) => { const p = Bun.spawn([process.execPath, file], { cwd: path.join(dir, 'p'), stdout: 'pipe', stderr: 'pipe' }); const [o, e] = await Promise.all([p.stdout.text(), p.stderr.text()]); return (await p.exited) === 0 ? o.trimEnd() : 'FAILED ' + o + e; };
/// The JSON that each expression gives in a module at src/, in one process.
async function evaluate(name, cases, at = 'p/src/', tail = '') {
    const file = at + 'case' + made++ + '.ts';
    put({ [file]: 'const out: any[] = [];\nconst values = async (o: any) => { for (const k in o) if (typeof o[k] === "function") o[k] = (await o[k]()); return o; };\n' +
        'const keys = async (o: any) => { const v = { ...o }; for (const k in v) { v[k] = typeof v[k] === "function" ? (await v[k]()).default : v[k].default; } return v; };\n' +
        cases.map(([code]) => 'try { out.push(' + code + '); } catch (e: any) { out.push(e.name + ": " + e.message); }').join('\n') + '\nconsole.log(JSON.stringify(out));' + tail });
    const text = await run(path.join(dir, file));
    let got = [];
    try { got = JSON.parse(text); } catch { console.log(name, text); }
    cases.forEach(([code, want], i) => same(code, got[i], want));
}
const glob = (args) => 'await keys(import.meta.glob(' + args + '))';

// ---- patterns ----
await evaluate('patterns', [
    ['"./lib/*.ts"', { './lib/Up.ts': 'Up', './lib/a.ts': 'a', './lib/b.ts': 'b', './lib/c.ts': 'c' }],
    ['"./lib/[ab].ts", { eager: true }', { './lib/a.ts': 'a', './lib/b.ts': 'b' }],
    ['["./lib/*.ts", "./other/*.ts", "!**/[bU]*.ts"]', { './lib/a.ts': 'a', './lib/c.ts': 'c', './other/o.ts': 'o' }],
    ['"./lib/**/*.ts"', { './lib/Up.ts': 'Up', './lib/a.ts': 'a', './lib/b.ts': 'b', './lib/c.ts': 'c', './lib/deep/d.ts': 'd' }],
    ['"./lib/**/[h-k].ts", { exhaustive: true }', { './lib/.hid/h.ts': 'h', './lib/node_modules/k/i.ts': 'k' }],
    ['"./lib/*.json"', { './lib/data.json': { n: 1 } }],
    ['"/src/lib/[ab].ts"', { '/src/lib/a.ts': 'a', '/src/lib/b.ts': 'b' }],
    ['["./lib/a.ts", "/src/lib/b.ts"]', { '/src/lib/a.ts': 'a', '/src/lib/b.ts': 'b' }],
    ['["/src/lib/[ab].ts", "!./lib/a.ts"]', { '/src/lib/b.ts': 'b' }],
    ['"/../outside.ts"', { '../outside.ts': 'outside' }],
    ['"../../outside.ts"', { '../../outside.ts': 'outside' }],
    ['"./**/[ad].ts", { base: "./lib" }', { './a.ts': 'a', './deep/d.ts': 'd' }],
    ['"../other/*.ts", { base: "./lib" }', { '../other/o.ts': 'o' }],
    ['"/src/lib/a.ts", { base: "./other" }', { '../lib/a.ts': 'a' }],
    ['"./a.ts", { base: "/src/lib" }', { './a.ts': 'a' }],
    ['"./lib/a.ts", { base: "" }', { './lib/a.ts': 'a' }],
    ['"./lib/a.ts", { base: "/src/li" + "b" }', 'TypeError: Expected the "import.meta.glob" option "base" to be a string literal, but got binary'],
    ['"./none/*.ts"', {}], ['[]', {}], ['["!./lib/a.ts"]', {}], ['"./*.ts"', {}],
    ['["./lib/a.ts", , "./lib/a.ts"]', { './lib/a.ts': 'a' }],
    ['"./lib/{a,c}.ts"', { './lib/a.ts': 'a', './lib/c.ts': 'c' }],
    ['"./lib/{a..c}.ts"', { './lib/a.ts': 'a', './lib/b.ts': 'b', './lib/c.ts': 'c' }],
    ['"./lib/?.ts"', { './lib/a.ts': 'a', './lib/b.ts': 'b', './lib/c.ts': 'c' }],
    ['"./lib/[!a].ts"', { './lib/b.ts': 'b', './lib/c.ts': 'c' }],
    ['"./lib/+(a|b).ts"', {}],
    ['"./lib/deep/.././/*/../a.ts"', { './lib/a.ts': 'a' }],
    ['"./lib/.*.ts"', { './lib/.dot.ts': 'dot' }], ['"./lib/.hid/*.ts"', { './lib/.hid/h.ts': 'h' }],
    ['"./lib/node_modules/**/*.ts"', { './lib/node_modules/k/i.ts': 'k' }],
    ['["./lib/node_modules/**/*.ts", "./lib/a.ts"]', { './lib/a.ts': 'a' }],
    ['"./lib/*/k/*.ts"', {}],
    ['"./*/*/*/[pq].ts"', { './[id]/(g)/{x}/p.ts': 'p', './[id]/(g)/{x}/q.ts': 'q' }],
    [String.raw`"./\\[id\\]/\\(g\\)/\\{x\\}/p.ts"`, { './[id]/(g)/{x}/p.ts': 'p' }],
    ['"**/[dq].ts"', { '/src/[id]/(g)/{x}/q.ts': 'q', '/src/lib/deep/d.ts': 'd' }],
    ['"@/lib/[ab].ts"', { '/src/lib/a.ts': 'a', '/src/lib/b.ts': 'b' }],
    ['["@/lib/[ab].ts", "!@/lib/a.ts"]', { '/src/lib/b.ts': 'b' }],
    ['"exact"', { '/src/lib/a.ts': 'a' }], ['"many/*.ts"', {}], ['"@/lib/a.ts", { base: "./lib" }', { './a.ts': 'a' }],
    ['"#lib/**/d.ts"', { '/src/lib/deep/d.ts': 'd' }], ['"#one"', { '/src/lib/a.ts': 'a' }],
    ['`./lib/a.ts` as const', { './lib/a.ts': 'a' }],
    ['("./lib/a.ts"), { "eager": !0, } as const', { './lib/a.ts': 'a' }],
].map(([args, want]) => [glob(args), want]));
await evaluate('in a directory with glob syntax', [
    [glob('["./*.ts", "!./case*"]'), { './p.ts': 'p', './q.ts': 'q' }],
    [glob('"../../../lib/a.ts"'), { '../../../lib/a.ts': 'a' }],
    [glob('"/src/*/*/*/p.ts"'), { '/src/[id]/(g)/{x}/p.ts': 'p' }],
], 'p/src/[id]/(g)/{x}/');

// ---- options, and the source that takes the place of a call ----
const text = (options) => 'String(import.meta.glob("./lib/a.ts", ' + options + ')["./lib/a.ts"])';
await evaluate('options', [
    [text('{ query: "?x=1" }'), '() => import("./lib/a.ts?x=1")'], [text('{ query: "x=1" }'), '() => import("./lib/a.ts?x=1")'],
    [text('{ query: "" }'), '() => import("./lib/a.ts")'], [text('{ query: {} }'), '() => import("./lib/a.ts")'],
    [text('{ query: { x: 1, y: "z", b: true, f: 1.5, e: "" } }'), '() => import("./lib/a.ts?x=1&y=z&b=true&f=1.5&e")'],
    [text('{ query: { "a b": "c&d/é~!*\'()", big: 1e21, neg: -0, "k=": "=+#%^" } }'), "() => import(\"./lib/a.ts?a+b=c%26d%2F%C3%A9~!*'()&big=1e%2B21&neg=0&k%3D==%2B%23%25^\")"],
    [text('{ query: "?x", import: "name" }'), '() => import("./lib/a.ts?x").then((m) => m.name)'],
    [text('{ import: "not a name" }'), '() => import("./lib/a.ts").then((m) => m["not a name"])'],
    [text('{ import: "*" }'), '() => import("./lib/a.ts")'], [text('{ as: "other" }'), '() => import("./lib/a.ts?other")'],
    ['await values(import.meta.glob("./lib/[ab].ts", { import: "name" }))', { './lib/a.ts': 'a', './lib/b.ts': 'b' }],
    ['import.meta.glob("./lib/[ab].ts", { import: "name", eager: true })', { './lib/a.ts': 'a', './lib/b.ts': 'b' }],
    ['import.meta.glob("./lib/*.json", { import: "n", eager: true })', { './lib/data.json': 1 }],
    ['await values(import.meta.glob("./files/*", { query: "?raw", import: "default" }))', { './files/code.ts': 'export default 1;', './files/icon.svg': '<svg/>', './files/words.txt': 'some words' }],
    ['import.meta.glob("./files/*", { as: "raw", eager: true })', { './files/code.ts': 'export default 1;', './files/icon.svg': '<svg/>', './files/words.txt': 'some words' }],
    ['Object.values(import.meta.glob("./files/*", { as: "url", eager: true })).map((p: any) => p.slice(-14))', ['/files/code.ts', 'files/icon.svg', 'iles/words.txt']],
    ...['(import.meta.glob("./lib/[ab].ts"))', 'import.meta.glob("./lib/[ab].ts")!', 'import.meta.glob<any>("./lib/[ab].ts")', 'import.meta.glob<{ a: () => void }>("./lib/[ab].ts")', '(import.meta.glob)("./lib/[ab].ts")',
        'import.meta.glob!("./lib/[ab].ts")', '(import.meta.glob as any)("./lib/[ab].ts")', '(import.meta).glob("./lib/[ab].ts")', '(import.meta as any).glob("./lib/[ab].ts")',
        'import.meta /* c */ .glob(\n  // the files\n  "./lib/[ab].ts",\n)'].map((code) => ['Object.keys(' + code + ')', ['./lib/a.ts', './lib/b.ts']]),
    ['typeof import.meta.glob', 'function'], ['"glob" in import.meta', true],
    ...['import.meta.glob?.("./lib/a.ts")', 'import.meta["glob"]("./lib/a.ts")', '(0, import.meta.glob)("./lib/a.ts")'].map((code) =>
        [code, 'TypeError: "import.meta.glob" is expanded at transpile time, so call it directly and pass literals']),
]);
await evaluate('a file with its own function', [['(import.meta.glob = (p: any) => "own " + p, import.meta.glob("./lib/*.ts"))', 'own ./lib/*.ts']]);
await evaluate('no call that can be replaced', [['typeof import.meta.glob', 'undefined'], ['import.meta.glob ? import.meta.glob("lib/*.ts") : "fallback"', 'fallback']]);
same('order', await run((put({ 'p/src/order.ts': 'import "./other/o.ts";\nconsole.log("entry"); function f() { return import.meta.glob("./loud/*.ts", { eager: true }); }' }), path.join(dir, 'p/src/order.ts'))), 'one\ntwo\nentry');
same('only the keys', await run((put({ 'p/src/keys.ts': 'if (false) import.meta.glob("./loud/*.ts", { eager: true });\nconsole.log(Object.keys(import.meta.glob("./loud/*.ts", { eager: true })).join());' }), path.join(dir, 'p/src/keys.ts'))), './loud/one.ts,./loud/two.ts');
same('statements', await run((put({ 'p/src/lines.ts': 'const f = (x) => { throw x }\nimport.meta.glob("./lib/*.ts")\nconst g = f\nimport.meta.glob("./lib/a.ts")["./lib/a.ts"]\nconsole.log(new Error().stack.split("\\n")[1].match(/lines.ts:(\\d+)/)[1])' }), path.join(dir, 'p/src/lines.ts'))), '5');
put({ 'p/src/lazy.cjs': 'module.exports = Object.keys(import.meta.glob("./lib/[ab].ts"));', 'p/src/eager.cjs': 'module.exports = import.meta.glob("./lib/a.ts", { eager: true });',
    'p/src/guarded.cjs': 'module.exports = typeof import.meta.glob === "function" ? import.meta.glob("./lib/a.ts", { eager: true }) : "fallback";' });
await evaluate('CommonJS', [['require("./lazy.cjs")', ['./lib/a.ts', './lib/b.ts']], ['require("./guarded.cjs")', 'fallback'],
    ['require("./eager.cjs")', 'TypeError: The "import.meta.glob" option "eager" needs import statements, so it can\'t be used in a CommonJS module']]);

// ---- calls that are refused ----
const pattern = 'Expected a glob pattern to be a string literal, but got ', start = 'Expected a glob pattern to start with "/", "./", "../", "**" or a path alias, but got ', option = 'Expected the "import.meta.glob" option ';
const refused = [
    ['', '"import.meta.glob" expects 1 or 2 arguments, but got 0'], ['"./a", {}, 1', '"import.meta.glob" expects 1 or 2 arguments, but got 3'],
    ['1', pattern + 'number', 18], ['variable', pattern + 'identifier', 18], ['"./lib/" + variable', pattern + 'binary', 18], ['`./lib/${variable}.ts`', pattern + 'template', 18],
    ['["./lib/*.ts", 2]', pattern + 'number', 33], ['["./lib/*.ts", ...variable]', pattern + '...', 33], ['variable.x', pattern + 'dot', 18], ['true ? "./a" : ""', pattern + 'if', 18],
    ['"./*.ts", 1', 'Expected the options of "import.meta.glob" to be an object literal, but got number', 28], ['"./*.ts", null', 'Expected the options of "import.meta.glob" to be an object literal, but got null', 28],
    ['"./*.ts", { eager: variable }', option + '"eager" to be a boolean literal, but got identifier', 37], ['"./*.ts", { eager: "yes" }', option + '"eager" to be a boolean literal, but got string', 37],
    ['"./*.ts", { eager: !variable }', option + '"eager" to be a boolean literal, but got unary', 37], ['"./*.ts", { eager() {} }', option + '"eager" to be a boolean literal, but got function', 35],
    ['"./*.ts", { import: 1 }', option + '"import" to be a string literal, but got number', 38], ['"./*.ts", { base: "lib" }', option + '"base" to start with "/", "./" or "../", but got "lib"', 36],
    ['"./*.ts", { query: 1 }', option + '"query" to be a string or an object literal, but got number', 37],
    ['"./*.ts", { query: { a: {} } }', 'Expected a value of the "import.meta.glob" option "query" to be a string, number or boolean literal, but got object', 42],
    ['"./*.ts", { nope: 1 }', 'Unknown "import.meta.glob" option "nope"', 30], ['"./*.ts", { ...variable }', 'Expected the options of "import.meta.glob" to be plain properties', 33],
    ['"./*.ts", { [variable]: true }', 'Expected the name of an "import.meta.glob" option to be a literal, but got identifier', 31],
    ['"./*.ts", { get eager() { return true } }', 'Expected the options of "import.meta.glob" to be plain properties', 34],
    ['"./*.ts", { as: "raw", query: "?x" }', 'The "import.meta.glob" options "as" and "query" cannot be used together', 28],
    ['"./*.ts", { as: "url", import: "name" }', option + '"import" to be "default" or "*" when "as" is "url", but got "name"', 28],
    ['"./*.ts", { caseSensitive: false }', 'The "import.meta.glob" option "caseSensitive: false" is not supported', 45],
    ['"lib/*.ts"', start + '"lib/*.ts"', 18], ['""', start + '""', 18], ['["./*.ts", "!lib/a.ts"]', start + '"lib/a.ts"', 29], ['"#nope/*.ts"', start + '"#nope/*.ts"', 18],
    ['"./l\\0ib/*.ts"', 'Expected a glob pattern without a null byte', 18],
];
await evaluate('refused', refused.map(([args, message]) => ['import.meta.glob(' + args + ')', 'TypeError: ' + message]));
put(Object.fromEntries(refused.map(([args], i) => ['p/src/bad/' + i + '.ts', 'const variable: any = [];\n\nimport.meta.glob(' + args + ');\n'])));
await evaluate('where', refused.filter((r) => r[2]).map(([, , column]) => [refused.findIndex((r) => r[2] === column), column]).map((_, k) => {
    const i = refused.indexOf(refused.filter((r) => r[2])[k]);
    return ['await import("./bad/" + ' + i + ' + ".ts").catch((e) => e.stack.match(/:(\\d+):(\\d+)\\)?$/m).slice(1).map(Number))', [3, refused[i][2]]];
}));

// ---- the bundler ----
put({ 'p/src/bundle.ts': 'import raw from "./files/words.txt?raw"; import { name } from "@/lib/c";\nconst lazy = import.meta.glob("./lib/[ab].ts", { import: "name" });\nconst out: any = [];\nfor (const k in lazy) out.push(k, await lazy[k]());\nconsole.log(JSON.stringify([raw, name, out, import.meta.glob("./lib/*.ts", { eager: true, import: "default" })]));' });
{
    const p = Bun.spawnSync([process.execPath, 'build', '--target=bun', '--outfile=' + path.join(dir, 'out.js'), path.join(dir, 'p/src/bundle.ts')], { cwd: path.join(dir, 'p') });
    same('build', p.exitCode, 0);
    fs.renameSync(path.join(dir, 'p/src'), path.join(dir, 'gone'));
    same('bundled', JSON.parse(await run(path.join(dir, 'out.js'))), ['some words', 'c', ['./lib/a.ts', 'a', './lib/b.ts', 'b'], { './lib/Up.ts': 'Up', './lib/a.ts': 'a', './lib/b.ts': 'b', './lib/c.ts': 'c' }]);
    fs.renameSync(path.join(dir, 'gone'), path.join(dir, 'p/src'));
}

// ---- queries, types and aliases of imports ----
put({ 'p/src/count.ts': 'export default (globalThis.count = (globalThis.count || 0) + 1); export const at = [import.meta.url, import.meta.path, import.meta.file].map((s) => s.slice(-10));',
    'p/src/v.json5': '{ x: 0x10, }', 'p/src/v.jsonc': '{ "x": 1, /* c */ }', 'p/src/v.xml': '<a>1</a>', 'p/src/v.md': '# T', 'p/src/v.unknown': 'z', 'p/src/w.js': 'postMessage("from the worker")',
    'p/src/i.svg': '<svg a="b">é</svg>', 'p/src/add.wasm': new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]) });
await evaluate('imports', [
    ['[(await import("./count.ts")).default, (await import("./count.ts?1")).default, (await import("./count.ts?2")).default, (await import("./count.ts?1")).default]', [1, 2, 3, 2]],
    ['(await import("./count?q#h")).at', ['unt.ts?q#h', 'c/count.ts', 'count.ts']],
    ['[(await import("./lib/a.ts?raw")).default.length, (await import("./files/words.txt")).default, require("./files/words.txt").default]', [module_('a').length, 'some words', 'some words']],
    ['(await import("./lib/a.ts?url")).default.slice(-13)', '/src/lib/a.ts'], ['(await import("./v.unknown")).default.slice(-14)', '/src/v.unknown'],
    ['[(await import("./v.json5")).x, (await import("./v.jsonc")).x, (await import("./v.xml")).a, (await import("./v.md")).default]', [16, 1, '1', '<h1>T</h1>\n']],
    ['(await import("./v.unknown", { with: { type: "text" } })).default', 'z'], ['(await import("./lib/data.json", { with: { type: "text" } })).default', '{ "n": 1 }'],
    ['[...(await import("./v.unknown", { with: { type: "bytes" } })).default]', [122]], ['(await import("./lib/data.json", { with: { type: "file" } })).default.slice(-9)', 'data.json'],
    ['(await import("./i.svg?inline")).default.startsWith("data:image/svg+xml")', true], ['await (await fetch((await import("./i.svg?inline")).default)).text()', '<svg a="b">é</svg>'],
    ['(await (await import("./add.wasm?init")).default()).exports.add(2, 3)', 5],
    ['await new Promise((done) => { import("./w.js?worker").then((m) => { const w = new m.default(); w.onmessage = (e: any) => { w.terminate(); done(e.data); }; }); })', 'from the worker'],
    ['[(await import("@/lib/a")).default, (await import("exact")).default, require("@/lib/b.ts").default, (await import("many/o")).default]', ['a', 'a', 'b', 'o']],
    ['[import.meta.resolve("@/lib/a?x").slice(-9), require.resolve("exact").slice(-7)]', ['ib/a.ts?x', '/a.ts'.padStart(7, 'ib')]],
]);
fs.rmSync(dir, { recursive: true });
console.log(n, 'checks,', wrong, 'wrong');
