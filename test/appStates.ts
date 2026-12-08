/**
 * Generated app settings for tests that run the app's request building (getAppRequests) on many
 * different states: buff stacks that follow the pickers' rules, with weapons of each kind (melee,
 * catalysts, bows, powerstance pairs, paired and unique-skill weapons), attacks, skills, enemies
 * and limits. Seeded, so the same states come out every time (heavy-compare.test.ts and the saved
 * request-building outputs, fixtures/requests.jsonl.gz, both use them). withFilterVariant gives
 * a state with weapon filters on, as the generated ones all have none.
 */
import type { GameData } from "../src/app/appRequests.ts";
import { getOffhandBuffChoices, getCatalysts } from "../src/app/appRequests.ts";
import { defaultAppState, type AppState } from "../src/app/useAppState.ts";
import {
  buffsConflict,
  getBuffKey,
  getHpStops,
  getSpellScalingAttribute,
  hasStackTiers,
  isWeaponOnlyBuff,
  type Buff,
} from "../src/app/useBuffs.ts";
import { getAshChoices, fixedSkillsChoice } from "../src/app/useAshes.ts";
import { getAmmoKey, weaponTypeAmmoClasses } from "../src/app/useAmmo.ts";
import { getEnemySettings } from "../src/app/useEnemies.ts";
import { startingClasses } from "../src/optimizer/startingClasses.ts";
import { powerstancesWith } from "../src/app/weaponRequests.ts";
import { allDamageTypes, allStatusTypes } from "../src/calculator/attackPowerTypes.ts";
import { allAttributes } from "../src/calculator/attributes.ts";
import { allPhysicalTypes } from "../src/optimizer/defense.ts";
import { defaultWeaponFilters, type WeaponFilters } from "../src/app/weaponFilters.ts";

export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random starting class stats with some attributes raised */
export const randomStats = (rng: () => number) => {
  const pickOne = <T>(list: readonly T[]) => list[Math.floor(rng() * list.length)];
  const cls = pickOne(Object.keys(startingClasses)) as keyof typeof startingClasses;
  const stats = { ...startingClasses[cls] };
  for (const a of ["str", "dex", "int", "fai", "arc"] as const) {
    if (rng() < 0.5) stats[a] = Math.min(99, stats[a] + Math.floor(rng() * 40));
  }
  return { cls, stats };
};

export interface GeneratedState {
  state: AppState;
  /** Which kind of weapon the state is for */
  kind: string;
  /** The buffs picked */
  selected: Buff[];
  /** Whether as many buffs as fit were picked */
  maximal: boolean;
}

/**
 * The states with what they were made from. A caller that draws more random numbers of its own
 * from the same `rng` between states (heavy-compare does) gets different states than one that
 * doesn't.
 */
