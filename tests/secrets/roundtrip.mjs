// Bun.secrets against a real secret service: store, read, replace, delete. Run by tests/secrets/run.sh.
const { secrets } = Bun;
const show = async (label, f) => { try { const v = await f(); console.log(label, '->', typeof v, v); } catch (e) { console.log(label, '->', e.constructor.name, e.code, e.message); } };
const service = 'pechka-test-service';
await show('get of nothing', () => secrets.get({ service, name: 'token' }));
await show('set', () => secrets.set({ service, name: 'token', value: 'first' }));
await show('get', () => secrets.get({ service, name: 'token' }));
await show('set again', () => secrets.set(service, 'token', 'second'));
await show('get', () => secrets.get(service, 'token'));
await show('set text outside ASCII', () => secrets.set({ service, name: 'kürzel', value: 'пароль 🔑' }));
await show('get', () => secrets.get({ service, name: 'kürzel' }));
await show('another service has none', () => secrets.get({ service: service + '2', name: 'token' }));
await show('set of an empty value deletes', () => secrets.set({ service, name: 'token', value: '' }));
await show('get', () => secrets.get({ service, name: 'token' }));
await show('delete', () => secrets.delete({ service, name: 'kürzel' }));
await show('delete again', () => secrets.delete({ service, name: 'kürzel' }));
await show('get', () => secrets.get({ service, name: 'kürzel' }));
