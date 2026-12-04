export function ver(n: number) { return { v: n * 2, s: "x".repeat(n), a: [1, null, true], when: typeof Bun }; }
export async function later() { return "async-" + (await Promise.resolve(5)); }
export function fn() { return () => 1; }
export function resp() { return new Response(JSON.stringify({ r: 1 }), { headers: { "content-type": "application/json" } }); }
export function txt() { return new Response("plain"); }
export function undef() {}
export function big() { return 10n; }
export function boom() { throw new Error("macro failed"); }
export function count() { globalThis.__c = (globalThis.__c || 0) + 1; return globalThis.__c; }
export function ident(x) { return x; }
export default function def() { return "default"; }
export const notfn = 5;
