if (Bun.isMainThread) {
    const w = new Worker(import.meta.url);
    await new Promise((r) => { w.onmessage = r; w.postMessage({ a: 1 }); });
    w.terminate();
} else onmessage = ({ data }) => postMessage(data);
