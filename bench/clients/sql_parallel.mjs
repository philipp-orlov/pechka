import { SQL } from 'bun';
const sql = new SQL(process.env.DATABASE_URL);
await sql`select 1`;
for (let r = 0; r < 3; r++) { const t = performance.now(); await Promise.all(Array.from({ length: 20000 }, (_, i) => sql`select ${i}::int as i, 'x' as s`)); console.log(((performance.now() - t) * 1000 / 20000).toFixed(1)); }
await sql.close(); process.exit(0);