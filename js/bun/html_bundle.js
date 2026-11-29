// HTML imports and the dev server (match-bun.md T13-03e): "import page from './index.html'" gives an HTMLBundle; in
// Bun.serve's routes it serves the page with its scripts bundled (Bun.build, for the browser), its stylesheets joined
// (@import inlined) and its local assets under hashed names. With development (the default unless NODE_ENV is
// production) the code is not minified, the files are looked at again on each page load and while a page waits, and a
// changed file rebuilds the page and reloads the browser (a long poll: no WebSocket needed). "pechka page.html ..."
// serves the pages so. Bun's hot module replacement protocol is not there: a change reloads the page.
'use strict';

const fs = () => require('node/fs');
const pathm = () => require('node/path');

class HTMLBundle {
    constructor(file) { Object.defineProperty(this, 'index', { value: file }); }
    get [Symbol.toStringTag]() { return 'HTMLBundle'; }
}

const isLocal = (u) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u) && u !== '';
const typeOf = (file) => require('bun/mime').mimeOf(file);
function hashHex(data) { return Bun.hash(data).toString(16).padStart(16, '0'); }
function hashShort(data) { return Bun.hash(data).toString(36).slice(-8).padStart(8, '0'); }

// ---- CSS: @import inlined, url() assets renamed; minified in production ----
function cssBundle(file, dev, asset, root, seen = new Set()) {
    if (seen.has(file)) return '';
    seen.add(file);
    const dir = pathm().dirname(file);
    let text = fs().readFileSync(file, 'utf8');
    text = text.replace(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?\s*;/g, (all, ref) =>
        isLocal(ref) ? cssBundle(pathm().resolve(dir, ref), dev, asset, root, seen) : all);
    text = text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (all, q, ref) => {
        if (!isLocal(ref) || ref.startsWith('data:')) return all;
        const target = pathm().resolve(dir, ref.split(/[?#]/)[0]);
        return fs().existsSync(target) ? 'url(' + asset(target) + ')' : all;
    });
    if (dev) return '/* ' + pathm().relative(root, file) + ' */\n' + text.trim() + '\n\n';  // (the page's directory)
    return minifyCss(text);
}
function minifyCss(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*([{}:;,>])\s*/g, '$1').replace(/;}/g, '}').trim();
}

