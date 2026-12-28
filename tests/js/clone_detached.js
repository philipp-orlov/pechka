// A buffer that is empty already cannot be cloned or moved: DataCloneError, as in Bun.
const t = f => { try { const r = f(); return r === undefined ? 'undefined' : r?.constructor?.name + ' ' + (r?.byteLength ?? '') + (r?.detached ?? ''); } catch (e) { return e.name + ': ' + e.message + ' ' + e.code; } };
const d = () => { const b = new ArrayBuffer(8); b.transfer(); return b; };
console.log(t(() => { const b = d(); return structuredClone(b, { transfer: [b] }); }));
console.log(t(() => structuredClone(d())));
console.log(t(() => { const b = d(); return structuredClone(1, { transfer: [b] }); }));
console.log(t(() => { const b = new ArrayBuffer(8); return structuredClone(b, { transfer: [b, b] }); }));
console.log(t(() => { const b = d(); const u = new Uint8Array(8); u.buffer.transfer(); return structuredClone(u); }));
console.log(t(() => { const b = d(); const u = new Uint8Array(8); u.buffer.transfer(); return structuredClone(u, { transfer: [u.buffer] }); }));
console.log(t(() => { const { port1 } = new MessageChannel(); return port1.postMessage(1, [d()]); }));
console.log(t(() => { const b = new ArrayBuffer(8, { maxByteLength: 16 }); const c = structuredClone(b, { transfer: [b] }); return { constructor: { name: String(c.resizable) + c.maxByteLength + b.detached } }; }));
console.log(t(() => structuredClone(1, { transfer: [{}] })));
