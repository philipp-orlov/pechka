// Fetches against a server in another process: microseconds a fetch with 1, 10 and 50 at a time.
// usage: <runtime> bench/extra/fetch_remote.mjs <port> [fetches]
const port = Number(process.argv[2]);
const total = Number(process.argv[3] || 20000);
const url = `http://127.0.0.1:${port}/`;
for (const at of [1, 10, 50]) {
    let next = 0;
    const one = async () => { while (next++ < total) await (await fetch(url)).text(); };
    // A warm-up round, then the measured one.
    for (const round of [0, 1]) {
        next = 0;
        const t0 = performance.now();
        await Promise.all(Array.from({ length: at }, one));
        if (round === 1) console.log(`${String(at).padStart(2)} at a time  ${((performance.now() - t0) * 1000 / total).toFixed(2)} us a fetch`);
    }
}
