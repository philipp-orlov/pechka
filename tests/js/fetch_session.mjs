// Bun.FetchSession: its shape and errors, and that a session keeps connections of its own.

const t=(label,f)=>{ try { const v=f(); console.log(label, '=>', v); } catch(e) { console.log(label, 'THROW', e.constructor.name, e.code, e.message); } };
const S=Bun.FetchSession;
console.log(S.name, S.length, Object.prototype.toString.call(new S()), S.prototype[Symbol.toStringTag]);
for (const k of ['close','fetch',Symbol.dispose]) { const d=Object.getOwnPropertyDescriptor(S.prototype,k); console.log(String(k), typeof d.value, d.value&&d.value.name, d.value&&d.value.length, d.writable, d.enumerable, d.configurable, !!d.get); }
console.log(Object.getOwnPropertyDescriptor(S.prototype,Symbol.toStringTag));
const s=new S();
console.log(Object.getOwnPropertyNames(s), s.fetch===s.fetch, s.fetch.name, s.fetch.length, typeof s.fetch.preconnect, Object.getOwnPropertyNames(s.fetch));
console.log(s);
t('null', ()=>new S(null)); t('undef', ()=>new S(undefined)); t('str', ()=>new S('x')); t('arr', ()=>new S([])); t('fn', ()=>new S(()=>{}));
t('proxy 8080', ()=>new S({proxy:8080})); t('proxy {}', ()=>new S({proxy:{}})); t('proxy true', ()=>new S({proxy:true})); t('proxy false', ()=>new S({proxy:false})); t('proxy ""', ()=>new S({proxy:''})); t('proxy null', ()=>new S({proxy:null}));
t('proxy str', ()=>new S({proxy:'http://localhost:1'})); t('proxy bad', ()=>new S({proxy:'nope'})); t('proxy url obj', ()=>new S({proxy:{url:'http://x:1'}})); t('proxy URL', ()=>new S({proxy:new URL('http://x:1')})); t('proxy url num', ()=>new S({proxy:{url:5}}));
t('proxy ftp', ()=>new S({proxy:'ftp://x'}));
t('csi', ()=>new S({tls:{checkServerIdentity:1}})); t('tls 1', ()=>new S({tls:1})); t('tls true', ()=>new S({tls:true})); t('tls null', ()=>new S({tls:null})); t('tls str', ()=>new S({tls:'x'}));
t('tls ca num', ()=>new S({tls:{ca:5}})); t('tls ru', ()=>new S({tls:{rejectUnauthorized:'x'}}));
t('ka 1', ()=>new S({keepAlive:1})); t('ka false', ()=>new S({keepAlive:false})); t('ka true', ()=>new S({keepAlive:true})); t('ka str', ()=>new S({keepAlive:'x'})); t('ka null', ()=>new S({keepAlive:null}));
t('ka idle str', ()=>new S({keepAlive:{idleTimeout:'x'}})); t('ka idle neg', ()=>new S({keepAlive:{idleTimeout:-1}})); t('ka idle 0', ()=>new S({keepAlive:{idleTimeout:0}})); t('ka idle NaN', ()=>new S({keepAlive:{idleTimeout:NaN}})); t('ka idle big', ()=>new S({keepAlive:{idleTimeout:1e9}})); t('ka idle 1.5', ()=>new S({keepAlive:{idleTimeout:1.5}}));
t('ka max str', ()=>new S({keepAlive:{maxIdleSockets:'x'}})); t('ka max neg', ()=>new S({keepAlive:{maxIdleSockets:-1}})); t('ka max 0', ()=>new S({keepAlive:{maxIdleSockets:0}})); t('ka max 1.5', ()=>new S({keepAlive:{maxIdleSockets:1.5}}));
t('unix num', ()=>new S({unix:5})); t('unix str', ()=>new S({unix:'/tmp/x.sock'})); t('unix empty', ()=>new S({unix:''}));
t('unknown', ()=>new S({foo:1}));
t('close', ()=>s.close()); t('close2', ()=>s.close()); t('dispose', ()=>s[Symbol.dispose]());
t('close.call', ()=>S.prototype.close.call({})); t('fetch.call', ()=>S.prototype.fetch.call({}, 'http://x'));
t('fetch after close', ()=>s.fetch('data:text/plain,hi'));
try { console.log(await (await s.fetch('data:text/plain,hi')).text()); } catch(e) { console.log('after close', e.constructor.name, e.code, e.message); }
const s2=new S();
console.log(await (await s2.fetch('data:text/plain,hi')).text());
t('session bad', ()=>fetch('data:text/plain,hi',{session:1}));
for (const v of [1,'x',{},null,undefined,s]) { try { const r=await fetch('data:text/plain,hi',{session:v}); console.log('sess',String(v),await r.text()); } catch(e) { console.log('sess', String(v), e.constructor.name, e.code, e.message); } }
const f=s2.fetch; console.log(await (await f('data:text/plain,bound')).text());

{

const ports=[];
const server=Bun.serve({port:0, fetch(req, srv){ const a=srv.requestIP(req); ports.push(a.port); return new Response('ok '+new URL(req.url).pathname); }});
const u=`http://127.0.0.1:${server.port}`;
const ids=new Map(); const id=(p)=>{ if(!ids.has(p)) ids.set(p, 'c'+ids.size); return ids.get(p); };
const get=async (f, path, init)=>{ const r=await f(u+path, init); const t=await r.text(); return t+' '+id(ports[ports.length-1]); };
const a=new Bun.FetchSession(), b=new Bun.FetchSession();
console.log(await get(fetch,'/plain1'));
console.log(await get(a.fetch,'/a1'));
console.log(await get(a.fetch,'/a2'));
console.log(await get(b.fetch,'/b1'));
console.log(await get(fetch,'/plain2'));
console.log(await get(fetch,'/viaopt-a',{session:a}));
console.log(await get(a.fetch,'/a3',{session:b}));
a.close();
await Bun.sleep(50);
console.log(await get(a.fetch,'/a-after-close'));
console.log(await get(a.fetch,'/a-after-close2'));
const k=new Bun.FetchSession({keepAlive:false});
console.log(await get(k.fetch,'/k1'));
console.log(await get(k.fetch,'/k2'));
{ const c=new Bun.FetchSession(); console.log(await get(c.fetch,'/c1')); c[Symbol.dispose](); await Bun.sleep(50); console.log(await get(c.fetch,'/c2')); }
for (const v of [1,'x',{},null]) { try { console.log('sess', String(v), await get(fetch,'/s',{session:v})); } catch(e) { console.log('sess', String(v), e.constructor.name, e.code, e.message); } }
// request object
console.log(await get(a.fetch, '/req', undefined), await (await a.fetch(new Request(u+'/reqobj'))).text());
try { await a.fetch(); } catch(e) { console.log(e.constructor.name, e.code, e.message); }
try { await a.fetch('http://127.0.0.1:1/'); } catch(e) { console.log(e.constructor.name, e.code, e.message); }
// parallel on a session
const before=ports.length; await Promise.all([1,2,3].map(i=>a.fetch(u+'/p'+i).then(r=>r.text()))); console.log(new Set(ports.slice(before)).size);
// post
console.log(await (await a.fetch(u+'/post',{method:'POST',body:'x'})).text());
server.stop(true);
}
