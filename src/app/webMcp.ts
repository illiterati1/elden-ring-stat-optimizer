/**
 * WebMCP: tools an AI agent in the browser can call on this page (document.modelContext, a W3C
 * Community Group draft: https://webmachinelearning.github.io/webmcp/), to read and change the
 * settings and read the results. The settings are a scenario (see scenario.ts), as in share links,
 * and the display preferences a view, which only agents use.
 */
import { useEffect, useRef, useState } from "react";
import { type AttackPowerType, type BuildResult, allStats, type Stats } from "../engine/types.ts";
import type { BuildRequest } from "../engine/types.ts";
import {
  getDamagePerStamina,
  getRequestKey,
  getResultKey,
  getResultStatus,
  getStancePerStamina,
} from "./results.ts";
import {
  fromScenario,
  getBuffNamer,
  getEnemyScenarioName,
  getScenarioJsonSchema,
  isObject,
  looseName,
  mergeSettings,
  nameLookup,
  pickValid,
  scenarioSchema,
  toScenario,
  type Scenario,
  type ScenarioData,
} from "./scenario.ts";
import { defaultAppState, type AppState, type UpdateAppState } from "./useAppState.ts";
import {
  affinityOptions,
  damageTypeLabels,
  limitReasonLabels,
  statusTypes,
  weaponTypeLabels,
} from "./uiUtils.ts";
import { withAssumedStats } from "./assumedStats.ts";
import { groupByOptions, isGroupBy } from "./rowGroups.ts";
import { isResultsView, resultsViews } from "./compareGrid.ts";
import { createSerialEvaluator } from "./workerPool.ts";