export function* generateAppStates(
  data: GameData,
  rng: () => number,
  count = 14000,
): Generator<GeneratedState> {
  const { weapons, buffs, ammo, ashes, enemyAreas } = data;
  const pickOne = <T>(list: readonly T[]) => list[Math.floor(rng() * list.length)];
  const shuffle = <T>(list: readonly T[]) => {
    const out = [...list];
    for (let k = out.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      [out[k], out[j]] = [out[j], out[k]];
    }
    return out;
  };
  const byName = new Map<string, typeof weapons[number]>();
  for (const weapon of weapons)
    if (!byName.has(weapon.weaponName)) byName.set(weapon.weaponName, weapon);
  const baseList = [...byName.values()];
  const ranged = baseList.filter((w) => weaponTypeAmmoClasses.has(w.weaponType));
  const catalystList = baseList.filter((w) => w.sorceryTool || w.incantationTool);
  const pairedList = baseList.filter((w) => w.paired);
  const melee = baseList.filter(
    (w) => !weaponTypeAmmoClasses.has(w.weaponType) && !w.sorceryTool && !w.incantationTool,
  );
  const types = [...new Set(melee.map((w) => w.weaponType))];
  const uniqueSkillWeapons = [
    ...new Set(buffs.filter(isWeaponOnlyBuff).flatMap((b) => Object.keys(b.weapons!))),
  ].filter((name) => byName.has(name));
  const catalysts = getCatalysts(weapons);
  const ashChoices = getAshChoices(ashes).map(({ value }) => value);
  const enemies = enemyAreas.flatMap((area) =>
    area.enemies.filter((e) => !e.friendly).map((enemy) => ({ area, enemy })),
  );
  const meleeAttacks = [
    "R1",
    "R2",
    "Charged R2",
    "Running R1",
    "Running R2",
    "Rolling R1",
    "Crouching R1",
    "Backstep R1",
    "Jumping R1",
    "Jumping R2",
    "Guard Counter",
    "Backstab",
    "Riposte",
    "Large Riposte",
    "Small Riposte",
    "Mounted R1/L1",
    "Mounted R2/L2",
  ] as const;
  const psAttacks = [
    "Powerstance L1",
    "Powerstance Running L1",
    "Powerstance Rolling L1",
    "Powerstance Crouching L1",
    "Powerstance Backstep L1",
    "Powerstance Jumping L1",
  ] as const;

  /** A valid stack: the BuffSettings pickers' rules (caps, one per slot/type, conflicts, groups) */
  const pickBuffs = (size: number, weaponNames: Set<string>, weaponBuffFirst: boolean) => {
    const selected: Buff[] = [];
    const count = (pred: (b: Buff) => boolean) => selected.filter(pred).length;
    const groupedPicker = (b: Buff) =>
      b.kind === "debuff"
        ? "debuff"
        : b.kind === "weaponEffect"
        ? "weaponEffect"
        : b.type === "unique"
        ? "unique"
        : undefined;
    const allowed = (b: Buff) => {
      if (selected.includes(b)) return false;
      if (selected.some((other) => buffsConflict(other, b))) return false;
      if (isWeaponOnlyBuff(b)) return Object.keys(b.weapons!).some((n) => weaponNames.has(n));
      switch (b.kind) {
        case "tear":
          if (count((o) => o.kind === "tear") >= 2) return false;
          break;
        case "talisman":
          if (count((o) => o.kind === "talisman") >= 4) return false;
          break;
        case "armor":
          if (selected.some((o) => o.exclusive?.includes("armor"))) return false;
          if (selected.some((o) => o.kind === "armor" && o.slot === b.slot)) return false;
          break;
        case "offhand":
          if (count((o) => o.kind === "offhand") >= 1) return false;
          break;
      }
      if (b.exclusive?.includes("armor") && selected.some((o) => o.kind === "armor")) return false;
      if (b.type === "weapon" || b.type === "body" || b.type === "aura") {
        if (selected.some((o) => o.type === b.type && !isWeaponOnlyBuff(o))) return false;
      }
      const picker = groupedPicker(b);
      if (picker) {
        const groups = new Set(b.effects.map((e) => e.group).filter(Boolean));
        if (
          selected.some(
            (o) => groupedPicker(o) === picker && o.effects.some((e) => groups.has(e.group)),
          )
        )
          return false;
      }
      return true;
    };
    const order = shuffle(buffs);
    if (weaponBuffFirst) {
      const wb = shuffle(buffs.filter((b) => b.type === "weapon" && !isWeaponOnlyBuff(b)))[0];
      if (wb) selected.push(wb);
    }
    // weapons' own skills' buffs when their weapons are picked, half the time
    for (const b of buffs.filter(isWeaponOnlyBuff)) {
      if (rng() < 0.5 && allowed(b)) selected.push(b);
    }
    for (const b of order) {
      if (selected.length >= size) break;
      if (allowed(b)) selected.push(b);
    }
    return selected;
  };

  for (let n = 0; n < count; n++) {
    const kind = pickOne([
      "melee",
      "melee",
      "melee",
      "catalyst",
      "ranged",
      "powerstance",
      "powerstance",
      "paired",
      "unique",
    ]);
    let selectedWeapons: string[] = [];
    let offhandWeapon: string | null = null;
    let attacks: string[] = [];
    let selectedAmmo: string[] = [];
    const someAttacks = (n: number) => shuffle(meleeAttacks).slice(0, n);
    if (kind === "melee") {
      const type = pickOne(types);
      const ofType = melee.filter((w) => w.weaponType === type);
      selectedWeapons = shuffle(ofType)
        .slice(0, 1 + Math.floor(rng() * 3))
        .map((w) => w.weaponName);
      attacks = ["R1", ...someAttacks(1 + Math.floor(rng() * 3))];
    } else if (kind === "catalyst") {
      selectedWeapons = shuffle(catalystList)
        .slice(0, 2)
        .map((w) => w.weaponName);
      attacks = ["R1", ...someAttacks(2)];
    } else if (kind === "ranged") {
      const bow = pickOne(ranged);
      selectedWeapons = [bow.weaponName];
      const cls = weaponTypeAmmoClasses.get(bow.weaponType);
      selectedAmmo = shuffle(ammo.filter((g) => g.class === cls))
        .slice(0, 2)
        .map(getAmmoKey);
      attacks = ["Standard Shot", "R1", ...someAttacks(1)];
    } else if (kind === "powerstance") {
      const main = pickOne(melee.filter((w) => !w.paired));
      const partners = melee.filter((w) => powerstancesWith(main, w));
      const off = rng() < 0.2 ? main : pickOne(partners.length ? partners : [main]);
      selectedWeapons = [main.weaponName];
      offhandWeapon = off.weaponName;
      attacks = [...shuffle(psAttacks).slice(0, 2), "R1", ...someAttacks(1)];
    } else if (kind === "paired") {
      selectedWeapons = shuffle(pairedList)
        .slice(0, 2)
        .map((w) => w.weaponName);
      attacks = ["R1", ...someAttacks(2)];
    } else {
      selectedWeapons = shuffle(uniqueSkillWeapons).slice(0, 2);
      attacks = ["R1", ...someAttacks(1)];
    }
    const weaponNames = new Set(selectedWeapons);
    const maximal = rng() < 0.15;
    const size = maximal ? 1000 : 3 + Math.floor(rng() * 8);
    const selected = pickBuffs(size, weaponNames, rng() < 0.75);
    const spellScaling = getSpellScalingAttribute(selected.filter((b) => b.type === "weapon"));
    let catalyst = "";
    if (spellScaling && rng() < 0.85) {
      catalyst = pickOne(
        catalysts.filter((w) => (spellScaling === "int" ? w.sorceryTool : w.incantationTool)),
      ).weaponName;
    }
    const hpStops = getHpStops(selected);
    const { cls, stats } = randomStats(rng);
    let enemy: Partial<AppState> = {};
    const enemyRoll = rng();
    const ngPlus = rng() < 0.2 ? 1 + Math.floor(rng() * 7) : 0;
    if (enemyRoll < 0.5 && enemies.length) {
      const { area, enemy: e } = pickOne(enemies);
      enemy = getEnemySettings(area, e, ngPlus, rng() < 0.3);
    } else if (enemyRoll < 0.75) {
      const r = () => ({ defense: Math.floor(rng() * 200), negation: Math.floor(rng() * 80) - 20 });
      enemy = {
        defenses: { 0: r(), 1: r(), 2: r(), 3: r(), 4: r() } as AppState["defenses"],
        physicalNegation: {
          standard: 10,
          slash: Math.floor(rng() * 40) - 10,
          strike: -10,
          pierce: 20,
        },
        enemyHp: rng() < 0.5 ? Math.floor(500 + rng() * 30000) : 0,
        enemyTypes:
          rng() < 0.3 ? [pickOne(["star", "death", "ancientDragon", "dragon"] as const)] : [],
      };
    }
    const offhandBuffChoices = offhandWeapon
      ? getOffhandBuffChoices(
          weapons.find((w) => w.weaponName === offhandWeapon),
          data,
        )
      : [];
    const limitsRoll = rng();
    const state: AppState = {
      ...defaultAppState,
      startingClass: cls,
      stats,
      buffs: selected.map(getBuffKey),
      stackTier: (selected.some(hasStackTiers)
        ? Math.floor(rng() * 4)
        : 3) as AppState["stackTier"],
      catalyst,
      catalystUpgradeLevel: pickOne([25, 25, 10, 0]),
      equipWeight: Math.floor(rng() * 100),
      health: hpStops.length ? pickOne(hpStops) : 100,
      upgradeLevels: pickOne([[25], [25], [0, 25], [10]]),
      grips: pickOne([["1h"], ["2h"], ["1h", "2h"], ["1h", "2h"]]) as AppState["grips"],
      chainLimit: pickOne([
        { mode: "none", steps: 3, seconds: 2 },
        { mode: "steps", steps: 2, seconds: 2 },
        { mode: "seconds", steps: 3, seconds: 1.5 },
      ]) as AppState["chainLimit"],
      fastMode: rng() < 0.3,
      meetRequirements: rng() < 0.7,
      objective: (rng() < 0.85
        ? "totalAttack"
        : kind === "catalyst" && rng() < 0.5
        ? "spellScaling"
        : Math.floor(rng() * 5)) as AppState["objective"],
      limits: {
        maxLevels: {
          enabled: limitsRoll < 0.7,
          mode: pickOne(["additional", "absolute", "runes"] as const),
          values: {
            additional: Math.floor(rng() * 80),
            absolute: 60 + Math.floor(rng() * 90),
            runes: Math.floor(rng() * 3e6),
          },
        },
        minGain: { enabled: rng() < 0.2, value: rng() * 3, relative: rng() < 0.5 },
        targetValue: { enabled: rng() < 0.1, value: 300 + rng() * 600 },
        targetPotential: { enabled: rng() < 0.1, value: 60 + rng() * 35 },
        minPotentialPerRemainingLevel: { enabled: rng() < 0.1, value: rng() * 0.5 },
      },
      ...enemy,
      ngPlus,
      scadutreeBlessing: rng() < 0.3,
      scadutreeBlessingLevel: Math.floor(rng() * 21),
      attacks: [...new Set(attacks)] as AppState["attacks"],
      ashesOfWar: [
        ...(rng() < 0.6 ? [fixedSkillsChoice] : []),
        ...(rng() < 0.3 ? shuffle(ashChoices).slice(0, 2) : []),
      ],
      offhandWeapon,
      offhandUpgradeLevel: pickOne([25, 10]),
      offhandAffinityId: offhandWeapon ? pickOne([0, 1, 2, 3, 4, 8, 11, -1]) : null,
      offhandBuff:
        offhandBuffChoices.length && rng() < 0.6 ? getBuffKey(pickOne(offhandBuffChoices)) : null,
      chainWeight: pickOne([0, 0.5, 1]),
      sumChains: rng() < 0.3,
      selectedWeapons,
      affinityIds: [...new Set([0, -1, pickOne([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])])],
      selectedAmmo,
      weaponTypes: [],
      onlyBuffable: false,
    };
    yield { state, kind, selected, maximal };
  }
}

