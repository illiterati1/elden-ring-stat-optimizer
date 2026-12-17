import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { optimizeBuildNamed } from "../src/engine/engine.ts";
import WorkerPool, { getAttackSteps, type OptimizerWorker } from "../src/app/workerPool.ts";
import type { EngineFilesMessage, WorkerRequest } from "../src/optimizer/worker.ts";
import { formatAttackSteps } from "../src/app/hitsText.ts";
import { createServerTools, loadGameData, McpHost } from "./host.ts";

const data = loadGameData(
  new URL("../public/", import.meta.url),
  new URL("../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm", import.meta.url),
);

/** The optimizer's worker, on this thread (with the game data loadGameData gave the WASM) */
function createWorker(): OptimizerWorker {
  const worker: OptimizerWorker = {
    onmessage: null,
    postMessage: (message) => {
      const { chunk, requests } = message as WorkerRequest;
      const results = requests.map((request) => optimizeBuildNamed(request));
      const data = { chunk, results };
      setTimeout(() => worker.onmessage?.({ data } as MessageEvent));
    },
    terminate: () => {},
  };
  return worker;
}

function setUp() {
  const host = new McpHost(data, createWorker);
  const tools = createServerTools(host);
  const call = (name: string, input: Record<string, unknown> = {}, signal?: AbortSignal) =>
    tools.find((tool) => tool.name === name)!.execute(input, { signal }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  return { host, tools, call };
}

describe("MCP server", () => {
  it("has the WebMCP tools but the view's, and the damage calculator", () => {
    const { tools, call } = setUp();
    const names = tools.map(({ name }) => name);
    expect(names).not.toContain("set_view");
    expect(names).toContain("calculate_damage");
    return expect(call("get_state")).resolves.not.toHaveProperty("view");
  });

  it("optimizes the scenario's weapons, sorted like the table", async () => {
    const { call } = setUp();
    await call("set_scenario", {
      scenario: { weapons: ["Uchigatana", "Moonveil"], affinities: ["Keen", "Unique"] },
    });
    const { total, rows } = await call("optimize", { metrics: ["value"] });
    expect(total).toBe(2);
    expect(rows.map(({ name }: { name: string }) => name).sort()).toEqual([
      "Keen Uchigatana +25 · R1",
      "Moonveil +10 · R1",
    ]);
    expect(rows[0].value).toBeGreaterThan(rows[1].value);
    await call("set_scenario", { scenario: { reverse: true } });
    expect((await call("optimize")).rows.map(({ key }: { key: string }) => key)).toEqual(
      rows.map(({ key }: { key: string }) => key).reverse(),
    );
    expect(Object.keys(rows[0])).toEqual(["name", "key", "value"]);
  });

  it("answers with the latest settings when they change while it optimizes", async () => {
    const { call } = setUp();
    const first = call("optimize");
    await call("set_scenario", { scenario: { weapons: ["Moonveil"] } });
    const second = call("optimize");
    const [a, b] = await Promise.all([first, second]);
    expect(a.rows.map(({ weapon }: { weapon: string }) => weapon)).toEqual(["Moonveil"]);
    expect(b).toEqual(a);
  });

  it("stops waiting when the call is cancelled", async () => {
    const { call } = setUp();
    const controller = new AbortController();
    const optimizing = call("optimize", {}, controller.signal);
    controller.abort(new Error("Cancelled"));
    await expect(optimizing).rejects.toThrow("Cancelled");
  });

  it("calculates a weapon's damage with the stats given, as explain_damage does its row", async () => {
    const { call } = setUp();
    const stats = { str: 20, dex: 40, arc: 30 };
    await call("set_scenario", { scenario: { weapons: ["Uchigatana"], affinities: ["Blood"] } });
    const [row] = (await call("optimize")).rows;
    const explained = await call("explain_damage", { row: row.name, stats });
    const { rows } = await call("calculate_damage", {
      weapon: "Uchigatana",
      affinity: "Blood",
      stats: { ...row.stats, ...stats },
    });
    expect(rows).toEqual([explained]);
    expect(rows[0].damageTypes.map(({ type }: { type: string }) => type)).toEqual(["Physical"]);
  });

  it("calculates a weapon's own skill, and says what it couldn't read", async () => {
    const { call } = setUp();
    const { rows } = await call("calculate_damage", {
      weapon: "moonveil",
      ashOfWar: "Fixed skills",
      grip: "2h",
    });
    expect(rows.map(({ name }: { name: string }) => name)).toEqual([
      "Moonveil +10 · Transient Moonlight (R1)",
      "Moonveil +10 · Transient Moonlight (R2)",
    ]);
    await expect(call("calculate_damage", { weapon: "Nope" })).rejects.toThrow(
      "Unknown weapon: Nope",
    );
  });
});

describe("the optimizer's worker", () => {
  it("sends each row's hits as text, and the page works them out again the same", async () => {
    // The worker module itself, answering on this thread through a stand-in for its global scope
    const worker: OptimizerWorker = {
      onmessage: null,
      postMessage: (message) =>
        setTimeout(() => scope.onmessage?.({ data: structuredClone(message) })),
      terminate: () => {},
    };
    const scope = {
      onmessage: null as ((evt: { data: unknown }) => void) | null,
      postMessage: (data: unknown) =>
        setTimeout(() => worker.onmessage?.({ data: structuredClone(data) } as MessageEvent)),
    };
    // (the WASM's and the game data's bytes, as mcp/workerScope.ts gives them)
    const rustWasm = readFileSync(
      new URL("../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm", import.meta.url),
    );
    const rustGameData = readFileSync(new URL("../public/game-data.rkyv", import.meta.url));
    Object.assign(globalThis, { self: scope, rustWasm, rustGameData });
    try {
      await import("../src/optimizer/worker.ts");
      const host = new McpHost(data, createWorker);
      const requests = host.getRequests({
        selectedWeapons: ["Uchigatana", "Spread Crossbow", "Bloodhound's Fang"],
        affinityIds: [0, 7],
        attacks: ["R1", "Jumping R2"],
        ashesOfWar: [],
      });
      expect(requests.length).toBeGreaterThan(4);
      const results = await new WorkerPool(1, () => worker).optimize(1, requests);
      results.forEach((result, i) => {
        const { attackSteps } = optimizeBuildNamed(requests[i]);
        expect(result.attackSteps).toBeUndefined();
        expect(result.attackStepsText).toBe(attackSteps && formatAttackSteps(attackSteps));
        expect(result.attackHitCount).toBe(attackSteps?.flat().length);
        // (the page's also have each hit's damage by type, which the worker's don't)
        const { attackSteps: withTypes } = optimizeBuildNamed({
          ...requests[i],
          attributes: result.attributes,
          fixedAttributes: true,
          damageByType: true,
          dpsCurve: false,
        });
        expect(getAttackSteps(result)).toEqual(withTypes);
        expect((withTypes ?? []).flat().every((hit) => hit.damageByType)).toBe(true);
        expect((attackSteps ?? []).flat().some((hit) => hit.damageByType)).toBe(false);
        // (once worked out, kept)
        expect(getAttackSteps(result)).toBe(getAttackSteps(result));
      });
      expect(results.some((result) => result.attackHitCount! > 1)).toBe(true);
    } finally {
      delete (globalThis as { self?: unknown }).self;
      delete (globalThis as { rustGameData?: unknown }).rustGameData;
    }
  });

  it("answers requests that arrive before the page's engine files, once they have", async () => {
    vi.resetModules();
    const worker: OptimizerWorker = {
      onmessage: null,
      postMessage: (message) => setTimeout(() => scope.onmessage?.({ data: message })),
      terminate: () => {},
    };
    const scope = {
      onmessage: null as ((evt: { data: unknown }) => void) | null,
      postMessage: (data: unknown) =>
        setTimeout(() => worker.onmessage?.({ data } as MessageEvent)),
    };
    // (the page's worker has no rustWasm or rustGameData: the page sends the files, here late)
    const module = await WebAssembly.compile(
      readFileSync(new URL("../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm", import.meta.url)),
    );
    const archive = new Uint8Array(
      readFileSync(new URL("../public/game-data.rkyv", import.meta.url)),
    );
    const fetched: string[] = [];
    vi.stubGlobal("self", scope);
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response("not fetched by the worker", { status: 500 });
    });
    try {
      await import("../src/optimizer/worker.ts");
      const host = new McpHost(data, createWorker);
      const requests = host.getRequests({
        selectedWeapons: ["Uchigatana"],
        affinityIds: [0],
        attacks: ["R1"],
        ashesOfWar: [],
      });
      expect(requests.length).toBeGreaterThan(0);
      let answered = false;
      const results = new WorkerPool(1, () => worker).optimize(1, requests).then((results) => {
        answered = true;
        return results;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(answered).toBe(false);
      const message: EngineFilesMessage = { engineFiles: { module, archive } };
      scope.onmessage?.({ data: message });
      const expected = requests.map((request) => optimizeBuildNamed(request).finalValue);
      expect((await results).map((result) => result.finalValue)).toEqual(expected);
      expect(fetched).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("answers with the error when the page couldn't get the engine files", async () => {
    vi.resetModules();
    const worker: OptimizerWorker = {
      onmessage: null,
      postMessage: (message) => setTimeout(() => scope.onmessage?.({ data: message })),
      terminate: () => {},
    };
    const scope = {
      onmessage: null as ((evt: { data: unknown }) => void) | null,
      postMessage: (data: unknown) =>
        setTimeout(() => worker.onmessage?.({ data } as MessageEvent)),
    };
    vi.stubGlobal("self", scope);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await import("../src/optimizer/worker.ts");
      const requests = new McpHost(data, createWorker).getRequests({
        selectedWeapons: ["Uchigatana"],
        affinityIds: [0],
        attacks: ["R1"],
        ashesOfWar: [],
      });
      const pool = new WorkerPool(1, () => worker);
      // (what the page sends when its fetch fails)
      const message: EngineFilesMessage = { engineFilesError: "game-data.rkyv: 404 Not Found" };
      scope.onmessage?.({ data: message });
      const results = await pool.optimize(1, requests);
      expect(results.map((result) => [result.applicable, result.unavailableReason])).toEqual(
        requests.map(() => [
          false,
          "Calculation error: Loading the engine failed: game-data.rkyv: 404 Not Found",
        ]),
      );
      expect(await pool.dpsCurves(requests)).toEqual(requests.map(() => undefined));
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
