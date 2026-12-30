import run from '../../samples/run.ts?code';
import runOut from '../../samples/run.out?raw';
import basketTest from '../../samples/basket.test.ts?code';
import testOut from '../../samples/test.out?raw';
import build from '../../samples/build.ts?code';
import buildOut from '../../samples/build.out?raw';
import check from '../../samples/check.ts?code';
import checkOut from '../../samples/check.out?raw';
import type { Emblem } from '../tiles';
import { row, type Row } from './figures';

export interface Tool {
  id: Emblem;
  title: string;
  replaces: string;
  text: string[];
  code?: { file: string; text: string; html: string };
  /** What the terminal shows. A line that starts with "$ " is a command. */
  terminal: string;
  /** A comparison, where the README has one for this tool. */
  bars?: Row & { unit: string };
  /** What is not there yet, in the words of the README. */
  missing?: string;
}

/** The program prints how long it took; the runner of the samples takes that out. */
const clean = (out: string) => out.replaceAll(/ ?\[time\]/g, '').trimEnd();

export const tools: Tool[] = [
  {
    id: 'run',
    title: 'Run a file',
    replaces: 'node, tsx, ts-node, nodemon and dotenv',
    text: [
      'Give pechka a TypeScript or JSX file, and it runs. There is no build step and no configuration. ES modules and CommonJS work in the same project, and in the same file.',
      'It reads your `.env` files and `bunfig.toml`, runs the scripts of `package.json` with their pre and post scripts, and starts again on a change with `--watch`.',
    ],
    code: { file: 'run.ts', ...run },
    terminal: `$ pechka run.ts\n${clean(runOut)}`,
    bars: { ...row('Time to start a worker and get its answer', 3.6, 10.6), unit: 'ms' },
    missing: 'The flags `--inspect`, `--cpu-prof` and `--heap-prof` print a note and do nothing.',
  },
  {
    id: 'install',
    title: 'Install packages',
    replaces: 'npm, yarn, pnpm and npx',
    text: [
      'pechka installs from your `package.json` and writes the same `bun.lock` as Bun, byte for byte. Each reads the file of the other, so a team can move one person at a time.',
      'Workspaces, overrides, trusted dependencies, private registries and frozen lockfiles work. When nothing changed, an install of 213 packages takes 2.5 ms, and 3.0 ms in Bun. From the cache with no lockfile it takes 24.0 ms, and Bun takes 20.3 ms.',
    ],
    terminal: `$ pechka add hono zod
pechka add v1.0.26.1205
Resolving dependencies
Resolved, downloaded and extracted [2]
Saved lockfile

installed hono@5.0.5
installed zod@4.6.7

2 packages installed [490.02ms]
$ pechka install
Checked 2 installs across 3 packages (no changes) [0.09ms]
$ pechka x cowsay warm
 ______
< warm >
 ------
        \\   ^__^
         \\  (oo)\\_______
            (__)\\       )\\/\\
                ||----w |
                ||     ||`,
    missing: 'Git and tarball dependencies, the isolated layout, and the commands publish, audit, patch, create, info, dedupe and prune.',
  },
  {
    id: 'test',
    title: 'Test',
    replaces: 'Jest and Vitest',
    text: [
      'Tests that import `bun:test`, `vitest` or `@jest/globals` run with no package installed. You get snapshots, module mocks, fake timers, `test.extend`, `expect.soft` and `expect.poll`.',
      'Split a suite with `--shard`, run files side by side with `--parallel`, and keep them apart with `--isolate`. CI can read the JUnit report.',
    ],
    code: { file: 'basket.test.ts', ...basketTest },
    terminal: `$ pechka test\n${clean(testOut)}`,
    missing: 'Code coverage.',
  },
  {
    id: 'check',
    title: 'Check types',
    replaces: '`tsc --noEmit`',
    text: [
      '`pechka check` is a port of the TypeScript 7.1 checker. It gives the output of tsc in all 13,336 of TypeScript’s own test cases that were compared.',
      'It reads projects, references and incremental builds with `-p`, `-b` and `--incremental`, and checks again on a change with `--watch`. Put `--check` before a run, a test or a build to stop on a type error.',
    ],
    code: { file: 'check.ts', ...check },
    terminal: `$ pechka check check.ts\n${clean(checkOut)}`,
    bars: { ...row('Time to check one line', 12.0, 50.4, ['tsc 7.1', 74.7]), unit: 'ms' },
    missing: 'The flags `--aot` and `--explain`.',
  },
  {
    id: 'build',
    title: 'Bundle',
    replaces: 'esbuild and webpack, for one-file bundles',
    text: [
      'Bundle TypeScript, JSX, JSON and CommonJS packages for the browser, for Node or for Bun, as `esm`, `cjs` or `iife`. Files are read, parsed and printed on all cores.',
      'The bundle leaves out modules and top-level statements that nothing reads. The same bundler is there from code as `Bun.build` and `Bun.Transpiler`.',
    ],
    code: { file: 'build.ts', ...build },
    terminal: `$ pechka build.ts\n${clean(buildOut)}`,
    missing: 'Code splitting, source maps, plugins, and CSS and HTML entries. Scopes are not joined, so a small bundle also carries some kilobytes of module code.',
  },
  {
    id: 'compile',
    title: 'Compile to one file',
    replaces: 'pkg and nexe',
    text: [
      'Turn a program and its packages into one executable. The machine that runs it needs no pechka, no Bun and no Node.',
      'The file holds compiled code, so the program starts with no parse. Files that you import with `{ type: "file" }` go inside too.',
    ],
    terminal: `$ pechka build --compile server.ts --outfile todo-api
    [1ms]  bundle  1 module
   [12ms] compile  todo-api
$ PORT=8080 ./todo-api &
todo API on http://localhost:8080/api/todos
$ curl -s localhost:8080/api/todos -d '{"title":"buy milk"}'
{"id":1,"title":"buy milk","done":false,"created":"2026-12-25 23:21:20"}`,
    bars: { ...row('A compiled hello world', 39.3, 144.6), unit: 'MB' },
    missing: 'Executables for another system or CPU (`--target`) and `--compile-exec-argv`.',
  },
];
