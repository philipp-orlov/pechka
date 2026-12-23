// Bun.sql's transactions against a small server written here, which speaks as much of PostgreSQL's protocol as simple
// queries need (tests/services has the tests with a real one).
import net from 'node:net';
const seen = [];
const frame = (type, body) => { const b = Buffer.alloc(5 + body.length); b.write(type); b.writeInt32BE(4 + body.length, 1); body.copy(b, 5); return b; };
const text = (s) => Buffer.from(s + '\0');
const ready = (state) => frame('Z', Buffer.from(state));
const server = net.createServer((s) => {
    let data = Buffer.alloc(0), started = false, state = 'I';
    s.on('error', () => {});
    s.on('data', (d) => {
        data = Buffer.concat([data, d]);
        for (;;) {
            const at = started ? 1 : 0;
            if (data.length < at + 4 || data.length < at + data.readInt32BE(at)) return;
            const body = data.subarray(at + 4, at + data.readInt32BE(at)), type = started ? String.fromCharCode(data[0]) : '';
            data = data.subarray(at + data.readInt32BE(at));
            if (!started) { started = true; s.write(Buffer.concat([frame('R', Buffer.alloc(4)), ready('I')])); continue; }
            if (type !== 'Q') continue;
            const query = body.toString('utf8', 0, body.length - 1);
            seen.push(query);
            let tag = query.split(' ')[0].toUpperCase();
            if (tag === 'FAIL') {
                state = 'E';
                s.write(Buffer.concat([frame('E', Buffer.concat([text('SERROR'), text('C22012'), text('Mdivision by zero'), Buffer.from([0])])), ready(state)]));
                continue;
            }
            if (tag === 'BEGIN') state = 'T';
            if (tag === 'COMMIT') { if (state === 'E') tag = 'ROLLBACK'; state = 'I'; }
            if (tag === 'ROLLBACK') state = 'I';
            s.write(Buffer.concat([frame('C', text(tag)), ready(state)]));
        }
    });
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const sql = new Bun.SQL({ hostname: '127.0.0.1', port: server.address().port, username: 'u', max: 1 });
const attempt = async (name, body) => {
    try { console.log(name, await sql.begin(body)); } catch (e) { console.log(name, '->', e.code, e.message); }
    console.log(seen.splice(0));
};
await attempt('good', async (tx) => { await tx.unsafe('one'); return 'done'; });
await attempt('thrown', async (tx) => { await tx.unsafe('one'); throw new Error('mine'); });
await attempt('failed', async (tx) => { await tx.unsafe('fail'); });
await attempt('failed, and caught', async (tx) => { await tx.unsafe('fail').catch((e) => console.log(e.message)); return 'done'; });
let late;
await attempt('kept', async (tx) => { late = tx; });
await late.unsafe('late').then(() => console.log('ran'), (e) => console.log('late', e.code, e.message));
console.log(seen);
await sql.close();
server.close();
