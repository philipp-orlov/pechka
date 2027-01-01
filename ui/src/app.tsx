import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Tabs } from '@web-ui-kit/react/controls';
import { Copy, Source, Terminal, Words } from './code';
import { apiGroups, apis } from './data/apis';
import { behind, benches } from './data/figures';
import { tools, type Tool } from './data/tools';
import { Stove } from './stove';
import { glazes, useGlaze } from './theme';
import { emblemNames, Tile } from './tiles';

const REPO = 'https://github.com/philipp-orlov/pechka';

export function App() {
  return (
    <>
      <a className="skip" href="#main">Skip to the content</a>
      <Header />
      <main id="main">
        <Hero />
        <Tools />
        <Apis />
        <Numbers />
        <Behind />
        <Engine />
        <Switch />
        <Build />
      </main>
      <Footer />
    </>
  );
}

function Header() {
  const [glaze, setGlaze] = useGlaze();
  return (
    <header className="top">
      <a className="name" href="#main">pechka</a>
      <nav aria-label="Sections">
        <a href="#tools">Tools</a>
        <a href="#apis">APIs</a>
        <a href="#numbers">Numbers</a>
        <a href="#switch">Switch</a>
        <a href="#build-it">Build</a>
        <a href={REPO}>GitHub</a>
      </nav>
      <fieldset className="glazes">
        <legend>Glaze of the page</legend>
        {glazes.map(g => (
          <label key={g.id} data-glaze={g.id} title={g.name}>
            <input type="radio" name="glaze" checked={g.id === glaze} onChange={() => setGlaze(g.id)} />
            <Tile />
            <span>{g.name}</span>
          </label>
        ))}
      </fieldset>
    </header>
  );
}

function Hero() {
  return (
    <section className="hero">
      <div>
        <h1>The small stove that runs your Bun projects</h1>
        <p className="lead">
          Pechka is a drop-in replacement for Bun: the runtime, the package manager, the test runner, the type checker and the
          bundler in one 36 MB file. Bun is 143 MB.
        </p>
        <p>
          On Linux with five cores, its Bun.serve answers <a href="#numbers">1,040,000 requests a second</a> from a static route. Bun’s
          own answers 219,000 on its one thread.
        </p>
        <p>
          Under load, a node:http server needs 23 MB, and 64 MB in Bun. Memory stays level: a Bun.serve process went from 22.9 to
          23.7 MB in 272.7 million requests.
        </p>
        <div className="actions">
          <a className="button" href="#build-it">Build pechka</a>
          <a className="button quiet" href="#switch">Use it in place of Bun</a>
        </div>
        <p className="aside">
          Pechka (PETCH-ka) is a Slavic word for a little stove: small, and it keeps the house warm for months. Point at a tile to see what
          it does.
        </p>
      </div>
      <Stove />
    </section>
  );
}

function Tools() {
  return (
    <section id="tools" className="wide">
      <h2>Six tools in one file</h2>
      <p className="lead">Use one of them in the project that you have, or all six. The commands and the output are those of Bun.</p>
      {tools.map(tool => (
        <article key={tool.id} id={tool.id} className="tool">
          <Tile emblem={tool.id} />
          <div className="about">
            <h3>{tool.title}</h3>
            <p className="replaces">In place of <Words text={tool.replaces} /></p>
            {tool.text.map(t => <p key={t}><Words text={t} /></p>)}
            {tool.bars && <ToolBars {...tool.bars} />}
            {tool.missing && <Missing text={tool.missing} />}
          </div>
          <div className="shown">
            {tool.code && <Source file={tool.code.file} code={tool.code} />}
            <Terminal text={tool.terminal} />
          </div>
        </article>
      ))}
    </section>
  );
}

function ToolBars({ label, bars, unit }: NonNullable<Tool['bars']>) {
  const top = Math.max(...bars.map(b => b.value));
  return (
    <table className="bars">
      <caption>{label}</caption>
      <tbody>{bars.map(b => <BarRow key={b.name} name={b.name} part={b.value / top} value={`${b.value} ${unit}`} />)}</tbody>
    </table>
  );
}

function BarRow({ name, part, value, children }: { name: string; part: number; value: string; children?: ReactNode }) {
  return (
    <tr className={name === 'pechka' ? 'ours' : undefined}>
      {children}
      <th scope="row">{name}</th>
      <td>
        <i style={{ '--part': part } as CSSProperties} />
        {value}
      </td>
    </tr>
  );
}

function Missing({ text }: { text: string }) {
  return <p className="missing"><b>Not there yet:</b> <Words text={text} /></p>;
}

const apiInHash = () => apis.find(a => `#api-${a.id}` === location.hash);

