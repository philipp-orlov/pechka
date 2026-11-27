process.on('exit', (c) => console.log('bye', c));
process.on('uncaughtException', (e) => console.log('caught', e.message));
process.on('unhandledRejection', (r) => console.log('unhandled', r));
Promise.reject(42);
setTimeout(() => { throw new Error('late'); }, 1);
setTimeout(() => { console.log('after'); process.exit(7); }, 5);
