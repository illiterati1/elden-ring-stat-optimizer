import { Worker } from "node:worker_threads";
import type { OptimizerWorker } from "../src/app/workerPool.ts";

/** @returns an optimizer worker on a Node worker thread, built next to the server */
export function createNodeWorker(): OptimizerWorker {
  const worker = new Worker(new URL("./optimizerWorker.js", import.meta.url));
  const optimizerWorker: OptimizerWorker = {
    onmessage: null,
    postMessage: (message) => worker.postMessage(message),
    terminate: () => void worker.terminate(),
  };
  worker.on("message", (data) =>
    optimizerWorker.onmessage?.(new MessageEvent("message", { data })),
  );
  // A crash in the optimizer (not an error in a request, which worker.ts answers with a result)
  // ends the server, rather than leaving the tools waiting for its results forever
  worker.on("error", (error) => {
    console.error("The optimizer's worker failed:", error);
    process.exit(1);
  });
  return optimizerWorker;
}