/** A tool as WebMCP registers it */
export interface ModelContextTool {
  name: string;
  title?: string;
  description: string;
  inputSchema?: object;
  annotations?: { readOnlyHint?: boolean };
  execute(input: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
}

/** The part of WebMCP's ModelContext the page uses */
interface ModelContext {
  registerTool(tool: ModelContextTool, options?: { signal?: AbortSignal }): Promise<void> | void;
}

/** The browser's WebMCP, if it has it (earlier drafts had it on navigator) */
function getModelContext(): ModelContext | undefined {
  return (
    (document as { modelContext?: ModelContext }).modelContext ??
    (navigator as { modelContext?: ModelContext }).modelContext
  );
}

/** Display preferences that don't change the results: View's, besides the pins */
const viewSettings = [
  "showScaling",
  "showStatus",
  "showStance",
  "showStamina",
  "showDamagePerStamina",
  "showStancePerStamina",
  "showStanceBreak",
  "showPotential",
  "showNoRespec",
  "showRequirements",
  "groupBy",
  "resultsView",
  "tooltipTimings",
  "chartWeapons",
] as const;

/**
 * Display preferences: the columns shown, how rows are grouped, the hits tooltip's timings, the
 * chart, and the pins
 */
export interface View extends Pick<AppState, typeof viewSettings[number] | "chartRange"> {
  /** Rows kept at the top of the table */
  pins: {
    id: string;
    weapon: string;
    label: string;
    upgradeLevel: number;
    twoHanding: boolean;
    /** Held at the settings it was frozen with */
    frozen: boolean;
  }[];
}

/** The settings' types (chartRange and pins are checked apart, since they can't be a scenario's) */
const viewSchema = Object.fromEntries(
  viewSettings.map((key) => [key, defaultAppState[key]]),
) as Pick<AppState, typeof viewSettings[number]>;

export function toView(state: AppState): View {
  return {
    ...(Object.fromEntries(viewSettings.map((key) => [key, state[key]])) as typeof viewSchema),
    chartRange: state.chartRange,
    pins: state.pins.map((pin) => ({
      id: pin.id,
      weapon: pin.weaponName,
      label: pin.label,
      upgradeLevel: pin.upgradeLevel,
      twoHanding: pin.twoHanding,
      frozen: !!pin.frozen,
    })),
  };
}

/** The most levels there can be (all stats at 99) */
const maxLevel = 713;

/**
 * @param input part of a view, with pins as their IDs (to keep, in that order)
 * @returns the app settings it changes, and what in it couldn't be read
 */
export function fromView(input: unknown, state: AppState) {
  const errors: string[] = [];
  const { chartRange, pins, ...rest } = isObject(input) ? input : {};
  const valid = (pickValid(viewSchema, rest, "", errors) ?? {}) as Partial<typeof viewSchema>;
  const { groupBy, resultsView, ...checked } = valid;
  if (groupBy !== undefined && !isGroupBy(groupBy)) {
    errors.push(`groupBy should be one of ${groupByOptions.join(", ")}`);
  }
  if (resultsView !== undefined && !isResultsView(resultsView)) {
    errors.push(`resultsView should be one of ${resultsViews.join(", ")}`);
  }
  const settings: { -readonly [K in keyof AppState]?: AppState[K] } = {
    ...checked,
    ...(isGroupBy(groupBy) && { groupBy }),
    ...(isResultsView(resultsView) && { resultsView }),
    ...(valid.tooltipTimings && {
      tooltipTimings: { ...state.tooltipTimings, ...valid.tooltipTimings },
    }),
  };

  if (chartRange !== undefined) {
    const range = { ...state.chartRange };
    if (!isObject(chartRange)) errors.push("chartRange should be an object");
    else {
      for (const [key, value] of Object.entries(chartRange)) {
        if (key !== "min" && key !== "max") errors.push(`Unknown setting: chartRange.${key}`);
        else if (
          value === null ||
          (Number.isInteger(value) && +value! >= 1 && +value! <= maxLevel)
        ) {
          range[key] = value as number | null;
        } else errors.push(`chartRange.${key} should be a level from 1 to ${maxLevel}, or null`);
      }
    }
    settings.chartRange = range;
  }

  if (pins !== undefined) {
    if (!Array.isArray(pins)) errors.push("pins should be a list of pin IDs");
    else {
      settings.pins = pins.flatMap((id) => {
        const pin = state.pins.find((pin) => pin.id === id);
        if (!pin) errors.push(`Unknown pin: ${id}`);
        return pin ?? [];
      });
    }
  }
  return { settings, errors };
}

/** What the tools need from the page, as of its latest render */
export interface WebMcpPage {
  appState: AppState;
  data: ScenarioData;
  /** The optimizer's requests for the settings: the table's rows, before top N */
  requests: readonly BuildRequest[];
  /** The optimized results, sorted like the table (with top N), for the requests once current */
  results: readonly BuildResult[];
  resultsCurrent: boolean;
  /** The stats the optimizer starts from: the current ones, with any planned */
  plan: Stats;
  /** Values per second (DPS shown) */
  perSecond: boolean;
}

export interface WebMcpHost {
  page(): WebMcpPage;
  /** Changes settings, resolving once the page has rendered with them */
  update(settings: Partial<AppState>): Promise<void>;
  /** Resolves with the page once its results are current */
  waitForResults(signal?: AbortSignal): Promise<WebMcpPage>;
  /** Works out requests (off the page's thread), in the same order */
  evaluate(requests: readonly BuildRequest[]): Promise<BuildResult[]>;
}

const round = (value: number) => Math.round(value * 100) / 100;

const roundValues = <K extends string>(values: Partial<Record<K, number>>) =>
  Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, round(value as number)]),
  ) as Partial<Record<K, number>>;

/** @returns status buildup by the status's name, without any of none */
const statusByName = (status: Partial<Record<AttackPowerType, number>>) =>
  Object.fromEntries(
    Object.entries(status).flatMap(([type, value]) => {
      const label = statusTypes.get(Number(type) as AttackPowerType)?.label;
      return label && value ? [[label, round(value)]] : [];
    }),
  );

/** Leaves out what's unknown, empty or false, so agents only read what applies */
const withoutEmpty = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).filter(
      ([, value]) =>
        value != null &&
        value !== false &&
        value !== "" &&
        !(Array.isArray(value) && !value.length) &&
        !(isObject(value) && !Object.keys(value).length),
    ),
  );

/** A row's name as the table shows it, with plain spaces */
const getRowName = (name: string) => name.replace(/\u00a0/g, " ");

const roundOrUndefined = (value: number | undefined) => (value == null ? undefined : round(value));

