import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
interface Entry { name: string; size: number }
const dir: string = fs.mkdtempSync(path.join(os.tmpdir(), 'start-'));
await Bun.write(path.join(dir, 'a.json'), JSON.stringify({ a: [1, 2, 3], b: 'text' }));
const { a } = await Bun.file(path.join(dir, 'a.json')).json();
fs.writeFileSync(path.join(dir, 'b.txt'), Buffer.from('some bytes').toString('base64'));
await fs.promises.readFile(path.join(dir, 'b.txt'), 'utf8');
const all: Entry[] = fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, size: fs.statSync(path.join(dir, e.name)).size }));
await fs.promises.rm(dir, { recursive: true });
console.log(a.length, all.length, process.argv.length, process.env.HOME !== undefined);
