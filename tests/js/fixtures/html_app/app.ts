import { greet } from './util';
const n: number = 2;
document.querySelector('h1')!.textContent = greet('dev') + n;
