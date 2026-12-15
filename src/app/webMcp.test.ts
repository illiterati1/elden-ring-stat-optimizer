import { describe, expect, it } from "vitest";
import { startingClasses } from "../engine/constants.ts";
import { getPageData } from "../engine/pageData.ts";
import type { ScenarioData } from "./scenario.ts";
import { defaultAppState, type AppState } from "./useAppState.ts";
import type { Pin } from "./pins.ts";
import { createTools, type WebMcpPage } from "./webMcp.ts";

// (the engine's lists, as the page passes them: test/setupEngine.ts gave it the game data)
const data: ScenarioData = getPageData(false);

/** A tool's output (or schema), read as the test expects */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Output = Record<string, any>;

/** The tools, on a page with these settings that applies their changes */
function setUp(state: Partial<AppState> = {}) {
  let page: WebMcpPage = {
    appState: { ...defaultAppState, ...state },
    data,
    requests: [],
    results: [],
    resultsCurrent: true,
    plan: defaultAppState.stats,
    perSecond: false,
  };
  const tools = createTools({
    page: () => page,
    update: async (settings) => {
      page = { ...page, appState: { ...page.appState, ...settings } };
    },
    waitForResults: async () => page,
    evaluate: () => Promise.reject(new Error("Not in tests")),
  });
  const call = (name: string, input: Record<string, unknown> = {}) =>
    tools.find((tool) => tool.name === name)!.execute(input) as Promise<Output>;
  return { tools, call, state: () => page.appState };
}

describe("WebMCP tools", () => {
  it("has the tools WebMCP allows, with a scenario schema of every setting", () => {
    const { tools } = setUp();
    expect(tools.map(({ name }) => name)).toEqual([
      "get_state",
      "set_scenario",
      "set_view",
      "optimize",
      "explain_damage",
      "list_weapons",
      "list_enemies",
      "list_buffs",
    ]);
    for (const { name, description } of tools) {
      expect(name).toMatch(/^[\w.-]{1,128}$/);
      expect(description).not.toBe("");
    }
    const schema = tools[1].inputSchema as Output;
    const scenario = schema.properties.scenario;
    expect(Object.keys(scenario.properties)).toContain("enemy");
    expect(scenario.properties.attacks.items.enum).toContain("Charged R2");
    expect(scenario.properties.stats.properties.dex).toEqual({ type: "number" });
    expect(scenario.properties.upgradeLevels.items).toEqual({ type: "number" });
    expect(scenario.properties.ashesOfWar.items.enum).toContain("Bloody Slash");
    expect(scenario.properties.sortBy.enum).toContain("status:Bleed");
  });

  it("changes only the settings given, unless replacing them", async () => {
    const { call, state } = setUp({ selectedWeapons: ["Moonveil"], upgradeLevels: [10] });
    const { errors, scenario } = await call("set_scenario", {
      scenario: {
        stats: { dex: 40 },
        buffs: ["lord of bloods exultation"],
        enemy: { area: "Stormveil Castle", name: "Margit, the Fell Omen" },
      },
    });
    expect(errors).toEqual([]);
    expect(state().buffs).toEqual(["talisman:Lord of Blood's Exultation"]);
    expect(state().selectedWeapons).toEqual(["Moonveil"]);
    expect(state().upgradeLevels).toEqual([10]);
    expect(state().stats.dex).toBe(40);
    expect(state().enemyKey).toMatch(/^Margit, the Fell Omen/);
    expect(scenario.weapons).toEqual(["Moonveil"]);

    await call("set_scenario", { scenario: { class: "Samurai" }, replace: true });
    expect(state().selectedWeapons).toEqual(defaultAppState.selectedWeapons);
    expect(state().enemyKey).toBeNull();
  });

  it("gives a class without stats its starting stats", async () => {
    const { call, state } = setUp({ stats: { ...startingClasses.Vagabond, dex: 50 } });
    await call("set_scenario", { scenario: { class: "Samurai" } });
    expect(state().stats).toEqual(startingClasses.Samurai);
    await call("set_scenario", { scenario: { class: "Hero", stats: { str: 30 } } });
    expect(state().stats).toEqual({ ...startingClasses.Samurai, str: 30 });
  });

  it("says what it couldn't read, and keeps the rest", async () => {
    const { call, state } = setUp();
    const { errors } = await call("set_scenario", {
      scenario: {
        weapons: ["Uchigatana", "Not A Sword"],
        stats: { dex: 120 },
        health: "full",
        colour: 1,
      },
    });
    expect(errors).toEqual([
      "health should be a number",
      "Unknown setting: colour",
      "dex should be a whole number from 1 to 99: 120",
      "Unknown weapon: Not A Sword",
    ]);
    expect(state().selectedWeapons).toEqual(["Uchigatana"]);
    expect(state().stats.dex).toBe(defaultAppState.stats.dex);
  });

  it("changes the view", async () => {
    const pins = ["a", "b"].map((id) => ({ id, weaponName: id } as Pin));
    const { call, state } = setUp({ pins });
    const { errors, view } = await call("set_view", {
      view: {
        groupBy: "attack",
        showStamina: true,
        tooltipTimings: { block: true },
        chartRange: { min: 150, max: 900 },
        pins: ["b", "c"],
      },
    });
    expect(errors).toEqual([
      "chartRange.max should be a level from 1 to 713, or null",
      "Unknown pin: c",
    ]);
    expect(state().groupBy).toBe("attack");
    expect(state()).not.toHaveProperty("showStamina");
    expect(state().tooltipTimings).toEqual({ ...defaultAppState.tooltipTimings, block: true });
    expect(state().chartRange).toEqual({ min: 150, max: null });
    expect(state().pins).toEqual([pins[1]]);
    expect(view.pins).toEqual([expect.objectContaining({ id: "b", frozen: false })]);
  });

  it("groups the table's rows, taking only the grouping options", async () => {
    const { call, state } = setUp();
    expect((await call("set_view", { view: { groupBy: "weapon" } })).view.groupBy).toBe("weapon");
    const { errors } = await call("set_view", { view: { groupBy: "upgrade" } });
    expect(errors).toEqual(["groupBy should be one of none, weapon, affinity, attack"]);
    expect(state().groupBy).toBe("weapon");
  });

  it("switches the results to compare grids, taking only the views", async () => {
    const { call, state } = setUp();
    const { view } = await call("set_view", { view: { resultsView: "compare" } });
    expect(view.resultsView).toBe("compare");
    const { errors } = await call("set_view", { view: { resultsView: "grid" } });
    expect(errors).toEqual(["resultsView should be one of table, compare"]);
    expect(state().resultsView).toBe("compare");
  });

  it("lists names set_scenario takes", async () => {
    const { call } = setUp();
    const { weapons } = await call("list_weapons", { type: "Katana", query: "moon" });
    expect(weapons).toEqual([{ name: "Moonveil", type: "Katana", affinities: ["Unique"] }]);

    const { buffs } = await call("list_buffs", { query: "golden vow" });
    expect(buffs.map(({ name }: { name: string }) => name)).toEqual(
      expect.arrayContaining(["spell:Golden Vow"]),
    );

    const { areas } = await call("list_enemies");
    expect(areas.length).toBeGreaterThan(100);
    const { enemies } = await call("list_enemies", { area: "stormveil castle", query: "godrick" });
    expect(enemies[0]).toMatchObject({
      area: "Stormveil Castle",
      name: "Godrick the Grafted",
      boss: true,
    });
    await expect(call("list_enemies", { area: "Nowhere" })).rejects.toThrow(
      "Unknown area: Nowhere",
    );
  });
});
