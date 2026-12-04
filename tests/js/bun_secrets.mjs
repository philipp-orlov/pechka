// Bun.secrets: its shape and what it refuses. What it stores depends on the machine's secret service: that part is
// tests/secrets/run.sh, which runs a keyring of its own.
import { secrets } from 'bun';

const describe = (o) => Object.getOwnPropertyNames(o).map((k) => { const d = Object.getOwnPropertyDescriptor(o, k); return [k + '(' + d.value.length + ')', d.value.name, d.enumerable, d.writable, d.configurable].join(' '); }).join(', ');
console.log(secrets === Bun.secrets, typeof secrets, describe(secrets), Object.isExtensible(secrets));

const show = (label, f) => { try { console.log(label, '->', f()); } catch (e) { console.log(label, '->', e.constructor.name, e.code, e.message, Object.keys(e).length); } };
show('get()', () => secrets.get());
show('get(5)', () => secrets.get(5));
show('get(null)', () => secrets.get(null));
show('get({})', () => secrets.get({}));
show('get([])', () => secrets.get([]));
show('get({ service })', () => secrets.get({ service: 'a' }));
show('get({ name })', () => secrets.get({ name: 'a' }));
show('get({ service: 5, name })', () => secrets.get({ service: 5, name: 'a' }));
show('get({ service: "", name })', () => secrets.get({ service: '', name: 'a' }));
show('get({ service, name: "" })', () => secrets.get({ service: 'a', name: '' }));
show('get(service)', () => secrets.get('a'));
show('get(service, 5)', () => secrets.get('a', 5));
show('get("", name)', () => secrets.get('', 'a'));
show('get with a 0 byte', () => secrets.get({ service: 'a\0b', name: 'c' }));
show('set()', () => secrets.set());
show('set(5)', () => secrets.set(5));
show('set({})', () => secrets.set({}));
show('set({ value })', () => secrets.set({ value: 'x' }));
show('set without a value', () => secrets.set({ service: 'a', name: 'b' }));
show('set({ value: null })', () => secrets.set({ service: 'a', name: 'b', value: null }));
show('set({ value: 5 })', () => secrets.set({ service: 'a', name: 'b', value: 5 }));
show('set(options, value)', () => secrets.set({ service: 'a', name: 'b' }, 'x'));
show('set(service, name)', () => secrets.set('a', 'b'));
show('set(service, name, 5)', () => secrets.set('a', 'b', 5));
show('set({ service: "" })', () => secrets.set({ service: '', name: 'b', value: 'x' }));
show('set({ persist: "other" })', () => secrets.set({ service: 'a', name: 'b', value: 'x', persist: 'other' }));
show('set with a 0 byte', () => secrets.set({ service: 'a', name: 'b', value: 'x\0y' }));
show('delete()', () => secrets.delete());
show('delete(5)', () => secrets.delete(5));
show('delete({})', () => secrets.delete({}));
show('delete(service, name)', () => secrets.delete('a', 'b'));
show('delete({ name: "" })', () => secrets.delete({ service: 'a', name: '' }));
