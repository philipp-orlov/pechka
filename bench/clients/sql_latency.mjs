import { SQL } from 'bun';
const sql = new SQL({ url: process.env.DATABASE_URL, max: 1 });
await sql`select 1`;
for (let i = 0; i < 4000; i++) await sql`select ${i}::int as i`;
const lat = []; const t0 = performance.now();
for (let i = 0; i < 10000; i++) { const t = performance.now(); await sql`select ${i}::int as i`; lat.push((performance.now() - t) * 1000); }
const total = performance.now() - t0;
lat.sort((a, b) => a - b);
const p = (q) => lat[Math.floor(lat.length * q)].toFixed(0);
const over = (x) => lat.filter((v) => v > x).length;
const sumOver = (x) => (lat.filter((v) => v > x).reduce((a, b) => a + b, 0) / 1000).toFixed(0);
console.log('avg', (total * 1000 / lat.length).toFixed(1), 'p50', p(0.5), 'p90', p(0.9), 'p99', p(0.99), 'max', lat[lat.length - 1].toFixed(0), '>1ms', over(1000), 'ms in >1ms', sumOver(1000), '>10ms', over(10000));
await sql.close(); process.exit(0);
