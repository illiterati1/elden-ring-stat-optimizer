import type { BuildRequest, BuildResult } from "../engine/types.ts";
import { formatAttackSteps } from "../app/hitsText.ts";

/**
 * A request as the workers get it (the page's): its weapon, off hand weapon and catalyst by name,
 * looked up in the worker's own game data
 */
export type NamedRequest = BuildRequest;

/** A chunk of a list of requests to optimize (see WorkerPool) */
export interface WorkerRequest {
  /** The list's ID: a chunk is abandoned as soon as one for a newer list arrives */
  id: number;
  chunk: number;
  requests: NamedRequest[];
}

/**
 * A request the engine threw for (a bug, e.g. a weapon name it doesn't know): WorkerPool makes it
 * a not applicable result saying so, with the request's weapon
 */
export interface FailedResult {
  failed: string;
}

export interface WorkerResponse {
  chunk: number;
  results: (BuildResult | FailedResult)[];
}

/**
 * Damage per second at every level (ValueCurve dps) for the requests charted, asked for apart from
 * the results since it's only needed for a few weapons and takes a while for each
 */
export interface DpsCurveRequest {
  dpsId: number;
  requests: NamedRequest[];
}

export interface DpsCurveResponse {
  dpsId: number;
  /** Each request's, in order, if its attack's timing is known */
  curves: (Float64Array | undefined)[];
}

/**
 * What the page sends each worker first: the compiled WASM and the game data's bytes, fetched once
 * for all of them (workerPool.ts), or why they couldn't be
 */
export type EngineFilesMessage =
  | { engineFiles: { module: WebAssembly.Module; archive: Uint8Array } }
  | { engineFilesError: string };

/** Yield to incoming messages at least this often, so a newer request can cancel this one */
const yieldIntervalMs = 15;

/**
 * The Rust engine (crates/er-calc-wasm, built to WASM by `npm run wasm`), on the page's workers and
 * the MCP server's Node workers (mcp/workerScope.ts), with the game data the requests' weapon names
 * are looked up in. Its curves have a cache in the WASM instance. Requests that arrive while it
 * loads wait for it.
 */
const rustEngine = loadRustEngine();
// (logged once; each request it fails answers with the error, so the page isn't left waiting)
rustEngine.catch((error: unknown) => console.error("Loading the engine failed:", error));

