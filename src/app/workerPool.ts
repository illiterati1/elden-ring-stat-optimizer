import * as engine from "../engine/engine.ts";
import type { AttackResultHit, BuildRequest, BuildResult } from "../engine/types.ts";
import type {
  DpsCurveRequest,
  DpsCurveResponse,
  EngineFilesMessage,
  WorkerRequest,
  WorkerResponse,
} from "../optimizer/worker.ts";
import { sortResults } from "./results.ts";
import { fetchGameData } from "./gameDataUrl.ts";
import type { SortBy } from "./useAppState.ts";

/** Only the first results by a sort column are wanted, as the table sorts them */
export interface TopN {
  count: number;
  sortBy: SortBy;
  reverse: boolean;
  /** Sort by per second values (see sortResults) */
  perSecond: boolean;
}

/**
 * How far the latest run has got: requests answered out of all of them. With top N, every request
 * is ranked in fast mode first, then only the top ones calculated at every level.
 */
export interface RunProgress {
  phase: "ranking" | "calculating";
  done: number;
  total: number;
}

/** How many workers to use: one per core but one (for the page), within reason */
export function getDefaultPoolSize() {
  const cores = typeof navigator === "undefined" ? 1 : navigator.hardwareConcurrency ?? 1;
  return Math.max(1, Math.min(cores - 1, 8));
}

/** What WorkerPool uses of a worker running src/optimizer/worker.ts */
export interface OptimizerWorker {
  onmessage: ((evt: MessageEvent<WorkerResponse | DpsCurveResponse>) => void) | null;
  postMessage(message: WorkerRequest | DpsCurveRequest): void;
  terminate(): void;
}

/**
 * (The name "rust" tells the worker it's the page's, which runs the Rust engine like the MCP
 * server's.)
 */
function createWebWorker(): OptimizerWorker {
  const worker = new Worker(new URL("../optimizer/worker.ts", import.meta.url), {
    type: "module",
    name: "rust",
  });
  // The WASM and game data, fetched once for the page and every worker (requests sent before they
  // arrive wait for them in the worker)
  const send = (message: EngineFilesMessage) => worker.postMessage(message);
  Promise.all([engine.compileEngine(), fetchGameData()]).then(
    ([module, archive]) => send({ engineFiles: { module, archive } }),
    (error: unknown) =>
      send({ engineFilesError: error instanceof Error ? error.message : String(error) }),
  );
  return worker;
}

/**
 * The result for a request the engine threw for (a bug, e.g. a weapon name it doesn't know): not
 * applicable, saying what went wrong, with the request's weapon if the engine has it
 */
function getFailedResult(request: BuildRequest, error: string): BuildResult {
  if (engine.isEngineDataLoaded()) {
    try {
      return engine.getErrorResult(request, error);
    } catch {
      // (a weapon name it doesn't know, or a request it can't read: the result without the weapon)
    }
  }
  const { startLevel, attributes, skillVariant, row } = request;
  return {
    weaponName: request.weapon,
    ...(skillVariant && { skillVariant }),
    ...(row && { row }),
    url: null,
    applicable: false,
    unavailableReason: `Calculation error: ${error}`,
    exact: true,
    startValue: 0,
    finalValue: 0,
    curve: { startLevel, values: new Float64Array(0) },
    finalLevel: startLevel,
    levels: 0,
    runes: 0,
    reason: "maxedOut",
    attributes,
    effectiveAttributes: attributes,
    ineffectiveAttributes: [],
    requirements: {},
    scaling: {},
    statusBuildup: {},
    breakdown: [],
  };
}

/** The request each result from a worker is for (the page's own, with every upgrade level) */
const resultRequests = new WeakMap<BuildResult, BuildRequest>();
/** Each result's hits once worked out (see getAttackSteps) */
const resultSteps = new WeakMap<BuildResult, AttackResultHit[][] | undefined>();

/**
 * A result's attackSteps, which the workers leave out: worked out again on the page from its
 * request with its final stats (fixed, as the result's stats are), and kept for the next time.
 * Most take well under a millisecond.
 */
export function getAttackSteps(result: BuildResult) {
  if (result.attackSteps || !resultRequests.has(result)) return result.attackSteps;
  if (!resultSteps.has(result)) {
    const request = resultRequests.get(result)!;
    // (by the Rust engine on this thread, which the page and MCP server load before building
    // requests)
    const { attackSteps } = engine.optimizeBuildNamed({
      ...request,
      attributes: result.attributes,
      fixedAttributes: true,
      damageByType: true,
      dpsCurve: false,
    });
    resultSteps.set(result, attackSteps);
  }
  return resultSteps.get(result);
}

/** How many chunks each worker is sent ahead, so it doesn't wait between them */
const chunksAhead = 2;

/** A string hash (FNV-1a) */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * True if fast mode finds the same final allocation as optimizing every level, so it ranks
 * results the same way: fast mode only applies the level and rune limits
 */
