// Unix domain sockets: net.createServer().listen(path), net.connect({ path }), address() is the path, close() removes
// the file (as node); Bun.serve({ unix }) replaces a leftover file and answers over the socket (as Bun).
const net = require('net'), fs = require('fs'), path = require('path'), os = require('os');
const sock = path.join(os.tmpdir(), `pechka-unix-${process.pid}.sock`);
const server = net.createServer((c) => { c.on('data', (d) => c.end('server got ' + d)); });
server.listen(sock, () => {
    console.log('listening on a path:', server.address() === sock, fs.existsSync(sock));
    const c = net.connect({ path: sock }, () => c.write('hello'));
    c.setEncoding('utf8');
    c.on('data', (d) => console.log(d));
    c.on('close', () => server.close(() => { console.log("closed; file gone:", !fs.existsSync(sock)); serve(); }));
});
async function serve() {
    const p = path.join(os.tmpdir(), `pechka-serve-${process.pid}.sock`);
    fs.writeFileSync(p, '');
    const s = Bun.serve({ unix: p, fetch: (req) => new Response(`unix ok ${new URL(req.url).pathname}`) });
    const c = net.connect({ path: p }, () => c.write('GET /hi HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    let text = '';
    c.setEncoding('utf8');
    c.on('data', (d) => { text += d; });
    c.on('close', () => { console.log(text.split('\r\n')[0], text.endsWith('unix ok /hi')); s.stop(); console.log('stopped; file gone:', !fs.existsSync(p)); });
}
