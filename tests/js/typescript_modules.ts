import type { Shape } from './fixtures/ts/shapes';
import { Circle, Color, describe, type Kind } from './fixtures/ts/shapes.js';
import { setTimeout as sleep } from 'node:timers/promises';
const shapes: Shape[] = [new Circle(1), new Circle(2)];
const kind: Kind = 'circle';
console.log(shapes.map((s) => describe(s)).join(' '), Color.Blue, Color[2], kind);
namespace NS { export const v = 5; }
const n = (NS.v as number) satisfies number;
await sleep(5);
console.log('after sleep', n, process.argv[1].endsWith('typescript_modules.ts'));
