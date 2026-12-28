// util.format and what util says a value is: the output is Bun's.
const skip=['desc','colors','styles','f13','f14'];  // (the texts of functions, names that Bun adds)
import util,{inspect,format,formatWithOptions} from 'node:util';
const T=(n,f)=>{let r;if(skip.includes(n))return;try{r=f()}catch(e){r='THROWS '+e.name+':'+e.code+':'+e.message}console.log(n,'=>',r)};
T('def',()=>JSON.stringify(inspect.defaultOptions)); T('desc',()=>JSON.stringify(Object.getOwnPropertyNames(inspect))+Object.getOwnPropertyDescriptor(inspect,'defaultOptions').set); T('colors',()=>JSON.stringify(inspect.colors)); T('styles',()=>JSON.stringify(inspect.styles)); T('len',()=>inspect.length+format.length+formatWithOptions.length);
T('set bad',()=>{inspect.defaultOptions=5}); T('set',()=>{const o=inspect.defaultOptions;inspect.defaultOptions={depth:0};const r=inspect({a:{b:1}});inspect.defaultOptions={depth:2};return r}); T('mut',()=>{inspect.defaultOptions.depth=0;const r=inspect({a:{b:1}});inspect.defaultOptions.depth=2;return r});
for(const n of [70,71,72,73,74,75,76,77,78,79,80,100,115,120]) T('w'+n,()=>inspect({abc:'x'.repeat(n-10-2),d:1}).includes('\n'));
const args=[['%s',1],['%s',-0],['%s',5n],['%s',null],['%s',undefined],['%s',Symbol('x')],['%s',{a:{b:1}}],['%s',[1,[2]]],['%s',new Error('e').message],['%s',{toString(){return 'T'}}],['%s',new (class A{toString(){return 'A!'}})],['%s',new (class B{})],['%s',new Date(0)],['%s',()=>5],['%s',class Q{}],['%s','a','b'],['%s'],['%d','5'],['%d',5n],['%d',Symbol()],['%d','x'],['%d',{}],['%d',-0],['%i','5.9'],['%i',5.9],['%i',5n],['%i',Symbol()],['%i',{}],['%f','1.5x'],['%f',5n],['%f',Symbol()],['%j',{a:1}],['%j',undefined],['%j',(()=>{const o={};o.o=o;return o})()],['%j',{toJSON(){throw new Error('tj')}}],['%j',5n],['%j',Symbol()],['%o',{a:1}],['%o',[1,{a:2}]],['%o',function f(){}],['%O',{a:{b:{c:{d:1}}}}],['%o',{a:{b:{c:{d:{e:{f:1}}}}}}],['%c','css','x'],['%%',1],['%%%s',1],['%s%%',1],['%s %%'],['%x',1],['%',1],['a%',1],['%s:%s',1],['%s',1,2,3],['%s',1,{a:1},'z'],[1,2,'a'],['a','b',{a:1}],[{a:'x'},'y'],['%%'],['%% %s'],[],[undefined],[''],['',1],['%s',Object.create(null)],['%s',new Map([[1,{a:1}]])],['%s',new String('q')],['%s',new Proxy({},{})],['%s',Object.create({toString(){return 'inh'}})],['%s',new (class E extends Error{})('m').name],['%s',Buffer.from('hi')],['%s',new URL('http://a/')],['%s',1234567.5],['a\nb%s',{a:1}],['%s','%s','%d'],['%-5d',5],['%s',true],['%d',true],['%d',''],['%i',''],['%f',''],['%d',null],['%s',{a:'x'}],['%O',5],['%o','s'],['%O','s'],['%j','s'],['%s',new Set([1])],['%s',[]],['%s',{}],['%s',Object.assign(()=>1,{toString(){return 'fn'}})]];
args.forEach((a,i)=>T('f'+i,()=>format(...a)));
T('fo',()=>formatWithOptions({colors:true},'%s %O',{a:1},{a:1},{b:2})); T('fo bad',()=>formatWithOptions(5,'a')); T('fo2',()=>formatWithOptions({compact:true},'%o',{a:1})); T('fo num',()=>formatWithOptions({numericSeparator:true},'%d %s %i',12345,12345,12345,12345)); T('colors num',()=>JSON.stringify(formatWithOptions({colors:true},'%s %d',12345,1)));
for(const k of Object.keys(util).sort()) if(typeof util[k]==='function'&&/^is/.test(k)) T(k,()=>[1,'a',null,undefined,[],{},new Error('x').name,new Date(0),/a/,()=>1,Buffer.alloc(1),Symbol()].map(v=>{try{return +util[k](v)}catch{return 'x'}}).join(''));

// A format is read once and kept: the same one with other arguments, fewer and more; and more formats than are kept.
for (let round = 0; round < 2; round++) {
    for (const args of [[], ['a'], ['a', 2], ['a', 2, 'c'], ['a', 2, 'c', 'd', 5, null]]) console.log(format('%% %s %x %d%% %s %', ...args));
    console.log([format('%c%s%c.', 'color: red', 'x', ''), format('%', 1), format('%%', 1), format('%%'), format('%%%s', 1), format('%s%', 1), format('', 1, 'b')].join(' | '));
    console.log([format('%s', { toString() { return format('%s-%s', 1) + format('%s', 'in'); } }), format('n', 1, -0, 1.5, NaN), format('%s and %s', 'x'.repeat(3), -0)].join(' | '));
}
let sum = 0;
for (let i = 0; i < 1000; i++) sum += format(`${i % 450} %s ${i % 7}%%`, i).length;
console.log(sum, format('%s '.repeat(80), ...Array.from({ length: 81 }, (_, i) => i)));
