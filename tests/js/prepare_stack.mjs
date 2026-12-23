// Error.prepareStackTrace for the errors a program makes and the stacks it captures: the output is Node 26's.
const show = (name, make) => {
    let out;
    try { out = make(); } catch (e) { out = 'throws ' + e.message; } finally { delete Error.prepareStackTrace; }
    console.log(name + ':', out);
};
show('own', () => { Error.prepareStackTrace = (e, sites) => [e.message, Array.isArray(sites), typeof sites[0].getLineNumber()].join(); return new Error('a').stack; });
show('kinds', () => { Error.prepareStackTrace = (e) => e.name + '|' + e.message; return [TypeError('t').stack, new (class Own extends Error {})('o').stack, new AggregateError([], 'g').stack].join(); });
show('defined', () => { Object.defineProperty(Error, 'prepareStackTrace', { value: (e) => 'D ' + e.message, configurable: true }); return new Error('b').stack; });
show('getter', () => { Object.defineProperty(Error, 'prepareStackTrace', { get: () => (e) => 'G ' + e.message, configurable: true }); return new Error('c').stack; });
show('captured', () => { Error.prepareStackTrace = (o, sites) => typeof sites[0].getFileName(); const o = {}; Error.captureStackTrace(o); return o.stack; });
show('sites', () => { Error.prepareStackTrace = (e, sites) => sites; function named() { return new Error('d').stack; } return named()[0].getFunctionName(); });
show('no function', () => { Error.prepareStackTrace = 5; return new Error('e').stack.split('\n')[0]; });
show('an error inside', () => { Error.prepareStackTrace = (e) => typeof new Error('inner').stack; return new Error('f').stack; });
