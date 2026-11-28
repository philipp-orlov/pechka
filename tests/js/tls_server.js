// tls.createServer with a PEM key and certificate, and tls.connect to it.
const tls = require('tls'), fs = require('fs');
const dir = __dirname + '/fixtures/';
const server = tls.createServer({ cert: fs.readFileSync(dir + 'test-cert.pem'), key: fs.readFileSync(dir + 'test-key.pem') }, (socket) => {
    console.log('server: encrypted', socket.encrypted);
    socket.on('data', (d) => socket.write('echo ' + d));
    socket.on('end', () => socket.end());
});
server.listen(0, '127.0.0.1', () => {
    const c = tls.connect({ host: '127.0.0.1', port: server.address().port, rejectUnauthorized: false }, () => c.write('over tls'));
    c.on('data', (d) => { console.log('client got:', String(d)); c.end(); });
    c.on('close', () => server.close(() => console.log('closed')));
});
