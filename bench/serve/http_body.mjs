// node:http: a handler that listens to the events of the request.
import http from 'node:http';
http.createServer((req, res) => { let n = 0; req.on('data', (c) => { n += c.length; }); req.on('end', () => res.end('Hello World')); }).listen(Number(process.env.PORT));
