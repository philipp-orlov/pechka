// node:fs option forms: an encoding string, an options object, flags passed on from appendFileSync to writeFileSync.
const fs = require('fs'), os = require('os'), path = require('path');
const f = path.join(os.tmpdir(), `pechka-fs-options-${process.pid}.txt`);
fs.writeFileSync(f, 'héllo', 'latin1');
console.log(fs.readFileSync(f, 'latin1'), fs.readFileSync(f).length, fs.readFileSync(f, { encoding: 'hex' }), typeof fs.readFileSync(f, { flag: 'r' }));
fs.appendFileSync(f, '!', 'utf8');
fs.appendFileSync(f, '?', { encoding: 'utf8' });
fs.appendFileSync(f, Buffer.from('#'));
console.log(fs.readFileSync(f).length, fs.readFileSync(f, 'latin1'));
fs.writeFileSync(f, 'abc', { flag: 'a' });
console.log(fs.readFileSync(f, { encoding: 'utf8', flag: 'r' }));
try { fs.writeFileSync(f, 'x', { flag: 'wx' }); } catch (e) { console.log(e.code); }
fs.unlinkSync(f);
