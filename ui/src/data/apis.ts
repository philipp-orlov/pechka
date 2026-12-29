import serve from '../../samples/serve.ts?code';
import serveOut from '../../samples/serve.out?raw';
import websocket from '../../samples/websocket.ts?code';
import websocketOut from '../../samples/websocket.out?raw';
import express from '../../samples/express.ts?code';
import expressOut from '../../samples/express.out?raw';
import html from '../../samples/html.ts?code';
import htmlOut from '../../samples/html.out?raw';
import react from '../../samples/react.tsx?code';
import reactOut from '../../samples/react.out?raw';
import sockets from '../../samples/sockets.ts?code';
import socketsOut from '../../samples/sockets.out?raw';
import sqlite from '../../samples/sqlite.ts?code';
import sqliteOut from '../../samples/sqlite.out?raw';
import postgres from '../../samples/postgres.ts?code';
import redis from '../../samples/redis.ts?code';
import s3 from '../../samples/s3.ts?code';
import shell from '../../samples/shell.ts?code';
import shellOut from '../../samples/shell.out?raw';
import files from '../../samples/files.ts?code';
import filesOut from '../../samples/files.out?raw';
import spawn from '../../samples/spawn.ts?code';
import spawnOut from '../../samples/spawn.out?raw';
import workers from '../../samples/workers.ts?code';
import workersOut from '../../samples/workers.out?raw';
import ffi from '../../samples/ffi.ts?code';
import ffiOut from '../../samples/ffi.out?raw';
import wasm from '../../samples/wasm.ts?code';
import wasmOut from '../../samples/wasm.out?raw';
import cron from '../../samples/cron.ts?code';
import cronOut from '../../samples/cron.out?raw';
import secrets from '../../samples/secrets.ts?code';
import image from '../../samples/image.ts?code';
import imageOut from '../../samples/image.out?raw';
import rewriter from '../../samples/rewriter.ts?code';
import rewriterOut from '../../samples/rewriter.out?raw';
import markdown from '../../samples/markdown.ts?code';
import markdownOut from '../../samples/markdown.out?raw';
import formats from '../../samples/formats.ts?code';
import formatsOut from '../../samples/formats.out?raw';
import archive from '../../samples/archive.ts?code';
import archiveOut from '../../samples/archive.out?raw';
import webview from '../../samples/webview.ts?code';
import password from '../../samples/password.ts?code';
import passwordOut from '../../samples/password.out?raw';
import intl from '../../samples/intl.ts?code';
import intlOut from '../../samples/intl.out?raw';

export interface Api {
  id: string;
  title: string;
  api: string;
  file: string;
  text: string;
  code: { text: string; html: string };
  /** What the sample prints. Samples that need a service have none. */
  output?: string;
  missing?: string;
}

