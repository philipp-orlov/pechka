// The worker for workers.mjs: sends back what it gets, until 'stop'.
const { parentPort, workerData } = require('worker_threads');
parentPort.on('message', (m) => {
    if (m === 'stop') { parentPort.close(); return; }
    parentPort.postMessage({ got: m, workerData });
});
