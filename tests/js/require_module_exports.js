// An ES module with an export named 'module.exports': what `require` gives (yargs-parser).
const parse = require('./fixtures/esm/whole/index.js');
console.log(typeof parse, parse('a'), parse.camel, parse === require('./fixtures/esm/whole/index.js'));
console.log(require('./fixtures/esm/whole/star.js') === parse);
console.log(Object.keys(require('./fixtures/esm/whole/nothing.js')).sort());
console.log(require.cache[require.resolve('./fixtures/esm/whole/index.js')].exports === parse);
import('./fixtures/esm/whole/index.js').then((ns) => console.log(Object.keys(ns), ns.default === parse, ns.other));

// A namespace that `require` gave says __esModule, not as a name of its own, for what a compiler made of an `import`.
const interop = (m) => (m && m.__esModule ? m : { default: m });
const named = require('./fixtures/esm/whole/named.js'), no = require('./fixtures/esm/whole/says_no.js');
console.log(named.__esModule, Object.hasOwn(named, '__esModule'), Object.keys(named), typeof interop(named).default, { ...named }.__esModule);
console.log(no.__esModule, interop(no).default === no, require('./fixtures/esm/whole/nothing.js').__esModule);
import('./fixtures/esm/whole/named.js').then((ns) => console.log(ns === named, ns.default === named.default));

// The same in a bundle.
const { spawnSync } = require('node:child_process'), { join } = require('node:path'), { writeFileSync, mkdtempSync, rmSync } = require('node:fs'), { tmpdir } = require('node:os');
const dir = mkdtempSync(join(tmpdir(), 'whole-')), whole = join(__dirname, 'fixtures/esm/whole');
writeFileSync(join(dir, 'in.cjs'), `const parse = require(${JSON.stringify(join(whole, 'index.js'))}), named = require(${JSON.stringify(join(whole, 'named.js'))});
console.log(typeof parse, parse('a'), parse.camel, named.__esModule, Object.keys(named).join(), named.default());
import(${JSON.stringify(join(whole, 'index.js'))}).then((ns) => console.log(ns.default === parse, ns.other));`);
for (const more of [[], ['--minify']]) {
    const built = spawnSync(process.execPath, ['build', join(dir, 'in.cjs'), '--target=bun', '--outfile=' + join(dir, 'out.js'), ...more]);
    console.log(built.status, String(spawnSync(process.execPath, [join(dir, 'out.js')]).stdout));
}
rmSync(dir, { recursive: true });

// How such a namespace is shown, before and after `require` gave it.
const { inspect, types } = require('node:util');
import('./fixtures/esm/whole/star.js').then((ns) => {
    console.log(ns, inspect(ns), types.isModuleNamespaceObject(ns), types.isModuleNamespaceObject(named));
    console.log(named, inspect(named), inspect({ in: named }));
});
