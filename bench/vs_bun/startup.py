#!/usr/bin/env python3
"""Start time of pechka and of Bun: the wall time of one process from spawn to exit, best and median of N runs.
run.sh times whole milliseconds through /usr/bin/time, which is too coarse for a start of a few milliseconds.
usage: bench/vs_bun/startup.py path/to/pechka path/to/bun [runs]"""
import os, statistics, subprocess, sys, time

def run(argv, runs):
    times = []
    for _ in range(runs):
        t = time.perf_counter()
        subprocess.run(argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        times.append((time.perf_counter() - t) * 1000)
    return min(times), statistics.median(times)

here = os.path.dirname(os.path.abspath(__file__))
pechka, bun = sys.argv[1], sys.argv[2]
runs = int(sys.argv[3]) if len(sys.argv) > 3 else 40
cases = [
    ("console.log('hi')", [os.path.join(here, 'startup.mjs')]),
    ("-e 1", ['-e', '1']),
    ("Bun.serve and one fetch", ['-e', "const s = Bun.serve({ port: 0, fetch: () => new Response('x') });"
                                  " await (await fetch('http://127.0.0.1:' + s.port)).text(); s.stop(true);"]),
    ("a WebSocket round trip", ['-e', "const s = Bun.serve({ port: 0, fetch: (r, s) => s.upgrade(r) ? undefined : new Response('no'),"
                                 " websocket: { message(ws, m) { ws.send(m); } } });"
                                 " const ws = new WebSocket('ws://127.0.0.1:' + s.port);"
                                 " await new Promise((done) => { ws.onopen = () => ws.send('x'); ws.onmessage = () => { ws.close(); done(); }; });"
                                 " s.stop(true);"]),
    ("a worker round trip", ['-e', "const { Worker } = require('node:worker_threads');"
                              " const w = new Worker('require(\"worker_threads\").parentPort.on(\"message\", (m) => require(\"worker_threads\").parentPort.postMessage(m))', { eval: true });"
                              " w.on('message', () => w.terminate()); w.postMessage(1);"]),
]
print(f"{'case':28} {'pechka best':>12} {'median':>8} {'bun best':>10} {'median':>8}   (ms)")
for name, args in cases:
    a = run([pechka] + args, runs)
    b = run([bun] + args, runs)
    print(f"{name:28} {a[0]:12.1f} {a[1]:8.1f} {b[0]:10.1f} {b[1]:8.1f}")
