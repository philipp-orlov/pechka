// Class names of CSS modules at run time (the hashes are those of Bun's bundler for these paths): composes, :global,
// @keyframes, nested rules; a plain stylesheet gives nothing.
import { spawnSync } from 'node:child_process';
const code = `import a, * as ns from './a.module.css'; import c from './c.module.css'; import z from './z.module.css'; import b from './b.css';
console.log(a, c, z, b, ns.button === a.button, require('./a.module.css').default === a);`;
const run = (cwd, text, ...flags) => { const r = spawnSync(process.execPath, [...flags, '-e', text], { cwd, encoding: 'utf8' }); console.log(r.stdout + r.stderr); };
run(import.meta.dirname + '/fixtures/css', code);
run(import.meta.dirname + '/fixtures', "import z from './css/z.module.css'; console.log(z.x)");
run(import.meta.dirname + '/fixtures/css', "import b from './b.css'; import z from './z.module.css'; console.log(b, z)", '--loader', '.module.css:text');
