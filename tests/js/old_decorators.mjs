// TypeScript's old decorators, with "experimentalDecorators" and "emitDecoratorMetadata" in the tsconfig.json of the
// folder: the order of the calls, the metadata, and what frameworks build on them. Each file runs, and runs as a bundle.
import { join } from 'node:path';
const dir = join(import.meta.dir, 'old_decorators');
for (const name of ['order', 'metadata', 'injection']) {
    const file = join(dir, name + '.ts');
    const run = (args) => { const r = Bun.spawnSync([process.execPath, ...args]); return r.stdout.toString() + r.stderr.toString(); };
    const out = run([file]);
    console.log(`== ${name}\n${out}`);
    const { outputs, success, logs } = await Bun.build({ entrypoints: [file], target: 'bun' });
    if (!success) { console.log(logs); continue; }
    const bundle = join(process.env.TMPDIR ?? '/tmp', `old_decorators_${name}.js`);
    await Bun.write(bundle, outputs[0]);
    console.log('the bundle:', run([bundle]) === out ? 'the same' : 'something else');
}
