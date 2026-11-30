import { RedisClient } from 'bun';
const r = new RedisClient(process.env.REDIS_URL);
await r.set('k','v');
for (let i = 0; i < 5000; i++) await r.get('k');
const lat = []; const t0 = performance.now();
for (let i = 0; i < 20000; i++) { const t = performance.now(); await r.get('k'); lat.push((performance.now() - t) * 1000); }
const total = performance.now() - t0; lat.sort((a, b) => a - b);
const p = (q) => lat[Math.floor(lat.length * q)].toFixed(1);
console.log('avg', (total * 1000 / 20000).toFixed(1), 'p50', p(0.5), 'p90', p(0.9), 'p99', p(0.99));
r.close(); process.exit(0);
