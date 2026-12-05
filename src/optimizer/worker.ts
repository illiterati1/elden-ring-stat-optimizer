import { getLevelScalings } from "../calculator/weapon.ts";
import { getErrorResult, optimizeBuild, type BuildRequest, type BuildResult } from "./build.ts";
import { optimizeAttributes, type OptimizeOptions } from "./optimizer.ts";
import { formatAttackSteps } from "../app/hitsText.ts";

/** A chunk of a list of requests to optimize (see WorkerPool) */
export interface WorkerRequest {
  /** The list's ID: a chunk is abandoned as soon as one for a newer list arrives */
  id: number;
  chunk: number;
  requests: BuildRequest[];
}

export interface WorkerResponse {
  chunk: number;
  results: BuildResult[];
}

/**
 * Damage per second at every level (ValueCurve dps) for the requests charted, asked for apart from
 * the results since it's only needed for a few weapons and takes a while for each
 */
export interface DpsCurveRequest {
  dpsId: number;
  requests: BuildRequest[];
}

export interface DpsCurveResponse {
  dpsId: number;
  /** Each request's, in order, if its attack's timing is known */
  curves: (Float64Array | undefined)[];
}

/** How many curves to keep. Each is a few hundred allocations, so this bounds memory use. */
const maxCachedCurves = 4000;

/** Yield to incoming messages at least this often, so a newer request can cancel this one */
const yieldIntervalMs = 15;

/**
 * Curves only depend on these options, not on the limits, so changing a limit or adding a weapon
 * doesn't recalculate the curves already found. Least recently used curves are dropped first.
 */
const curveCache = new Map<string, ReturnType<typeof optimizeAttributes>>();

export function getCacheKey({ weapon, spellBuffWeapon, ...options }: OptimizeOptions) {
  return JSON.stringify({
    // optimizeBuild adds buffs' scaling bonuses without renaming the weapon. (Its other changes
    // follow from the rest of the key: paired from whether there are hits, merged requirements from
    // offhandWeapon.)
    weapon: [weapon.name, getLevelScalings(weapon, options.upgradeLevel)],
    spellBuffWeapon: spellBuffWeapon?.name,
    ...options,
  });
}

function findCurve(options: OptimizeOptions) {
  const key = getCacheKey(options);
  let curve = curveCache.get(key);
  if (curve !== undefined) {
    curveCache.delete(key);
  } else {
    curve = optimizeAttributes(options);
    if (curveCache.size >= maxCachedCurves) {
      curveCache.delete(curveCache.keys().next().value!);
    }
  }
  curveCache.set(key, curve);
  return curve;
}

/**
 * The Rust engine (crates/er-calc-wasm, built to WASM by `npm run wasm`) instead of the TS when
 * the worker is named "rust": the page's default (`?engine=ts` for the TS), and always on the MCP
 * server's Node workers (mcp/workerScope.ts). Its curves have their own cache, in the WASM instance.
 * Loaded only then, so the TS engine's workers don't fetch it.
 */
const rustEngine = self.name === "rust" ? loadRustEngine() : undefined;

/** The WASM file's bytes, when the scope has them (Node, which can't fetch a file) */
declare const rustWasm: BufferSource | undefined;

async function loadRustEngine() {
  const engine = await import("../../crates/er-calc-wasm/pkg/er_calc_wasm.js");
  const wasm =
    typeof rustWasm !== "undefined"
      ? rustWasm
      : (await import("../../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm?url")).default;
  await engine.default({ module_or_path: wasm });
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
 * optimizeBuild, or a not applicable result saying what went wrong if it throws (a bug), so the rest
 * of the run still finishes
 */
function optimizeBuildSafely(request: BuildRequest, rust: RustEngine | undefined): BuildResult {
  try {
    // (Rust returns a calculation error's result itself, so this catches only what it couldn't read)
    return rust
      ? (rust.optimizeBuildCached(request) as BuildResult)
      : optimizeBuild(request, findCurve);
  } catch (error) {
    console.error(`Calculating ${request.weapon.name} failed:`, error);
    return getErrorResult(request, error);
  }
}

/**
 * Optimizes each request, yielding to incoming messages now and then
 * @returns the results, or null if a newer request arrived meanwhile
 */
async function optimizeAll(id: number, requests: readonly BuildRequest[]) {
  const rust = await rustEngine;
  const results: BuildResult[] = [];
  let lastYield = performance.now();
  for (const request of requests) {
    if (performance.now() - lastYield > yieldIntervalMs) {
      await yieldToMessages();
      lastYield = performance.now();
    }
    if (id !== latestId) return null;
    results.push(
      withoutAttackSteps(withoutRequestStepTimes(optimizeBuildSafely(request, rust), request)),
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
function withoutRequestStepTimes(result: BuildResult, request: BuildRequest) {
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
    transfer: results.flatMap(({ curve }) =>
      curve.dps ? [curve.values.buffer, curve.dps.buffer] : [curve.values.buffer],
    ) as ArrayBuffer[],
  });
}

/**
 * Works out the DPS curves between the results' batches, finding each curve in the cache when the
 * results have already used it
 */
async function handleDpsRequest({ dpsId, requests }: DpsCurveRequest) {
  const rust = await rustEngine;
  // A request that throws (a bug) gets no curve, like one without a DPS
  const curves: (Float64Array | undefined)[] = rust
    ? (rust.dpsCurves(requests) as (Float64Array | undefined)[])
    : requests.map((request) => {
        try {
          return optimizeBuild({ ...request, fast: false, dpsCurve: true }, findCurve).curve.dps;
        } catch (error) {
          console.error(`Calculating ${request.weapon.name}'s DPS curve failed:`, error);
          return undefined;
        }
      });
  const response: DpsCurveResponse = { dpsId, curves };
  self.postMessage(response, {
    transfer: curves.flatMap((curve) => (curve ? [curve.buffer] : [])) as ArrayBuffer[],
  });
}

self.onmessage = (evt: MessageEvent<WorkerRequest | DpsCurveRequest>) => {
  if ("dpsId" in evt.data) {
    void handleDpsRequest(evt.data);
    return;
  }
  latestId = evt.data.id;
  void handleRequest(evt.data);
};
