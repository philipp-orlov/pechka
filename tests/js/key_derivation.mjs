// PBKDF2, HKDF and scrypt with passwords, salts and keys around the sizes of a block, and their errors; the async forms
// and Web Crypto's.
import crypto from 'node:crypto'; import { AsyncLocalStorage } from 'node:async_hooks';
const h=(b)=>Buffer.from(b).toString('hex').slice(0,40), t=(f)=>{try{const r=f();return r instanceof ArrayBuffer||ArrayBuffer.isView(r)?h(r):r}catch(e){return [e.name,e.code,e.message.split(':')[0]].join('|')}};
for (const d of ['md5','sha1','sha224','sha256','SHA384','sha512','sha512-256','RSA-SHA256','nope']) for (const [p,s,i,k] of [['','',1,1],['p','salt',1,20],['p'.repeat(64),'s',2,64],['p'.repeat(65),'s'.repeat(200),3,65],['q'.repeat(128),'s',4,129],['q'.repeat(129),'s'.repeat(55),1000,200]]) console.log(d,i,k,t(()=>crypto.pbkdf2Sync(p,s,i,k,d)),t(()=>crypto.hkdfSync(d,p,s,'info'+s,k)));
for (const d of ['sha1','sha256','sha512','sha512-256']) for (const k of [255*20,255*20+1,255*32,255*32+1,255*64,255*64+1]) console.log(d,k,t(()=>crypto.hkdfSync(d,'k','s','i',k)));
for (const [p,s,k,o] of [['','',64,{N:16,r:1,p:1}],['password','NaCl',64,{N:1024,r:8,p:16}],['pleaseletmein','SodiumChloride',64,{N:16384,r:8,p:1}],['a','b',7,{N:2,r:3,p:5}],['a','b',33,{N:4,r:1,p:1}],['a','b',32,{N:3}],['a','b',32,{N:1}],['a','b',32,{N:32768}],['a','b',32,{N:32768,maxmem:64<<20}],['a','b',32,{N:65536,r:8,maxmem:1}],['a','b',32,{r:1<<30}]]) console.log(JSON.stringify(o),t(()=>crypto.scryptSync(p,s,k,o)));
const als=new AsyncLocalStorage(); const w=(f)=>new Promise(r=>f((...a)=>r(a)));
await als.run(5,async()=>{ console.log(await w(cb=>crypto.pbkdf2('a','b',10,8,'sha1',(e,k)=>cb(e,k.toString('hex'),als.getStore())))); console.log(await w(cb=>crypto.scrypt('a','b',8,(e,k)=>cb(e??null,k.toString('hex'),als.getStore())))); console.log(await w(cb=>crypto.hkdf('sha1','a','b','c',8,(e,k)=>cb(e,k.byteLength,als.getStore()))));console.log(await w(cb=>crypto.generateKeyPair('ed25519',(e,k)=>cb(e,k.type,als.getStore())))); });
// The derivation is done on another thread: the loop goes on.
let turns = 0;
const every = setInterval(() => turns++, 0);
await w((cb) => crypto.pbkdf2('a', 'b', 200000, 8, 'sha512', cb));
clearInterval(every);
console.log(turns > 1);
console.log(t(()=>crypto.pbkdf2('a','b',1,8,'nope',()=>{})),t(()=>crypto.pbkdf2('a','b',1,8,'sha1')),t(()=>crypto.scrypt('a','b',8,{N:3},()=>{})),t(()=>crypto.scrypt('a','b',8)));
for (const [hash,bits,it] of [['SHA-1',160,1],['SHA-256',512,1000],['SHA-512',8,2],['SHA-256',0,1],['SHA-256',7,1],['SHA-256',256,0]]) { const k=await crypto.subtle.importKey('raw',Buffer.from('a'),'PBKDF2',false,['deriveBits','deriveKey']); try{console.log(hash,h(await crypto.subtle.deriveBits({name:'PBKDF2',salt:Buffer.from('b'),iterations:it,hash},k,bits)))}catch(e){console.log(e.name,e.message)} }
const k=await crypto.subtle.importKey('raw',Buffer.from('a'),'PBKDF2',false,['deriveKey']); console.log(h(await crypto.subtle.exportKey('raw',await crypto.subtle.deriveKey({name:'PBKDF2',salt:Buffer.from('b'),iterations:5,hash:'SHA-256'},k,{name:'AES-GCM',length:256},true,['encrypt']))));
const hk=await crypto.subtle.importKey('raw',Buffer.from('a'),'HKDF',false,['deriveBits']); 
for (const n of [256,255*256,255*256+8]) try{console.log(h(await crypto.subtle.deriveBits({name:'HKDF',salt:Buffer.from('b'),info:Buffer.from('c'),hash:'SHA-256'},hk,n)))}catch(e){console.log(e.name,e.message)}
