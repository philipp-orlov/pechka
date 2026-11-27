const { Readable, Writable, Transform, PassThrough, pipeline } = require('stream');
const { pipeline: pp, finished } = require('stream/promises');
const fs = require('fs'), os = require('os'), path = require('path');

const upper = new Transform({ transform(chunk, enc, cb) { cb(null, chunk.toString().toUpperCase()); } });
const out = [];
const sink = new Writable({ write(chunk, enc, cb) { out.push(chunk.toString()); cb(); } });
pipeline(Readable.from(['a', 'b', 'c']), upper, sink, (err) => {
    console.log('pipeline', err, out.join(''));
    step2();
});

function step2() {
    let n = 0;
    const r = new Readable({ read() { n++; this.push(n <= 3 ? String(n) : null); } });
    r.setEncoding('utf8');
    const got = [];
    r.on('data', (d) => got.push(d));
    r.on('end', () => { console.log('readable', got.join(','), r.readableEnded); step3(); });
}

async function step3() {
    const pt = new PassThrough();
    pt.end('hello');
    let s = '';
    for await (const c of pt) s += c;
    console.log('async iter', s);
    const w = new Writable({ highWaterMark: 4, write(c, e, cb) { setTimeout(cb, 1); } });
    console.log('backpressure', w.write('12345'), w.writableNeedDrain);
    w.once('drain', () => { console.log('drained'); step4(); });
}

async function step4() {
    const f = path.join(os.tmpdir(), `pechka-stream-${process.pid}`);
    await pp(Readable.from(['line1\n', 'line2\n']), fs.createWriteStream(f));
    const chunks = [];
    const rs = fs.createReadStream(f, { encoding: 'utf8', highWaterMark: 4 });
    rs.on('data', (c) => chunks.push(c));
    await finished(rs);
    console.log('fs streams', JSON.stringify(chunks.join('')), chunks.length);
    fs.unlinkSync(f);
    const r = Readable.from([1, 2, 3, 4]);
    console.log('helpers', await r.map((x) => x * 2).filter((x) => x > 2).toArray());
    const bad = new Readable({ read() { this.destroy(new Error('boom')); } });
    bad.on('error', (e) => console.log('error event', e.message));
    bad.on('close', () => console.log('close after error'));
    bad.resume();
}