function fastModeRanksExactly(request: BuildRequest) {
  // (fast mode has no no-respec path, so it ranks by the best stats)
  if (request.noRespec) return false;
  const {
    minGainPerLevel,
    minRelativeGainPerLevel,
    targetValue,
    targetPotential,
    minPotentialPerRemainingLevel,
  } = request.limits;
  return (
    minGainPerLevel == null &&
    minRelativeGainPerLevel == null &&
    targetValue == null &&
    targetPotential == null &&
    minPotentialPerRemainingLevel == null
  );
}

/** One list of requests being optimized */
interface Batch {
  id: number;
  requests: readonly BuildRequest[];
  /** The indexes of the requests waiting for each worker, which works from the front */
  queues: number[][];
  chunkSize: number;
  /** How many chunks each worker has been sent and hasn't answered */
  inFlight: number[];
  results: BuildResult[];
  remaining: number;
  phase: RunProgress["phase"];
  resolve: (results: BuildResult[]) => void;
}

interface PendingDps {
  shardIndexes: number[][];
  curves: (Float64Array | undefined)[];
  remaining: number;
  resolve: (curves: (Float64Array | undefined)[]) => void;
}

/**
 * Optimizer workers that share out each request list. Each weapon has a home worker that its
 * requests go to, so its curves are found in that worker's cache next time (for results or DPS
 * curves). A worker that runs out of requests takes some from the worker with the most left, and
 * becomes their weapons' home, so the slowest weapons don't hold everything up.
 */
export default class WorkerPool {
  private readonly workers: OptimizerWorker[];
  /** The worker whose cache each weapon's curves are in (by weapon name) */
  private readonly homes = new Map<string, number>();
  private batch: Batch | undefined;
  /** The batch and request indexes of each chunk sent and not answered yet */
  private readonly chunks = new Map<number, { batch: Batch; indexes: number[] }>();
  private nextChunk = 0;
  private readonly pendingDps = new Map<number, PendingDps>();
  private nextDpsId = 0;
  /** Called whenever the latest run gets further (from the start of each pass) */
  onProgress: ((progress: RunProgress) => void) | undefined;

  /**
   * @param createWorker starts an optimizer worker (src/optimizer/worker.ts): a web worker, or the
   * MCP server's Node one
   */
  constructor(size: number, createWorker: () => OptimizerWorker = createWebWorker) {
    this.workers = Array.from({ length: size }, (_, shard) => {
      const worker = createWorker();
      worker.onmessage = (evt) => {
        if ("dpsId" in evt.data) {
          this.handleDpsResponse(shard, evt.data);
        } else {
          this.handleResponse(shard, evt.data);
        }
      };
      return worker;
    });
  }

  terminate() {
    this.workers.forEach((worker) => worker.terminate());
  }

  private homeOf(request: BuildRequest) {
    const name = request.weapon;
    let home = this.homes.get(name);
    if (home === undefined) {
      home = hash(name) % this.workers.length;
      this.homes.set(name, home);
    }
    return home;
  }

  /**
   * Optimizes the requests. A newer call abandons this one, whose promise then never settles.
   * @returns the results in the same order as the requests, or with top N, the first applicable
   * results by its sort column
   */
  async optimize(id: number, requests: readonly BuildRequest[], topN?: TopN) {
    if (!topN) return this.run(id, requests);
    // Fast mode finds the top N, then only those are optimized at every level (for the chart). If
    // fast mode wouldn't rank them the same way, or they're all in fast mode already, every
    // request is optimized and the top N taken from those.
    const twoPass =
      requests.some((request) => !request.fast) && requests.every(fastModeRanksExactly);
    if (!twoPass) return this.getTop(await this.run(id, requests), topN);
    const fastResults = await this.run(
      id,
      requests.map((request) => ({ ...request, fast: true })),
      "ranking",
    );
    const indexes = new Map(fastResults.map((result, i) => [result, i]));
    return this.run(
      id,
      this.getTop(fastResults, topN).map((result) => requests[indexes.get(result)!]),
    );
  }

  /** @returns the first applicable results by the sort column */
  private getTop(results: BuildResult[], { count, sortBy, reverse, perSecond }: TopN) {
    return sortResults(results, sortBy, reverse, perSecond)
      .filter((result) => result.applicable)
      .slice(0, count);
  }

  /** Optimizes the requests, abandoning any batch still going */
  private run(
    id: number,
    requests: readonly BuildRequest[],
    phase: RunProgress["phase"] = "calculating",
  ) {
    return new Promise<BuildResult[]>((resolve) => {
      this.chunks.clear();
      if (requests.length === 0) {
        this.batch = undefined;
        resolve([]);
        return;
      }
      const queues: number[][] = this.workers.map(() => []);
      requests.forEach((request, i) => queues[this.homeOf(request)].push(i));
      const batch: Batch = {
        id,
        requests,
        queues,
        // Small enough to share out evenly, big enough that messages don't add much
        chunkSize: Math.max(1, Math.min(16, Math.ceil(requests.length / this.workers.length / 8))),
        inFlight: this.workers.map(() => 0),
        results: [],
        remaining: requests.length,
        phase,
        resolve,
      };
      this.batch = batch;
      this.reportProgress(batch);
      this.workers.forEach((_, shard) => this.sendChunks(batch, shard));
    });
  }

