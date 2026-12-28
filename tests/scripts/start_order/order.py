# order.py PROGRAM FILE... : the names of the functions and the data at the addresses in each FILE
import bisect
import subprocess
import sys

symbols = []
for line in subprocess.run(['nm', '-S', '--defined-only', sys.argv[1]], capture_output=True, text=True).stdout.splitlines():
    part = line.split()
    if len(part) == 4 and part[2] in 'tTwWrRvVu' and '@' not in part[3]:
        symbols.append((int(part[0], 16), int(part[1], 16), part[2] in 'rRvV', part[3]))
symbols.sort()
starts = [s[0] for s in symbols]
seen, functions, data = set(), [], []
for file in sys.argv[2:]:
    for line in open(file):
        i = bisect.bisect_left(starts, int(line, 16))
        while i < len(symbols) and starts[i] == int(line, 16):
            _, _, is_data, name = symbols[i]
            if name not in seen:
                seen.add(name)
                (data if is_data else functions).append(name)
            i += 1

print('# Written by tests/scripts/start_order/run.sh: the functions, then the data, that a start and small programs use.')
print('\n'.join(functions + ['.data'] + data))
