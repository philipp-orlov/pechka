// An object that inherits from the global gets a property of its own when one of the names of the global is written; the global keeps its own.
for (const name of ['Intl', 'performance', 'Buffer', 'HTMLRewriter', 'addEventListener', 'setTimeout']) {
    const o = Object.create(globalThis); o[name] = 5;
    console.log(name, Object.keys(o).join(), typeof globalThis[name]);
}
