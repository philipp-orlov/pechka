// The dev server of HTML imports (development: true): unminified files under /_bun/, a page that polls
// /_bun/reload, a rebuild and a new version when a file changes, and a page with the error while a build fails.
// pechka's own behavior (Bun reloads through its HMR protocol instead): this test's expected output is pechka's.
import { cpSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(tmpdir() + '/html-dev-');
cpSync(import.meta.dir + '/fixtures/html_app', dir, { recursive: true });
const { default: page } = await import(dir + '/index.html');
const server = Bun.serve({ port: 0, development: true, routes: { '/': page } });
const base = 'http://127.0.0.1:' + server.port;
const shape = (html) => html.replace(/[0-9a-f]{16}/g, 'H').replace(/var v=\d+/, 'var v=N');

const html = await (await fetch(base + '/')).text();
console.log(shape(html));
const css = html.match(/href="([^"]+\.css)"/)[1];
console.log(JSON.stringify(await (await fetch(base + css)).text()));
const js = html.match(/src="([^"]+\.js)"/)[1];
console.log((await (await fetch(base + js)).text()).includes('greet("dev")'));
console.log('current version', await (await fetch(base + '/_bun/reload?v=0')).text());

const waiting = fetch(base + '/_bun/reload?v=1').then((r) => r.text());
await Bun.sleep(300);
writeFileSync(dir + '/util.ts', "export function greet(name: string): string { return 'Hi, ' + name; }\n");
console.log('after a change', await waiting);
const html2 = await (await fetch(base + '/')).text();
const js2 = html2.match(/src="([^"]+\.js)"/)[1];
console.log('new bundle', js2 !== js, (await (await fetch(base + js2)).text()).includes("'Hi, '") || (await (await fetch(base + js2)).text()).includes('"Hi, "'));
console.log('old bundle', (await fetch(base + js)).status);

writeFileSync(dir + '/util.ts', 'export function greet( {\n');
await Bun.sleep(50);
const broken = await fetch(base + '/');
const text = await broken.text();
console.log('broken', broken.status, text.includes('Build error'), text.includes('/_bun/reload'));
server.stop(true);
rmSync(dir, { recursive: true });
