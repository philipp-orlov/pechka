// The global scope on the main thread: the event target functions, onerror and onmessage, postMessage; alert, confirm
// and prompt with a piped standard input.
import { spawnSync } from 'node:child_process';
if (process.argv[2] === 'dialogs') {
  const r = [];
  r.push(alert('hello')); r.push(alert()); r.push(alert({ a: 1 }));
  r.push(confirm('sure?')); r.push(confirm('again?')); r.push(confirm()); r.push(confirm('upper?')); r.push(confirm('word?')); r.push(confirm('empty?'));
  r.push(prompt('name?')); r.push(prompt('with default?', 'dflt')); r.push(prompt('empty line?', 'dflt2')); r.push(prompt('empty no default?')); r.push(prompt()); r.push(prompt('spaces?')); r.push(prompt(5, 6)); r.push(prompt('crlf?'));
  r.push(prompt('eof?', 'd3')); r.push(prompt('eof2?')); r.push(confirm('eof3?')); r.push(alert('eof4'));
  console.log('\n' + JSON.stringify(r));
} else if (process.argv[2] === 'hold') {
  // A 'message' listener holds the process: the timer does not.
  const listener = () => {};
  addEventListener('message', listener);
  setTimeout(() => { console.log('held by the listener'); removeEventListener('message', listener); onmessage = () => {}; }, 30).unref();
  setTimeout(() => { console.log('held by onmessage'); onmessage = null; }, 60).unref();
  setTimeout(() => { console.log('not reached'); }, 500).unref();
} else {
  const d = (k) => { const x = Object.getOwnPropertyDescriptor(globalThis, k); return k + ':' + typeof globalThis[k] + (typeof globalThis[k] === 'function' ? globalThis[k].length + '/' + globalThis[k].name : ''); };
  console.log(['alert', 'confirm', 'prompt', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'postMessage'].map(d).join(' '));
  console.log(onerror, onmessage, Object.getOwnPropertyDescriptor(globalThis, 'onerror').enumerable, postMessage('x'), postMessage());
  const custom = (e) => console.log('custom event', e.type, e.target === globalThis, e instanceof Event);
  addEventListener('custom', custom); addEventListener('custom', custom);
  console.log(dispatchEvent(new Event('custom')), removeEventListener('custom', custom), dispatchEvent(new Event('custom')));
  addEventListener('once', () => console.log('once'), { once: true }); dispatchEvent(new Event('once')); dispatchEvent(new Event('once'));
  addEventListener('stop', (e) => e.preventDefault()); console.log(dispatchEvent(new Event('stop', { cancelable: true })));
  const first = (e) => console.log('message listener 1', e.data), second = (e) => console.log('message listener 2', e.data);
  addEventListener('message', first);
  onmessage = (e) => console.log('onmessage', e.data, e.constructor.name);
  addEventListener('message', second);
  console.log(typeof onmessage, typeof globalThis.onmessage, typeof self.onmessage);
  dispatchEvent(new MessageEvent('message', { data: 'direct' }));
  onmessage = (e) => console.log('second onmessage', e.data);
  dispatchEvent(new MessageEvent('message', { data: 'again' }));
  postMessage('nobody gets this');
  onerror = (...a) => { console.log('onerror', a.length, a[0].constructor.name, a[0].message); };
  addEventListener('error', (e) => { console.log('error listener', e.constructor.name, e.message, e.error.message); });
  dispatchEvent(new ErrorEvent('error', { message: 'dispatched', error: new Error('inner') }));
  globalThis.onerror = 5; console.log(onerror); onmessage = 'x'; console.log(onmessage);
  dispatchEvent(new MessageEvent('message', { data: 'handler gone' }));
  removeEventListener('message', first); removeEventListener('message', second);
  await new Promise((r) => setTimeout(r, 20));
  const held = spawnSync(process.execPath, [import.meta.filename, 'hold']);
  console.log(held.status, JSON.stringify(held.stdout.toString()));
  const input = '\nline2\n\ny\nn\nyes\nY\nyep\n\nPhilipp\ntyped\n\n\nanswer\n  padded  \nnum\nwindows\r\n';
  const child = spawnSync(process.execPath, [import.meta.filename, 'dialogs'], { input });
  console.log(child.status, JSON.stringify(child.stdout.toString()), JSON.stringify(child.stderr.toString()));
}
