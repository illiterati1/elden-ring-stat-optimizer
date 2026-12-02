import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AttackPowerType } from "../calculator/attackPowerTypes.ts";
import { WeaponType } from "../calculator/calculator.ts";
import { startingClasses } from "../optimizer/startingClasses.ts";
import { decodeRegulationData } from "../regulationData.ts";
import { fromScenario, toScenario, type ScenarioData, type ScenarioSettings } from "./scenario.ts";
import { getScenarioQuery, readScenarioQuery } from "./scenarioLink.ts";
import { defaultAppState, type AppState } from "./useAppState.ts";
import { getAshChoices } from "./useAshes.ts";
import { getEnemyKey } from "./useEnemies.ts";

const readPublic = (file: string) =>
  JSON.parse(readFileSync(new URL(`../../public/${file}`, import.meta.url), "utf8"));

const data: ScenarioData = {
  weapons: decodeRegulationData(readPublic("regulation-vanilla-v1.17.js")),
  buffs: readPublic("buffs.json").buffs,
  ammo: readPublic("ammo.json"),
  ashes: readPublic("ashes.json"),
  enemyAreas: readPublic("enemies.json").areas,
};

/** @returns the settings a link to the app's settings opens, and what it couldn't read */
function openLink(state: AppState) {
  const query = getScenarioQuery(toScenario(state, data));
  const link = readScenarioQuery(`?${query}`)!;
  const { settings, errors } = fromScenario(link.scenario, data);
  return { query, settings, errors: [...link.errors, ...errors] };
}

/** @returns the settings from a link's query string, over the defaults */
function readLink(query: string) {
  const link = readScenarioQuery(query)!;
  const { settings, errors } = fromScenario(link.scenario, data);
  return { settings: { ...defaultAppState, ...settings }, errors: [...link.errors, ...errors] };
}

const pick = (state: AppState, settings: ScenarioSettings) =>
  Object.fromEntries(Object.keys(settings).map((key) => [key, state[key as keyof AppState]]));

