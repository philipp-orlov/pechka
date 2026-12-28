export let n = 0;
export function inc() { return ++n; }
export var Kind; (function (K) { K[K.X = 1] = 'X'; })(Kind || (Kind = {}));
export const fixed = { deep: 1 };
export default class Box { size = 2; }
export let late;
export function setLate(v) { late = v; }
