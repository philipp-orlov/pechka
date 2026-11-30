// `pechka init` (`bun init`): a new project in the working directory, the files Bun 1.3.0 writes, then `install`. Files
// that exist are kept; an existing package.json gets the fields it lacks. With or without -y the blank template is
// made (no questions are asked).
'use strict';
const fs = require('node/fs');
const path = require('node/path');

const kGitignore = "# dependencies (bun install)\nnode_modules\n\n# output\nout\ndist\n*.tgz\n\n# code coverage\ncoverage\n*.lcov\n\n# logs\nlogs\n_.log\nreport.[0-9]_.[0-9]_.[0-9]_.[0-9]_.json\n\n# dotenv environment variable files\n.env\n.env.development.local\n.env.test.local\n.env.production.local\n.env.local\n\n# caches\n.eslintcache\n.cache\n*.tsbuildinfo\n\n# IntelliJ based IDEs\n.idea\n\n# Finder (MacOS) folder config\n.DS_Store\n";
const kTsconfig = "{\n  \"compilerOptions\": {\n    // Environment setup & latest features\n    \"lib\": [\"ESNext\"],\n    \"target\": \"ESNext\",\n    \"module\": \"Preserve\",\n    \"moduleDetection\": \"force\",\n    \"jsx\": \"react-jsx\",\n    \"allowJs\": true,\n\n    // Bundler mode\n    \"moduleResolution\": \"bundler\",\n    \"allowImportingTsExtensions\": true,\n    \"verbatimModuleSyntax\": true,\n    \"noEmit\": true,\n\n    // Best practices\n    \"strict\": true,\n    \"skipLibCheck\": true,\n    \"noFallthroughCasesInSwitch\": true,\n    \"noUncheckedIndexedAccess\": true,\n    \"noImplicitOverride\": true,\n\n    // Some stricter flags (disabled by default)\n    \"noUnusedLocals\": false,\n    \"noUnusedParameters\": false,\n    \"noPropertyAccessFromIndexSignature\": false\n  }\n}\n";
const kClaude = "\nDefault to using Bun instead of Node.js.\n\n- Use `bun <file>` instead of `node <file>` or `ts-node <file>`\n- Use `bun test` instead of `jest` or `vitest`\n- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`\n- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`\n- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`\n- Bun automatically loads .env, so don't use dotenv.\n\n## APIs\n\n- `Bun.serve()` supports WebSockets, HTTPS, and routes. Don't use `express`.\n- `bun:sqlite` for SQLite. Don't use `better-sqlite3`.\n- `Bun.redis` for Redis. Don't use `ioredis`.\n- `Bun.sql` for Postgres. Don't use `pg` or `postgres.js`.\n- `WebSocket` is built-in. Don't use `ws`.\n- Prefer `Bun.file` over `node:fs`'s readFile/writeFile\n- Bun.$`ls` instead of execa.\n\n## Testing\n\nUse `bun test` to run tests.\n\n```ts#index.test.ts\nimport { test, expect } from \"bun:test\";\n\ntest(\"hello world\", () => {\n  expect(1).toBe(1);\n});\n```\n\n## Frontend\n\nUse HTML imports with `Bun.serve()`. Don't use `vite`. HTML imports fully support React, CSS, Tailwind.\n\nServer:\n\n```ts#index.ts\nimport index from \"./index.html\"\n\nBun.serve({\n  routes: {\n    \"/\": index,\n    \"/api/users/:id\": {\n      GET: (req) => {\n        return new Response(JSON.stringify({ id: req.params.id }));\n      },\n    },\n  },\n  // optional websocket support\n  websocket: {\n    open: (ws) => {\n      ws.send(\"Hello, world!\");\n    },\n    message: (ws, message) => {\n      ws.send(message);\n    },\n    close: (ws) => {\n      // handle close\n    }\n  },\n  development: {\n    hmr: true,\n    console: true,\n  }\n})\n```\n\nHTML files can import .tsx, .jsx or .js files directly and Bun's bundler will transpile & bundle automatically. `<link>` tags can point to stylesheets and Bun's CSS bundler will bundle.\n\n```html#index.html\n<html>\n  <body>\n    <h1>Hello, world!</h1>\n    <script type=\"module\" src=\"./frontend.tsx\"></script>\n  </body>\n</html>\n```\n\nWith the following `frontend.tsx`:\n\n```tsx#frontend.tsx\nimport React from \"react\";\n\n// import .css files directly and it works\nimport './index.css';\n\nimport { createRoot } from \"react-dom/client\";\n\nconst root = createRoot(document.body);\n\nexport default function Frontend() {\n  return <h1>Hello, world!</h1>;\n}\n\nroot.render(<Frontend />);\n```\n\nThen, run index.ts\n\n```sh\nbun --hot ./index.ts\n```\n\nFor more information, read the Bun API docs in `node_modules/bun-types/docs/**.md`.\n";

/// Whether Claude Code is in use, as Bun decides it: the variable it sets, or a `claude` command on PATH.
function claudeInUse() {
    if (process.env.CLAUDECODE) return true;
    for (const dir of (process.env.PATH || '').split(':'))
        if (dir && fs.existsSync(path.join(dir, 'claude'))) return true;
    return false;
}

async function cli(args) {
    const root = process.cwd();
    const name = path.basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '') || 'project';
    const pkgFile = path.join(root, 'package.json');
    const existed = fs.existsSync(pkgFile);
    let pkg = {};
    if (existed) {
        try { pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); } catch { pkg = {}; }
    }
    const entry = pkg.module || pkg.main || 'index.ts';
    const add = (key, value) => { if (pkg[key] === undefined) pkg[key] = value; };
    if (!existed) add('name', name);
    add('module', entry);
    add('type', 'module');
    add('private', true);
    pkg.devDependencies = Object.assign({ '@types/bun': 'latest' }, pkg.devDependencies);
    pkg.peerDependencies = Object.assign({ typescript: '^5' }, pkg.peerDependencies);
    fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');

    const made = [];
    const write = (file, text, note) => {
        if (fs.existsSync(path.join(root, file))) return;
        fs.writeFileSync(path.join(root, file), text);
        made.push(note ? `${file} ${note}` : file);
    };
    write('.gitignore', kGitignore);
    if (claudeInUse()) write('CLAUDE.md', kClaude);
    write(entry, 'console.log("Hello via Bun!");');
    write('tsconfig.json', kTsconfig, '(for editor autocomplete)');
    write('README.md', `# ${pkg.name || name}\n\nTo install dependencies:\n\n\`\`\`bash\nbun install\n\`\`\`\n\nTo run:\n\n\`\`\`bash\nbun run ${entry}\n\`\`\`\n\nThis project was created using \`bun init\` in bun v${process.versions.bun}. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.\n`);
    let text = made.map((f) => ` + ${f}\n`).join('');
    if (!existed) text += `\nTo get started, run:\n\n    bun run ${entry}\n\n`;
    process.stdout.write(text);
    return require('internal/install').cli('install', args.filter((a) => a !== '-y' && a !== '--yes'));
}

module.exports = { cli };
