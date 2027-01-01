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
      row('Bun.serve, static route', 1_045_000, 191_000),
      row('Bun.serve, text', 908_000, 185_000),
      row('Bun.serve, JSON', 752_000, 162_000),
      row('node:http, text', 181_000, 167_000),
    ],
    note: 'Bun.serve with 64 connections, node:http with 32, the better of two runs of 3 seconds. On Linux, helper threads of pechka do the network part of Bun.serve, with up to five times the CPU time of Bun, which uses one thread. On one core pechka and Bun give 208,000 and 193,000 (static route), 203,000 and 182,000 (text), and 184,000 and 189,000 (JSON). The script is bench/serve/run.sh.',
  },
  {
    id: 'memory',
    label: 'Memory',
    title: 'Memory of a server under load',
    better: 'Shorter is better.',
    format: mb,
    rows: [
      row('node:http, text', 25, 64),
      row('node:http, a header and JSON', 28, 66),
      row('node:http, reads the request', 26, 62),
      row('Bun.serve, text', 22, 27),
      row('Bun.serve, JSON', 26, 29),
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
      row('Files: one of 64 MB, 2,000 small', 64, 177),
      row('Buffers: base64, hex, UTF-8 of 32 MB', 31, 89),
      row('Bun.$: 100 commands, a 100 MB pipe', 71, 137),
      row('gzip and zstd of 32 MB', 20, 40),
      row('Bun.serve and 6,000 fetches', 60, 115),
      row('WebSocket: 50,000 round trips', 212, 233),
      row('Eight workers, 160,000 messages', 256, 276),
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
      row('a worker round trip', 4.9, 11.6),
      row('a WebSocket round trip', 2.9, 2.8),
      row('Bun.serve and one fetch', 2.7, 2.5),
      row('console.log', 1.9, 1.6),
    ],
    note: 'The whole process. The script is bench/vs_bun/startup.py.',
  },
  {
    id: 'size',
    label: 'Size',
    title: 'Size of the executable',
    better: 'Shorter is better.',
    format: mb,
    rows: [row('the runtime', 36, 142.6), row('a compiled hello world', 36.1, 144.6)],
    note: 'After strip, pechka is 31 MB. Bun’s hello world is compiled with --bytecode.',
  },
  {
    id: 'sqlite',
    label: 'SQLite',
    title: 'bun:sqlite, time for the whole task',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('50,000 point queries on a file', 18.2, 156),
      row('1,000 commits, WAL and NORMAL', 2.3, 24.2),
      row('100,000 inserts in memory', 23.8, 29),
      row('100,000 rows read in memory', 6.4, 9.2),
      row('GROUP BY over 100 groups', 6.6, 13.1),
    ],
    note: 'With the default settings, where each commit goes to the disk, 1,000 commits take pechka 1.38 s and Bun 11.4 s. The disk is an NVMe disk with ext4. The programs are in bench/extra.',
  },
  {
    id: 'types',
    label: 'Types',
    title: 'Type check, time of the whole process',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('one line', 10.1, 47.7, ['tsc 7.1', 73.6]),
      row('1,000 modules with 20 errors', 144, 144, ['tsc 7.1', 324]),
    ],
    note: 'All three report the same errors. For the 1,000 modules pechka needs more memory than Bun: 196 MB against 161 MB. The script is bench/check/run.py.',
  },
];

/** Where Bun is ahead: what, then Bun's figure and pechka's. */
export const behind: { what: string; bun: string; pechka: string; times: string }[] = [
  { what: 'A regular expression tested on a short string', bun: '0.9 ns', pechka: '12.7 ns', times: '14' },
  { what: 'A part of a short string (substring)', bun: '1.9 ns', pechka: '10.1 ns', times: '5.4' },
  { what: 'The npm package acorn, the program furthest behind', bun: '1 (reference)', pechka: '2.72', times: '2.7' },
  { what: 'filter over an array of 4 elements', bun: '5.1 ns', pechka: '13.3 ns', times: '2.6' },
  { what: 'Unpacking 32 MB of one repeated line with gzip', bun: '1.8 ms', pechka: '2.5 ms', times: '1.4' },
  { what: 'structuredClone of a small object', bun: '11 ns', pechka: '15 ns', times: '1.4' },
  { what: 'gzip of 1 KB of text', bun: '2.6 µs', pechka: '3.1 µs', times: '1.2' },
  { what: 'A chain of three then calls', bun: '74 ns', pechka: '87 ns', times: '1.2' },
  { what: 'install of 213 packages from the cache, no lockfile', bun: '20.9 ms', pechka: '22.6 ms', times: '1.1' },
  { what: 'Requests to a node:http server, a header and JSON', bun: '177,000/s', pechka: '163,000/s', times: '1.1' },
];
