import { readFile } from 'node:fs/promises';
import react from '@vitejs/plugin-react';
import { createCssVariablesTheme, createHighlighter } from 'shiki';
import { defineConfig, type Plugin } from 'vite';

/** `import code from './file.ts?code'` gives the file's text and its highlighted HTML, made when the site is built. */
function code(): Plugin {
  const theme = createCssVariablesTheme({ name: 'glaze', variablePrefix: '--code-' });
  const highlighter = createHighlighter({ themes: [theme], langs: ['ts', 'tsx'] });
  return {
    name: 'code',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('?code')) return;
      const file = id.slice(0, -'?code'.length);
      this.addWatchFile(file);
      const text = (await readFile(file, 'utf8')).trimEnd();
      const html = (await highlighter).codeToHtml(text, { lang: file.endsWith('x') ? 'tsx' : 'ts', theme: 'glaze' });
      return { code: `export default ${JSON.stringify({ text, html })}`, moduleType: 'js' };
    },
  };
}

export default defineConfig({ base: './', plugins: [code(), react()] });
