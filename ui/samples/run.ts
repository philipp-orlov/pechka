import { $ } from "bun";

interface Trip { from: string; km: number }

const trips: Trip[] = [
  { from: "Tula", km: 193 },
  { from: "Suzdal", km: 220 },
];

const total = trips.reduce((sum, t) => sum + t.km, 0);
console.log(`total: ${total} km`);

// Bun's shell, in the same file. No build step.
const files = await $`ls data`.text();
console.log(files.trim().split("\n"));
