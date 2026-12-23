const t=[]; const log=(...a)=>t.push(a.join(' '));
const f=(n)=>Array.from({length:n},(v,i)=>v===undefined?i*2:v);
for(let r=0;r<50;r++) f(500); log(f(20)); log(f(0).length, f(8).length);
const o={length:10,3:'x',get 5(){return 'g'}}; log(Array.from(o,(v,i)=>v??i));
const m={length:12}; log(Array.from(m,(v,i)=>{ if(i===2) m[7]='late'; return v??i;}));
try{Array.from({length:20},(v,i)=>{if(i===9)throw new Error('at '+i);return i});}catch(e){log(e.message)}
log(Array.from({length:9.7},function(){return typeof this+arguments.length}));
log(Array.from({length:10},(v,i)=>i%2?i+.5:'s'+i)); log(Array.from({length:'9'},(_, i)=>i).length, Array.from({length:-5},x=>x).length);
Object.prototype[4]='proto'; log(Array.from({length:9},(v,i)=>v??i)); delete Object.prototype[4];
class A extends Array{} log(A.from({length:9},(v,i)=>i) instanceof A, Array.from.call(Object,{length:9},(v,i)=>i).length);
log(Array.from({length:9},Math.max)); log(Array.from({length:10},function(v,i){return this.k+i},{k:1}));
let deep=(n)=>n?Array.from({length:8},(_, i)=>i?0:deep(n-1)):1; log(JSON.stringify(deep(6)));
const g=f(3000); g.push(1); g[3001]='z'; log(g.length,g[2999],g.indexOf('z'));
console.log(t.join('\n'));
