#!/usr/bin/env python3
"""The type check: `pechka check`, `bun check` and `tsc` on the same projects. Best wall time, CPU time and peak resident
size of N runs, and whether all report the same errors.
usage: bench/check/run.py path/to/pechka path/to/bun path/to/tsc [runs] [project directory...]
Without a directory: one line, and a project of 1,000 modules that this script writes."""
import os, re, subprocess, sys, tempfile, time

MODULE = '''import {{ type Entity, Store, type Result, ok, fail }} from "./core";
{imports}
export interface Item{n} extends Entity {{ kind: "item{n}"; tags: string[]; size: {{ width: number; height: number }}; parent?: Item{n} }}
export type Shape{n} = {{ type: "circle"; radius: number }} | {{ type: "box"; width: number; height: number }} | {{ type: "path"; points: [number, number][] }};
export type Paths{n}<T, D extends unknown[] = []> = D["length"] extends 3 ? never : T extends object
  ? {{ [K in keyof T & string]: K | `${{K}}.${{Paths{n}<T[K], [...D, 1]>}}` }}[keyof T & string] : never;
export const paths{n}: Paths{n}<Item{n}["size"] & {{ name: {{ first: string; last: string }} }}>[] = ["width", "name.first"];

export class Service{n} extends Store<Item{n}> {{
  private cache = new Map<string, Item{n}[]>();
  constructor(private readonly prefix: string, readonly limit = {n}) {{ super(); }}
  async find(tag: string): Promise<Result<Item{n}[]>> {{
    const known = this.cache.get(tag);
    if (known) return ok(known);
    const found = this.all().filter((item) => item.tags.some((t) => t.startsWith(this.prefix + tag)));
    if (found.length > this.limit) return fail(`more than ${{this.limit}} for ${{tag}}`);
    this.cache.set(tag, found);
    return ok(found);
  }}
  summary() {{
    return this.all().map(({{ id, tags, size: {{ width, height }}, ...rest }}) => ({{ id, count: tags.length, area: width * height, kind: rest.kind }}))
      .filter((s) => s.area > 0).reduce<Record<string, {{ count: number; area: number }}>>((all, s) => ({{ ...all, [s.id]: {{ count: s.count, area: s.area }} }}), {{}});
  }}
}}
export function area{n}(shape: Shape{n}): number {{
  switch (shape.type) {{
    case "circle": return Math.PI * shape.radius ** 2;
    case "box": return shape.width * shape.height;
    case "path": return shape.points.map(([x, y]) => x * y).reduce((a, b) => a + b, 0);
    default: {{ const never: never = shape; return never; }}
  }}
}}
export const build{n} = <T extends Partial<Item{n}>, K extends keyof T>(base: T, ...keys: K[]) =>
  keys.reduce((all, key) => ({{ ...all, [key]: base[key] }}), {{}} as Pick<T, K>);
export const built{n} = build{n}({{ id: "a", tags: ["x"], size: {{ width: 1, height: 2 }} }}, "id", "tags");
{uses}
{error}
'''
CORE = '''export interface Entity { id: string; created: Date }
export type Result<T, E extends string = string> = { ok: true; value: T } | { ok: false; error: E };
export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <E extends string>(error: E): Result<never, E> => ({ ok: false, error });
export abstract class Store<T extends Entity> {
  readonly #items = new Map<T["id"], T>();
  add(item: T): this { this.#items.set(item.id, item); return this; }
  all(): T[] { return [...this.#items.values()]; }
  get<K extends keyof T>(id: string, key: K): T[K] | undefined { return this.#items.get(id)?.[key]; }
}
'''
CONFIG = '{ "compilerOptions": { "target": "esnext", "module": "esnext", "moduleResolution": "bundler", "strict": true, "noEmit": true, "types": [] }, "include": ["."] }\n'


def write(directory, name, text):
    with open(os.path.join(directory, name), "w") as f:
        f.write(text)


def generate(directory, count):
    write(directory, "tsconfig.json", CONFIG)
    write(directory, "core.ts", CORE)
    for n in range(count):
        near = [m for m in (n - 1, n - 7, n // 2) if 0 <= m < n]
        near = sorted(set(near))
        write(directory, f"module{n}.ts", MODULE.format(
            n=n,
            imports="\n".join(f'import {{ Service{m}, area{m}, type Item{m} }} from "./module{m}";' for m in near),
            uses="\n".join(f'export const from{m} = (s: Service{m}, i: Item{m}) => s.add(i).summary()[i.id]?.area ?? area{m}({{ type: "box", ...i.size }});'
                           for m in near),
            error=f'export const wrong{n}: string = built{n}.tags;' if n % 50 == 0 else ""))


def run(argv, cwd):
    """Wall seconds, CPU seconds, peak MB, output."""
    out = tempfile.TemporaryFile()
    start = time.perf_counter()
    process = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT)
    _, _, usage = os.wait4(process.pid, 0)
    wall = time.perf_counter() - start
    process.returncode = 0
    out.seek(0)
    size = usage.ru_maxrss / (1 << 20 if sys.platform == "darwin" else 1 << 10)
    return wall, usage.ru_utime + usage.ru_stime, size, out.read().decode(errors="replace")


def errors(text):
    return sorted(re.findall(r"^(?:\S.*\(\d+,\d+\): )?error TS\d+: .*$", text, re.M))


def main():
    pechka, bun, tsc = (os.path.realpath(p) for p in sys.argv[1:4])
    runs = int(sys.argv[4]) if len(sys.argv) > 4 else 7
    flags = ["-p", ".", "--noEmit", "--pretty", "false"]
    tools = [("pechka check", [pechka, "check"] + flags), ("bun check", [bun, "check"] + flags), ("tsc", [tsc] + flags)]
    with tempfile.TemporaryDirectory() as scratch:
        projects = [(p, p) for p in sys.argv[5:]]
        if not projects:
            for name, count in (("one line", 0), ("1,000 modules", 1000)):
                directory = os.path.join(scratch, str(count))
                os.mkdir(directory)
                if count:
                    generate(directory, count)
                else:
                    write(directory, "tsconfig.json", CONFIG)
                    write(directory, "hello.ts", 'export const hello: string = "hi";\n')
                projects.append((name, directory))
        for name, directory in projects:
            print(name)
            # In turn, so that a slow moment of the machine meets all three.
            results = {tool: [] for tool, _ in tools}
            for _ in range(runs):
                for tool, argv in tools:
                    results[tool].append(run(argv, directory))
            expected = errors(results["tsc"][0][3])
            for tool, _ in tools:
                all_runs = results[tool]
                best = min(all_runs)
                found = errors(all_runs[0][3])
                same = "as tsc" if found == expected else "NOT as tsc"
                print(f"  {tool:14} {best[0] * 1000:8.1f} ms   cpu {min(r[1] for r in all_runs) * 1000:8.1f} ms   "
                      f"{min(r[2] for r in all_runs):6.0f} MB   {len(found)} errors, {same}")


main()