function Apis() {
  const [api, setApi] = useState(() => apiInHash() ?? apis[0]);
  useEffect(() => {
    const follow = () => {
      const next = apiInHash();
      if (!next) return;
      setApi(next);
      // A link from another part of the page brings the reader here. One from the list beside the sample does not move the page.
      const box = document.getElementById('apis')!;
      const { top, bottom } = box.getBoundingClientRect();
      if (top > innerHeight / 2 || bottom < innerHeight / 2) box.scrollIntoView();
    };
    follow();
    addEventListener('hashchange', follow);
    return () => removeEventListener('hashchange', follow);
  }, []);
  return (
    <section id="apis" className="wide">
      <h2>The packages that you do not install</h2>
      <p className="lead">
        pechka has all 118 names of Bun’s Bun object, all 157 of its globals and all 76 of its built-in modules. Here are{' '}
        {apis.length} things that you can do with them.
      </p>
      <div className="explorer">
        <nav aria-label="APIs">
          {apiGroups.map(group => (
            <div key={group.name}>
              <h3>{group.name}</h3>
              <ul>
                {group.items.map(a => (
                  <li key={a.id}>
                    <a href={`#api-${a.id}`} aria-current={a === api ? 'true' : undefined}>{a.title}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <label className="pick">
          <span>Show</span>
          <select value={api.id} onChange={e => (location.hash = `api-${e.target.value}`)}>
            {apiGroups.map(group => (
              <optgroup key={group.name} label={group.name}>
                {group.items.map(a => <option key={a.id} value={a.id}>{a.title}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <article aria-live="polite">
          <h3>{api.title}</h3>
          <p className="replaces"><code>{api.api}</code></p>
          <p><Words text={api.text} /></p>
          <Source file={api.file} code={api.code} />
          {api.output && <Terminal text={`$ pechka ${api.file}\n${api.output}`} />}
          {api.missing && <Missing text={api.missing} />}
        </article>
      </div>
    </section>
  );
}

function Numbers() {
  const [id, setId] = useState(benches[0].id);
  const bench = benches.find(b => b.id === id)!;
  const top = Math.max(...bench.rows.flatMap(r => r.bars.map(b => b.value)));
  return (
    <section id="numbers" className="wide">
      <h2>Measured against Bun 1.5</h2>
      <p className="lead">
        One machine (Linux arm64, five fast cores of 20), December 31, 2026, Bun 1.5.0 and tsc
        7.1.2. Each script is in the repository, so you can run it on your machine.
      </p>
      <Tabs label="Benchmarks" value={id} tabs={benches.map(b => ({ value: b.id, label: b.label }))} onChange={setId} />
      <div className="bench" role="tabpanel" aria-label={bench.label}>
        <h3>{bench.title}</h3>
        <p>{bench.better}</p>
        <table className="bars">
          <tbody>
            {bench.rows.map(r => r.bars.map((b, i) => (
              <BarRow key={r.label + b.name} name={b.name} part={b.value / top} value={bench.format(b.value)}>
                {i === 0 && <th scope="rowgroup" rowSpan={r.bars.length}>{r.label}</th>}
              </BarRow>
            )))}
          </tbody>
        </table>
        <p className="aside">{bench.note}</p>
      </div>
    </section>
  );
}

function Behind() {
  return (
    <section id="behind" className="split">
      <div>
        <h2>Where Bun is faster</h2>
        <p>
          On long calculations in pure JavaScript, pechka is ahead of JavaScriptCore, the engine in Bun: it takes 0.77 of
          the time on JetStream 3, and 0.87 of the time on 98 programs of npm packages. But 24 of those 98 take longer in pechka.
          Also, pechka cannot read a file over 64 MiB whole; Bun.file().stream() reads it.
        </p>
        <p>
          Bun is also faster in many short calls into the engine, such as a regular expression on a short string. On x86-64, pechka does
          not have its best compiler tier yet, and no speed was measured there. The{' '}
          <a href={`${REPO}#-where-bun-is-ahead`}>README lists each gap</a> that we know of.
        </p>
        <p>Bun 1.5 also has commands that pechka does not have: a linter, a formatter, and compilation ahead of time.</p>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr><th scope="col">Task</th><th scope="col">Bun 1.5</th><th scope="col">pechka</th><th scope="col">Bun is faster by</th></tr>
          </thead>
          <tbody>
            {behind.map(b => (
              <tr key={b.what}><th scope="row">{b.what}</th><td>{b.bun}</td><td>{b.pechka}</td><td>{b.times}×</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const libraries = [
  ['libscript', 'The JavaScript and TypeScript engine: parser, type checker, bytecode and JIT.'],
  ['libcore', 'The event loop, the file system, the allocator, hashes and compression.'],
  ['libhttp', 'HTTP, TLS and WebSockets, for servers and clients.'],
  ['libsql', 'The SQL engine behind bun:sqlite.'],
  ['libnosql', 'The storage under libsql: snapshots, and commits that a crash cannot tear.'],
  ['libwasm', 'WebAssembly, compiled to machine code at the first call.'],
];

function Engine() {
  return (
    <section id="engine" className="split">
      <div>
        <h2>Built to stay up for months</h2>
        <p>
          pechka does not wrap V8 or JavaScriptCore. It has its own engine, libscript. Helper threads share the search for objects that
          nothing holds, and large buffers go back to the system.
        </p>
        <p>
          In a run of 272.7 million requests at 909,000 requests/s, the memory of the process went from 22.9 to 23.7 MB, and it did not
          rise above that in the 300 seconds (Linux arm64). In a mixed run of 3.6 million requests with WebSockets and workers, the heap stayed at 1.8 MB.
        </p>
      </div>
      <dl>
        {libraries.map(([name, what]) => (
          <div key={name}><dt>{name}</dt><dd>{what}</dd></div>
        ))}
      </dl>
    </section>
  );
}

function Switch() {
  const link = 'ln -s /path/to/pechka ~/.local/bin/bun\nln -s /path/to/pechka ~/.local/bin/bunx';
  return (
    <section id="switch" className="split">
      <div>
        <h2>Use it in place of Bun</h2>
        <p>
          Give pechka the name <code>bun</code>. It then answers as Bun 1.5.0 does, so your scripts, your lockfile and your CI need no
          change. To go back, remove the two links.
        </p>
        <p>
          Your code keeps its imports: <code>bun:test</code>, <code>bun:sqlite</code> and the <code>Bun</code> object have the same
          names here.
        </p>
        <p className="missing">
          <b>Not there yet:</b> the commands create, publish, upgrade, audit, patch, info, dedupe, prune, lint and fmt.
        </p>
      </div>
      <ol className="steps">
        <li>
          <p>Put the two links ahead of Bun on your PATH.</p>
          <Command text={link} />
        </li>
        <li>
          <p>Check which Bun version it matches.</p>
          <Terminal text={'$ bun --version\n1.5.0'} />
        </li>
        <li>
          <p>Run your project as before.</p>
          <Command text={'bun install\nbun test\nbun run dev'} />
        </li>
      </ol>
    </section>
  );
}

function Command({ text }: { text: string }) {
  return (
    <div className="copyable">
      <Terminal text={text.replace(/^/gm, '$ ')} label="Commands" />
      <Copy text={text} />
    </div>
  );
}

const clone = `git clone --recurse-submodules ${REPO}.git\ncd pechka`;
const systems = [
  {
    value: 'mac',
    label: 'macOS',
    needs: 'Apple silicon, the Xcode command line tools and Homebrew.',
    text: `brew install cmake ninja openssl@3\n${clone}\ntests/scripts/mac_deps.sh\ntests/scripts/mac_cfg_release.sh\ntests/scripts/mac_build_release.sh`,
    result: '../build/pechka-mac/pechka',
  },
  {
    value: 'linux',
    label: 'Linux',
    needs: 'arm64 or x64, CMake 3.16 and a C++17 compiler. These commands are for Debian and Ubuntu.',
    text: `sudo apt install build-essential cmake git libssl-dev zlib1g-dev libzstd-dev libbrotli-dev libdeflate-dev\n${clone}\ncmake -S . -B build -DCMAKE_BUILD_TYPE=Release\ncmake --build build -j`,
    result: 'build/pechka',
  },
  {
    value: 'windows',
    label: 'Windows',
    needs: 'x64, Visual Studio 2022 with the C++ workload, LLVM, CMake and Ninja. Run the commands in Git Bash.',
    text: `${clone}\ntests/scripts/win_deps.sh\ntests/scripts/win_cfg_release.sh\ntests/scripts/win_build_release.sh`,
    result: '../build/pechka-win64/pechka.exe',
  },
] as const;

function Build() {
  const [value, setValue] = useState<(typeof systems)[number]['value']>('mac');
  const system = systems.find(s => s.value === value)!;
  return (
    <section id="build-it" className="wide">
      <h2>Light the stove</h2>
      <p className="lead">There is no download yet: you build pechka from its source. The result is one file with nothing to install beside it.</p>
      <Tabs label="Your system" value={value} tabs={systems} onChange={setValue} />
      <div role="tabpanel" aria-label={system.label}>
        <p>You need: {system.needs}</p>
        <Command text={system.text} />
        <p>Find the executable at <code>{system.result}</code>.</p>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer>
      <div className="frieze" aria-hidden="true">{[...emblemNames, ...emblemNames].map((e, i) => <Tile key={i} emblem={e} />)}</div>
      <p>
        <a href={REPO}>Source</a>
        <a href={`${REPO}#readme`}>README</a>
        <a href={`${REPO}/tree/main/examples`}>Examples</a>
        <a href={`${REPO}/issues`}>Report a problem</a>
      </p>
      <p>
        pechka is a project of its own and has no connection to the makers of Bun. Where a sample shows its output,
        pechka ran that file and printed it.
      </p>
    </footer>
  );
}
