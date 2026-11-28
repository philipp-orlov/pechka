// Bun.$: 100 small commands, then 100 MB through a pipe.
import { $ } from 'bun';
let n = 0;
for (let i = 0; i < 100; i++) n += (await $`echo ${i} | cat`.text()).length;
const big = Buffer.alloc(100 << 20, 97);
console.log(n, (await $`cat < ${big} | wc -c`.text()).trim());
