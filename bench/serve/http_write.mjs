// node:http: the response in two writes.
import http from 'node:http';
http.createServer((req, res) => { res.setHeader('Content-Length', 11); res.write('Hello '); res.end('World'); }).listen(Number(process.env.PORT));
