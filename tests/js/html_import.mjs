// An HTML import in Bun.serve's routes, built for production: the page with its script, stylesheet and image under
// hashed names, as Bun serves them. (The bundles' text differs between the two bundlers: the script is run instead.)
import page from './fixtures/html_app/index.html';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

console.log(typeof page, JSON.stringify(page));
const server = Bun.serve({ port: 0, development: false, routes: { '/': page, '/api': () => Response.json({ ok: true }) } });
const base = 'http://127.0.0.1:' + server.port;
const res = await fetch(base + '/');
const html = await res.text();
console.log(res.status, res.headers.get('content-type'));
// (Bun names a page's files from the working directory: "/../../chunk-...", which a browser reads as "/chunk-...".)
const clean = (url) => new URL(url, base).pathname.replace(/-[a-z0-9]{8}\./, '-HASH.');
console.log(html.replace(/(src|href)="([^"]+)"/g, (all, a, url) => a + '="' + (url.startsWith('/') ? clean(url) : url) + '"'));
for (const [, url] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    const r = await fetch(base + new URL(url, base).pathname);
    const body = await r.text();
    console.log(clean(url), r.status, r.headers.get('content-type'), url.endsWith('.js') ? '' : body.trim());
    if (url.endsWith('.js')) {
        const h1 = { textContent: '' };
        globalThis.document = { querySelector: () => h1 };
        const file = tmpdir() + '/html-import-' + process.pid + '.mjs';
        writeFileSync(file, body);
        await import(file);
        rmSync(file);
        console.log('script sets', h1.textContent);
    }
}
console.log(await (await fetch(base + '/api')).json());
server.stop(true);
