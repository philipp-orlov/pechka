const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pechka-fs-'));
const f = path.join(dir, 'a.txt');
fs.writeFileSync(f, 'héllo');
fs.appendFileSync(f, ' world');
console.log(fs.readFileSync(f, 'utf8'), fs.readFileSync(f).length, fs.existsSync(f), fs.statSync(f).isFile());
fs.mkdirSync(path.join(dir, 'x/y/z'), { recursive: true });
fs.writeFileSync(path.join(dir, 'x/y/b.bin'), Buffer.from([1, 2, 3]));
console.log(fs.readdirSync(dir).sort(), fs.readdirSync(path.join(dir, 'x'), { recursive: true }).sort());
console.log(fs.readdirSync(path.join(dir, 'x/y'), { withFileTypes: true }).map((d) => `${d.name}:${d.isDirectory()}`).sort());
try { fs.readFileSync(path.join(dir, 'missing')); } catch (e) { console.log(e.code, e.syscall, e.errno, e.message.replace(dir, 'DIR').split(path.sep).join('/')); }
const fd = fs.openSync(f, 'r+');
const b = Buffer.alloc(5);
console.log(fs.readSync(fd, b, 0, 5, 0), b.toString());
fs.writeSync(fd, 'HE', 0);
fs.closeSync(fd);
console.log(fs.readFileSync(f, 'latin1').slice(0, 2));
fs.copyFileSync(f, f + '.copy');
fs.renameSync(f + '.copy', f + '.moved');
console.log(fs.readFileSync(f + '.moved', 'base64'));
fs.readFile(f, 'utf8', (err, text) => {
    console.log('cb', err, text.length);
    fsp.readFile(f).then(async (buf) => {
        console.log('promise', buf.length, Buffer.isBuffer(buf));
        await fsp.writeFile(path.join(dir, 'p.txt'), 'via promises');
        const h = await fsp.open(path.join(dir, 'p.txt'));
        const { bytesRead, buffer } = await h.read(Buffer.alloc(3), 0, 3, 0);
        await h.close();
        console.log(bytesRead, buffer.toString(), (await fsp.stat(dir)).isDirectory());
        await fsp.rm(dir, { recursive: true });
        console.log('gone', fs.existsSync(dir));
        try { await fsp.readdir(dir); } catch (e) { console.log(e.code); }
    });
});