/** What optimize can return of each row, besides its name and key */
const metricNames = [
  "weapon",
  "unavailable",
  "value",
  "damagePerSecond",
  "level",
  "levelsGained",
  "runes",
  "stoppedBy",
  "stats",
  "unmetRequirements",
  "stance",
  "stancePerSecond",
  "stamina",
  "staminaPerSecond",
  "damagePerStamina",
  "stancePerStamina",
  "status",
  "statusPerSecond",
  "potential",
  "requirements",
  "scaling",
  "activeBuffs",
  "notes",
] as const;

/**
 * @param metrics what to return besides its name and key (default all)
 * @returns one of the results, with what the table shows of it
 */
function describeResult(
  result: BuildResult,
  { plan, perSecond }: WebMcpPage,
  metrics: readonly string[] = metricNames,
) {
  const values: Record<typeof metricNames[number], unknown> = {
    weapon: result.weaponName,
    unavailable: !result.applicable && (result.unavailableReason ?? "Not applicable"),
    value: round(result.finalValue),
    damagePerSecond: roundOrUndefined(result.attackDps),
    level: result.finalLevel,
    levelsGained: result.levels,
    runes: result.runes,
    stoppedBy: limitReasonLabels[result.reason],
    stats: { ...plan, ...result.attributes },
    unmetRequirements: result.ineffectiveAttributes,
    stance: roundOrUndefined(result.attackStance),
    stancePerSecond: roundOrUndefined(result.attackStancePerSecond),
    stamina: roundOrUndefined(result.attackStamina),
    staminaPerSecond: roundOrUndefined(result.attackStaminaPerSecond),
    damagePerStamina: roundOrUndefined(getDamagePerStamina(result, perSecond)),
    stancePerStamina: roundOrUndefined(getStancePerStamina(result, perSecond)),
    status: statusByName(getResultStatus(result)),
    statusPerSecond: statusByName(result.attackStatusPerSecond ?? {}),
    potential: roundOrUndefined(result.potential),
    requirements: result.requirements,
    scaling: roundValues(result.scaling),
    activeBuffs: result.activeBuffs,
    notes: [result.buffNote, result.attackNote].filter(Boolean),
  };
  return withoutEmpty({
    name: getRowName(result.row?.name ?? result.weaponName),
    key: getResultKey(result),
    ...Object.fromEntries(metrics.map((metric) => [metric, values[metric as keyof typeof values]])),
  });
}

/**
 * @returns a result worked out with fixed stats, broken down by damage type: base attack power,
 * what each stat adds, buffs', the total attack power, and the damage after the enemy's defenses
 */
export function describeDamage(result: BuildResult, stats: Stats) {
  return withoutEmpty({
    name: getRowName(result.row?.name ?? result.weaponName),
    stats,
    unavailable: !result.applicable && (result.unavailableReason ?? "Not applicable"),
    value: round(result.finalValue),
    damagePerSecond: roundOrUndefined(result.attackDps),
    unmetRequirements: result.ineffectiveAttributes,
    damageTypes: result.breakdown.map((row) =>
      withoutEmpty({
        type: damageTypeLabels.get(row.damageType),
        base: round(row.base),
        fromStats: roundValues(row.attributes),
        buff: roundOrUndefined(row.buff),
        attackPower: round(row.total),
        damage: roundOrUndefined(row.damage),
        penalized: row.penalized,
        onlyFromTheAttack: row.flatOnly,
      }),
    ),
    notes: [result.buffNote, result.attackNote].filter(Boolean),
  });
}

/** @returns the stats in the input, over the base, reporting any that aren't stats from 1 to 99 */
export function readStats(input: unknown, base: Stats) {
  if (input === undefined) return base;
  if (!isObject(input)) throw new Error("stats should be an object");
  const stats = { ...base };
  for (const [key, value] of Object.entries(input)) {
    if (!(allStats as readonly string[]).includes(key)) {
      throw new Error(`Unknown stat: ${key} (one of ${allStats.join(", ")})`);
    }
    if (!Number.isInteger(value) || +value! < 1 || +value! > 99) {
      throw new Error(`${key} should be a whole number from 1 to 99: ${String(value)}`);
    }
    stats[key as keyof Stats] = value as number;
  }
  return stats;
}

/** Whether a name contains the query, loosely (see looseName) */
const matches = (name: string, query: unknown) =>
  typeof query !== "string" || looseName(name).includes(looseName(query));

