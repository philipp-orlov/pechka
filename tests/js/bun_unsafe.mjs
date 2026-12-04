// Bun.unsafe: its members, their checks and what they give.

const t=(label,f)=>{ try { const v=f(); console.log(label, '=>', typeof v, typeof v==='number' ? (v>0) : JSON.stringify(v)); } catch(e) { console.log(label, 'THROW', e.constructor.name, e.code, e.message); } };
const u=Bun.unsafe;
console.log(Object.keys(u), Object.getOwnPropertyDescriptor(u,'arrayBufferToString').writable, Object.getOwnPropertyDescriptor(u,'arrayBufferToString').enumerable, Object.getOwnPropertyDescriptor(Bun,'unsafe').writable);
t('a2s u8', ()=>u.arrayBufferToString(new Uint8Array([104,105,0xc3,0xa9])));
t('a2s u8 latin', ()=>u.arrayBufferToString(new Uint8Array([104,0xe9])));
t('a2s u16', ()=>u.arrayBufferToString(new Uint16Array([104,105,0x263a])));
t('a2s ab', ()=>u.arrayBufferToString(new Uint8Array([0xe2,0x98,0xba]).buffer));
t('a2s sub', ()=>u.arrayBufferToString(new Uint8Array([1,104,105,2]).subarray(1,3)));
t('a2s empty', ()=>u.arrayBufferToString(new Uint8Array(0)));
t('a2s i32', ()=>u.arrayBufferToString(new Int32Array([104,105])));
t('a2s dv', ()=>u.arrayBufferToString(new DataView(new Uint8Array([104,105]).buffer)));
t('a2s str', ()=>u.arrayBufferToString('x'));
t('a2s null', ()=>u.arrayBufferToString(null));
t('a2s buf', ()=>u.arrayBufferToString(Buffer.from('héllo')));
t('a2s f64', ()=>u.arrayBufferToString(new Float64Array(1)));
t('a2s sab', ()=>u.arrayBufferToString(new SharedArrayBuffer(2)));
t('mf', ()=>u.memoryFootprint());
t('mf arg', ()=>u.memoryFootprint(1));
t('jit 1', ()=>u.setJITPolicy(1)); t('jit 0', ()=>u.setJITPolicy(0)); t('jit -1', ()=>u.setJITPolicy(-1)); t('jit NaN', ()=>u.setJITPolicy(NaN)); t('jit 0.5', ()=>u.setJITPolicy(0.5)); t('jit inf', ()=>u.setJITPolicy(Infinity)); t('jit null', ()=>u.setJITPolicy(null)); t('jit 1e9', ()=>u.setJITPolicy(1e9));t('jit 2,2', ()=>u.setJITPolicy(2,2));
t('gc', ()=>u.gcAggressionLevel()); t('gc 2', ()=>u.gcAggressionLevel(2)); t('gc', ()=>u.gcAggressionLevel()); t('gc 3', ()=>u.gcAggressionLevel(3)); t('gc -1', ()=>u.gcAggressionLevel(-1)); t('gc x', ()=>u.gcAggressionLevel('x')); t('gc', ()=>u.gcAggressionLevel()); t('gc 0', ()=>u.gcAggressionLevel(0)); t('gc 1.5', ()=>u.gcAggressionLevel(1.5)); t('gc', ()=>u.gcAggressionLevel()); u.gcAggressionLevel(0);
for (const k of Object.keys(u)) console.log(k, u[k].name, u[k].length);
{ const u=Bun.unsafe; const o=[]; for (const a of [[],[2],[],[3],[],[-1],[],['x'],[],[1],[],[1.5],[],[0],[],[true],[],[null],[],[2],[undefined],[],[NaN],[],['1'],[]]) { let r; try { r=u.gcAggressionLevel(...a); } catch(e) { r='THROW '+e.message; } o.push(JSON.stringify(a)+'->'+r); } console.log(o.join(' ')); u.gcAggressionLevel(0); }
console.log(u.mimallocDump.length);
