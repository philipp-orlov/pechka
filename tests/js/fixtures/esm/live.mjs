export let count = 0, twice = x => x * 2;
export const bump = () => ++count;
export const other = f => { twice = f; };
export class Box { constructor(v) { this.v = v; } }
export default function last() { return count; }
