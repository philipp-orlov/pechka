// RedisClient's states and errors: a server error, a closed client, a refused connection, connect twice, the hooks,
// subscriber mode.
import { RedisClient } from 'bun';
const url = process.env.REDIS_URL;
const r = new RedisClient(url);
try { await r.send('INCR', ['a', 'b']); } catch (e) { console.log(Object.keys(e), e.message, e instanceof Error, e.name, e.code); }
r.close();
try { await r.get('a'); } catch (e) { console.log(e.message, e.code); }
const r3 = new RedisClient(url);
r3.onconnect = () => console.log('onconnect');
r3.onclose = (e) => console.log('onclose', e && e.code);
await r3.connect();
await r3.connect();
console.log('twice ok', r3.bufferedAmount, r3.connected);
console.log(typeof Bun.redis, Bun.redis instanceof RedisClient);
r3.close();
await Bun.sleep(20);
const s = new RedisClient(url);
console.log('subscribed', await s.subscribe(['c1', 'c2'], () => {}));
try { await s.get('x'); } catch (e) { console.log('sub mode', e.code, e.message); }
// (Bun 1.3.0 stays in subscriber mode after this, though the server has left it; pechka takes commands again.)
console.log('unsubscribed', await s.unsubscribe());
s.close();
const r2 = new RedisClient('redis://127.0.0.1:1', { connectionTimeout: 2000, maxRetries: 0 });
try { await r2.get('a'); } catch (e) { console.log('refused', e.name, e.code, e.message); }
process.exit(0);
