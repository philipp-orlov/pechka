// `import()` in code made from a string: the importer is the module that runs it.
import vm from 'node:vm';
const show = async (name, make) => {
    try {
        const ns = await make();
        console.log(name, typeof ns.join, typeof ns.default);
    } catch (e) {
        console.log(name, e.name);
    }
};
await show('Function', () => new Function('s', 'return import(s)')('node:path'));
await show('async inside', () => new Function('return (async () => await import("node:path"))()')());
await show('AsyncFunction', () => new (async () => {}).constructor('return await import("node:path")')());
await show('eval', () => eval('import("node:path")'));
await show('indirect eval', () => (0, eval)('import("node:path")'));
await show('no such file', () => new Function('return import("./no-such-file.mjs")')());
// A path is from the module's directory, not from the current one.
process.chdir('/');
const load = new Function('s', 'return import(s)');
console.log(Object.keys(await load('./fixtures/esm/b.mjs')).sort().join());
await new Promise((resolve) => setTimeout(async () => { console.log('later', typeof (await load('./fixtures/esm/b.mjs')).inc); resolve(); }));
