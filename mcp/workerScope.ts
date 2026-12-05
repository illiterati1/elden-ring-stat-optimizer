/**
 * The web worker global scope src/optimizer/worker.ts answers through (self.onmessage and
 * self.postMessage), on a Node worker thread. Imported before it, so it's there when it runs.
 * Named "rust" so it runs the Rust engine, with the WASM file's bytes (copied next to the worker by
 * vite.config.ts) as rustWasm, since Node can't fetch a file.
 */
import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";

const scope: { name: string; onmessage: ((evt: { data: unknown }) => void) | null } & Pick<
  Worker,
  "postMessage"
> = {
  name: "rust",
  onmessage: null,
  postMessage: (data: unknown, options?: Transferable[] | StructuredSerializeOptions) =>
    parentPort!.postMessage(
      data,
      (Array.isArray(options) ? options : options?.transfer) as ArrayBuffer[] | undefined,
    ),
};
parentPort!.on("message", (data) => scope.onmessage?.({ data }));
Object.assign(globalThis, {
  self: scope,
  rustWasm: readFileSync(new URL("./er_calc_wasm_bg.wasm", import.meta.url)),
});