/** The states, generated from the seed */
export function* appStates(data: GameData, seed = 20261205, count = 14000): Generator<AppState> {
  for (const { state } of generateAppStates(data, mulberry32(seed), count)) yield state;
}

/**
 * The weapon filters (and Only buffable) a state's filtered copy gets: one kind of filter, or a
 * few at once. The generated states all keep the default (no) filters, so request building's
 * filtering (passesFilters) is tested on these copies. No random numbers: the n-th copy of a state
 * always gets the same filters, whatever else draws from the states' rng.
 */
const filterVariants: {
  name: string;
  filters: (n: number) => Partial<WeaponFilters>;
  onlyBuffable?: boolean;
}[] = [
  { name: "baseGameOnly", filters: () => ({ baseGameOnly: true }) },
  {
    name: "damageTypes",
    filters: (n) => ({ damageTypes: [allDamageTypes[n % allDamageTypes.length]] }),
  },
  {
    name: "statusTypes",
    filters: (n) => ({ statusTypes: [allStatusTypes[n % allStatusTypes.length]] }),
  },
  {
    name: "maxWeight",
    filters: (n) => ({ maxWeight: { enabled: true, value: [1.5, 3, 4.5, 6, 9, 12.5][n % 6] } }),
  },
  {
    name: "maxRequirements",
    filters: (n) => ({
      maxRequirements: {
        enabled: true,
        value: {
          str: [10, 16, 25, 99][n % 4],
          dex: [12, 20, 99][n % 3],
          int: [0, 15, 99, 30, 99][n % 5],
          fai: [99, 0, 20, 99][n % 4],
          arc: [99, 10, 99][n % 3],
        },
      },
    }),
  },
  {
    name: "scalesWith",
    filters: (n) => ({
      scalesWith:
        n % 3 === 2
          ? [allAttributes[n % 5], allAttributes[(n + 1) % 5]]
          : [allAttributes[n % allAttributes.length]],
    }),
  },
  {
    name: "physicalTypes",
    filters: (n) => ({
      physicalTypes:
        n % 3 === 2
          ? [allPhysicalTypes[n % 4], allPhysicalTypes[(n + 2) % 4]]
          : [allPhysicalTypes[n % allPhysicalTypes.length]],
    }),
  },
  {
    name: "damageTypes+physicalTypes+maxWeight",
    filters: (n) => ({
      damageTypes: [allDamageTypes[n % 5], allDamageTypes[(n + 2) % 5]],
      physicalTypes: [allPhysicalTypes[n % 4]],
      maxWeight: { enabled: true, value: 8 },
    }),
  },
  {
    name: "baseGameOnly+statusTypes+scalesWith+maxRequirements",
    filters: (n) => ({
      baseGameOnly: true,
      statusTypes: [allStatusTypes[n % 7], allStatusTypes[(n + 3) % 7]],
      scalesWith: [allAttributes[n % 5]],
      maxRequirements: {
        enabled: true,
        value: { str: 30, dex: 30, int: 30, fai: 30, arc: 30 },
      },
    }),
  },
  {
    name: "onlyBuffable+damageTypes",
    filters: (n) => ({ damageTypes: [allDamageTypes[n % 5]] }),
    onlyBuffable: true,
  },
];

/**
 * @returns the state with weapon filters on (see filterVariants), the n-th kind of them, and a
 * label for them
 */
export function withFilterVariant(state: AppState, n: number): { name: string; state: AppState } {
  const variant = filterVariants[n % filterVariants.length];
  const round = Math.floor(n / filterVariants.length);
  return {
    name: variant.name,
    state: {
      ...state,
      weaponFilters: { ...defaultWeaponFilters, ...variant.filters(round) },
      onlyBuffable: variant.onlyBuffable ?? state.onlyBuffable,
    },
  };
}