/** The most matching enemies list_enemies lists */
const maxEnemiesListed = 100;

export const statsSchema = {
  type: "object",
  properties: Object.fromEntries(
    allStats.map((stat) => [stat, { type: "integer", minimum: 1, maximum: 99 }]),
  ),
  additionalProperties: false,
};

/** The tool that changes the page's view */
const setViewTool = (host: WebMcpHost): ModelContextTool => ({
  name: "set_view",
  title: "Change display",
  description:
    "Changes what the page shows without changing the results: columns (show*), how the table's " +
    "rows are grouped (groupBy: none, weapon, affinity or attack), whether the results show " +
    "as the table or as grids comparing one choice against another (resultsView: table or " +
    "compare; compare needs the rows to differ in two choices), the hits " +
    "tooltip's timings, the weapons charted (chartWeapons: result keys from optimize), the " +
    "chart's level range (null for automatic), and the pins (their IDs, to keep and reorder).",
  inputSchema: {
    type: "object",
    properties: {
      view: {
        type: "object",
        properties: {
          ...Object.fromEntries(
            viewSettings.map((key) => [
              key,
              key === "chartWeapons"
                ? { type: "array", items: { type: "string" } }
                : key === "groupBy"
                ? { type: "string", enum: groupByOptions }
                : key === "resultsView"
                ? { type: "string", enum: resultsViews }
                : key === "tooltipTimings"
                ? {
                    type: "object",
                    properties: Object.fromEntries(
                      Object.keys(defaultAppState.tooltipTimings).map((timing) => [
                        timing,
                        { type: "boolean" },
                      ]),
                    ),
                    additionalProperties: false,
                  }
                : { type: "boolean" },
            ]),
          ),
          chartRange: {
            type: "object",
            properties: {
              min: { type: ["integer", "null"] },
              max: { type: ["integer", "null"] },
            },
            additionalProperties: false,
          },
          pins: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    },
    required: ["view"],
  },
  execute: async ({ view }) => {
    const { settings, errors } = fromView(view, host.page().appState);
    await host.update(settings);
    return { view: toView(host.page().appState), errors };
  },
});

/**
 * @param page whether there's a page, with a view (the MCP server has none)
 * @returns the WebMCP tools (or the MCP server's)
 */
export function createTools(host: WebMcpHost, { page = true } = {}): ModelContextTool[] {
  const { data } = host.page();
  const scenarioJsonSchema = getScenarioJsonSchema(data);
  const namedScenario = () => {
    const { appState, data } = host.page();
    return toScenario(appState, data);
  };

  return [
    {
      name: "get_state",
      title: "Get settings",
      description:
        "Returns the calculator's settings: the scenario (inputs that decide the results, the same " +
        "shape set_scenario takes)" +
        (page ? " and the view (columns shown, chart and pins)." : "."),
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        const { appState } = host.page();
        return { scenario: namedScenario(), ...(page && { view: toView(appState) }) };
      },
    },
    {
      name: "set_scenario",
      title: "Change settings",
      description:
        "Changes the Elden Ring stat calculator's inputs: class, stats, weapons to compare, " +
        "affinities, upgrade levels, attacks, buffs, enemy and more. Settings left out stay as " +
        "they are (or, with replace, are the defaults); lists are replaced whole. Names are " +
        "matched ignoring case and apostrophes. Returns the settings now, and anything that " +
        "couldn't be read (left as it was or the default). Then call optimize for the results.",
      inputSchema: {
        type: "object",
        properties: {
          scenario: scenarioJsonSchema,
          replace: {
            type: "boolean",
            description: "Start from the defaults instead of the current settings",
          },
        },
        required: ["scenario"],
      },
      execute: async ({ scenario: input, replace }) => {
        const errors: string[] = [];
        const valid = (pickValid(scenarioSchema, input, "", errors) ?? {}) as Partial<Scenario>;
        const { appState, data } = host.page();
        // A class without stats has its starting stats, as in links
        const { stats, ...current } = toScenario(appState, data);
        const base = valid.class != null && valid.stats == null ? current : { ...current, stats };
        const scenario = replace === true ? valid : mergeSettings(base, valid);
        const { settings, errors: nameErrors } = fromScenario(scenario, data);
        await host.update(settings);
        return { scenario: namedScenario(), errors: [...errors, ...nameErrors] };
      },
    },
    ...(page ? [setViewTool(host)] : []),
    {
      name: "optimize",
      title: "Get results",
      description:
        "Waits for the optimizer to finish with the current settings and returns the table's " +
        "rows, sorted like it: for each weapon, affinity, attack, upgrade level and grip, the " +
        "best value (damage after the enemy's defenses, or spell scaling) and the stats that " +
        "reach it within the level limit, with stance, stamina, status and more where known. " +
        "With showDps, damagePerSecond is what the rows are sorted by.",
      inputSchema: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            minimum: 1,
            description: "How many rows to return, from the top (default 10)",
          },
          metrics: {
            type: "array",
            items: { enum: metricNames },
            description: "What to return of each row besides its name and key (default all)",
          },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async ({ limit, metrics }, options) => {
        const page = await host.waitForResults(options?.signal);
        const count = Number.isInteger(limit) && +limit! > 0 ? +limit! : 10;
        if (metrics !== undefined) {
          const unknown = Array.isArray(metrics)
            ? metrics.filter((metric) => !(metricNames as readonly unknown[]).includes(metric))
            : [metrics];
          if (unknown.length) {
            throw new Error(`Unknown metrics: ${unknown.join(", ")} (${metricNames.join(", ")})`);
          }
        }
        return {
          total: page.results.length,
          rows: page.results
            .slice(0, count)
            .map((result) => describeResult(result, page, metrics as string[] | undefined)),
        };
      },
    },
    {
      name: "explain_damage",
      title: "Explain a row's damage",
      description:
        "Breaks down one of the table's rows (by its name or key from optimize) by damage type: " +
        "base attack power, what each stat adds, buffs', the total attack power, and the damage " +
        "after the enemy's defenses. With its optimized stats, or others (missing ones are its " +
        "optimized stats).",
      inputSchema: {
        type: "object",
        properties: { row: { type: "string" }, stats: statsSchema },
        required: ["row"],
      },
      annotations: { readOnlyHint: true },
      execute: async ({ row, stats: statsInput }, options) => {
        const page = await host.waitForResults(options?.signal);
        const errors: string[] = [];
        const request = nameLookup(
          "row",
          page.requests.flatMap((request) => [
            [getRequestKey(request), request] as const,
            [getRowName(request.row?.name ?? request.weapon), request] as const,
          ]),
          errors,
          (request) => getRowName(request.row?.name ?? request.weapon),
        )(String(row));
        if (!request) throw new Error(errors.join("; "));
        const optimized = page.results.find(
          (result) => getResultKey(result) === getRequestKey(request),
        );
        const stats = readStats(statsInput, { ...page.plan, ...optimized?.attributes });
        const [result] = await host.evaluate([withAssumedStats(request, stats)]);
        return describeDamage(result, stats);
      },
    },
    {
      name: "list_weapons",
      title: "List weapons",
      description:
        "Lists weapons by their base names (as set_scenario's weapons take them), with their " +
        "type and affinities.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Part of the name" },
          type: { enum: [...weaponTypeLabels.values()] },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async ({ query, type }) => {
        const weapons = new Map<string, { name: string; type: string; affinities: string[] }>();
        for (const weapon of host.page().data.weapons) {
          const typeLabel = weaponTypeLabels.get(weapon.weaponType) ?? "";
          if (!matches(weapon.weaponName, query) || (type != null && type !== typeLabel)) continue;
          const entry = weapons.get(weapon.weaponName) ?? {
            name: weapon.weaponName,
            type: typeLabel,
            affinities: [],
          };
          const affinity = affinityOptions.get(weapon.affinityId)?.text;
          if (affinity && !entry.affinities.includes(affinity)) entry.affinities.push(affinity);
          weapons.set(weapon.weaponName, entry);
        }
        return { weapons: [...weapons.values()] };
      },
    },
    {
      name: "list_enemies",
      title: "List enemies",
      description:
        "Lists the areas enemies are in, or with an area or query, the enemies (by the names " +
        "set_scenario's enemy.name takes) with their HP in NG.",
      inputSchema: {
        type: "object",
        properties: {
          area: { type: "string" },
          query: { type: "string", description: "Part of the enemy's name" },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async ({ area: areaName, query }) => {
        const { enemyAreas } = host.page().data;
        if (areaName == null && query == null) {
          return {
            areas: enemyAreas.map((area) => ({
              name: area.name,
              region: area.region,
              enemies: area.enemies.length,
            })),
          };
        }
        const errors: string[] = [];
        const areas =
          areaName == null
            ? enemyAreas
            : [
                nameLookup(
                  "area",
                  enemyAreas.map((area) => [area.name, area] as const),
                  errors,
                  (area) => area.name,
                )(String(areaName)) ?? [],
              ].flat();
        if (errors.length) throw new Error(errors.join("; "));
        const enemies = areas.flatMap((area) =>
          area.enemies
            .filter((enemy) => matches(enemy.name, query))
            .map((enemy) =>
              withoutEmpty({
                area: area.name,
                name: getEnemyScenarioName(area, enemy.key),
                boss: enemy.boss,
                friendly: enemy.friendly,
                hp: enemy.hp,
                stance: enemy.stance,
              }),
            ),
        );
        return withoutEmpty({
          enemies: enemies.slice(0, maxEnemiesListed),
          more: Math.max(enemies.length - maxEnemiesListed, 0),
        });
      },
    },
    {
      name: "list_buffs",
      title: "List buffs",
      description:
        "Lists buffs (talismans, armor, spells, greases, consumables and more) by the names " +
        "set_scenario's buffs take, with their kind.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Part of the name" },
          kind: { enum: [...new Set(data.buffs.map(({ kind }) => kind))] },
        },
      },
      annotations: { readOnlyHint: true },
      execute: async ({ query, kind }) => {
        const { buffs } = host.page().data;
        const buffName = getBuffNamer(buffs);
        return {
          buffs: buffs
            .filter((buff) => matches(buff.name, query) && (kind == null || buff.kind === kind))
            .map((buff) => ({ name: buffName(buff.key), kind: buff.kind })),
        };
      },
    },
  ];
}

