/**
 * What the MCP server's tools work with: the scenario's settings, held in memory, with the
 * optimizer's results worked out on Node workers when asked for (the page's job in WebMCP)
 */
import { readFileSync } from "node:fs";
import type { Weapon } from "../src/calculator/weapon.ts";
import type { BuildRequest, BuildResult } from "../src/optimizer/build.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import type { GameData } from "../src/app/appRequests.ts";
import {
  loadRustRequestsSync,
  RustRequestBuilder,
} from "../src/app/rustRequests.ts";
import {
  getStatusTypesBuiltUp,
  getTableResults,
  getTableSort,
  isSortHidden,
} from "../src/app/results.ts";
import {
  fromScenario,
  mergeSettings,
  pickValid,
  scenarioSchema,
  toScenario,
  type Scenario,
} from "../src/app/scenario.ts";
import { defaultAppState, statusSortBy, type AppState } from "../src/app/useAppState.ts";
import { affinityOptions } from "../src/app/uiUtils.ts";
import {
  createTools,
  describeDamage,
  readStats,
  statsSchema,
  type ModelContextTool,
  type WebMcpHost,
  type WebMcpPage,
} from "../src/app/webMcp.ts";
import { expandMovesets } from "../src/app/useMovesets.ts";
import { withAssumedStats } from "../src/app/weaponRequests.ts";
import { gameDataFiles } from "./gameDataFiles.ts";
import WorkerPool, {
  createSerialEvaluator,
  getDefaultPoolSize,
  type OptimizerWorker,
} from "../src/app/workerPool.ts";

/**
 * @returns the game data the page loads, read from its public folder or a copy of it; the Rust
 * engine on this thread gets the same data from game-data.rkyv there, to build the requests
 * @param wasmFile the Rust engine's WASM file (next to the built server, or crates/er-calc-wasm/pkg)
 */
export function loadGameData(folder: URL, wasmFile: URL): GameData {
  const read = (file: string) => readFileSync(new URL(file, folder), "utf8");
  const texts = {
    regulation: read(gameDataFiles.weapons),
    movesets: read(gameDataFiles.movesets),
    buffs: read(gameDataFiles.buffs),
    ammo: read(gameDataFiles.ammo),
    ashes: read(gameDataFiles.ashes),
    buffable: read(gameDataFiles.buffable),
    enemies: read(gameDataFiles.enemyAreas),
  };
  loadRustRequestsSync(readFileSync(new URL(gameDataFiles.archive, folder)), readFileSync(wasmFile));
  return {
    weapons: decodeRegulationData(JSON.parse(texts.regulation)),
    buffs: JSON.parse(texts.buffs).buffs,
    ammo: JSON.parse(texts.ammo),
    ashes: JSON.parse(texts.ashes),
    enemyAreas: JSON.parse(texts.enemies).areas,
    movesets: expandMovesets(JSON.parse(texts.movesets)),
    buffable: JSON.parse(texts.buffable),
  };
}

/**
 * @returns the requests for the settings, built by the Rust engine (as the page's), with the game
 * data's weapons (TS getAppRequests)
 */
function buildRequests(state: AppState, weaponsByName: ReadonlyMap<string, Weapon>) {
  const builder = new RustRequestBuilder(state);
  try {
    return builder.appRequests(weaponsByName);
  } finally {
    builder.free();
  }
}

/** The settings, and what's worked out from them */
interface Settings {
  state: AppState;
  requests: BuildRequest[];
  plan: AppState["stats"];
  /** Values per second (DPS shown): spell scaling has none */
  perSecond: boolean;
}

/** A run of the optimizer, for some settings */
interface Run {
  settings: Settings;
  /** Settles once it's done, or another run has taken its place */
  done: Promise<void>;
  /** Settles it when another run takes its place (whose workers abandon it) */
  supersede(): void;
}

export class McpHost implements WebMcpHost {
  private settings: Settings;
  private results: BuildResult[] = [];
  private resultSettings: Settings | undefined;
  private run: Run | undefined;
  private runId = 0;
  private pool: WorkerPool | undefined;
  private readonly evaluator: ReturnType<typeof createSerialEvaluator>;
  private readonly weaponsByName: ReadonlyMap<string, Weapon>;

  /** @param data loadGameData's (which loads the Rust engine's game data too) */
  constructor(readonly data: GameData, private readonly createWorker: () => OptimizerWorker) {
    this.weaponsByName = new Map(data.weapons.map((weapon) => [weapon.name, weapon]));
    this.evaluator = createSerialEvaluator(createWorker);
    this.settings = this.getSettings(defaultAppState);
  }

  private getSettings(state: AppState): Settings {
    const { requests, plan } = buildRequests(state, this.weaponsByName);
    return {
      state,
      requests,
      plan,
      perSecond: state.showDps && state.objective !== "spellScaling",
    };
  }

  page(): WebMcpPage {
    const { state, requests, plan, perSecond } = this.settings;
    const current = this.resultSettings === this.settings;
    return {
      appState: state,
      data: this.data,
      requests,
      results: current ? this.results : [],
      resultsCurrent: current,
      plan,
      perSecond,
    };
  }

  async update(settings: Partial<AppState>) {
    const state = { ...this.settings.state, ...settings };
    // (the same settings keep their results)
    if (JSON.stringify(state) !== JSON.stringify(this.settings.state)) {
      this.settings = this.getSettings(state);
    }
  }