export const apiGroups: { name: string; items: Api[] }[] = [
  {
    name: 'HTTP and network',
    items: [
      {
        id: 'serve',
        title: 'HTTP server',
        api: 'Bun.serve',
        file: 'serve.ts',
        text: 'Routes with parameters and methods, static answers sent from C++, streamed bodies, byte ranges and TLS. On Linux with five cores and 64 connections, a static route answers 1,049,000 requests/s, and a text handler 836,000. Bun answers 188,000 and 196,000 on its one thread.',
        code: serve,
        output: serveOut.trimEnd(),
      },
      {
        id: 'websocket',
        title: 'WebSockets',
        api: 'server.upgrade',
        file: 'websocket.ts',
        text: 'The server has topics: subscribe a socket, then publish to all of them with one call. The WebSocket client is built in, for `ws` and `wss`.',
        code: websocket,
        output: websocketOut.trimEnd(),
      },
      {
        id: 'express',
        title: 'Express and node:http',
        api: 'node:http',
        file: 'express.ts',
        text: 'Express, Koa and `ws` run as they are. A plain `node:http` server needs 24 MB under load. Bun needs 65 MB, and answers about 10% more requests.',
        code: express,
        output: expressOut.trimEnd(),
        missing: 'HTTP/2 sessions in `node:http2`.',
      },
      {
        id: 'html',
        title: 'HTML pages',
        api: 'import page from "./index.html"',
        file: 'html.ts',
        text: 'Import a page and give it a route. pechka bundles its scripts, joins its styles and hashes its assets. In development it rebuilds on a change and reloads the browser.',
        code: html,
        output: htmlOut.trimEnd(),
        missing: 'Hot module replacement: the page reloads and loses its state.',
      },
      {
        id: 'react',
        title: 'React on the server',
        api: 'react-dom/server',
        file: 'react.tsx',
        text: 'JSX needs no setup. The automatic runtime works for React, Preact and Hono, and your `tsconfig.json` or a pragma can change it.',
        code: react,
        output: reactOut.trimEnd(),
      },
      {
        id: 'sockets',
        title: 'TCP and UDP',
        api: 'Bun.listen, Bun.connect',
        file: 'sockets.ts',
        text: 'Open TCP, TLS, UDP and Unix sockets with one set of handlers for all connections. `node:net`, `node:tls` and `node:dgram` are there too.',
        code: sockets,
        output: socketsOut.trimEnd(),
      },
    ],
  },
  {
    name: 'Data',
    items: [
      {
        id: 'sqlite',
        title: 'SQLite',
        api: 'bun:sqlite',
        file: 'sqlite.ts',
        text: 'A database in the process, with prepared statements and transactions. It reads 50,000 single rows of a file in 18.9 ms. Bun takes 148 ms with the default settings.',
        code: sqlite,
        output: sqliteOut.trimEnd(),
        missing: 'The files are in the format of libsql, pechka’s own SQL engine. It does not open the files of SQLite.',
      },
      {
        id: 'postgres',
        title: 'PostgreSQL',
        api: 'Bun.sql',
        file: 'postgres.ts',
        text: 'Queries are tagged templates, so a value is always a parameter. The client has a pool, prepared statements, pipelining, savepoints, and listen and notify.',
        code: postgres,
        missing: 'COPY streams, and MySQL.',
      },
      {
        id: 'redis',
        title: 'Redis',
        api: 'Bun.redis',
        file: 'redis.ts',
        text: 'A client for Redis and Valkey with 170 command methods, pub/sub and TLS. The commands of one turn share a pipeline. A subscriber that loses its connection comes back to its channels.',
        code: redis,
        missing: 'Redis Cluster.',
      },
      {
        id: 's3',
        title: 'S3',
        api: 'Bun.s3',
        file: 's3.ts',
        text: 'An object in S3, R2 or MinIO is a file: read it, write it, slice it, or make a presigned link. Large writes go up in parts.',
        code: s3,
      },
    ],
  },
  {
    name: 'System',
    items: [
      {
        id: 'shell',
        title: 'Shell',
        api: 'Bun.$',
        file: 'shell.ts',
        text: 'Write shell commands in TypeScript. A value in the template is one argument, so spaces and quotes are safe. Pipes and redirects work, and the output comes back as text, lines or JSON.',
        code: shell,
        output: shellOut.trimEnd(),
      },
      {
        id: 'files',
        title: 'Files and globs',
        api: 'Bun.file, Bun.write, Bun.Glob',
        file: 'files.ts',
        text: 'A file is a Blob that reads nothing until you ask. Find files with a glob, and write strings, bytes, responses or other files with one call.',
        code: files,
        output: filesOut.trimEnd(),
      },
      {
        id: 'spawn',
        title: 'Processes and terminals',
        api: 'Bun.spawn, Bun.Terminal',
        file: 'spawn.ts',
        text: 'Start a child with pipes, or on a real pseudo-terminal that you can write to and resize. On Windows the terminal is a ConPTY.',
        code: spawn,
        output: spawnOut.trimEnd(),
      },
      {
        id: 'workers',
        title: 'Workers',
        api: 'node:worker_threads',
        file: 'workers.ts',
        text: 'A worker answers its first message 4.6 ms after the program starts. Bun takes 10.7 ms. A `SharedArrayBuffer` is the same memory in both threads.',
        code: workers,
        output: workersOut.trimEnd(),
        missing: 'With eight busy workers at once, Bun is faster.',
      },
      {
        id: 'ffi',
        title: 'C libraries',
        api: 'bun:ffi',
        file: 'ffi.ts',
        text: 'Open a shared library, name its functions and call them. Callbacks, pointers and strings work on arm64 and x64.',
        code: ffi,
        output: ffiOut.trimEnd(),
        missing: 'The C compiler, `cc`.',
      },
      {
        id: 'wasm',
        title: 'WebAssembly',
        api: 'WebAssembly',
        file: 'wasm.ts',
        text: 'Each function becomes machine code at its first call. `node:wasi` runs preview 1 programs.',
        code: wasm,
        output: wasmOut.trimEnd(),
        missing: 'SIMD, threads, exceptions and garbage-collected types.',
      },
      {
        id: 'cron',
        title: 'Scheduled jobs',
        api: 'Bun.cron',
        file: 'cron.ts',
        text: 'Run a function on a cron schedule in your process, or find when a schedule is next due. On Linux, a script can also go into the crontab.',
        code: cron,
        output: cronOut.trimEnd(),
        missing: 'launchd on macOS and the Windows scheduler.',
      },
      {
        id: 'secrets',
        title: 'Secrets',
        api: 'Bun.secrets',
        file: 'secrets.ts',
        text: 'Keep a token in the store of the system, not in a text file: the Keychain on macOS, and the Secret Service on Linux.',
        code: secrets,
        missing: 'The Windows Credential Manager is written, but not tested.',
      },
    ],
  },
  {
    name: 'Content',
    items: [
      {
        id: 'image',
        title: 'Images',
        api: 'Bun.Image',
        file: 'image.ts',
        text: 'Resize, rotate, flip and convert pictures with no native package. It reads PNG, JPEG, GIF and BMP, and writes PNG and JPEG.',
        code: image,
        output: imageOut.trimEnd(),
        missing: 'WebP, AVIF, HEIC and TIFF.',
      },
      {
        id: 'rewriter',
        title: 'HTML rewriting',
        api: 'HTMLRewriter',
        file: 'rewriter.ts',
        text: 'Change a page while it streams, with CSS selectors and handlers for elements, text and comments.',
        code: rewriter,
        output: rewriterOut.trimEnd(),
        missing: 'Speed: the rewriter is JavaScript here, and Bun’s is about four times as fast.',
      },
      {
        id: 'markdown',
        title: 'Markdown',
        api: 'Bun.markdown',
        file: 'markdown.ts',
        text: 'Turn Markdown into HTML, React elements or colored terminal text.',
        code: markdown,
        output: markdownOut.trimEnd(),
      },
      {
        id: 'formats',
        title: 'YAML, TOML, JSON5',
        api: 'Bun.YAML, Bun.TOML, Bun.JSON5',
        file: 'formats.ts',
        text: 'Parsers for the usual configuration formats, and for JSONC, JSONL, XML and semver. You can also import a `.yaml` or `.toml` file as a module.',
        code: formats,
        output: formatsOut.trimEnd(),
        missing: 'TOML dates are strings.',
      },
      {
        id: 'archive',
        title: 'Archives',
        api: 'Bun.Archive',
        file: 'archive.ts',
        text: 'Make and read tar, tar.gz and zip in memory. gzip, brotli and zstd are built in too.',
        code: archive,
        output: archiveOut.trimEnd(),
      },
      {
        id: 'webview',
        title: 'Headless browser',
        api: 'Bun.WebView',
        file: 'webview.ts',
        text: 'Drive Chrome from your program: go to a page, click, type, run code in it and take a picture.',
        code: webview,
        missing: 'The WebKit backend.',
      },
    ],
  },
  {
    name: 'Security and standards',
    items: [
      {
        id: 'password',
        title: 'Passwords and hashes',
        api: 'Bun.password, Bun.CryptoHasher',
        file: 'password.ts',
        text: 'argon2 and bcrypt with safe defaults, the usual digests and HMACs, and CSRF tokens. `node:crypto` and Web Crypto are there for the rest.',
        code: password,
        output: passwordOut.trimEnd(),
        missing: 'ML-KEM and ML-DSA keys.',
      },
      {
        id: 'intl',
        title: 'Dates and languages',
        api: 'Temporal, Intl',
        file: 'intl.ts',
        text: 'Temporal is built in. Intl formats dates, numbers and lists for each locale.',
        code: intl,
        output: intlOut.trimEnd(),
        missing: 'Its own language data: Intl uses the ICU library of your system.',
      },
    ],
  },
];

export const apis = apiGroups.flatMap(group => group.items);
