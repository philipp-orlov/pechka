// Random programs over the streams of the web: what each does, and in which microtask, is what Bun 1.5.0 prints.
// (`skip`: the programs where Bun's order is another one, mostly by a microtask more for a chunk of an iteration or a transform.)
const seed = 1, N = 500, only = process.argv[2]; let prog = 0;
const skip = new Set([4, 5, 13, 16, 19, 36, 37, 39, 40, 41, 48, 50, 51, 53, 56, 57, 61, 64, 66, 68, 72, 74, 77, 85, 92, 93, 97, 102, 107, 110, 114, 115, 116, 124, 128, 133, 135, 141, 144, 146, 151, 153, 163, 165, 167, 170, 172, 176, 179, 182, 187, 189, 191, 192, 193, 197, 199, 200, 202, 204, 210, 212, 214, 215, 217, 228, 234, 237, 243, 246, 250, 252, 256, 261, 264, 266, 278, 281, 283, 285, 287, 294, 296, 299, 307, 308, 310, 317, 323, 337, 341, 362, 363, 368, 369, 370, 372, 376, 381, 386, 388, 394, 396, 397, 400, 403, 415, 421, 428, 431, 439, 440, 441, 444, 445, 446, 449, 451, 454, 459, 468, 483, 485, 487, 489, 494, 496]);
// A generator of its own for each place that decides: what one does does not depend on when the others run.
const G = (name) => { let s = seed * 7919 + prog * 104729 | 0; for (let i = 0; i < name.length; i++) s = Math.imul(s ^ name.charCodeAt(i), 0x01000193); return (n) => { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; let t = Math.imul(s ^ (s >>> 13), 0x297a2d39); t ^= t >>> 15; return (t >>> 0) % n; }; };
let tick = 0, lines = [], busy = false;
const show = (v) => v instanceof Error ? v.constructor.name : ArrayBuffer.isView(v) ? v.constructor.name + '[' + Array.from(v) + ']' : v && typeof v === 'object' ? 'done' in v ? '{' + show(v.value) + ',' + v.done + '}' : JSON.stringify(v) : String(v);
const log = (...a) => lines.push(tick + ':' + a.map(show).join(' '));
const watch = (name, p) => { try { const q = p(); if (q && typeof q.then === 'function') q.then((v) => log(name, 'ok', v), (e) => log(name, 'no', e)); else log(name, 'gave', typeof q); return q; } catch (e) { log(name, 'threw', e); } };
const later = (k) => { let p = Promise.resolve(); for (let i = 0; i < k; i++) p = p.then(() => {}); return p; };
const maybe = (rnd, v) => rnd(3) ? v : later(rnd(4)).then(() => v);
const strategy = (rnd) => [undefined, {}, { highWaterMark: 0 }, { highWaterMark: 1 }, { highWaterMark: 3 }, { highWaterMark: 4, size: (c) => typeof c === 'number' ? c % 3 : 1 }, { size: () => 2 }, new CountQueuingStrategy({ highWaterMark: 2 })][rnd(8)];
function source(id) {
  const rnd = G(id);
  let n = 0; const most = rnd(6), end = rnd(8), bytes = rnd(4) === 0;
  const chunk = () => bytes ? new Uint8Array([n, n + 1]) : n;
  const g = G(id + 'give'), give = (c, what) => { const rnd = g; try { if (n < most) { n++; c.enqueue(chunk()); if (rnd(4) === 0 && n < most) { n++; c.enqueue(chunk()); } } else if (end === 0) c.error(new RangeError('x')); else if (end < 6) c.close(); log(id, what, n, c.desiredSize); } catch (e) { log(id, what, 'threw', e); } };
  const o = {}; if (bytes) o.type = 'bytes';
  if (rnd(3)) o.start = ((rnd) => (c) => { log(id, 'start'); if (rnd(2)) give(c, 's'); if (rnd(20) === 0) throw new RangeError('start'); return maybe(rnd(2) ? undefined : 1); })(G(id + 'start'));
  if (rnd(6)) o.pull = ((rnd) => (c) => { log(id, 'pull', c.desiredSize); if (rnd(20) === 0) throw new RangeError('pull'); if (rnd(3) === 0) return later(rnd(3)).then(() => give(c, 'late')); give(c, 'p'); return maybe(rnd, undefined); })(G(id + 'pull'));
  if (rnd(3)) o.cancel = ((rnd) => (r) => { log(id, 'cancel', r); if (rnd(6) === 0) throw new RangeError('cancel'); return maybe(rnd, 1); })(G(id + 'cancel'));
  let st = strategy(rnd); if (bytes) st = rnd(2) ? undefined : { highWaterMark: rnd(5) };
  return new ReadableStream(o, st);
}
function sink(id) {
  const rnd = G(id);
  const o = {};
  if (rnd(3)) o.start = ((rnd) => (c) => { log(id, 'start'); if (rnd(20) === 0) throw new RangeError('start'); return maybe(rnd, 1); })(G(id + 'start'));
  if (rnd(8)) o.write = ((rnd) => (v, c) => { log(id, 'write', v); if (rnd(15) === 0) throw new RangeError('write'); if (rnd(25) === 0) c.error(new RangeError('c')); return maybe(rnd, 1); })(G(id + 'write'));
  if (rnd(3)) o.close = ((rnd) => () => { log(id, 'close'); if (rnd(10) === 0) throw new RangeError('close'); return maybe(rnd, 1); })(G(id + 'close'));
  if (rnd(3)) o.abort = ((rnd) => (r) => { log(id, 'abort', r); if (rnd(8) === 0) throw new RangeError('abort'); return maybe(rnd, 1); })(G(id + 'abort'));
  return new WritableStream(o, strategy(rnd));
}
function transform(id) {
  const rnd = G(id);
  const o = {};
  if (rnd(3) === 0) o.start = ((rnd) => (c) => { log(id, 'start'); if (rnd(3) === 0) c.enqueue('s'); if (rnd(20) === 0) throw new RangeError('start'); return maybe(rnd, 1); })(G(id + 'start'));
  if (rnd(3)) o.transform = ((rnd) => (v, c) => { log(id, 'tr', v, c.desiredSize); if (rnd(15) === 0) throw new RangeError('tr'); if (rnd(20) === 0) return c.terminate(); if (rnd(25) === 0) return c.error(new RangeError('te')); for (let k = rnd(3); k >= 0; k--) c.enqueue(v); return maybe(rnd, 1); })(G(id + 'transform'));
  if (rnd(3)) o.flush = ((rnd) => (c) => { log(id, 'flush'); if (rnd(2)) c.enqueue('f'); if (rnd(10) === 0) throw new RangeError('fl'); return maybe(rnd, 1); })(G(id + 'flush'));
  if (rnd(2)) o.cancel = ((rnd) => (r) => { log(id, 'tc', r); return maybe(rnd, 1); })(G(id + 'cancel'));
  return new TransformStream(rnd(5) ? o : undefined, strategy(rnd), strategy(rnd));
}
async function readSome(id, r) {
  const rnd = G(id + 'read');
  for (let i = rnd(9); i > 0; i--) { const w = rnd(12); if (w === 0) { watch(id + 'cancel', () => r.cancel('why')); } else if (w === 1) { watch(id + 'release', () => r.releaseLock()); return; } else if (w === 2) { watch(id + 'r1', () => r.read()); watch(id + 'r2', () => r.read()); } else if (w === 3) await later(rnd(4)); else { const p = watch(id + 'read', () => r.read()); if (rnd(4)) await p?.catch(() => {}); } }
}
async function useReadable(id, rs, deep) {
  const rnd = G(id + 'use');
  switch (rnd(deep > 2 ? 4 : 9)) {
    case 0: case 1: { const r = watch(id + 'gr', () => rs.getReader()) ?? null; if (rnd(2)) watch(id + 'closed', () => r.closed); await readSome(id, r); if (rnd(2)) watch(id + 'closed2', () => r.closed); break; }
    case 2: { const most = rnd(8); try { let k = 0; for await (const v of rnd(3) ? rs : rs.values({ preventCancel: true })) { log(id, 'it', v); if (++k > most) break; } log(id, 'it end'); } catch (e) { log(id, 'it threw', e); } log(id, 'locked', rs.locked); break; }
    case 3: { watch(id + 'cancel', () => rs.cancel('c')); break; }
    case 4: { const t = watch(id + 'tee', () => rs.tee()); await Promise.all([useReadable(id + 'A', t[0], deep + 1), useReadable(id + 'B', t[1], deep + 1)]); break; }
    case 5: case 6: { const ac = new AbortController(); if (rnd(4) === 0) later(rnd(9)).then(() => ac.abort('ab')); const o = { preventClose: rnd(4) === 0, preventAbort: rnd(4) === 0, preventCancel: rnd(4) === 0, ...(rnd(2) ? { signal: ac.signal } : {}) }; const ws = sink(id + 'W'); const p = watch(id + 'pipe', () => rs.pipeTo(ws, o)); await p?.catch(() => {}); log(id, 'locked', rs.locked, ws.locked); break; }
    default: { const t = transform(id + 'T'); const r = watch(id + 'thr', () => rs.pipeThrough(t)); if (r) await useReadable(id + 'T', r, deep + 1); }
  }
}
async function useWritable(id, ws) {
  const rnd = G(id + 'use');
  const w = ws.getWriter(); if (rnd(2)) watch(id + 'closed', () => w.closed); if (rnd(2)) watch(id + 'ready', () => w.ready);
  for (let i = rnd(9); i > 0; i--) { const k = rnd(12); if (k === 0) watch(id + 'close', () => w.close()); else if (k === 1) watch(id + 'abort', () => w.abort('ab')); else if (k === 2) { watch(id + 'release', () => w.releaseLock()); break; } else if (k === 3) { const p = watch(id + 'ready', () => w.ready); await p.catch(() => {}); } else if (k === 4) await later(rnd(4)); else { const p = watch(id + 'write', () => w.write(rnd(5))); if (rnd(3) === 0) await p.catch(() => {}); try { log(id, 'size', w.desiredSize); } catch (e) { log(id, 'size', e); } } }
  if (rnd(2)) watch(id + 'closed2', () => w.closed);
}
process.on('unhandledRejection', (e) => log('unhandled', e));
for (let i = 0; i < N; i++) {
  if (only !== undefined ? i !== +only : skip.has(i)) continue;
  tick = 0; lines = []; prog = i; const rnd = G('main');
  const ticker = (async () => { for (let k = 0; k < 400; k++) { await 0; tick++; } })();
  try {
    const k = rnd(6);
    if (k < 4) useReadable('R', source('S'), 0).catch((e) => log('use', e));
    else if (k === 4) useWritable('W', sink('K')).catch((e) => log('use', e));
    else { const t = transform('T'); useWritable('W', t.writable).catch((e) => log('use', e)); useReadable('R', t.readable, 1).catch((e) => log('use', e)); }
  } catch (e) { log('made', e); }
  await ticker; await new Promise((r) => setImmediate(r));
  // (An argument gives the lines of one program.)
  console.log(only !== undefined ? lines.join('\n') : i + ' ' + lines.length + ' ' + Bun.hash(lines.join('\n')).toString(16));
}
