// `--watch`: the program runs in a process of its own, which starts again when a file that it loaded changes. (`--hot`
// is the same.) The process writes the files it loads, one JSON line each, in a file that its parent reads.
'use strict';
const fs = require('node/fs');
const path = require('node/path');

const kReport = 'PECHKA_WATCH_REPORT';

/// What tells one content of a file from another.
function stateOf(file) {
    try {
        const s = fs.statSync(file);
        return s.mtimeMs + ' ' + s.size;
    } catch {
        return '';
    }
}

/// In the process with the program: the function that takes the files it loads. Undefined in the parent.
function reporter() {
    const report = native.getenv(kReport);
    if (report === undefined) return undefined;
    delete process.env[kReport];
    const seen = new Set();
    // (`since`: the file was read after this time. A later change may be one that the program did not see.)
    return (file, since) => {
        if (seen.has(file) || file.includes(path.sep + 'node_modules' + path.sep)) return;
        seen.add(file);
        const state = stateOf(file), changed = parseFloat(state);
        fs.appendFileSync(report, JSON.stringify([file, changed >= since && changed < Date.now() + 1 ? 'changed' : state]) + '\n');
    };
}

/// The parent: runs the command line until a signal ends it.
function supervise() {
    const { spawn } = require('node/child_process');
    const dir = fs.mkdtempSync(path.join(require('node/os').tmpdir(), 'pechka-watch-'));
    const report = path.join(dir, 'files');
    const files = new Map();  // file -> its state when the program loaded it
    const watchers = new Map();  // directory -> its watcher
    let child = null, read = 0, timer = null, stopping = null;
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

    function readReport() {
        const text = fs.readFileSync(report, 'utf8');
        const end = text.lastIndexOf('\n') + 1;
        for (const line of text.slice(read, end).split('\n')) {
            if (line === '') continue;
            const [file, state] = JSON.parse(line);
            files.set(file, state);
            const parent = path.dirname(file);
            if (watchers.has(parent)) continue;
            try { watchers.set(parent, fs.watch(parent, look)); } catch {}  // (a folder that is gone)
        }
        read = Math.max(read, end);
    }
    /// (An editor writes a file in steps: the files are looked at when it is done.)
    function look() {
        if (timer === null) timer = setTimeout(() => {
            timer = null;
            readReport();
            for (const [file, state] of files) {
                const now = stateOf(file);
                if (now === state || now === '') continue;
                restart();
                return;
            }
        }, 20);
    }
    function start() {
        fs.writeFileSync(report, '');
        read = 0;
        child = spawn(process.execPath, native.commandLine, { stdio: 'inherit', env: { ...process.env, [kReport]: report } });
        child.on('error', (e) => { process.stderr.write(`error: ${e.message}\n`); process.exit(1); });
        child.on('exit', (code) => {
            child = null;
            if (stopping !== null) process.exit(128 + stopping);
            readReport();
            // Nothing was loaded, so nothing can change: an option that is wrong, or a script of package.json.
            if (files.size === 0) process.exit(code === null ? 1 : code);
            look();
        });
    }
    function restart() {
        for (const file of files.keys()) files.set(file, stateOf(file));
        if (process.stdout.isTTY && !native.commandLine.includes('--no-clear-screen')) native.write(1, '\x1b[2J\x1b[3J\x1b[H');
        if (child === null) {
            start();
            return;
        }
        child.removeAllListeners('exit');
        child.on('exit', start);
        child.kill('SIGKILL');
    }
    for (const [name, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) {
        process.on(name, () => {
            stopping = number;
            if (child === null) process.exit(128 + number);
            // (A second signal does not wait for the program.)
            child.kill(name);
        });
    }
    fs.writeFileSync(report, '');
    fs.watch(dir, look);
    start();
}

module.exports = { reporter, supervise };
