
# The best time of each file with each program, in ms, as JSON; "same" says that all programs printed the same.
# usage: bench.py <runs> <file,file,...> <name>=<program> [<name>=<program> ...]
import subprocess, sys, time, os, json
def best(cmd, n=5, env=None):
    b = 1e9; out = None
    for _ in range(n):
        t = time.perf_counter()
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env)
        b = min(b, time.perf_counter() - t); out = p.stdout.decode(errors='replace').strip()
        if p.returncode != 0: out = 'RC=%d %s' % (p.returncode, out[-200:])
    return b * 1000, out
n = int(sys.argv[1]); files = sys.argv[2].split(','); res = {}
engines = [a.split('=', 1) for a in sys.argv[3:]]
for f in files:
    row = {}; outs = {}
    for name, cmd in engines:
        env = dict(os.environ); parts = cmd.split(' ')
        while '=' in parts[0] and not parts[0].startswith('/'):
            k, v = parts.pop(0).split('=', 1); env[k] = v
        ms, out = best(parts + [f], n, env); row[name] = round(ms, 1); outs[name] = out
    ref = outs[engines[0][0]]
    row['same'] = all(o == ref for o in outs.values())
    if not row['same']: row['outs'] = {k: v[:80] for k, v in outs.items()}
    res[os.path.basename(f)] = row
print(json.dumps(res))