describe("share links", () => {
  it("has no name with the ; that separates list items", () => {
    const names = [
      ...data.weapons.map(({ weaponName }) => weaponName),
      ...data.buffs.map(({ name }) => name),
      ...data.ammo.flatMap(({ names }) => names),
      ...getAshChoices(data.ashes).flatMap(({ value, label }) => [value, label]),
      ...data.enemyAreas.flatMap((area) => [area.name, ...area.enemies.map(getEnemyKey)]),
    ];
    expect(names.length).toBeGreaterThan(1000);
    expect(names.filter((name) => name.includes(";"))).toEqual([]);
  });

  it("is just the version for the defaults", () => {
    expect(openLink(defaultAppState).query).toBe("v=1");
  });

  it("opens the settings it was made from", () => {
    const area = data.enemyAreas.find(({ name }) => name === "Stormveil Castle")!;
    const godrick = area.enemies.find(({ name }) => name.startsWith("Godrick the Grafted"))!;
    const { settings: picked } = fromScenario(
      { enemy: { area: area.name, name: godrick.name, ngPlus: 2 } },
      data,
    );
    const state: AppState = {
      ...defaultAppState,
      ...picked,
      startingClass: "Samurai",
      stats: { ...startingClasses.Samurai, str: 30, dex: 40 },
      plannedStats: { arc: 60 },
      selectedWeapons: ["Uchigatana", "Rivers of Blood", "Bloodhound's Fang"],
      affinityIds: [2, 11, -1],
      weaponTypes: [WeaponType.KATANA],
      upgradeLevels: [20, 25],
      grips: ["1h", "2h"],
      attacks: ["R1", "Mounted R2/L2"],
      ashesOfWar: ["fixed", "Bloody Slash"],
      buffs: ["talisman:Lord of Blood's Exultation", "spell:Golden Vow"],
      offhandWeapon: "Moonveil",
      offhandAffinityId: null,
      sortBy: "status:7" as AppState["sortBy"],
      showDps: true,
      weaponFilters: {
        ...defaultAppState.weaponFilters,
        statusTypes: [AttackPowerType.BLEED],
        topN: { enabled: true, value: 5 },
      },
      scadutreeBlessing: true,
      scadutreeBlessingLevel: 12,
      chainLimit: { mode: "steps", steps: 2, seconds: 2 },
    };
    const { query, settings, errors } = openLink(state);
    expect(errors).toEqual([]);
    expect(settings).toEqual(pick(state, settings));
    expect(query).toContain("weapons=Uchigatana;Rivers+of+Blood;Bloodhound's+Fang");
    expect(query).toContain("buffs=Lord+of+Blood's+Exultation;spell:Golden+Vow");
    expect(query).toContain("enemy.name=Godrick+the+Grafted&");
    expect(query).not.toContain("enemy.defense");
  });

  it("keeps an area's defenses edited by hand", () => {
    const { settings: area } = fromScenario({ enemy: { area: "Stormveil Castle" } }, data);
    const state: AppState = {
      ...defaultAppState,
      ...area,
      defenses: {
        ...area.defenses,
        [AttackPowerType.FIRE]: { defense: 125, negation: 35 },
      },
      enemyHp: 5000,
      enemyTypes: ["dragon"],
    };
    const { query, settings, errors } = openLink(state);
    expect(errors).toEqual([]);
    expect(settings).toEqual(pick(state, settings));
    expect(query).toContain("enemy.defense.fire=125");
    expect(query).toContain("enemy.negation.fire=35");
    expect(query).not.toContain("enemy.defense.magic");
  });

  it("starts a class from its stats", () => {
    const { settings, errors } = readLink("?v=1&class=Samurai&stats.dex=30");
    expect(errors).toEqual([]);
    expect(settings.stats).toEqual({ ...startingClasses.Samurai, dex: 30 });
    expect(openLink(settings).query).toBe("v=1&class=Samurai&stats.dex=30");
  });

  it("matches names loosely", () => {
    const { settings, errors } = readLink(
      "?v=1&weapons=rivers+of+blood;BLOODHOUNDS+FANG&affinities=keen&enemy.name=Godrick+the+Grafted&enemy.area=stormveil+castle&attacks=r2;Mounted+R1",
    );
    expect(errors).toEqual([]);
    expect(settings.selectedWeapons).toEqual(["Rivers of Blood", "Bloodhound's Fang"]);
    expect(settings.affinityIds).toEqual([2]);
    expect(settings.enemyKey).toMatch(/^Godrick the Grafted/);
    expect(settings.attacks).toEqual(["R2", "Mounted R1/L1"]);
  });

  it("reads what it can of a bad link, and says what it couldn't", () => {
    const { settings, errors } = readLink(
      "?v=1&weapons=Uchigatana;Not+a+Sword&stats.str=abc&stats.dex=200&upgradeLevels=10;99&buffs=Golden+Vow&nonsense=1&enemy.name=Imp&reverse=maybe",
    );
    expect(settings.selectedWeapons).toEqual(["Uchigatana"]);
    expect(settings.stats).toEqual(startingClasses.Vagabond);
    expect(settings.upgradeLevels).toEqual([10]);
    expect(settings.buffs).toEqual([]);
    expect(settings.enemyKey).toBeNull();
    expect(settings.reverse).toBe(false);
    expect(errors).toHaveLength(8);
    expect(errors).toEqual(
      expect.arrayContaining([
        "Unknown setting: nonsense",
        "stats.str should be a number",
        "reverse should be a boolean",
        "Unknown weapon: Not a Sword",
        expect.stringMatching(/^Ambiguous enemy: Imp \(one of .* and 16 more\)$/),
        "dex should be a whole number from 1 to 99: 200",
        "Upgrade level should be a whole number from 0 to 25: 99",
        expect.stringMatching(/^Ambiguous buff: Golden Vow \(one of .*spell:Golden Vow/),
      ]),
    );
  });

  it("isn't a link without a version", () => {
    expect(readScenarioQuery("?debug")).toBeNull();
    expect(readScenarioQuery("?v=2&weapons=Uchigatana")!.errors).toEqual([
      "Unknown link version: 2",
    ]);
  });
});
