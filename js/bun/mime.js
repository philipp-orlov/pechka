// The MIME type of a file by its extension: what Bun.file(...).type and file: responses report.
'use strict';

const types = {
    txt: 'text/plain;charset=utf-8', html: 'text/html;charset=utf-8', htm: 'text/html;charset=utf-8', css: 'text/css;charset=utf-8',
    js: 'text/javascript;charset=utf-8', mjs: 'text/javascript;charset=utf-8', cjs: 'text/javascript;charset=utf-8',
    ts: 'text/javascript;charset=utf-8', tsx: 'text/javascript;charset=utf-8', jsx: 'text/javascript;charset=utf-8',
    json: 'application/json;charset=utf-8', map: 'application/json;charset=utf-8', xml: 'application/xml', csv: 'text/csv;charset=utf-8',
    md: 'text/markdown;charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', ico: 'image/vnd.microsoft.icon', avif: 'image/avif', bmp: 'image/bmp', pdf: 'application/pdf',
    zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar', wasm: 'application/wasm', woff: 'font/woff',
    woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4',
    webm: 'video/webm', toml: 'application/toml', yaml: 'text/yaml', yml: 'text/yaml', sh: 'application/x-sh',
};

function mimeOf(path) {
    const dot = path.lastIndexOf('.');
    const slash = path.lastIndexOf('/');
    if (dot <= slash) return 'application/octet-stream';
    return types[path.slice(dot + 1).toLowerCase()] || 'application/octet-stream';
}

module.exports = { mimeOf, types };