  /** Sends a worker chunks of requests until it has enough ahead, or there are none left */
  private sendChunks(batch: Batch, shard: number) {
    while (batch.inFlight[shard] < chunksAhead) {
      let indexes = batch.queues[shard].splice(0, batch.chunkSize);
      if (indexes.length === 0) {
        // Take from the end of the longest queue, where its own worker won't get to soon
        const longest = batch.queues.reduce(
          (best, queue, i) => (queue.length > batch.queues[best].length ? i : best),
          0,
        );
        indexes = batch.queues[longest].splice(-batch.chunkSize);
        if (indexes.length === 0) return;
        indexes.forEach((i) => this.homes.set(batch.requests[i].weapon, shard));
      }
      const chunk = ++this.nextChunk;
      this.chunks.set(chunk, { batch, indexes });
      batch.inFlight[shard]++;
      const message: WorkerRequest = {
        id: batch.id,
        chunk,
        requests: indexes.map((i) => batch.requests[i]),
      };
      this.workers[shard].postMessage(message);
    }
  }

  private handleResponse(shard: number, { chunk, results }: WorkerResponse) {
    const sent = this.chunks.get(chunk);
    if (!sent || sent.batch !== this.batch) return;
    this.chunks.delete(chunk);
    const { batch, indexes } = sent;
    indexes.forEach((index, i) => {
      const sentResult = results[i];
      const result =
        "failed" in sentResult
          ? getFailedResult(batch.requests[index], sentResult.failed)
          : sentResult;
      // The worker leaves out step times that are the request's own (see withoutRequestStepTimes)
      const stepTimes = batch.requests[index].attack?.stepTimes;
      if (stepTimes && result.applicable && !("attackStepTimes" in result)) {
        result.attackStepTimes = stepTimes;
      }
      batch.results[index] = result;
      resultRequests.set(result, batch.requests[index]);
    });
    batch.inFlight[shard]--;
    batch.remaining -= indexes.length;
    this.reportProgress(batch);
    if (batch.remaining === 0) {
      this.batch = undefined;
      batch.resolve(batch.results);
      return;
    }
    this.sendChunks(batch, shard);
  }

  private reportProgress({ phase, requests, remaining }: Batch) {
    this.onProgress?.({ phase, done: requests.length - remaining, total: requests.length });
  }

  /**
   * Damage per second at every level for some requests (see DpsCurveRequest), worked out by each
   * weapon's home worker between the results' chunks
   * @returns each request's curve, in the same order
   */
  dpsCurves(requests: readonly BuildRequest[]) {
    return new Promise<(Float64Array | undefined)[]>((resolve) => {
      const dpsId = ++this.nextDpsId;
      const shardIndexes: number[][] = this.workers.map(() => []);
      requests.forEach((request, i) => shardIndexes[this.homeOf(request)].push(i));
      const shards = shardIndexes.flatMap((indexes, shard) => (indexes.length ? [shard] : []));
      if (shards.length === 0) {
        resolve([]);
        return;
      }
      this.pendingDps.set(dpsId, { shardIndexes, curves: [], remaining: shards.length, resolve });
      for (const shard of shards) {
        const message: DpsCurveRequest = {
          dpsId,
          requests: shardIndexes[shard].map((i) => requests[i]),
        };
        this.workers[shard].postMessage(message);
      }
    });
  }

  private handleDpsResponse(shard: number, { dpsId, curves }: DpsCurveResponse) {
    const pending = this.pendingDps.get(dpsId);
    if (!pending) return;
    curves.forEach((curve, i) => (pending.curves[pending.shardIndexes[shard][i]] = curve));
    if (--pending.remaining > 0) return;
    this.pendingDps.delete(dpsId);
    pending.resolve(pending.curves);
  }
}

/**
 * A worker of its own, from the first call, which works out request lists one at a time (in a
 * pool, a newer list would abandon the one before)
 */
export function createSerialEvaluator(createWorker?: () => OptimizerWorker) {
  let pool: WorkerPool | undefined;
  let evaluating = Promise.resolve<unknown>(undefined);
  let evaluateId = 0;
  return {
    evaluate(requests: readonly BuildRequest[]): Promise<BuildResult[]> {
      const results = evaluating.then(() => {
        pool ??= new WorkerPool(1, createWorker);
        return pool.optimize(++evaluateId, requests);
      });
      evaluating = results.catch(() => undefined);
      return results;
    },
    terminate() {
      pool?.terminate();
      pool = undefined;
    },
  };
}
