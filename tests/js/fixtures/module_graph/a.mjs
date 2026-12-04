export const a = 1; export let count = 0; export function inc() { return ++count; } globalThis.loads = (globalThis.loads || 0) + 1;
