import { isMainThread, parentPort, Worker } from "node:worker_threads";

if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url));
  worker.on("message", (sum) => {
    console.log("the sum is", sum);
    worker.terminate();
  });
  worker.postMessage([1, 2, 3, 4]);
} else {
  parentPort!.on("message", (list: number[]) => {
    parentPort!.postMessage(list.reduce((a, b) => a + b, 0));
  });
}