/**
 * Registers the page's WebMCP tools, if the browser has WebMCP, once the game data has loaded
 * @param page what the tools need, or undefined while the game data is loading
 */
export function useWebMcp(page: WebMcpPage | undefined, updateAppState: UpdateAppState) {
  const latest = useRef(page);
  latest.current = page;
  const [{ host, renderWaiters, resultWaiters }] = useState(() => {
    const renderWaiters: (() => void)[] = [];
    const resultWaiters = new Set<() => void>();
    const evaluator = createSerialEvaluator();
    const host: WebMcpHost & { terminate(): void } = {
      page: () => latest.current!,
      update: (settings) =>
        new Promise((resolve) => {
          updateAppState(settings);
          renderWaiters.push(resolve);
        }),
      waitForResults: (signal) =>
        new Promise((resolve, reject) => {
          if (latest.current?.resultsCurrent) {
            resolve(latest.current);
            return;
          }
          const waiter = () => {
            signal?.removeEventListener("abort", abort);
            resolve(latest.current!);
          };
          const abort = () => {
            resultWaiters.delete(waiter);
            reject(signal!.reason);
          };
          resultWaiters.add(waiter);
          signal?.addEventListener("abort", abort, { once: true });
        }),
      evaluate: evaluator.evaluate,
      terminate: evaluator.terminate,
    };
    return { host, renderWaiters, resultWaiters };
  });

  // After every render: settings changed, and results that are current now
  useEffect(() => {
    for (const resolve of renderWaiters.splice(0)) resolve();
    if (latest.current?.resultsCurrent) {
      for (const resolve of resultWaiters) resolve();
      resultWaiters.clear();
    }
  });

  const loaded = page != null;
  useEffect(() => {
    const modelContext = getModelContext();
    if (!loaded || !modelContext) return;
    const controller = new AbortController();
    for (const tool of createTools(host)) {
      // (rejected, e.g., if the page isn't allowed to have tools)
      Promise.resolve()
        .then(() => modelContext.registerTool(tool, { signal: controller.signal }))
        .catch((error) => console.warn(`Couldn't register the ${tool.name} tool:`, error));
    }
    return () => {
      controller.abort();
      host.terminate();
    };
  }, [loaded, host]);
}
