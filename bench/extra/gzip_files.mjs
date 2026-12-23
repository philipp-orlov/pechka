// Bun.gzipSync of each file given: the best time of 15, and the size of the result.
import { readFileSync } from 'node:fs';
for (const file of process.argv.slice(2)) {
    const data = readFileSync(file);
    let best = Infinity, out;
    for (let run = 0; run < 15; run++) {
        const start = performance.now();
        out = Bun.gzipSync(data);
        best = Math.min(best, performance.now() - start);
    }
    console.log(`${file.split('/').pop()}: ${data.length} bytes, ${best.toFixed(2)} ms, ${out.length} bytes`);
}
