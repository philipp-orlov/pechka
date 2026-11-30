// A require() that does not resolve, in a bundle: inside a try or a catch block it is left for the run (an optional
// package, as debug's `supports-color`), in a finally block or outside a try it stops the build. Bun 1.4.5 gives the
// same build results.
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'bundler-optional-'));
const cases = {
    tryBlock: "try { require('nope-a'); } catch (e) { console.log('tryBlock: caught'); }",
    catchBlock: "try { throw 1; } catch (e) { try { require('nope-b'); } catch (e2) { console.log('catchBlock: caught'); } }",
    tryFinally: "try { try { require('nope-c'); } finally { } } catch (e) { console.log('tryFinally: caught'); }",
    finallyBlock: "try { } finally { require('nope-d'); }",
    outside: "function f() { return require('nope-e'); }\ntry { f(); } catch (e) { }",
    both: "try { require('nope-f'); } catch (e) { }\nrequire('nope-f');",
};
for (const [name, source] of Object.entries(cases)) {
    writeFileSync(join(dir, name + '.cjs'), source + '\n');
    const out = join(dir, name + '.out.js');
    const b = spawnSync(process.execPath, ['build', join(dir, name + '.cjs'), '--outfile', out], { encoding: 'utf8' });
    const error = (b.stdout + b.stderr).split('\n').find((l) => l.startsWith('error:'));
    if (!existsSync(out)) {
        console.log(name + ':', 'build failed:', error);
        continue;
    }
    const r = spawnSync(process.execPath, [out], { encoding: 'utf8' });
    console.log(r.stdout.trim());
}
rmSync(dir, { recursive: true, force: true });
