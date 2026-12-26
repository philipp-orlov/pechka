import { useEffect, useState } from 'react';
import { corner, Tile, type Emblem } from './tiles';

// The front of the stove: a tile for each function around the firebox. The firebox shows the function under the pointer.

interface Door {
  emblem: Emblem;
  label: string;
  href: string;
  lines: string;
}

const tool = (emblem: Emblem, label: string, lines: string): Door => ({ emblem, label, href: `#${emblem}`, lines });
const api = (emblem: Emblem, label: string, lines: string): Door => ({ emblem, label, href: `#api-${emblem}`, lines });

const doors: Door[] = [
  tool('run', 'run', '$ pechka server.ts\nlistening on http://localhost:3000'),
  tool('install', 'install', '$ pechka install\nChecked 2 installs across 3 packages\n(no changes) [0.09ms]'),
  tool('test', 'test', '$ pechka test\n 3 pass\n 0 fail\nRan 3 tests across 1 file.'),
  tool('check', 'check', "$ pechka check\napp.ts(7,10): error TS18048:\n'user.email' is possibly 'undefined'."),
  tool('build', 'build', '$ pechka build app.tsx --outdir out\n$ ls out\napp.js'),
  tool('compile', 'compile', '$ pechka build --compile app.ts\n$ ./app\nlistening on http://localhost:3000'),
  api('serve', 'http', 'Bun.serve({\n  routes: {\n    "/": new Response("warm"),\n  },\n});'),
  api('websocket', 'websocket', 'websocket: {\n  open: (ws) => ws.subscribe("room"),\n  message: (ws, text) =>\n    server.publish("room", text),\n}'),
  api('sqlite', 'sqlite', 'const db = new Database("wood.db");\ndb.query("SELECT * FROM logs").all();'),
  api('postgres', 'postgres', 'await sql`\n  SELECT * FROM users\n  WHERE city = ${city}\n`;'),
  api('redis', 'redis', 'await redis.set("stove", "warm");\nawait redis.get("stove"); // "warm"'),
  api('s3', 's3', 'const report = s3.file("2026.json");\nawait report.json();'),
  api('shell', 'shell', 'await $`cat ${file} | sort | uniq`.text();'),
  api('workers', 'workers', 'const worker = new Worker("./saw.ts");\nworker.postMessage([1, 2, 3]);'),
  api('files', 'files', 'await Bun.write("copy.txt",\n  Bun.file("stove.txt"));'),
  api('password', 'password', 'const hash = await\n  Bun.password.hash("correct horse");'),
  api('image', 'image', 'await new Bun.Image(photo)\n  .resize(64, 64)\n  .jpeg()\n  .bytes();'),
  api('ffi', 'ffi', 'const { symbols } = dlopen(lib, {\n  abs: { args: ["i32"],\n         returns: "i32" },\n});'),
];

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Types the first command one time, when the page opens. */
function useTyping(text: string): string {
  const end = text.indexOf('\n');
  const [shown, setShown] = useState(() => (still() ? text.length : 2));
  useEffect(() => {
    if (shown >= text.length) return;
    const typing = shown < end;
    const timer = setTimeout(() => setShown(typing ? shown + 1 : text.length), typing ? 55 : 350);
    return () => clearTimeout(timer);
  }, [shown, text, end]);
  return text.slice(0, shown);
}

export function Stove() {
  const [open, setOpen] = useState<Door | null>(null);
  const first = useTyping(doors[0].lines);
  const lines = open ? open.lines : first;
  return (
    <nav className="stove" aria-label="The functions of pechka" onPointerLeave={() => setOpen(null)}>
      <div className="cornice" />
      <div className="front">
        {doors.map(door => (
          <a
            key={door.emblem}
            href={door.href}
            className={door.emblem === open?.emblem ? 'door open' : 'door'}
            onPointerEnter={() => setOpen(door)}
            onFocus={() => setOpen(door)}
            onBlur={() => setOpen(null)}
          >
            <Tile emblem={door.emblem} />
            <span>{door.label}</span>
          </a>
        ))}
        <svg className="spandrels" viewBox="0 0 400 300" aria-hidden="true">
          <g transform="scale(1.7)">{corner}</g>
          <g transform="translate(400) scale(-1.7 1.7)">{corner}</g>
        </svg>
        <div className="firebox" aria-hidden="true">
          <pre>
            {lines.split('\n').map((line, i) => (
              <span key={i} className={line.startsWith('$ ') ? 'command' : undefined}>
                {line.replace(/^\$ /, '')}
                {'\n'}
              </span>
            ))}
          </pre>
          <Fire />
        </div>
      </div>
      <div className="plinth" />
    </nav>
  );
}

function Fire() {
  return (
    <svg className="fire" viewBox="0 0 400 110" preserveAspectRatio="xMidYMax slice">
      <g className="flames">
        <path d="M150 96c-12-22 6-34 8-56 14 12 14 24 12 34 8-6 10-16 8-26 20 14 24 34 14 48z" />
        <path d="M188 96c-14-26 8-42 14-74 18 20 20 38 16 52 8-4 12-14 12-22 18 18 18 34 8 44z" />
        <path d="M232 96c-8-16 4-28 8-44 12 12 16 22 12 30 6-2 8-8 8-14 12 12 10 22 4 28z" />
      </g>
      <g className="logs">
        <rect x="118" y="88" width="164" height="15" rx="7.5" />
        <circle cx="126" cy="95.500" r="7.5" />
        <circle cx="274" cy="95.500" r="7.5" />
      </g>
    </svg>
  );
}
