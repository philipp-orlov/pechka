// `--watch`: the program runs again when a file that it loaded changes, and with --check after a type error is gone.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
put('tsconfig.json', '{ "compilerOptions": { "types": [], "lib": ["esnext", "dom"] } }');
put('types.d.ts', 'export type T = number;\n');
put('value.ts', 'import type { T } from "./types";\nexport const value: T = 1;\n');
put('main.ts', 'import { value } from "./value";\nconsole.log("value", value, process.argv.length);\nsetInterval(() => {}, 1000);\ndeclare const process: any;\n');

async function watch(args, steps) {
    const child = spawn(process.execPath, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    let wake = () => {};
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => { text += d; wake(); });
    for (const [expected, change] of steps) {
        while (!text.includes(expected)) await new Promise((resolve) => { wake = resolve; });
        console.log('saw', expected);
        text = '';
        change();
    }
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    console.log(await exited);
}

await watch(['--watch', 'main.ts', 'x'], [
    ['value 1 3', () => put('value.ts', 'export const value = "a longer text";\n')],
    ['value a longer text 3', () => put('value.ts', 'export const value = ;\n')],
    ['SyntaxError', () => put('value.ts', 'import type { T } from "./types";\nexport const value: T = 2;\n')],
    ['value 2 3', () => {}],
]);
await watch(['--watch', '--check', 'main.ts'], [
    ['value 2 2', () => put('types.d.ts', 'export type T = string;\n')],
    ['TS2322', () => put('types.d.ts', 'export type T = number | string;\n')],
    ['value 2 2', () => {}],
]);
