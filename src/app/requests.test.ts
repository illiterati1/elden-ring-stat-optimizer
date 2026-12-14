/**
 * The table's requests as the Rust engine builds them (its RequestBuilder) for the default app
 * state with some settings changed
 */
import { describe, expect, it } from "vitest";
import { AttackPowerType } from "../engine/types.ts";
import * as engine from "../engine/engine.ts";
import { getPageData } from "../engine/pageData.ts";
import { parseRequests, type RawRequests } from "./rustRequests.ts";
import { defaultAppState, type AppState } from "./useAppState.ts";

/** The table's requests for some settings (before top N), and whether a moveset was missing */
function tableRequests(settings: Partial<AppState>) {
  const builder = new engine.RequestBuilder({ ...defaultAppState, ...settings });
  try {
    const raw = builder.appRequests() as RawRequests & { movesetsMissing: boolean };
    return { unfilteredRequests: parseRequests(raw), movesetsMissing: raw.movesetsMissing };
  } finally {
    builder.free();
  }
}

/** Each request's row name (with plain spaces), with its reason if it isn't available */
const rows = (settings: Partial<AppState>) =>
  tableRequests(settings).unfilteredRequests.map((request) => {
    const name = request.row?.name.replaceAll("\u00a0", " ");
    return request.unavailableReason ? `${name}: ${request.unavailableReason}` : name;
  });

const fireGrease = getPageData(false).buffs.find(
  (buff) => buff.kind === "consumable" && buff.name === "Fire Grease",
)!.key;

describe("getTableRequests", () => {
  it("makes a row for each selected affinity of a weapon picked by name", () => {
    expect(rows({})).toEqual([
      "Uchigatana +25 · R1",
      "Heavy Uchigatana +25 · R1",
      "Keen Uchigatana +25 · R1",
      "Quality Uchigatana +25 · R1",
    ]);
  });

  it("makes a row for each grip, labeled, when two handing changes the result", () => {
    expect(rows({ grips: ["1h", "2h"], affinityIds: [0] })).toEqual([
      "Uchigatana +25 · 1H R1",
      "Uchigatana +25 · 2H R1",
    ]);
  });

  it("makes a row for each grip of a paired weapon, whose attacks differ", () => {
    expect(
      rows({ selectedWeapons: ["Twinned Knight Swords"], grips: ["1h", "2h"], affinityIds: [0] }),
    ).toEqual(["Twinned Knight Swords +25 · 1H R1", "Twinned Knight Swords +25 · 2H R1"]);
  });

  it("makes one unlabeled row when both grips work out the same", () => {
    expect(
      rows({
        selectedWeapons: ["Moonveil"],
        attacks: [],
        ashesOfWar: ["fixed"],
        grips: ["1h", "2h"],
      }),
    ).toEqual([
      "Moonveil +10 · Transient Moonlight (R1)",
      "Moonveil +10 · Transient Moonlight (R2)",
    ]);
  });

  it("gives critical hits one row with both grips, labeled with both by the weapon's 1H and 2H rows", () => {
    expect(rows({ attacks: ["Backstab", "R1"], grips: ["1h", "2h"], affinityIds: [0] })).toEqual([
      "Uchigatana +25 · 1H/2H Backstab",
      "Uchigatana +25 · 1H R1",
      "Uchigatana +25 · 2H R1",
    ]);
  });

  it("makes a row for each version of a fixed skill", () => {
    expect(rows({ selectedWeapons: ["Moonveil"], attacks: [], ashesOfWar: ["fixed"] })).toEqual([
      "Moonveil +10 · Transient Moonlight (R1)",
      "Moonveil +10 · Transient Moonlight (R2)",
    ]);
  });

  it("leaves out picked upgrade levels that are the same somber level", () => {
    expect(rows({ selectedWeapons: ["Moonveil"], upgradeLevels: [23, 24, 25] })).toEqual([
      "Moonveil +9 · R1",
      "Moonveil +10 · R1",
    ]);
  });

  it("names rows without an attack for spell scaling", () => {
    const settings: Partial<AppState> = {
      objective: "spellScaling",
      selectedWeapons: ["Astrologer's Staff"],
    };
    expect(rows(settings)).toEqual(["Astrologer's Staff +25"]);
    expect(tableRequests(settings).unfilteredRequests[0].attack).toBeUndefined();
  });

  it("shows weapons left out for themselves with the reason", () => {
    expect(rows({ selectedWeapons: ["Longbow", "Moonveil"], affinityIds: [] })).toEqual([
      "Moonveil +10 · R1",
      "Longbow +25 · R1: No ammunition selected",
    ]);
    expect(rows({ selectedWeapons: ["Uchigatana"], affinityIds: [-1] })).toEqual([
      "Uchigatana +25 · R1: No affinity selected",
    ]);
    expect(rows({ selectedWeapons: ["Moonveil"], onlyBuffable: true })).toEqual([
      "Moonveil +10 · R1: Can't be buffed",
    ]);
  });

  it("leaves out unbuffable affinities with only buffable weapons", () => {
    expect(rows({ onlyBuffable: true, affinityIds: [0, 4] })).toEqual(["Uchigatana +25 · R1"]);
  });

  it("shows attacks too slow for the time to dodge with the reason", () => {
    expect(
      rows({
        selectedWeapons: ["Zweihander"],
        affinityIds: [0],
        chainLimit: { mode: "seconds", steps: 3, seconds: 0.5 },
      }),
    ).toEqual([
      "Zweihander +25 · R1: No attack can be performed quickly enough to roll within the time to dodge",
    ]);
  });

  it("shows a powerstance attack with an off hand weapon it doesn't powerstance with", () => {
    expect(
      rows({ attacks: ["Powerstance L1"], offhandWeapon: "Longsword", affinityIds: [0] }),
    ).toEqual(["Uchigatana +25 · Powerstance L1: Doesn't powerstance with Longsword"]);
  });

  it("uses an off hand weapon it powerstances with", () => {
    const [request] = tableRequests({
      attacks: ["Powerstance L1"],
      offhandWeapon: "Nagakiba",
      affinityIds: [0],
    }).unfilteredRequests;
    expect(request.unavailableReason).toBeUndefined();
    expect(request.offhand?.weapon).toBe("Nagakiba");
  });

  it("leaves out a weapon without the attack, noting the missing moveset", () => {
    const { unfilteredRequests, movesetsMissing } = tableRequests({
      selectedWeapons: ["Astrologer's Staff"],
      ashesOfWar: ["fixed"],
    });
    expect(unfilteredRequests).toEqual([]);
    expect(movesetsMissing).toBe(true);
    // An attack none of the picked weapons has isn't one of the attack choices, so it isn't chosen
    // (as the TS getAppRequests did; the TS test of getTableRequests passed it in unchecked): no
    // requests, and nothing chosen to miss
    const unchosen = tableRequests({ selectedWeapons: ["Astrologer's Staff"] });
    expect(
      engine.getAttackChoices({ ...defaultAppState, selectedWeapons: ["Astrologer's Staff"] }),
    ).not.toContain("R1");
    expect(unchosen.unfilteredRequests).toEqual([]);
    expect(unchosen.movesetsMissing).toBe(false);
  });
});

