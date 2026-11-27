// Bun.password: argon2id by default, bcrypt, verify both ways, a published bcrypt vector, hashing on the pool.
const h = await Bun.password.hash('hunter2');
console.log(h.slice(0, 31), h.length);
console.log(await Bun.password.verify('hunter2', h), await Bun.password.verify('hunter3', h));
const b = Bun.password.hashSync('hunter2', { algorithm: 'bcrypt', cost: 4 });
console.log(b.slice(0, 7), Bun.password.verifySync('hunter2', b), Bun.password.verifySync('x', b));
console.log(Bun.password.verifySync('U*U', '$2a$05$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW'));
const t0 = performance.now();
await Promise.all([1, 2, 3, 4].map(() => Bun.password.hash('p', { algorithm: 'argon2id', memoryCost: 16384, timeCost: 2 })));
console.log('4 parallel argon2id 16 MiB done', performance.now() - t0 < 2000);
try { Bun.password.hashSync(''); } catch (e) { console.log(e.message); }
