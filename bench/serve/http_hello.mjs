// node:http: a text.
import http from 'node:http';
http.createServer((req, res) => { res.end('Hello World'); }).listen(Number(process.env.PORT));
