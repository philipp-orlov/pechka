// --disallow-code-generation-from-strings, and `=strict`.
import { spawnSync } from 'node:child_process';

const program = `
const vm = require('node:vm'), { Worker } = require('node:worker_threads');
const t = (name, f) => { try { console.log(name, f()); } catch (e) { console.log(name, e.name, e.message); } };
t('eval', () => eval('1 + 1'));
t('eval of a number', () => eval(5));
t('Function', () => new Function('return 2')());
t('async function', () => typeof new (async () => {}).constructor(''));
t('vm.Script', () => new vm.Script('3').runInThisContext());
t('vm context', () => vm.runInNewContext('eval("x + 1")', { x: 3 }));
t('compileFunction', () => vm.compileFunction('return 5')());
t('module._compile', () => { module._compile('exports.x = 6', '/x.js'); return 'ok'; });
t('Worker', () => { new Worker('0', { eval: true }); return 'started'; });
t('execArgv', () => process.execArgv.filter((a) => a.startsWith('--')).join());
`;
for (const flags of [[], ['--disallow-code-generation-from-strings'], ['--disallow-code-generation-from-strings=strict']]) {
    const r = spawnSync(process.execPath, [...flags, '-e', program], { encoding: 'utf8' });
    console.log('---', flags.join(), r.status);
    process.stdout.write(r.stdout + r.stderr);
}
