/**
 * The page's data lists from Rust (src/engine/pageData.ts) equal what the TS works out from the
 * game JSON: weapon summaries, buffs, ammunition, Ash of War choices, enemy areas and the lists App
 * builds, with the keys saved states and share links name things by
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getCatalysts, getOffhandBuffChoices, type GameData } from "../src/app/appRequests.ts";
import { expandMovesets } from "../src/app/useMovesets.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import { getAmmoKey, getAmmoLabel } from "../src/app/useAmmo.ts";
import { defaultAppState } from "../src/app/useAppState.ts";
import { getAshChoices } from "../src/app/useAshes.ts";
import {
  describeBuff,
  getBuffKey,
  getBuffStats,
  getSpellScalingAttribute,
  hasStackTiers,
  isWeaponOnlyBuff,
} from "../src/app/useBuffs.ts";
import {
  describeCriticalEffects,
  getAreaSettings,
  getEnemyCategory,
  getEnemyKey,
  getEnemySettings,
  trainingDummyArea,
} from "../src/app/useEnemies.ts";
import type { Weapon } from "../src/calculator/weapon.ts";
import * as engine from "../src/engine/engine.ts";
import { getPageData, type WeaponSummary } from "../src/engine/pageData.ts";
import { fixtureFiles, readFixtures } from "./fixtures.ts";
import type { RequestRecord } from "./requestFixtures.ts";

/** The game JSON in public/, as the TS read it (this test goes with the TS) */
function readGameData(): GameData {
  const read = (file: string) =>
    JSON.parse(readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8"));
  return {
    weapons: decodeRegulationData(read("regulation-vanilla-v1.17.js")),
    buffs: read("buffs.json").buffs,
    ammo: read("ammo.json"),
    ashes: read("ashes.json"),
    enemyAreas: read("enemies.json").areas,
    movesets: expandMovesets(read("movesets.json")),
    buffable: read("buffable.json"),
  };
}

const data = readGameData();
const page = getPageData(false);
const debugPage = getPageData(true);

/** A weapon's summary fields, as the TS weapon has them */
const summary = (weapon: Weapon): WeaponSummary => {
  const picked: Record<string, unknown> = {};
  for (const field of [
    "name",
    "weaponName",
    "affinityId",
    "weaponType",
    "maxUpgradeLevel",
    "requirements",
    "weight",
    "dlc",
    "paired",
    "sorceryTool",
    "incantationTool",
  ] as const) {
    if (weapon[field] !== undefined) picked[field] = weapon[field];
  }
  return picked as unknown as WeaponSummary;
};

/** The buffs with these keys, in the game data's order (as App picks the selected ones) */
const buffsWithKeys = (keys: readonly string[]) =>
  data.buffs.filter((buff) => keys.includes(getBuffKey(buff)));

describe("page data from Rust", () => {
  it("is the same object for the same debug flag", () => {
    expect(getPageData(false)).toBe(page);
    expect(getPageData(true)).toBe(debugPage);
  });

  it("has every weapon's summary, in the game data's order", () => {
    expect(page.weapons.length).toBe(data.weapons.length);
    expect(page.weapons).toStrictEqual(data.weapons.map(summary));
  });

  it("has every buff as the file has it, with its key, flags and description", () => {
    expect(page.buffs.length).toBe(data.buffs.length);
    page.buffs.forEach((item, i) => {
      const buff = data.buffs[i];
      const { key, weaponOnly, hasStackTiers: stacks, description, ...rest } = item;
      expect(rest).toEqual(buff);
      expect(key).toBe(getBuffKey(buff));
      expect(weaponOnly).toBe(isWeaponOnlyBuff(buff));
      expect(stacks).toBe(hasStackTiers(buff));
      expect(description, buff.name).toBe(describeBuff(buff));
    });
  });

  it("has every ammunition group with its key and label", () => {
    expect(page.ammo.length).toBe(data.ammo.length);
    page.ammo.forEach(({ key, label, ...group }, i) => {
      expect(group).toEqual(data.ammo[i]);
      expect(key).toBe(getAmmoKey(data.ammo[i]));
      expect(label).toBe(getAmmoLabel(data.ammo[i]));
    });
  });

  it("has the Ash of War choices and each weapon's skill", () => {
    expect(page.ashChoices).toEqual(getAshChoices(data.ashes));
    expect(page.weaponSkills).toEqual(
      Object.fromEntries(
        Object.entries(data.ashes.weapons).map(([name, { skill, canChange }]) => [
          name,
          { skill, canChange },
        ]),
      ),
    );
    expect(Object.keys(page.weaponSkills)).toEqual(Object.keys(data.ashes.weapons));
  });

  it("has every enemy area as the file has it, with each enemy's key, category and critical effects", () => {
    for (const [areas, expected] of [
      [page.enemyAreas, data.enemyAreas],
      [debugPage.enemyAreas, [...data.enemyAreas, trainingDummyArea]],
    ] as const) {
      expect(areas.length).toBe(expected.length);
      areas.forEach(({ enemies, ...area }, i) => {
        const { enemies: expectedEnemies, ...expectedArea } = expected[i];
        expect(area).toEqual(expectedArea);
        expect(enemies.length).toBe(expectedEnemies.length);
        enemies.forEach(({ key, category, criticalEffectsText, ...enemy }, j) => {
          const tsEnemy = expectedEnemies[j];
          expect(enemy).toEqual(tsEnemy);
          expect(key).toBe(getEnemyKey(tsEnemy));
          expect(category).toBe(getEnemyCategory(tsEnemy));
          expect(criticalEffectsText).toBe(
            tsEnemy.criticalEffects ? describeCriticalEffects(tsEnemy.criticalEffects) : undefined,
          );
        });
      });
    }
  });

  it("has the weapon order, powerstance off hand weapons and catalysts App works out", () => {
    expect(page.weaponOrder).toEqual(Object.keys(data.movesets));
    const powerstance = [
      ...new Set(
        data.weapons
          .filter(
            (weapon) =>
              !weapon.paired && data.movesets[weapon.weaponName]?.["1h"]?.["Powerstance L1"],
          )
          .map((weapon) => weapon.weaponName),
      ),
    ];
    expect(powerstance.length).toBeGreaterThan(50);
    expect(page.powerstanceWeapons).toEqual(powerstance);
    expect(page.catalysts).toEqual(getCatalysts(data.weapons).map((weapon) => weapon.name));
  });
});

describe("calls by buff keys and state", () => {
  const appStates = readFixtures<RequestRecord>(fixtureFiles.requests)
    .filter((record) => record.kind === "appRequests")
    .map((record) => record.input.state as { buffs: string[] });

  it("getBuffStats and getSpellScalingAttribute equal the TS for each buff and saved state", () => {
    expect(appStates.length).toBeGreaterThan(100);
    const keyLists = [
      [],
      ...data.buffs.map((buff) => [getBuffKey(buff)]),
      ...appStates.map((state) => state.buffs),
      ["no such buff"],
    ];
    for (const keys of keyLists) {
      const buffs = buffsWithKeys(keys);
      expect(engine.getBuffStats(keys)).toEqual(getBuffStats(buffs));
      expect(engine.getSpellScalingAttribute(keys)).toBe(getSpellScalingAttribute(buffs));
    }
  });

  it("getOffhandBuffChoices equals the TS for every powerstance weapon in every affinity", () => {
    let count = 0;
    for (const weapon of data.weapons) {
      if (!page.powerstanceWeapons.includes(weapon.weaponName)) continue;
      const state = {
        ...defaultAppState,
        offhandWeapon: weapon.weaponName,
        offhandAffinityId: weapon.affinityId,
      };
      const ts = getOffhandBuffChoices(weapon, data).map(getBuffKey);
      expect(engine.getOffhandBuffChoices(state), weapon.name).toEqual(ts);
      count++;
    }
    expect(count).toBeGreaterThan(500);
    expect(engine.getOffhandBuffChoices({ ...defaultAppState, offhandWeapon: null })).toEqual([]);
  });

  it("finds the debug Training Dummy area's settings at every NG+ level", () => {
    const [dummy] = trainingDummyArea.enemies;
    for (let ngPlus = 0; ngPlus <= 7; ngPlus++) {
      expect(
        engine.getEnemySettings(trainingDummyArea.name, getEnemyKey(dummy), ngPlus, false),
      ).toEqual(getEnemySettings(trainingDummyArea, dummy, ngPlus, false));
      expect(engine.getEnemySettings(trainingDummyArea.name, undefined, ngPlus, false)).toEqual(
        getAreaSettings(trainingDummyArea, ngPlus),
      );
    }
  });
});
