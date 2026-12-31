// The native walk of a bundle resolves names: "module" before "main", "paths" and "baseUrl" of tsconfig.json with
// "extends", and links. The walk in JavaScript (an option of `loader` asks for it) gives the same text.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pechka-resolve-')));
const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
};
write('node_modules/both/package.json', '{"name":"both","main":"main.js","module":"module.js"}');
write('node_modules/both/main.js', 'module.exports = "main";');
write('node_modules/both/module.js', 'export default "module";');
write('node_modules/indexed/package.json', '{"name":"indexed","module":"module.js"}');
write('node_modules/indexed/index.js', 'module.exports = "index";');
write('node_modules/indexed/module.js', 'export default "module";');
write('store/linked/index.js', 'globalThis.loads = (globalThis.loads || 0) + 1; module.exports = globalThis.loads;');
fs.symlinkSync(path.join(dir, 'store/linked'), path.join(dir, 'node_modules/one'), 'junction');
fs.symlinkSync(path.join(dir, 'store/linked'), path.join(dir, 'node_modules/two'), 'junction');
write('base.json', '{ "compilerOptions": { "paths": { "@lib/*": ["./lib/*"], "@lib/exact": ["./other.ts"], }, /* over */ } }');
write('tsconfig.json', '{\n  "extends": "./base.json", // the paths\n  "note": "a // b, }",\n}');
write('lib/a.ts', 'export const a: string = "lib a";');
write('other.ts', 'export const exact: string = "exact";');
write('sub/tsconfig.json', '{"compilerOptions":{"baseUrl":"./src"}}');
write('sub/src/deep/x.ts', 'export const x = "from baseUrl";');
write('sub/index.ts', 'export { x } from "deep/x";');
write('entry.ts', `
import both from 'both'; import indexed from 'indexed'; import one from 'one'; import two from 'two';
import { a } from '@lib/a'; import { exact } from '@lib/exact'; import { x } from './sub';
console.log(JSON.stringify([both, indexed, one, two, a, exact, x]));
`);
for (const target of ['bun', 'browser']) {
    const texts = [];
    for (const loader of [{}, { '.none': 'text' }]) {
        const r = await Bun.build({ entrypoints: [path.join(dir, 'entry.ts')], target, loader });
        texts.push(r.success ? await r.outputs[0].text() : r.logs.map(String).join('\n'));
    }
    console.log(target, 'the same text:', texts[0] === texts[1]);
    globalThis.loads = 0;
    write(target + '.mjs', texts[0]);
    await import(path.join(dir, target + '.mjs'));
}
globalThis.loads = 0;
await import(path.join(dir, 'entry.ts'));
fs.rmSync(dir, { recursive: true, force: true });
