// pm ls, pm ls --all and pm bin from a lockfile, as Bun prints them (the expected output is Bun 1.3.0's; 1.4.5 says
// "(6 installed)" in the first line). The lockfile is the one Bun 1.3.0's `bun init` wrote.
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pm-ls-')));
writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'myapp', module: 'index.ts', type: 'module', private: true, devDependencies: { '@types/bun': 'latest' }, peerDependencies: { typescript: '^5' } }, null, 2));
writeFileSync(join(dir, 'bun.lock'), "{\n  \"lockfileVersion\": 1,\n  \"workspaces\": {\n    \"\": {\n      \"name\": \"myapp\",\n      \"devDependencies\": {\n        \"@types/bun\": \"latest\",\n      },\n      \"peerDependencies\": {\n        \"typescript\": \"^5\",\n      },\n    },\n  },\n  \"packages\": {\n    \"@types/bun\": [\"@types/bun@1.4.5\", \"\", { \"dependencies\": { \"bun-types\": \"1.4.5\" } }, \"sha512-DpgwNI9z0L1S0gtb45QLCWgwCUcMLnsHYMJHQvpNj7erGiCGBvpggltAIeARrtobNMKMuy0UP7i56tKKgwFs/Q==\"],\n\n    \"@types/node\": [\"@types/node@26.6.11\", \"\", { \"dependencies\": { \"undici-types\": \"~8.9.0\" } }, \"sha512-uUyQ2XLEz+EXh34lmS3GhKrkqn/8FU7KUiKRpk347At2bmnMVWss45yz8b4FG/tUtmV1tV/+TVkITItPROyeeQ==\"],\n\n    \"bun-types\": [\"bun-types@1.4.5\", \"\", { \"dependencies\": { \"@types/node\": \"*\", \"undici-types\": \"*\" } }, \"sha512-ECHn+9dhL3wv0G6u0+7dQvrnaimXiRDxxerYBmhTaLyJEEuvTPWk2Fye3XIf5Y++JIIiHKfQw4Z7V5D8KuiXbg==\"],\n\n    \"typescript\": [\"typescript@5.9.3\", \"\", { \"bin\": { \"tsc\": \"bin/tsc\", \"tsserver\": \"bin/tsserver\" } }, \"sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==\"],\n\n    \"undici-types\": [\"undici-types@8.14.0\", \"\", {}, \"sha512-adaTpowOLjSeKhwA1+gEN/F8Bw/wmKH7Csw+01zmDB1TAYJ+COEn/Cfb9RXSUdssbZOdPBRvI6wOubXyzbiotQ==\"],\n\n    \"@types/node/undici-types\": [\"undici-types@8.9.0\", \"\", {}, \"sha512-KTDyRTYX8sWmKXAikPHHSyc63CRPETMctyjKFupcC6OBLXT3xsN0e9aF7m+mIXutFWpUXuedtowG7iLOzp0kQg==\"],\n  }\n}\n");
for (const args of [['pm', 'ls'], ['pm', 'ls', '--all'], ['pm', 'bin']]) {
    const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
    console.log('>', args.join(' '), '| exit', r.status);
    console.log((r.stdout + r.stderr).split(dir).join('<dir>').split(sep).join('/').trim());
}
rmSync(dir, { recursive: true, force: true });
