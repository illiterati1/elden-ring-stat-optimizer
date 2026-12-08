/**
 * The web worker global scope src/optimizer/worker.ts answers through (self.onmessage and
 * self.postMessage), on a Node worker thread. Imported before it, so it's there when it runs.
 * Named "rust" like the page's workers, with the WASM file's bytes as rustWasm and the game data's
 * (game-data.rkyv, which the requests' weapon names are looked up in) as rustGameData, since Node
 * can't fetch a file: both copied next to the worker by vite.config.ts.
 */
import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { gameDataFiles } from "./gameDataFiles.ts";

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
  rustGameData: readFileSync(new URL(`./data/${gameDataFiles.archive}`, import.meta.url)),
});
