import type { ReactNode } from 'react';

// The painted tiles. Each function of pechka has one emblem, in the manner of the Slavic stove tiles of the 1700s:
// an outline, a wash inside it, and a quarter flower in each corner that four tiles complete.

export type Emblem =
  | 'run' | 'install' | 'test' | 'build' | 'compile' | 'check'
  | 'serve' | 'websocket' | 'sqlite' | 'postgres' | 'redis' | 's3'
  | 'shell' | 'workers' | 'files' | 'password' | 'image' | 'ffi';

const log = (x: number, y: number) => (
  <g key={`${x} ${y}`}>
    <circle className="w" cx={x} cy={y} r="9" />
    <circle cx={x} cy={y} r="4.6" />
    <circle className="f" cx={x} cy={y} r="1.3" />
  </g>
);

const bird = (
  <>
    <path className="w" d="M24 52c0-9 7-14 14-13 2-6 9-7 12-2l5 3-6 2c1 12-6 20-16 20-5 0-8 2-14 6 0-7 2-11 5-16z" />
    <path d="M30 53c4 4 10 4 13-3M40 62l-2 9M34 62l-3 9" />
    <circle className="f" cx="45" cy="39.5" r="1.3" />
  </>
);

const emblems: Record<Emblem, ReactNode> = {
  // A flame.
  run: (
    <>
      <path className="w" d="M51 18c3 13 21 20 21 40 0 13-9 22-22 22s-22-9-22-21c0-9 5-14 9-20 1 6 3 8 6 9 2-10-1-20 8-30z" />
      <path className="s" d="M50 50c2 7 10 9 10 18 0 7-4 12-10 12s-10-5-10-11c0-8 8-10 10-19z" />
    </>
  ),
  // Firewood, stacked.
  install: <>{[[31, 70], [50, 70], [69, 70], [40.5, 53.5], [59.5, 53.5], [50, 37]].map(([x, y]) => log(x, y))}</>,
  // Scales.
  test: (
    <>
      <path d="M50 22v52M27 34c8-5 15 3 23-2 8-5 15 3 23-2M37 78h26M42 74h16" />
      <circle className="s" cx="50" cy="24" r="4.5" />
      <path d="M27 34l-8 22M27 34l8 22M73 30l-8 22M73 30l8 22" />
      <path className="w" d="M17 56h20c-1 8-5 11-10 11s-9-3-10-11zM63 52h20c-1 8-5 11-10 11s-9-3-10-11z" />
    </>
  ),
  // A house of bricks.
  build: (
    <>
      <path className="s" d="M61 24h9v16h-9z" />
      <path className="w" d="M50 24l27 25H23z" />
      <path className="w" d="M28 49h44v30H28z" />
      <path d="M28 59h44M28 69h44M39 49v10M54 49v10M33 59v10M66 59v10M39 69v10" />
      <path className="g" d="M44 79V67c0-8 13-8 13 0v12" />
    </>
  ),
  // One pot with its lid on.
  compile: (
    <>
      <path className="w" d="M30 42c-9 13-7 29 8 37h24c15-8 17-24 8-37z" />
      <path className="s" d="M28 36h44v7H28z" />
      <path className="w" d="M34 36c2-8 9-10 16-10s14 2 16 10z" />
      <circle className="s" cx="50" cy="22.5" r="3.6" />
      <path d="M26 57c8 4 40 4 48 0M27 63c8 4 38 4 46 0" />
    </>
  ),
  // An eye with rays.
  check: (
    <>
      <path className="w" d="M19 52c9-14 20-20 31-20s22 6 31 20c-9 14-20 20-31 20s-22-6-31-20z" />
      <circle className="g" cx="50" cy="52" r="12.5" />
      <circle className="f" cx="50" cy="52" r="6" />
      <path d="M50 26v-8M36 28l-4-7M64 28l4-7M24 36l-5-5M76 36l5-5" />
    </>
  ),
  // A samovar.
  serve: (
    <>
      <path className="s" d="M43 21c0-5 14-5 14 0l2 7H41z" />
      <path className="w" d="M34 33h32c6 11 3 23-9 32H43c-12-9-15-21-9-32z" />
      <path className="s" d="M37 28h26v5H37z" />
      <path d="M33 39c-10-3-12 9-4 11M67 39c10-3 12 9 4 11M50 33v32M42 34c-4 11-2 22 4 31M58 34c4 11 2 22-4 31" />
      <path className="w" d="M44 65h12l3 8H41z" />
      <path className="s" d="M34 73h32v6H34z" />
    </>
  ),
  // Two birds that talk.
  websocket: (
    <>
      <g transform="translate(-6 4)">{bird}</g>
      <g transform="translate(106 4) scale(-1 1)">{bird}</g>
      <path className="s" d="M50 20c4 4 4 7 0 11-4-4-4-7 0-11z" />
      <path d="M18 76h64" />
    </>
  ),
  // A chest with a lock.
  sqlite: (
    <>
      <path className="w" d="M22 46c0-12 6-18 16-18h24c10 0 16 6 16 18z" />
      <path className="w" d="M22 46h56v30H22z" />
      <path d="M33 29v47M67 29v47" />
      <path className="s" d="M43 41h14v15H43z" />
      <circle className="f" cx="50" cy="47" r="2" />
      <path d="M50 47v5M25 76v4M75 76v4" />
    </>
  ),
  // An elephant.
  postgres: (
    <>
      <path className="w" d="M31 45c6-9 21-11 32-8 10 3 15 10 15 20v21H67V65H50v13H39V63c-3-3-6-8-8-18z" />
      <path className="w" d="M45 38c-9-7-22-3-24 8-1 6 1 11 0 18-1 5-6 5-6 1h-4c0 8 13 9 16 0 1-3 1-5 3-7 9 1 15-6 15-20z" />
      <path className="s" d="M38 38c9-5 17 2 15 11-2 8-9 9-13 5-3-4-4-10-2-16z" />
      <circle className="f" cx="29" cy="45" r="1.5" />
      <path d="M78 56c5 3 5 9 3 14M28 58c0 6 4 9 8 8" />
    </>
  ),
  // A key.
  redis: (
    <>
      <circle className="w" cx="50" cy="33" r="13.5" />
      <circle className="g" cx="50" cy="33" r="5.5" />
      <path className="w" d="M46.5 47h7v33h-7z" />
      <path className="s" d="M53.500 63h12v5h-5v4h5v5h-12z" />
      <path className="s" d="M43 47h14v5H43z" />
    </>
  ),
  // A bucket.
  s3: (
    <>
      <path d="M28 42c0-26 44-26 44 0" />
      <path className="w" d="M27 42h46l-7 37H34z" />
      <ellipse className="g" cx="50" cy="42" rx="23" ry="6" />
      <path className="s" d="M30 54c12 5 28 5 40 0l-1 6c-12 5-26 5-38 0z" />
      <path d="M43 62l1 16M57 62l-1 16" />
    </>
  ),
  // A sea shell.
  shell: (
    <>
      <path className="w" d="M50 74C32 70 20 56 22 42c5-2 7-1 9 1 0-7 3-11 9-13 3 1 4 3 5 5 1-4 2-7 5-9 3 2 4 5 5 9 1-2 2-4 5-5 6 2 9 6 9 13 2-2 4-3 9-1 2 14-10 28-28 32z" />
      <path d="M50 74V38M48 73L36 41M52 73l12-32M46 72L27 50M54 72l19-22" />
      <path className="s" d="M40 73h20l-3 7H43z" />
    </>
  ),
  // A hive and its workers.
  workers: (
    <>
      <path className="w" d="M28 76c-3-9 0-12 3-14-1-7 1-10 4-12 0-6 3-9 6-10 1-6 4-9 9-9s8 3 9 9c3 1 6 4 6 10 3 2 5 5 4 12 3 2 6 5 3 14z" />
      <path d="M31 62c12 4 26 4 38 0M35 50c10 4 20 4 30 0M41 40c6 2 12 2 18 0M24 76h52" />
      <path className="g" d="M44 76v-4c0-7 12-7 12 0v4" />
      {[[24, 34], [77, 30], [80, 52]].map(([x, y]) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <ellipse className="s" rx="4.4" ry="2.8" />
          <path d="M-1-3l-3-5M1-3l3-5" />
        </g>
      ))}
    </>
  ),
  // An open book.
  files: (
    <>
      <path className="w" d="M50 36c-8-7-19-8-30-6v42c11-2 22-1 30 6 8-7 19-8 30-6V30c-11-2-22-1-30 6z" />
      <path d="M50 36v42M27 41c6 0 11 1 16 4M27 50c6 0 11 1 16 4M27 59c6 0 11 1 16 4M73 41c-6 0-11 1-16 4M73 50c-6 0-11 1-16 4" />
      <path className="s" d="M62 29h8v31l-4-4-4 4z" />
    </>
  ),
  // A padlock.
  password: (
    <>
      <path d="M35 46V36c0-20 30-20 30 0v10M41 46V37c0-12 18-12 18 0v9" />
      <path className="w" d="M27 46h46v20c0 8-10 14-23 14s-23-6-23-14z" />
      <circle className="s" cx="50" cy="59" r="5" />
      <path className="s" d="M48 63h4l2 9h-8z" />
    </>
  ),
  // A picture of hills.
  image: (
    <>
      <path className="g" d="M20 28h60v48H20z" />
      <circle className="s" cx="63" cy="42" r="6" />
      <path className="w" d="M25 71c6-14 12-22 17-22 6 0 9 12 14 14 4-5 7-7 10-7 4 0 7 6 9 15z" />
      <path d="M25 33h50v38H25zM20 28l5 5M80 28l-5 5M20 76l5-5M80 76l-5-5" />
    </>
  ),
  // A ship to other shores.
  ffi: (
    <>
      <path className="w" d="M48 24v34H26c2-14 10-26 22-34z" />
      <path className="w" d="M53 30c12 5 19 15 20 28H53z" />
      <path className="s" d="M50 18l11 4-11 4z" />
      <path d="M50 17v46" />
      <path className="w" d="M20 63h60c-3 8-8 12-15 12H36c-8 0-13-4-16-12z" />
      <path d="M18 80c5-4 9-4 14 0s9 4 14 0 9-4 14 0 9 4 14 0 6-3 8-2" />
    </>
  ),
};

export const emblemNames = Object.keys(emblems) as Emblem[];

export const corner = (
  <>
    <path className="f" d="M0 0c2 9 7 14 17 17C14 7 9 2 0 0z" />
    <path className="s" d="M0 12c4 1 7 4 8 9-4 0-7-2-8-5zM12 0c1 4 4 7 9 8 0-4-2-7-5-8z" />
  </>
);

/** One tile. The colors come from the theme (`--glaze`, `--line`, `--wash`, `--spot`). */
export function Tile({ emblem }: { emblem?: Emblem }) {
  return (
    <svg className="tile" viewBox="0 0 100 100" aria-hidden="true">
      <rect className="glaze" width="100" height="100" />
      <path className="frame" d="M22 5h56c1 9 8 16 17 17v56c-9 1-16 8-17 17H22C21 86 14 79 5 78V22c9-1 16-8 17-17z" />
      {[0, 90, 180, 270].map(turn => (
        <g key={turn} transform={`rotate(${turn} 50 50) scale(.9)`}>{corner}</g>
      ))}
      {emblem && <g className="emblem" transform="translate(10 5) scale(.8)">{emblems[emblem]}</g>}
    </svg>
  );
}
