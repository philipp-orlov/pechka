const cp = require('child_process');
const { promisify } = require('util');
// (execSync and exec run the system's shell: cmd on Windows.)
const win = process.platform === 'win32';
console.log(cp.execSync(win ? 'echo sync& echo err >&2' : 'echo sync; echo err >&2', { stdio: 'pipe' }).toString().trim());
const r = cp.spawnSync('sh', ['-c', 'cat; exit 4'], { input: 'fed', encoding: 'utf8' });
console.log(r.status, r.stdout, r.signal);
try { cp.execSync('exit 2', { stdio: 'pipe' }); } catch (e) { console.log('threw', e.status); }
console.log(cp.spawnSync('no-such-program-x').error.code);
const child = cp.spawn('sh', ['-c', 'read x; echo got:$x; echo e >&2; exit 3']);
let out = '';
child.stdout.on('data', (d) => (out += d));
child.stderr.on('data', (d) => (out += '[' + d.toString().trim() + ']'));
child.on('exit', (code, sig) => console.log('exit', code, sig));
child.on('close', (code) => {
    console.log('close', code, JSON.stringify(out));
    cp.exec(win ? 'echo %FOO%' : 'echo $FOO', { env: { FOO: 'bar', PATH: process.env.PATH } }, (err, stdout) => {
        console.log('exec', err, JSON.stringify(stdout.replace('\r', '')));
        const k = cp.spawn('sleep', ['10']);
        k.on('exit', (code, sig) => {
            console.log('killed', code, sig, k.killed);
            promisify(cp.execFile)('node_does_not_exist_x', []).catch((e) => {
                console.log('execFile error', e.code);
                const big = cp.spawn('sh', ['-c', 'head -c 3000000 /dev/zero']);
                let n = 0;
                big.stdout.on('data', (d) => (n += d.length));
                big.on('close', () => console.log('big', n));
            });
        });
        setTimeout(() => k.kill(), 20);
    });
});
child.stdin.end('hello\n');
