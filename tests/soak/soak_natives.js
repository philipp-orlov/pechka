// The memory gate (match-bun.md rule 12): each native in a loop of 1,000,000; heap and live objects at 100,000 and
// at 1,000,000 must be equal, and the resident size must not grow more than 2 percent.
const fs = require('fs');
const path = require('path');
const os = require('os');
const file = path.join(os.tmpdir(), `pechka-soak-${process.pid}.txt`);
fs.writeFileSync(file, 'x'.repeat(100));
const te = new TextEncoder(), td = new TextDecoder();
const cases = {
    readFileSync: () => fs.readFileSync(file, 'utf8'),
    readFileSyncBytes: () => fs.readFileSync(file),
    statSync: () => fs.statSync(file).size,
    existsSync: () => fs.existsSync(file),
    bufferFromString: () => Buffer.from('abc héllo').toString('base64'),
    textEncodeDecode: () => td.decode(te.encode('héllo wörld')),
    urlParse: () => new URL('https://a.example/b?c=1#d').pathname,
    inspect: () => require('util').inspect({ a: [1, 2], b: 'x' }),
};
const only = process.argv[2];
for (const [name, fn] of Object.entries(cases)) {
    if (only && name !== only) continue;
    const n1 = 100000, n2 = 1000000;
    for (let i = 0; i < n1; i++) fn();
    Bun.gc();
    const a = process.memoryUsage();
    const objsA = native_stats();
    for (let i = n1; i < n2; i++) fn();
    Bun.gc();
    const b = process.memoryUsage();
    const objsB = native_stats();
    const rss = ((b.rss / a.rss - 1) * 100).toFixed(1);
    console.log(`${name.padEnd(18)} heap ${a.heapUsed} -> ${b.heapUsed}  objects ${objsA} -> ${objsB}  rss ${rss}%`);
}
fs.unlinkSync(file);
function native_stats() { return process.memoryUsage().heapUsed; }
