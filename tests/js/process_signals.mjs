// process.on('SIG...'): the listener runs in place of what the signal does by itself, and does not hold the program open.
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
process.on('SIGUSR2', (name, number) => console.log('on', name, number === (process.platform === 'darwin' ? 31 : 12)));
process.once('SIGHUP', (name) => console.log('once', name));
process.kill(process.pid, 'SIGUSR2');
process.kill(process.pid, 'SIGHUP');
await wait(50);
process.kill(process.pid, 'SIGUSR2');
await wait(50);
process.removeAllListeners('SIGUSR2');
for (const name of ['SIGKILL', 'SIGSTOP']) try { process.on(name, () => {}); } catch (e) { console.log(e.code, e.syscall); }

async function child(code, signal) {
    const c = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    c.stdout.setEncoding('utf8').on('data', (d) => { if (text === '' && signal) c.kill(signal); text += d; });
    const [status, killed] = await once(c, 'close');
    console.log(JSON.stringify(text), status, killed);
}
await child('process.on("SIGTERM", () => { console.log("bye"); process.exit(3); }); setInterval(() => {}, 1000); console.log("up")', 'SIGTERM');
await child('const f = () => {}; process.on("SIGTERM", f); process.off("SIGTERM", f); setInterval(() => {}, 1000); console.log("up")', 'SIGTERM');
await child('process.on("SIGINT", () => {}); console.log("ends")');
