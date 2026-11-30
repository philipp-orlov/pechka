// TypeScript's compiler, Babel and chalk in one bundle (see bench/extra/README.md).
import ts from 'typescript';
import { transformSync } from '@babel/core';
import chalk from 'chalk';

const out = ts.transpileModule('let x: number = 1;', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
const b = transformSync('const y = 2;', { configFile: false, babelrc: false });
console.log(chalk.bold(out.trim()), b.code);
