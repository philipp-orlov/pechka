// ReadableStream's own readers: text, json, bytes and blob.
const body = () => new Response('{"a":1}').body;
for (const n of ['text', 'json', 'bytes', 'blob']) console.log(n, ReadableStream.prototype[n].name, ReadableStream.prototype[n].length, Object.getOwnPropertyDescriptor(ReadableStream.prototype, n).enumerable, await body()[n]());
const refused = async (f) => { try { console.log(await f()); } catch (e) { console.log(e.name, e.code, e.message); } };
const held = body(), used = body();
held.getReader();
await used.text();
await refused(() => held.text());
await refused(() => used.text());
await refused(() => ReadableStream.prototype.text.call({}));
await refused(() => new ReadableStream({ start(c) { c.error(new Error('bad')); } }).text());
console.log(await new ReadableStream({ start(c) { c.enqueue('ab'); c.enqueue(new Uint8Array([99])); c.close(); } }).text());
