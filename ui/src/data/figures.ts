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
      row('Bun.serve, static route', 1_049_000, 188_000),
      row('Bun.serve, text', 836_000, 196_000),
      row('Bun.serve, JSON', 569_000, 166_000),
      row('node:http, text', 155_000, 170_000),
    ],
    note: 'Bun.serve with 64 connections, node:http with 32, the better of two runs of 3 seconds. On Linux, helper threads of pechka do the network part of Bun.serve, with up to five times the CPU time of Bun, which uses one thread. On one core pechka and Bun give 206,000 and 189,000 (static route), 200,000 and 173,000 (text), and 164,000 and 179,000 (JSON). The script is bench/serve/run.sh.',
  },
  {
    id: 'memory',
    label: 'Memory',
    title: 'Memory of a server under load',
    better: 'Shorter is better.',
    format: mb,
    rows: [
      row('node:http, text', 24, 65),
      row('node:http, a header and JSON', 24, 68),
      row('node:http, reads the request', 25, 69),
      row('Bun.serve, text', 20, 27),
      row('Bun.serve, JSON', 21, 29),
      row('Bun.serve, static route', 17, 15),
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
      row('Files: one of 64 MB, 2,000 small', 63, 151),
      row('Buffers: base64, hex, UTF-8 of 32 MB', 39, 88),
      row('Bun.$: 100 commands, a 100 MB pipe', 67, 108),
      row('gzip and zstd of 32 MB', 29, 35),
      row('Bun.serve and 6,000 fetches', 93, 108),
      row('WebSocket: 50,000 round trips', 240, 231),
      row('Eight workers, 160,000 messages', 289, 242),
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
      row('a worker round trip', 4.6, 10.7),
      row('a WebSocket round trip', 3.5, 2.5),
      row('Bun.serve and one fetch', 3.6, 2.2),
      row('console.log', 2.4, 1.4),
    ],
    note: 'The whole process. The script is bench/vs_bun/startup.py.',
  },
  {
    id: 'size',
    label: 'Size',
    title: 'Size of the executable',
    better: 'Shorter is better.',
    format: mb,
    rows: [row('the runtime', 36.4, 142.6), row('a compiled hello world', 36.4, 144.6)],
    note: 'After strip, pechka is 31.8 MB. Bun’s hello world is compiled with --bytecode.',
  },
  {
    id: 'sqlite',
    label: 'SQLite',
    title: 'bun:sqlite, time for the whole task',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('50,000 point queries on a file', 18.9, 148),
      row('1,000 commits, WAL and NORMAL', 2.4, 23.3),
      row('100,000 inserts in memory', 26.6, 27.4),
      row('100,000 rows read in memory', 7.1, 9.3),
      row('GROUP BY over 100 groups', 6.6, 13.2),
    ],
    note: 'With the default settings, where each commit goes to the disk, 1,000 commits take pechka 1.41 s and Bun 11.4 s. The disk is an NVMe disk with ext4. The programs are in bench/extra.',
  },
  {
    id: 'types',
    label: 'Types',
    title: 'Type check, time of the whole process',
    better: 'Shorter is better.',
    format: ms,
    rows: [
      row('one line', 12.6, 46.8, ['tsc 7.1', 74.7]),
      row('1,000 modules with 20 errors', 150, 142, ['tsc 7.1', 331]),
    ],
    note: 'All three report the same errors. For the 1,000 modules pechka needs more memory than Bun: 217 MB against 161 MB. The script is bench/check/run.py.',
  },
];

/** Where Bun is ahead: what, then Bun's figure and pechka's. */
export const behind: { what: string; bun: string; pechka: string; times: string }[] = [
  { what: 'Long-running pure JavaScript (JetStream 3, 49 programs, later iterations)', bun: '1 (reference)', pechka: '2.8', times: '2.8' },
  { what: 'The start: console.log', bun: '1.4 ms', pechka: '2.4 ms', times: '1.7' },
  { what: 'Requests to a node:http server, text', bun: '170,000/s', pechka: '155,000/s', times: '1.1' },
  { what: 'install of 213 packages from the cache, no lockfile', bun: '17.4 ms', pechka: '43.7 ms', times: '2.5' },
  { what: 'A chain of three then calls', bun: '75 ns', pechka: '213 ns', times: '2.8' },
  { what: 'HTMLRewriter, 1 MB with 5,000 matches', bun: '2.3 ms', pechka: '8.3 ms', times: '3.6' },
  { what: 'gzip of 4 KB of text', bun: '7.5 µs', pechka: '12.5 µs', times: '1.7' },
  { what: 'structuredClone of a small object', bun: '12 ns', pechka: '98 ns', times: '8.2' },
  { what: 'Eight workers at once, 160,000 messages', bun: '242 ms', pechka: '289 ms', times: '1.2' },
];