/** The loaded engine, or why it couldn't be loaded */
async function getRustEngine() {
  try {
    return { rust: await rustEngine };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The WASM file's bytes, when the scope has them (Node, which can't fetch a file) */
declare const rustWasm: BufferSource | undefined;
/** public/game-data.rkyv's bytes, when the scope has them (Node) */
declare const rustGameData: Uint8Array | undefined;

let receiveEngineFiles: (message: EngineFilesMessage) => void;
/** The page's EngineFilesMessage (the first message it sends) */
const pageEngineFiles = new Promise<EngineFilesMessage>(
  (resolve) => (receiveEngineFiles = resolve),
);

async function loadRustEngine() {
  const engine = await import("../../crates/er-calc-wasm/pkg/er_calc_wasm.js");
  let files: { module: BufferSource | WebAssembly.Module; archive: Uint8Array };
  if (typeof rustWasm !== "undefined" && typeof rustGameData !== "undefined") {
    files = { module: rustWasm, archive: rustGameData };
  } else {
    const message = await pageEngineFiles;
    if ("engineFilesError" in message) throw new Error(message.engineFilesError);
    files = message.engineFiles;
  }
  await engine.default({ module_or_path: files.module });
  engine.loadGameData(files.archive);
  return engine;
}

type RustEngine = Awaited<ReturnType<typeof loadRustEngine>>;

/** Lets queued messages run without the minimum delay setTimeout has */
function yieldToMessages() {
  return new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    // (closed after, or Node keeps every channel open: the MCP server's workers run there)
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

let latestId = -1;

/**
 * optimizeBuild, or what went wrong if it throws (a bug), so the rest of the run still finishes
 */
function optimizeBuildSafely(request: NamedRequest, rust: RustEngine): BuildResult | FailedResult {
  try {
    // (Rust returns a calculation error's result itself, so this catches only what it couldn't read
    // or find)
    return rust.optimizeBuildCached(request) as BuildResult;
  } catch (error) {
    console.error(`Calculating ${request.weapon} failed:`, error);
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Optimizes each request, yielding to incoming messages now and then
 * @returns the results, or null if a newer request arrived meanwhile
 */
async function optimizeAll(id: number, requests: readonly NamedRequest[]) {
  const { rust, error } = await getRustEngine();
  if (!rust) {
    if (id !== latestId) return null;
    const failed: FailedResult = { failed: `Loading the engine failed: ${error}` };
    return requests.map(() => failed);
  }
  const results: (BuildResult | FailedResult)[] = [];
  let lastYield = performance.now();
  for (const request of requests) {
    if (performance.now() - lastYield > yieldIntervalMs) {
      await yieldToMessages();
      lastYield = performance.now();
    }
    if (id !== latestId) return null;
    const result = optimizeBuildSafely(request, rust);
    results.push(
      "failed" in result ? result : withoutAttackSteps(withoutRequestStepTimes(result, request)),
    );
  }
  return results;
}

/**
 * Sends the hits cell's text and the number of hits instead of each hit, which only the hits
 * tooltip needs: the page works out the row's when it opens (getAttackSteps), so a big run's
 * results take much less of its memory
 */
function withoutAttackSteps(result: BuildResult): BuildResult {
  if (!result.attackSteps) return result;
  const { attackSteps, ...rest } = result;
  return {
    ...rest,
    attackStepsText: formatAttackSteps(attackSteps),
    attackHitCount: attackSteps.reduce((count, step) => count + step.length, 0),
  };
}

/**
 * Leaves out a result's step times when they're the same as its request's, since the page has those
 * already (shared between requests) and copying them into every result took a lot of memory.
 * WorkerPool puts the page's copy back. Compared by value, not as the same object, so it works on
 * results that were copied (e.g. from WebAssembly).
 */
function withoutRequestStepTimes(result: BuildResult, request: NamedRequest) {
  const own = request.attack?.stepTimes;
  if (
    result.attackStepTimes === undefined ||
    own === undefined ||
    (result.attackStepTimes !== own &&
      JSON.stringify(result.attackStepTimes) !== JSON.stringify(own))
  ) {
    return result;
  }
  const { attackStepTimes: _, ...rest } = result;
  return rest;
}

/**
 * Runs the optimizer off the main thread, since exhaustive searches can take a moment. A request
 * is abandoned as soon as a newer one arrives, since its results would be out of date.
 */
async function handleRequest({ id, chunk, requests }: WorkerRequest) {
  const results = await optimizeAll(id, requests);
  if (!results) return;
  const response: WorkerResponse = { chunk, results };
  // (the curves are moved, not copied: each result's are its own)
  self.postMessage(response, {
    transfer: results.flatMap((result) =>
      "failed" in result
        ? []
        : [
            result.curve.values.buffer,
            ...(result.curve.dps ? [result.curve.dps.buffer] : []),
            ...(result.curve.path ? [result.curve.path.values.buffer] : []),
          ],
    ) as ArrayBuffer[],
  });
}

/**
 * Works out the DPS curves between the results' batches, finding each curve in the cache when the
 * results have already used it
 */
async function handleDpsRequest({ dpsId, requests }: DpsCurveRequest) {
  const { rust } = await getRustEngine();
  // (a request that throws, a bug, gets no curve, like one without a DPS, and so does every one if
  // the engine couldn't be loaded)
  const curves: (Float64Array | undefined)[] = rust
    ? (rust.dpsCurves(requests) as (Float64Array | undefined)[])
    : requests.map(() => undefined);
  const response: DpsCurveResponse = { dpsId, curves };
  self.postMessage(response, {
    transfer: curves.flatMap((curve) => (curve ? [curve.buffer] : [])) as ArrayBuffer[],
  });
}

self.onmessage = (evt: MessageEvent<WorkerRequest | DpsCurveRequest | EngineFilesMessage>) => {
  if ("engineFiles" in evt.data || "engineFilesError" in evt.data) {
    receiveEngineFiles(evt.data);
    return;
  }
  if ("dpsId" in evt.data) {
    void handleDpsRequest(evt.data);
    return;
  }
  latestId = evt.data.id;
  void handleRequest(evt.data);
};
