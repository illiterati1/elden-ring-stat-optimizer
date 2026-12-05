/**
 * The web worker global scope src/optimizer/worker.ts answers through (self.onmessage and
 * self.postMessage), on a Node worker thread. Imported before it, so it's there when it runs.
 */
import { parentPort } from "node:worker_threads";

const scope: { onmessage: ((evt: { data: unknown }) => void) | null } & Pick<
  Worker,
  "postMessage"
> = {
  onmessage: null,
  postMessage: (data: unknown, options?: Transferable[] | StructuredSerializeOptions) =>
    parentPort!.postMessage(
      data,
      (Array.isArray(options) ? options : options?.transfer) as ArrayBuffer[] | undefined,
    ),
};
parentPort!.on("message", (data) => scope.onmessage?.({ data }));
Object.assign(globalThis, { self: scope });
