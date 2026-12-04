// Bun.generateHeapSnapshot (JavaScriptCore's form and V8's) and node:v8's heap snapshots: the shape, not the heap.
import v8 from 'node:v8';
import fs from 'node:fs';
import path from 'node:path';
const t = (label, f) => { try { const v = f(); console.log(label, '=>', v instanceof ArrayBuffer ? 'ArrayBuffer ' + (v.byteLength > 0) : typeof v === 'string' ? 'string ' + v.slice(0, 60) : v && typeof v === 'object' ? Object.keys(v).map((k) => k + ':' + (Array.isArray(v[k]) ? 'array' : typeof v[k])).join(' ') : v); return v; } catch (e) { console.log(label, 'THROW', e.constructor.name, e.code, e.message); } };
console.log(Bun.generateHeapSnapshot.name, Bun.generateHeapSnapshot.length);
const d = t('default', () => Bun.generateHeapSnapshot());
console.log(d.version, d.type, d.nodeClassNames[0], d.edgeTypes, d.nodes.length % 4, d.edges.length % 4, d.nodes.slice(0, 4), d.nodes.length > 4, d.nodes[5] > 0);
t('jsc', () => Bun.generateHeapSnapshot('jsc'));
const s = t('v8', () => Bun.generateHeapSnapshot('v8'));
{
    const j = JSON.parse(s);
    const m = j.snapshot.meta;
    console.log(Object.keys(j), JSON.stringify(m), Object.keys(j.snapshot));
    console.log(j.nodes.length % m.node_fields.length, j.edges.length % m.edge_fields.length, j.snapshot.node_count === j.nodes.length / m.node_fields.length,
        j.snapshot.edge_count === j.edges.length / m.edge_fields.length, j.strings.slice(0, 2), j.nodes.slice(0, 4), j.nodes.slice(7, 11));
    // Each edge points at the start of a node, and the sizes add up to more than nothing.
    let size = 0, good = true;
    for (let i = 0; i < j.nodes.length; i += 7) size += j.nodes[i + 3];
    for (let i = 0; i < j.edges.length; i += 3) good = good && j.edges[i + 2] % 7 === 0 && j.edges[i + 2] < j.nodes.length;
    console.log(size > 0, good);
}
t('v8 arraybuffer', () => Bun.generateHeapSnapshot('v8', 'arraybuffer'));
t('v8 string', () => Bun.generateHeapSnapshot('v8', 'string'));
t('jsc arraybuffer', () => Bun.generateHeapSnapshot('jsc', 'arraybuffer'));
t('bad', () => Bun.generateHeapSnapshot('x'));
t('number', () => Bun.generateHeapSnapshot(1));
t('null', () => Bun.generateHeapSnapshot(null));
t('object', () => Bun.generateHeapSnapshot({}));

console.log(typeof v8.writeHeapSnapshot, typeof v8.getHeapSnapshot);
const stream = v8.getHeapSnapshot();
console.log(stream.constructor.name, typeof stream.read, typeof stream.pipe);
let text = '';
for await (const c of stream) text += c;
console.log(Object.keys(JSON.parse(text)).length);
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'heap-'));
const file = v8.writeHeapSnapshot(path.join(dir, 'x.heapsnapshot'));
console.log(path.basename(file), Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).snapshot));
const home = process.cwd();
process.chdir(dir);
const named = v8.writeHeapSnapshot();
console.log(named.replace(/[0-9]+/g, 'N'), fs.existsSync(path.join(dir, named)));
t('path', () => v8.writeHeapSnapshot(1));
process.chdir(home);
fs.rmSync(dir, { recursive: true });
