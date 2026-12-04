// Bun.cron(path, schedule, title) and Bun.cron.remove(title): jobs in the user's crontab. A stand-in for the crontab
// program, the only thing on PATH, keeps the table in a temporary folder: the real crontab is never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.CRON_TEST_DIR === undefined) {
    // The test runs in a child that has the stand-in's folder as its whole PATH.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-test-'));
    fs.writeFileSync(path.join(dir, 'crontab'), `#!/bin/sh
if [ "$1" = "-l" ]; then
  if [ -f "${dir}/table" ]; then /bin/cat "${dir}/table"; else exit 1; fi
else
  /bin/cat "$1" > "${dir}/table"
fi
`, { mode: 0o755 });
    const child = Bun.spawnSync([process.execPath, import.meta.path], { env: { ...process.env, PATH: dir, CRON_TEST_DIR: dir }, stdout: 'inherit', stderr: 'inherit' });
        process.exit(child.exitCode);
}
const dir = process.env.CRON_TEST_DIR;
const table = path.join(dir, 'table');
if (Bun.which('crontab') !== path.join(dir, 'crontab')) {
    console.log('the stand-in crontab is not the one on PATH: stop');
    process.exit(1);
}
const show = (label) => {
    const text = fs.existsSync(table) ? fs.readFileSync(table, 'utf8') : '(no table)\n';
    console.log('-- ' + label + '\n' + text.replaceAll(process.execPath, '<bun>').replaceAll(import.meta.dir, '<dir>') + '--');
};
const t = async (label, f) => {
    try { console.log(label, '=>', await f()); } catch (e) { console.log(label, 'THROW', e.constructor.name, e.code, e.message); }
};

const p = Bun.cron('./fixtures/cron/job.ts', '30 2 * * MON', 'weekly-report');
console.log(p instanceof Promise, await p);
show('one job');
await Bun.cron('fixtures/cron/job', '@daily', 'weekly-report');
show('the same title again');
// Lines of the user stay; a field is written as '*' or as the list of its values.
fs.writeFileSync(table, '# mine\nMAILTO=me\n5 4 * * * /bin/true\n# bun-cron: old\n0 0 * * * old\n\n# last\n');
const schedules = ['*/20 * * * *', '1-5 */6 1-3,7 dec sun-tue', '0-59/15 0 1 JAN-MAR 7', '@hourly', '@yearly', '0 0 * * 0,7', '* * * * 0-6'];
for (const [i, s] of schedules.entries()) await Bun.cron('./fixtures/cron/job.ts', s, 'job_' + i);
show('more jobs');
await t('remove', () => Bun.cron.remove('old'));
await t('remove one that is not there', () => Bun.cron.remove('nothing'));
for (let i = 1; i < schedules.length; i++) await Bun.cron.remove('job_' + i);
show('after remove');

await t('no such file', () => Bun.cron('./fixtures/cron/none.ts', '@daily', 'a'));
await t('a URL', () => Bun.cron(new URL('./fixtures/cron/job.ts', import.meta.url), '@daily', 'a'));
await t('a file: URL text', () => Bun.cron(import.meta.resolve('./fixtures/cron/job.ts'), '@daily', 'a'));
await t('a module name', () => Bun.cron('node:fs', '@daily', 'a'));
await t('title', () => Bun.cron('./fixtures/cron/job.ts', '@daily', 'bad title!'));
await t('schedule', () => Bun.cron('./fixtures/cron/job.ts', '0 0 0 * * *', 'a'));
await t('no title', () => Bun.cron('./fixtures/cron/job.ts', '@daily'));
await t('remove bad title', () => Bun.cron.remove('a b'));
await t('remove()', () => Bun.cron.remove());
console.log(Bun.cron.length, Bun.cron.remove.name, Bun.cron.remove.length);
// The crontab program fails.
fs.writeFileSync(path.join(dir, 'crontab'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
await t('crontab fails', () => Bun.cron('./fixtures/cron/job.ts', '@daily', 'a'));
await t('crontab fails in remove', () => Bun.cron.remove('a'));
show('unchanged');

// What the crontab line starts.
const run = (...args) => {
    const r = Bun.spawnSync([process.execPath, ...args], { stdout: 'pipe', stderr: 'pipe' });
    const err = r.stderr.toString().split('\n').filter((l) => l.startsWith('error:')).join('|');
    console.log(JSON.stringify(r.stdout.toString()), r.exitCode, err);
};
run('run', '--cron-title=weekly-report', '--cron-period=0 0 * * *', path.join(import.meta.dir, 'fixtures/cron/job.ts'));
run('run', '--cron-title=weekly-report', path.join(import.meta.dir, 'fixtures/cron/job.ts'));
run('run', '--cron-title=x', '--cron-period=@daily', path.join(import.meta.dir, 'fixtures/macros/m.ts'));
fs.rmSync(dir, { recursive: true });