  async waitForResults(signal?: AbortSignal) {
    while (this.resultSettings !== this.settings) {
      signal?.throwIfAborted();
      if (this.run?.settings !== this.settings) this.startRun();
      const { done } = this.run!;
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal!.reason);
        signal?.addEventListener("abort", abort, { once: true });
        void done.then(() => {
          signal?.removeEventListener("abort", abort);
          resolve();
        });
      });
    }
    return this.page();
  }

  /** Optimizes the requests, sorted like the table, with top N */
  private startRun() {
    this.run?.supersede();
    const { settings } = this;
    const { state, requests, perSecond } = settings;
    const id = ++this.runId;
    // Every column is there to sort by, but a status nothing builds up
    const shown = {
      sortBy: state.sortBy,
      showStance: true,
      showStamina: true,
      showDamagePerStamina: true,
      showStancePerStamina: true,
      showPotential: true,
    };
    const { topN } = state.weaponFilters;
    const workerTopN = topN.enabled
      ? {
          count: Math.max(topN.value, 1),
          ...getTableSort(
            state,
            isSortHidden(shown, () => true),
            perSecond,
          ),
        }
      : undefined;
    this.pool ??= new WorkerPool(getDefaultPoolSize(), this.createWorker);
    let supersede = () => {};
    const done = new Promise<void>((resolve) => {
      supersede = resolve;
      void this.pool!.optimize(id, requests, workerTopN).then((results) => {
        if (id !== this.runId) return;
        // (as the table: a status column is shown if an applicable result builds it up)
        const builtUp = [...getStatusTypesBuiltUp(results)];
        const hidden = isSortHidden(shown, (sortBy) =>
          builtUp.some((statusType) => statusSortBy(statusType) === sortBy),
        );
        this.results = getTableResults(results, getTableSort(state, hidden, perSecond), topN);
        this.resultSettings = settings;
        this.run = undefined;
        resolve();
      });
    });
    this.run = { settings, done, supersede };
  }

  evaluate(requests: readonly BuildRequest[]) {
    return this.evaluator.evaluate(requests);
  }

  terminate() {
    this.pool?.terminate();
    this.evaluator.terminate();
  }

  /** @returns the rows for these settings, over the current ones (for calculate_damage) */
  getRequests(settings: Partial<AppState>) {
    return buildRequests({ ...this.settings.state, ...settings }, this.weaponsByName).requests;
  }
}

const affinityName = (id: number) => affinityOptions.get(id)!.text;

/**
 * The damage calculator: one weapon's attack with the scenario's other settings (buffs, enemy and
 * the rest), worked out with the stats given rather than optimized
 */
function calculateDamageTool(host: McpHost): ModelContextTool {
  return {
    name: "calculate_damage",
    title: "Calculate damage",
    description:
      "Works out one weapon's attack or skill with the given stats (not optimized), with the " +
      "scenario's buffs, enemy and other settings, broken down by damage type: base attack " +
      "power, what each stat adds, buffs', the total attack power, and the damage after the " +
      "enemy's defenses. One row for each version of a fixed skill that has several.",
    inputSchema: {
      type: "object",
      properties: {
        weapon: { type: "string", description: "The weapon's base name, as list_weapons has it" },
        affinity: {
          enum: [...affinityOptions.values()].map(({ text }) => text),
          description: "Standard, or the weapon's own (unique) affinity, if left out",
        },
        upgradeLevel: {
          type: "integer",
          minimum: 0,
          maximum: 25,
          description: "On the +25 scale (+10 somber weapons' are worked out from it); default 25",
        },
        grip: { enum: ["1h", "2h"], description: "Default 1h" },
        attack: {
          type: "string",
          description: "An attack, as set_scenario's attacks take it (default R1)",
        },
        ashOfWar: {
          type: "string",
          description:
            "A skill instead of an attack, as set_scenario's ashesOfWar take it (Fixed skills " +
            "for the weapon's own unchangeable skill)",
        },
        ammo: { type: "string", description: "For a bow or crossbow, its arrows or bolts" },
        stats: { ...statsSchema, description: "Missing ones are the scenario's planned stats" },
      },
      required: ["weapon"],
    },
    annotations: { readOnlyHint: true },
    execute: async ({ weapon, affinity, upgradeLevel, grip, attack, ashOfWar, ammo, stats }) => {
      const errors: string[] = [];
      const input = {
        weapons: [weapon],
        weaponTypes: [],
        affinities: affinity === undefined ? [affinityName(0), affinityName(-1)] : [affinity],
        upgradeLevels: [upgradeLevel ?? 25],
        grips: [grip ?? "1h"],
        attacks: ashOfWar === undefined ? [attack ?? "R1"] : [],
        ashesOfWar: ashOfWar === undefined ? [] : [ashOfWar],
        ...(ammo !== undefined && { ammo: [ammo] }),
        onlyBuffable: false,
      };
      const valid = (pickValid(scenarioSchema, input, "", errors) ?? {}) as Partial<Scenario>;
      const scenario = mergeSettings(toScenario(host.page().appState, host.data), valid);
      const { settings, errors: nameErrors } = fromScenario(scenario, host.data);
      errors.push(...nameErrors);
      if (errors.length) throw new Error(errors.join("; "));
      // (no filters or top N: the weapon was asked for)
      const requests = host.getRequests({
        ...settings,
        weaponFilters: defaultAppState.weaponFilters,
      });
      if (!requests.length) {
        throw new Error(`${String(weapon)} has no ${String(ashOfWar ?? attack ?? "R1")}`);
      }
      const fixedStats = readStats(stats, host.page().plan);
      const results = await host.evaluate(
        requests.map((request) => withAssumedStats(request, fixedStats)),
      );
      return { rows: results.map((result) => describeDamage(result, fixedStats)) };
    },
  };
}

/** @returns the MCP server's tools: WebMCP's, but those for the page, and the damage calculator */
export function createServerTools(host: McpHost) {
  return [...createTools(host, { page: false }), calculateDamageTool(host)];
}