describe("getWeaponRequestBuilder", () => {
  const request = (settings: Partial<AppState>) => tableRequests(settings).unfilteredRequests[0];
  const hasFireGrease = (settings: Partial<AppState>) =>
    !!request({ affinityIds: [0], buffs: [fireGrease], ...settings }).buffs?.some(
      (effect) => effect.flat?.[AttackPowerType.FIRE],
    );

  it("applies a weapon buff only to weapons that can be buffed", () => {
    expect(hasFireGrease({})).toBe(true);
    expect(hasFireGrease({ selectedWeapons: ["Moonveil"] })).toBe(false);
  });

  it("counts additional levels from the current or planned level, whichever is higher", () => {
    const stats = { ...defaultAppState.stats, str: 30 };
    expect(request({ stats }).limits.maxLevels).toBe(50);
    expect(request({ stats, plannedStats: { str: 40 } }).limits.maxLevels).toBe(50);
    // (a respec frees 16 levels, which the optimizer counts from the plan)
    expect(request({ stats, plannedStats: { str: 14 } }).limits.maxLevels).toBe(66);
  });

  it("drops the limits fast mode can't apply", () => {
    const limits = {
      ...defaultAppState.limits,
      minGain: { enabled: true, value: 2, relative: false },
      targetValue: { enabled: true, value: 600 },
    };
    expect(request({ limits }).limits).toMatchObject({ minGainPerLevel: 2, targetValue: 600 });
    expect(request({ limits, fastMode: true }).limits).toMatchObject({
      minGainPerLevel: null,
      targetValue: null,
    });
  });

  it("starts from the plan, with the current level", () => {
    const { startLevel, currentLevel, attributes } = request({ plannedStats: { str: 20 } });
    expect(startLevel - currentLevel!).toBe(6);
    expect(attributes.str).toBe(20);
  });
});
