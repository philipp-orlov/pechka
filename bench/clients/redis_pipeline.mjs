import { RedisClient } from 'bun';
const r = new RedisClient(process.env.REDIS_URL);
await r.set('k','v');
for (let k = 0; k < 4; k++) { const N = 100000; const t = performance.now();
  const ps = new Array(N); for (let i = 0; i < N; i++) ps[i] = r.get('k');
  await Promise.all(ps); console.log('pipe', ((performance.now() - t) * 1000 / N).toFixed(2)); }
r.close(); process.exit(0);