// ---- one page ----
/// Builds the page: { html, files: Map(url -> { body, type }) } or throws the build's error.
async function buildPage(htmlFile, dev) {
    const dir = pathm().dirname(htmlFile);
    let html = fs().readFileSync(htmlFile, 'utf8');
    const files = new Map();
    const assets = new Map();  // absolute path -> url
    const asset = (file) => {
        let url = assets.get(file);
        if (url) return url;
        const body = fs().readFileSync(file);
        const ext = pathm().extname(file);
        url = dev ? '/_bun/asset/' + hashHex(body) + ext : '/' + pathm().basename(file, ext) + '-' + hashShort(body) + ext;
        assets.set(file, url);
        files.set(url, { body, type: typeOf(file) });
        return url;
    };
    const scripts = [], styles = [];
    html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (all, a, src, b) => {
        if (!isLocal(src)) return all;
        scripts.push(pathm().resolve(dir, src));
        return '';
    });
    html = html.replace(/<link\b[^>]*>/gi, (tag) => {
        const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(tag);
        const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
        if (!href || !isLocal(href[1])) return tag;
        if (rel && /stylesheet/i.test(rel[1])) {
            styles.push(pathm().resolve(dir, href[1]));
            return '';
        }
        const target = pathm().resolve(dir, href[1]);
        return fs().existsSync(target) ? tag.replace(href[0], 'href="' + asset(target) + '"') : tag;
    });
    // Other local files the page names: images, media, icons.
    html = html.replace(/<(img|source|video|audio|track|image|input)\b[^>]*>/gi, (tag) =>
        tag.replace(/\b(src|poster)\s*=\s*["']([^"']+)["']/gi, (all, name, ref) => {
            if (!isLocal(ref)) return all;
            const target = pathm().resolve(dir, ref.split(/[?#]/)[0]);
            return fs().existsSync(target) ? name + '="' + asset(target) + '"' : all;
        }));
    let head = '';
    if (styles.length) {
        const css = styles.map((s) => cssBundle(s, dev, asset, dir)).join('');
        const url = dev ? '/_bun/asset/' + hashHex(css) + '.css' : '/chunk-' + hashShort(css) + '.css';
        files.set(url, { body: css, type: 'text/css;charset=utf-8' });
        head += dev ? '<link rel="stylesheet" href="' + url + '">' : '<link rel="stylesheet" crossorigin href="' + url + '">';
    }
    for (const entry of scripts) {
        const result = await Bun.build({ entrypoints: [entry], target: 'browser', format: 'esm', minify: !dev, throw: false });
        if (!result.success) {
            const e = new Error(result.logs.map((l) => String(l.message || l)).join('\n') || 'Build failed: ' + entry);
            e.name = 'BuildError';
            throw e;
        }
        const js = await result.outputs[0].text();
        const name = pathm().basename(htmlFile, '.html');
        const url = dev ? '/_bun/client/' + name + '-' + hashHex(js) + '.js' : '/chunk-' + hashShort(js) + '.js';
        files.set(url, { body: js, type: 'text/javascript;charset=utf-8' });
        head += '<script type="module" crossorigin src="' + url + '"></script>';
    }
    return { html: inject(html, head), files };
}
function inject(html, tags) {
    if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, tags + '</head>');
    if (/<body\b[^>]*>/i.test(html)) return html.replace(/<body\b[^>]*>/i, (b) => b + tags);
    return tags + html;
}

// ---- watching: the files under the pages' directories, by size and time ----
function snapshot(dirs) {
    let sig = '';
    let count = 0;
    const walk = (d) => {
        let names;
        try { names = fs().readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of names) {
            if (e.name === 'node_modules' || e.name.startsWith('.') || count > 5000) continue;
            const p = d + '/' + e.name;
            if (e.isDirectory()) walk(p);
            else {
                count++;
                try { const s = fs().statSync(p); sig += p + ':' + s.size + ':' + s.mtimeMs + '\n'; } catch {}
            }
        }
    };
    for (const d of dirs) walk(d);
    return sig;
}

const kReloadClient = (version) => '<script>(function(){var v=' + version + ';function poll(){fetch("/_bun/reload?v="+v).then(function(r){' +
    'return r.text()}).then(function(t){if(t!==String(v))location.reload();else poll()},function(){setTimeout(poll,1000)})}poll()})()</script>';

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/// What Bun.serve keeps for its HTML routes: the pages built, their files by URL, and (development) the reload.
class PageServer {
    constructor(dev) {
        this.dev = dev;
        this.pages = new Map();  // HTMLBundle -> promise of the built page
        this.files = new Map();  // url -> { body, type }
        this.dirs = new Set();
        this.version = 1;
        this.sig = null;
        this.waiting = [];
        this.timer = null;
    }
    add(bundle) {
        this.dirs.add(pathm().dirname(bundle.index));
        if (!this.dev) this.page(bundle).catch(() => {});  // production: built at once, as Bun does
    }
    changed() {
        if (!this.dev) return false;
        const sig = snapshot(this.dirs);
        if (this.sig === null) { this.sig = sig; return false; }
        if (sig === this.sig) return false;
        this.sig = sig;
        this.pages.clear();
        this.files.clear();
        this.version++;
        for (const w of this.waiting.splice(0)) w();
        return true;
    }
    page(bundle) {
        let p = this.pages.get(bundle);
        if (!p) {
            p = buildPage(bundle.index, this.dev).then((built) => {
                for (const [url, f] of built.files) this.files.set(url, f);
                return built.html;
            });
            this.pages.set(bundle, p);
            p.catch(() => this.pages.delete(bundle));
        }
        return p;
    }
    /// The response for a page route.
    async respond(bundle) {
        this.changed();
        try {
            let html = await this.page(bundle);
            if (this.dev) html = inject(html, kReloadClient(this.version));
            return new Response(html, { headers: { 'content-type': 'text/html;charset=utf-8' } });
        } catch (e) {
            if (!this.dev) throw e;
            const body = '<!doctype html><title>Build error</title><body style="font-family:monospace;white-space:pre-wrap;padding:1em">' +
                '<h2 style="color:#c00">Build error</h2>' + escapeHtml(e.message) + kReloadClient(this.version) + '</body>';
            return new Response(body, { status: 500, headers: { 'content-type': 'text/html;charset=utf-8' } });
        }
    }
    /// A file of a page, a reload poll, or null.
    file(path, query) {
        if (this.dev && path === '/_bun/reload') return this.reload(query);
        const f = this.files.get(path);
        if (!f) return null;
        return new Response(f.body, { headers: { 'content-type': f.type, etag: '"' + hashHex(f.body) + '"' } });
    }
    reload(query) {
        const asked = Number(new URLSearchParams(query).get('v'));
        if (this.changed() || asked !== this.version) return new Response(String(this.version));
        return new Promise((resolve) => {
            const done = () => { clearTimeout(t); resolve(new Response(String(this.version))); };
            const t = setTimeout(() => {
                const i = this.waiting.indexOf(done);
                if (i >= 0) this.waiting.splice(i, 1);
                resolve(new Response(String(this.version)));
            }, 25000);
            this.waiting.push(done);
            this.poll();
        });
    }
    poll() {
        if (this.timer !== null) return;
        this.timer = setInterval(() => {
            this.changed();
            if (this.waiting.length === 0) { clearInterval(this.timer); this.timer = null; }
        }, 400);
        this.timer.unref();
    }
}

/// "pechka page.html [more.html] [--port=N] [--hostname=H]": the pages at / (index.html) and /name.
function cli(args) {
    const t0 = performance.now();
    let port = process.env.PORT !== undefined ? Number(process.env.PORT) : 3000;
    let hostname = undefined;
    const pages = [];
    for (const a of args) {
        if (a.startsWith('--port=')) port = Number(a.slice(7));
        else if (a.startsWith('--hostname=')) hostname = a.slice(11);
        else if (!a.startsWith('-')) pages.push(pathm().resolve(a));
    }
    const routes = {};
    const base = pathm().dirname(pages[0]);
    for (const p of pages) {
        if (!fs().existsSync(p)) {
            process.stderr.write('error: ' + p + ' not found\n');
            process.exitCode = 1;
            return;
        }
        const rel = pathm().relative(base, p).replace(/\\/g, '/').replace(/\.html$/, '');
        const route = rel === 'index' ? '/' : rel.endsWith('/index') ? '/' + rel.slice(0, -6) : '/' + rel;
        routes[route] = new HTMLBundle(p);
    }
    const server = Bun.serve({ port, hostname, routes, development: process.env.NODE_ENV !== 'production',
        fetch() { return new Response('Not Found', { status: 404 }); } });
    const ms = (performance.now() - t0).toFixed(2);
    console.log('pechka v' + Bun.version + ' dev server ready in ' + ms + ' ms\n\nurl: ' + server.url.href + '\n');
}

module.exports = { HTMLBundle, PageServer, buildPage, cli };
