/**
 * Optimizer inputs covering the kinds of attack and buff situations: every weapon plain, with each
 * of its attacks, its skills and Ashes of War, each buff that changes its attack or scaling, and
 * each ranged weapon with each of its ammunition. Not a test file: a harness iterates allCases().
 */
import { readFileSync } from "node:fs";
import type { Attribute, Weapon } from "../src/calculator/calculator.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import type { BuildRequest } from "../src/optimizer/build.ts";
import type { Limits } from "../src/optimizer/limits.ts";
import {
  allAttacks,
  canTwoHand,
  expandMovesets,
  getAttackData,
  type Movesets,
} from "../src/app/useMovesets.ts";
import { getAshAttacks, getAshChoices, type Ashes } from "../src/app/useAshes.ts";
import {
  getBuffEffects,
  getHpStops,
  getSpellScalingAttribute,
  type Buff,
} from "../src/app/useBuffs.ts";
import { isBuffable, type Buffable } from "../src/app/useBuffable.ts";
import {
  getAmmoLabel,
  weaponTypeAmmoClasses,
  withAmmo,
  type AmmoGroup,
} from "../src/app/useAmmo.ts";

const readJson = (path: string) =>
  JSON.parse(readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8"));

let data:
  | {
      weapons: Weapon[];
      movesets: Movesets;
      ashes: Ashes;
      buffs: Buff[];
      buffable: Buffable;
      ammo: AmmoGroup[];
    }
  | undefined;

function load() {
  data ??= {
    weapons: decodeRegulationData(readJson("regulation-vanilla-v1.17.js")),
    movesets: expandMovesets(readJson("movesets.json")),
    ashes: readJson("ashes.json"),
    buffs: readJson("buffs.json").buffs,
    buffable: readJson("buffable.json"),
    ammo: readJson("ammo.json"),
  };
  return data;
}

const noLimits: Limits = {
  maxLevels: null,
  minGainPerLevel: null,
  minRelativeGainPerLevel: null,
  runeBudget: null,
  targetValue: null,
  targetPotential: null,
  minPotentialPerRemainingLevel: null,
};

const defenses = Object.fromEntries(
  [0, 1, 2, 3, 4].map((damageType) => [damageType, { defense: 120, negation: 10 }]),
);

function baseRequest(weapon: Weapon, twoHanding: boolean): BuildRequest {
  return {
    weapon,
    regularUpgradeLevel: 25,
    twoHanding,
    startLevel: 9,
    attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
    bonusAttributes: { str: 0, dex: 0, int: 0, fai: 0, arc: 0 },
    objective: "totalAttack",
    limits: noLimits,
    defenses,
    physicalNegation: { standard: 0, slash: 20, strike: -15, pierce: 35 },
  };
}

const hands = (twoHanding: boolean) => (twoHanding ? "2h" : "1h");

/** Standard (0) or a weapon that can't be infused (-1) */
const isBaseAffinity = (weapon: Weapon) => weapon.affinityId <= 0;

/**
 * Infused weapons get only this many of the Ashes of War they can take (spread evenly through the
 * picker's choices), besides their own skill
 */
export const infusedAshSample = 8;

/** Catalysts for weapon buff spells that scale with one: a regular and a somber one each */
const catalystChoices: Record<"int" | "fai", [name: string, upgradeLevel: number][]> = {
  fai: [
    ["Finger Seal", 25],
    ["Golden Order Seal", 10],
  ],
  int: [
    ["Academy Glintstone Staff", 25],
    ["Carian Regal Scepter", 10],
  ],
};

/** Buff effects that change a weapon's attack or scaling, not just damage multipliers */
function changesAttack(effect: Buff["effects"][number]) {
  return !!(
    effect.flat ||
    effect.scalingBonus ||
    effect.spellScaling ||
    effect.attackPowerRates ||
    effect.status ||
    effect.hitStatus ||
    effect.hpDamage
  );
}

export function* allCases(): Generator<[label: string, request: BuildRequest]> {
  const { weapons, movesets, ashes, buffs, buffable, ammo } = load();

  // 1. Plain
  for (const weapon of weapons) {
    yield [`${weapon.name} | plain | - | 1h`, baseRequest(weapon, false)];
  }

  // 2. Attacks
  for (const weapon of weapons) {
    for (const attack of allAttacks) {
      for (const twoHanding of [false, true]) {
        if (twoHanding && !canTwoHand(movesets, weapon, attack)) continue;
        const attackData = getAttackData(movesets, weapon, attack, twoHanding, 0.5);
        if (!attackData) continue;
        yield [
          `${weapon.name} | attack | ${attack} | ${hands(twoHanding)}`,
          { ...baseRequest(weapon, twoHanding), attack: attackData },
        ];
      }
    }
  }

  // 3. Skills: the weapon's own (every version), and Ashes of War it can take
  const ashChoices = getAshChoices(ashes).map(({ value }) => value);
  for (const weapon of weapons) {
    const info = ashes.weapons[weapon.weaponName];
    if (!info) continue;
    const choices = new Set<string>([info.skill]);
    if (info.canChange) {
      if (isBaseAffinity(weapon)) {
        for (const choice of ashChoices) choices.add(choice);
      } else {
        // Only the ones this affinity can take, sampled evenly
        const valid = ashChoices.filter((choice) =>
          getAshAttacks(ashes, movesets, weapon, choice, false).some(({ ash }) => "attack" in ash),
        );
        const step = valid.length / infusedAshSample;
        for (let i = 0; i < Math.min(infusedAshSample, valid.length); i++) {
          choices.add(valid[Math.floor(i * step)]);
        }
      }
    }
    for (const choice of choices) {
      for (const twoHanding of [false, true]) {
        if (twoHanding && !canTwoHand(movesets, weapon)) continue;
        for (const { ash, variant } of getAshAttacks(ashes, movesets, weapon, choice, twoHanding)) {
          if (!("attack" in ash)) continue;
          const kind = !info.canChange || choice === info.skill ? "skill" : "ash";
          yield [
            `${weapon.name} | ${kind} | ${variant?.label ?? choice} | ${hands(twoHanding)}`,
            {
              ...baseRequest(weapon, twoHanding),
              attack: ash.attack,
              ...(variant && { skillVariant: variant }),
            },
          ];
        }
      }
    }
  }

  // 4. Buffs, each alone, on base affinity weapons plain and with their R1 (one handed)
  const catalysts = (name: string) => weapons.find((weapon) => weapon.weaponName === name)!;
  const baseWeapons = weapons.filter(isBaseAffinity);
  for (const buff of buffs) {
    // Each HP level the buff's effects change at
    const healths = getHpStops([buff]);
    for (const health of healths.length ? healths : [100]) {
      const healthLabel = healths.length ? ` @${health}% HP` : "";
      const generalEffects = getBuffEffects([buff], 3, health);
      const general = generalEffects.some(changesAttack);
      const spellScaling = getSpellScalingAttribute([buff]);
      for (const weapon of baseWeapons) {
        // The weapon's own skill's version (e.g. Golden Tempering on the Ornamental Straight Sword)
        const own = buff.weapons?.[weapon.weaponName];
        let effects;
        if (own) {
          effects = getBuffEffects([{ ...buff, effects: own }], 3, health);
          if (!effects.some(changesAttack)) continue;
        } else {
          if (!general) continue;
          // Weapon buffs only go on weapons that can take them (App.tsx's weaponBuffApplies)
          if (buff.type === "weapon") {
            if (buff.kind === "skill") {
              const ashInfo = ashes.ashes.find((ash) => ash.name === buff.name);
              if (
                !ashes.weapons[weapon.weaponName]?.canChange ||
                !ashInfo ||
                !ashInfo.mounts.includes(weapon.weaponType) ||
                !ashInfo.affinities.includes(weapon.affinityId)
              ) {
                continue;
              }
            } else if (!isBuffable(buffable, weapon)) {
              continue;
            }
          }
          effects = generalEffects;
        }
        // A spell that scales with its catalyst, cast with each of the catalysts for it
        const casts: (Partial<BuildRequest> & { label?: string })[] =
          spellScaling && !own
            ? catalystChoices[spellScaling as keyof typeof catalystChoices].map(
                ([name, upgradeLevel]) => {
                  const catalyst = catalysts(name);
                  const castingRequirements: Partial<Record<Attribute, number>> = {};
                  for (const requirements of [catalyst.requirements, buff.requirements ?? {}]) {
                    for (const [attribute, value] of Object.entries(requirements) as [
                      Attribute,
                      number,
                    ][]) {
                      castingRequirements[attribute] = Math.max(
                        castingRequirements[attribute] ?? 0,
                        value,
                      );
                    }
                  }
                  return {
                    label: ` (${name} +${upgradeLevel})`,
                    catalyst,
                    catalystUpgradeLevel: upgradeLevel,
                    castingRequirements,
                  };
                },
              )
            : [{}];
        for (const { label = "", ...cast } of casts) {
          const detail = `${buff.kind}:${buff.name}${healthLabel}${label}`;
          yield [
            `${weapon.name} | buff | ${detail} | 1h`,
            { ...baseRequest(weapon, false), buffs: effects, ...cast },
          ];
          const r1 = getAttackData(movesets, weapon, "R1", false, 0.5);
          if (r1) {
            yield [
              `${weapon.name} | buff+R1 | ${detail} | 1h`,
              { ...baseRequest(weapon, false), attack: r1, buffs: effects, ...cast },
            ];
          }
        }
      }
    }
  }

  // 5. Ranged weapons with each ammunition they fire, plain and shooting (two handed, as bows are)
  for (const weapon of weapons) {
    const ammoClass = weaponTypeAmmoClasses.get(weapon.weaponType);
    if (!ammoClass) continue;
    for (const group of ammo.filter((group) => group.class === ammoClass)) {
      const loaded = withAmmo(weapon, group);
      const label = getAmmoLabel(group);
      yield [`${loaded.name} | ammo | ${label} plain | 2h`, baseRequest(loaded, true)];
      const shot = getAttackData(movesets, loaded, "Standard Shot", true, 0.5);
      if (shot) {
        yield [
          `${loaded.name} | ammo | ${label} Standard Shot | 2h`,
          { ...baseRequest(loaded, true), attack: shot },
        ];
      }
    }
  }
}
