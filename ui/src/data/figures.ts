// Every figure here is in the README of pechka, with its method and the script that makes it. Take new ones from there.

type Runtime = 'pechka' | 'Bun 1.5' | 'tsc 7.1';

export interface Row {
  label: string;
  bars: { name: Runtime; value: number }[];
}

export interface Bench {
  id: string;
  label: string;
  title: string;
  /** Says which end is good. */
  better: string;
  format: (value: number) => string;
  rows: Row[];
  note: string;
}

export const row = (label: string, pechka: number, bun: number, other?: [Runtime, number]): Row => ({
  label,
  bars: [{ name: 'pechka', value: pechka }, { name: 'Bun 1.5', value: bun }, ...(other ? [{ name: other[0], value: other[1] }] : [])],
});
const count = (v: number) => v.toLocaleString('en-US');
const ms = (v: number) => `${v} ms`;
const mb = (v: number) => `${v} MB`;

export const benches: Bench[] = [
  {
    id: 'requests',
    label: 'Requests',
    title: 'Requests in a second',
    better: 'Longer is better.',
    format: count,
    rows: [
      row('Bun.serve, static route', 1_048_000, 185_000),
      row('Bun.serve, text', 906_000, 190_000),
      row('Bun.serve, JSON', 737_000, 164_000),
      row('node:http, text', 167_000, 178_000),
    ],
    note: 'Bun.serve with 64 connections, node:http with 32, the better of two runs of 3 seconds. On Linux, helper threads of pechka do the network part of Bun.serve, with up to five times the CPU time of Bun, which uses one thread. On one core pechka and Bun give 207,000 and 195,000 (static route), 193,000 and 180,000 (text), and 175,000 and 168,000 (JSON). The script is bench/serve/run.sh.',
  },
  {
    id: 'memory',
    label: 'Memory',
    title: 'Memory of a server under load',
    better: 'Shorter is better.',
    format: mb,
    rows: [
      row('node:http, text', 30, 64),
      row('node:http, a header and JSON', 32, 66),
      row('node:http, reads the request', 33, 63),
      row('Bun.serve, text', 23, 27),
      row('Bun.serve, JSON', 25, 29),
      row('Bun.serve, static route', 12, 15),
    ],
    note: 'The peak in a run of 3 seconds. The script is bench/serve/run.sh.',
  },
  {
    id: 'tasks',
    label: 'Tasks',
    title: 'Time for a whole task',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('Files: one of 64 MB, 2,000 small', 63, 169),
      row('Buffers: base64, hex, UTF-8 of 32 MB', 30, 89),
      row('Bun.$: 100 commands, a 100 MB pipe', 63, 115),
      row('gzip and zstd of 32 MB', 19, 41),
      row('Bun.serve and 6,000 fetches', 59, 107),
      row('WebSocket: 50,000 round trips', 212, 231),
      row('Eight workers, 160,000 messages', 235, 245),
    ],
    note: 'The whole process, best of 7 runs. The script is bench/vs_bun/run.sh.',
  },
  {
    id: 'start',
    label: 'Start',
    title: 'Time from the command to the first result',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('a worker round trip', 3.6, 10.6),
      row('a WebSocket round trip', 2.3, 2.4),
      row('Bun.serve and one fetch', 2.1, 2.2),
      row('console.log', 1.5, 1.4),
    ],
    note: 'The whole process. The script is bench/vs_bun/startup.py.',
  },
  {
    id: 'size',
    label: 'Size',
    title: 'Size of the executable',
    better: 'Shorter is better.',
    format: mb,
    rows: [row('the runtime', 39.3, 142.6), row('a compiled hello world', 39.3, 144.6)],
    note: 'After strip, pechka is 34.0 MB. Bun’s hello world is compiled with --bytecode.',
  },
  {
    id: 'sqlite',
    label: 'SQLite',
    title: 'bun:sqlite, time for the whole task',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('50,000 point queries on a file', 17.7, 153),
      row('1,000 commits, WAL and NORMAL', 2.3, 22.5),
      row('100,000 inserts in memory', 23.9, 29.6),
      row('100,000 rows read in memory', 6.4, 9.2),
      row('GROUP BY over 100 groups', 6.6, 13.0),
    ],
    note: 'With the default settings, where each commit goes to the disk, 1,000 commits take pechka 1.33 s and Bun 12.8 s. The disk is an NVMe disk with ext4. The programs are in bench/extra.',
  },
  {
    id: 'types',
    label: 'Types',
    title: 'Type check, time of the whole process',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('one line', 12.0, 50.4, ['tsc 7.1', 74.7]),
      row('1,000 modules with 20 errors', 160, 153, ['tsc 7.1', 331]),
    ],
    note: 'All three report the same errors. For the 1,000 modules pechka needs more memory than Bun: 206 MB against 161 MB. The script is bench/check/run.py.',
  },
];

/** Where Bun is ahead: what, then Bun's figure and pechka's. */
export const behind: { what: string; bun: string; pechka: string; times: string }[] = [
  { what: 'A regular expression tested on a short string', bun: '0.9 ns', pechka: '12.5 ns', times: '14' },
  { what: 'A part of a short string (substring)', bun: '1.9 ns', pechka: '9.7 ns', times: '5.2' },
  { what: 'filter over an array of 4 elements', bun: '5.1 ns', pechka: '12.6 ns', times: '2.5' },
  { what: 'Unpacking 32 MB of one repeated line with gzip', bun: '1.9 ms', pechka: '2.8 ms', times: '1.5' },
  { what: 'The npm package ent, the program furthest behind', bun: '1 (reference)', pechka: '1.45', times: '1.45' },
  { what: 'gzip of 4 KB of text', bun: '7.4 µs', pechka: '10.0 µs', times: '1.4' },
  { what: 'install of 213 packages from the cache, no lockfile', bun: '20.3 ms', pechka: '24.0 ms', times: '1.2' },
  { what: 'structuredClone of a small object', bun: '13 ns', pechka: '16 ns', times: '1.2' },
  { what: 'A chain of three then calls', bun: '74 ns', pechka: '85 ns', times: '1.1' },
  { what: 'Requests to a node:http server, text', bun: '178,000/s', pechka: '167,000/s', times: '1.1' },
];
