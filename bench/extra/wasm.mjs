// WebAssembly: a function that calls itself (fib), a loop in one function (sum of squares), and the cost of a call
// from JavaScript. The module (139 bytes) exports fib(n), sum(n) and mem(value, address).
const bytes = Uint8Array.from(('0061736d01000000010c0260017f017f60027f7f017f03040300000105030100010713030366696200000373756d0001036d656d0002' +
    '0a53031c002000410248047f200005200041016b1000200041026b10006a0b0b1f01027f03402001200220026c6a2101200241016a22022000480d000b20010b14' +
    '002001200036020020012d000120012802006a0b').match(/../g).map((h) => parseInt(h, 16)));
const { fib, sum } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
const best = (fn) => { let b = Infinity; for (let r = 0; r < 5; r++) { const t = performance.now(); fn(); b = Math.min(b, performance.now() - t); } return b; };
let check = 0;
console.log('fib(35)', best(() => { check = fib(35); }).toFixed(1), 'ms', check);
console.log('sum of squares, 1e8 turns', best(() => { check = sum(1e8); }).toFixed(1), 'ms', check);
console.log('call from JavaScript', (best(() => { let s = 0; for (let i = 0; i < 1e7; i++) s += sum(i & 1); check = s; }) / 10).toFixed(1), 'ns', check);
