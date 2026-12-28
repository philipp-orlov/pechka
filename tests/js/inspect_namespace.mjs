// What console.log and util.inspect show of a module's namespace: its names in order, `default` in its place.
import { inspect } from 'node:util';
import * as me from './inspect_namespace.mjs';
export const z = 1, a = [2];
export default 3;
export function B() {}
console.log(me);
console.log({ me });
console.log(inspect(me));
