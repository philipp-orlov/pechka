// Requests of node:http that ask to go on with another protocol (`Connection: Upgrade`): over a socket of node:net or node:tls, which
// the program gets with the answer 101. The other requests go through the runtime's own client, which keeps its sockets.
'use strict';
const { headersObject } = require('internal/http_server');
const { hostHeader } = require('internal/http_fetch');

/// The socket of the request `r`, made with the `options` that the program gave.
function connect(r, options) {
    const all = { ...(options.agent && options.agent.options), ...options, host: r.host, port: r.port, path: options.socketPath };
    delete all.headers;
    delete all.timeout;
    if (r._tls && all.servername === undefined) all.servername = require('node:net').isIP(r.host) ? '' : r.host;
    if (typeof options.createConnection === 'function') return options.createConnection(all);
    return r._tls ? require('node:tls').connect(all) : require('node:net').connect(all);
}

function coded(message, code) {
    const e = new Error(message);
    e.code = code;
    return e;
}

/// Sends the request `r` over its socket, and reads the answer. `IncomingMessage`: the class of the response.
function send(r, body, IncomingMessage) {
    const socket = r.socket, flat = r._flatHeaders();
    let head = `${r.method} ${r.path} HTTP/1.1\r\n`;
    for (let i = 0; i < flat.length; i += 2) head += `${flat[i]}: ${flat[i + 1]}\r\n`;
    if (!r.hasHeader('host')) head += `Host: ${hostHeader(r.host, r.port, r._tls ? 443 : 80)}\r\n`;
    if (body !== null && !r.hasHeader('content-length') && !r.hasHeader('transfer-encoding')) head += `Content-Length: ${body.length}\r\n`;
    socket.write(Buffer.from(head + '\r\n', 'latin1'));
    if (body !== null) socket.write(body);
    if (r._timeout) socket.setTimeout(r._timeout);

    let held = Buffer.alloc(0);  // what came and is not read
    let res = null, over = false;
    let left = 0;                // of the body, or of a chunk of it
    let chunked = false, toEnd = false;
    const take = (n) => { const part = held.subarray(0, n); held = held.subarray(n); return part; };
    const leave = () => {
        over = true;
        socket.removeListener('data', onData);
        socket.removeListener('end', onEnd);
        socket.removeListener('close', onEnd);
        socket.removeListener('error', onError);
        socket.removeListener('timeout', onTimeout);
    };
    const fail = (e) => {
        if (over) return;
        leave();
        socket.on('error', () => {});
        socket.destroy();
        if (r.aborted) return;
        if (res !== null) {
            res.aborted = true;
            res.destroy(e);
        } else {
            r.emit('error', e);
        }
        r.emit('close');
    };
    const finish = () => {
        leave();
        res.complete = true;
        res.on('end', () => r.emit('close'));
        res.push(null);
        socket.on('error', () => {});
        socket.end();
    };
    /// Reads a head; false when it is not all there.
    const readHead = () => {
        const end = held.indexOf('\r\n\r\n');
        if (end < 0) {
            if (held.length >= 5 && held.toString('latin1', 0, 5) !== 'HTTP/') fail(coded('Parse Error: Expected HTTP/, RTSP/ or ICE/', 'HPE_INVALID_CONSTANT'));
            else if (held.length > 65536) fail(coded('Parse Error: Header overflow', 'HPE_HEADER_OVERFLOW'));
            return false;
        }
        const lines = take(end + 4).toString('latin1', 0, end).split('\r\n');
        const first = /^HTTP\/(\d)\.(\d) (\d{3})(?: (.*))?$/.exec(lines[0]);
        if (first === null) return fail(coded('Parse Error: Expected HTTP/, RTSP/ or ICE/', 'HPE_INVALID_CONSTANT')), false;
        const flat = [];
        for (let i = 1; i < lines.length; i++) {
            const colon = lines[i].indexOf(':');
            if (colon <= 0) return fail(coded('Parse Error: Invalid header token', 'HPE_INVALID_HEADER_TOKEN')), false;
            flat.push(lines[i].slice(0, colon), lines[i].slice(colon + 1).trim());
        }
        const status = Number(first[3]), headers = headersObject(flat), statusMessage = first[4] || '';
        if (status < 200 && status !== 101) {
            if (status === 100) r.emit('continue');
            r.emit('information', { statusCode: status, statusMessage, httpVersion: `${first[1]}.${first[2]}`, httpVersionMajor: Number(first[1]), httpVersionMinor: Number(first[2]), headers, rawHeaders: flat });
            return !over;
        }
        res = new IncomingMessage(socket);
        res.httpVersionMajor = Number(first[1]);
        res.httpVersionMinor = Number(first[2]);
        res.httpVersion = `${first[1]}.${first[2]}`;
        res.statusCode = status;
        res.statusMessage = statusMessage;
        res.rawHeaders = flat;
        res.headers = headers;
        r.res = res;
        if (status === 101) {
            leave();
            res.upgrade = true;
            if (r._timeout) socket.setTimeout(0);
            if (r.listenerCount('upgrade') > 0) {
                socket.pause();
                r.emit('upgrade', res, socket, Buffer.from(held));
                if (socket.listenerCount('data') > 0 && !socket.destroyed) socket.resume();
            } else {
                socket.destroy();
            }
            r.emit('close');
            return false;
        }
        chunked = /\bchunked\s*$/i.test(headers['transfer-encoding'] || '');
        left = chunked || headers['content-length'] === undefined ? 0 : Number(headers['content-length']);
        toEnd = !chunked && headers['content-length'] === undefined;
        const none = r.method === 'HEAD' || status === 204 || status === 304;
        r.emit('response', res);
        if (r.listenerCount('response') === 0) res.resume();
        if (over) return false;
        if (none || (!chunked && !toEnd && left === 0)) return finish(), false;
        return true;
    };
    /// Reads a part of the body; false when no more of it is there.
    const readBody = () => {
        if (toEnd || left > 0) {
            if (held.length === 0) return false;
            const part = take(toEnd ? held.length : Math.min(left, held.length));
            res.push(part);
            if (toEnd) return false;
            left -= part.length;
            if (left > 0) return false;
            if (!chunked) return finish(), false;
            left = -1;  // (the end of the line after a chunk)
        }
        const end = held.indexOf('\r\n');
        if (end < 0) return false;
        const line = take(end + 2).toString('latin1', 0, end);
        if (left === -1) { left = 0; return true; }
        if (left === -2) return line === '' ? (finish(), false) : true;  // (after the last chunk: trailers)
        const size = /^[0-9a-f]{1,12}(?=[\s;]|$)/i.exec(line);
        if (size === null) return fail(coded('Parse Error: Invalid character in chunk size', 'HPE_INVALID_CHUNK_SIZE')), false;
        left = parseInt(size[0], 16) || -2;
        return true;
    };
    function onData(data) {
        held = held.length === 0 ? data : Buffer.concat([held, data]);
        while (!over && (res === null ? readHead() : readBody()));
    }
    function onEnd() {
        if (over) return;
        if (res !== null && toEnd) finish();
        else fail(coded(res === null ? 'socket hang up' : 'aborted', 'ECONNRESET'));
    }
    function onError(e) { fail(e); }
    function onTimeout() { r.emit('timeout'); }
    socket.on('data', onData);
    socket.on('end', onEnd);
    socket.on('close', onEnd);
    socket.on('error', onError);
    socket.on('timeout', onTimeout);
}

module.exports = { connect, send };
