import { ver } from "./m.ts" with { type: "macro" };
const f = ver;
console.log(f(1));
