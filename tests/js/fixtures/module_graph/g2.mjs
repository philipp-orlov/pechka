import { seen } from "./g1.mjs";
import d from "./dep.cjs";
export { seen, d };
export const dyn = await import("./g1.mjs");
export const m = import.meta.main;
export const u = import.meta.url.slice(-6);
