import { useEffect, useState } from "react";
import { allDamageTypes, AttackPowerType, type Weapon } from "../calculator/calculator.ts";
import { allPhysicalTypes, type PhysicalType } from "../optimizer/defense.ts";
import {
  getEarliestAttack,
  type AttackData,
  type AttackDataHit,
  type HpDamage,
  type SkillUpkeep,
  type StepTimes,
} from "../optimizer/build.ts";
import {
  allAttacks,
  chargedStamina,
  getAttackData,
  limitChainLength,
  tooSlowReason,
  getStanceBase,
  stepStartDelay,
  type AttackName,
  type ChainLimit,
  type Movesets,
} from "./useMovesets.ts";

/** A row's attack when it's a skill (Ash of War picker choices) rather than an attack */
export const ashAttack = "ash";
/** The Ash of War picker's choice for weapons' fixed skills (ones that can't take an Ash of War) */
export const fixedSkillsChoice = "fixed";

/**
 * [motion value, status motion value, stance motion value, physical type, details?], like a moveset
 * hit, except physical type 4 and 5 are the weapon's own first and second types
 */
type AshHit = [
  number | number[],
  number,
  number,
  number,
  {
    flat?: number[];
    /** True for flat attack not added to the weapon's base attack, assumed not to scale */
    fixed?: boolean;
    correct?: Weapon["attackElementCorrect"];
    /** Its overwritten scaling's Influence*CorrectRate, e.g. Lifesteal Fist's grab's */
    influence?: Weapon["attackElementInfluence"];
    noTwoHandBonus?: boolean;
    kind?: string;
    tick?: boolean;
    /** Seconds between a projectile tick's hits */
    tickInterval?: number;
    /** How long ticks last, in seconds, if known (e.g. a lingering cloud's) */
    tickDuration?: number;
    /** Seconds before the first tick, if not right away */
    tickDelay?: number;
    /** Flat stance damage */
    stance?: number;
    /** The skill's own weapon buff's flat attack by damage type */
    buff?: number[];
    /** How much of a weapon buff's flat attack the hit gets, in percent, if not 100 */
    buffMotionValue?: number;
    /** The hit's own damage multipliers by damage type, from an effect its skill applies */
    damageRates?: number[];
    /** True for a critical hit (AtkParam throwFlag 2, e.g. a throw's), which gets criticalRate */
    critical?: boolean;
    /** Damage over time of a percentage of the enemy's max HP, e.g. black flame */
    hpDamage?: HpDamage;
    /** True for a hit left out of the total, whose damage the skill's note shows instead */
    uncounted?: boolean;
    /** True for a hit shown with the others but not counted in the total */
    notCounted?: boolean;
    /** Attack subcategories, which some buffs only apply to (e.g. 112 Skill Attack) */
    categories?: number[];
    /**
     * Status buildup the hit applies through its own effects, by AttackPowerType: as is, or with
     * the weapon's status correction (e.g. Blood Blade's projectile 60 and slash 55 blood loss)
     */
    status?: Partial<Record<AttackPowerType, number>>;
    scaledStatus?: Partial<Record<AttackPowerType, number>>;
  }?,
];

interface SkillHits {
  /** Empty for skills that only do damage with follow-ups, e.g. stances like Unsheathe */
  main: AshHit[];
  /** A bow's skill's main attack with ammunition that fires it differently, by its name */
  ammo?: Record<string, AshHit[]>;
  /** A follow-up's note is shown with its results, e.g. that it can hit more than counted */
  followUps: {
    label: string;
    hands?: "1h" | "2h";
    hits: AshHit[];
    note?: string;
    /** The button a chain's step is done with, if not its label's, e.g. Flame Skewer's #2 (R2) */
    button?: "R1" | "R2";
  }[];
  /** True if this version puts its own weapon buff on the weapon, e.g. the Dragon Halberd's */
  weaponBuff?: boolean;
  /** For a buff that changes the weapon's own attacks, casting it again (see AttackData upkeep) */
  upkeep?: SkillUpkeep;
  /**
   * For a buff that changes the weapon's own attacks (weaponAttackSkills), the hits it adds to them,
   * by attack and hands ("R2|1h"): each step's (until the last that has one), the version whose hit
   * it is, when it hits after the step's start, and whether it's the left hand
   * weapon's
   */
  extraHits?: Record<string, { hit: string; time: number; left?: boolean }[][]>;
  /** A note shown with this version's results, e.g. the Wing of Astel's Nebula's */
  note?: string;
  /**
   * Each part's timing (the main attack's is ""), by the weapon animation range it's for
   * (Ashes["weapons"] skillRange; "0" is the default), from the skill's animations
   */
  timing?: Record<string, Record<string, SkillPartTiming>>;
}

/** A skill part's timing, in seconds from when its animation starts (see build_ash_data.py) */
interface SkillPartTiming {
  /**
   * For an uncharged version, how long after the press its animation starts: once the charged
   * one's charging window opens (like tapped R2s)
   */
  start?: number;
  hits: number[];
  /**
   * Each of the part's hits' own time, in order (null if unknown), where they aren't just its
   * animation's hits
   */
  hitTimes?: (number | null)[];
  /** Which of the part's hits' times are approximate (projectiles': when they're created) */
  approximate?: number[];
  /** When it can be cancelled into another skill (or its chain's next step) */
  L2?: number;
  /**
   * Until when using it again doesn't add to it (its effects don't stack, e.g. Deadly Poison
   * Spray's cloud), so it's repeated from then for its cycle, though it can be used again sooner
   */
  noStack?: number;
  R1?: number;
  R2?: number;
  rightHandAttack?: number;
  /** When it can be rolled out of after its last hit */
  roll?: number;
  /** When it can be rolled out of before its last hit, skipping the hits after (e.g. Flame Dance) */
  earlyRolls?: number[];
  /** True if the last early roll's window stays open past the last hit (so it's the same roll) */
  earlyRollStaysOpen?: boolean;
  block?: number;
  /** When moving can end it */
  move?: number;
  /**
   * Its stamina costs (for a loop, each pass's), each window's, before the weapon's staminaRate (each
   * is rounded down after it, see chargedStamina)
   */
  stamina?: number[];
  /** For a loop, how long each pass takes */
  loop?: number;
  /**
   * For a loop, how long until it starts; for a stance's chain that doesn't go back through the
   * stance, how long from the press until its first step's (e.g. Muleta's R2)
   */
  opening?: number;
  /**
   * For a loop with hits before its first pass (e.g. Spinning Wheel's), when they land in its
   * animation, and how many of its hits they are: the opening is a step of its own, done once
   */
  openingHits?: number[];
  loopFrom?: number;
  /** For a loop with hits before its first pass, its opening's stamina costs, if measured */
  openingStamina?: number[];
}

/**
 * A skill's steps, for their timing: each step's part (its label, "" for the main attack), the
 * button that goes on to the next step, and whether the attack can't be repeated on its own (a
 * loop's follow-up)
 */
interface SkillStepPart {
  label: string;
  next?: "R1" | "R2" | "L2";
  /** The button the last step repeats with (an L2 for most skills) */
  repeat?: "R1" | "R2" | "L2";
  noRepeat?: boolean;
  /** The last step can't be done again right away: it's over once anything can follow it */
  oneOff?: boolean;
  /**
   * The chain is cut short at this, its last step (the limit that cut it), like the weapon's own
   * chains: cut to a number of steps, it's over once anything but an attack can follow it (a roll,
   * blocking, or moving); cut to a time to dodge, once a roll can start
   */
  cutShort?: ChainLimit;
}

/** Twinblades' skill animation range, and the one they use for skills it lacks (see getPartTiming) */
const TWINBLADE_SKILL_RANGE = 2400;
const TWINBLADE_FALLBACK_RANGE = "300";

/**
 * @returns a part's timing: its own for the hands (a follow-up for one or two handing only, keyed
 * "label|hands", e.g. War Cry's "R2 #1|2h"), or else its label's, for the weapon's animation range
 * or else the default one. Twinblades' range (2400) falls back to their wepmotionBothHandId's (300)
 * first: Double Slash, with no twinblade animations, plays 612040300 on Quality Twinned Knight
 * Swords +25 (er-logger, 2026-11-26 17-37-47: hits 45 and 67 frames into #1, 49, 72 and 94 into #2)
 */
function getPartTiming(hits: SkillHits, skillRange: number, label: string, hands?: "1h" | "2h") {
  const own = hits.timing?.[String(skillRange)] ?? {};
  const fallback = {
    ...hits.timing?.["0"],
    ...(skillRange === TWINBLADE_SKILL_RANGE && hits.timing?.[TWINBLADE_FALLBACK_RANGE]),
  };
  const handsKey = hands && `${label}|${hands}`;
  return (
    (handsKey && (own[handsKey] ?? fallback[handsKey])) ||
    own[label] ||
    fallback[label] ||
    undefined
  );
}

/**
 * @returns each step's times (see getAttackData's), from a version's timing for the weapon's
 * animation range, or undefined if any step's aren't known. A step goes on to the next with its
 * button (or an R1/R2), and the last step repeats with another skill (L2, or an R1/R2). A
 * loop's step is one pass, repeated.
 */
function getSkillStepTimes(
  hits: SkillHits,
  skillRange: number,
  parts: SkillStepPart[],
  hands?: "1h" | "2h",
): StepTimes[] | undefined {
  const timings = parts.map(({ label }) => getPartTiming(hits, skillRange, label, hands));
  if (!timings.length || timings.some((timing) => !timing)) return undefined;
  return parts.flatMap(
    ({ label, next: button, repeat, noRepeat, oneOff, cutShort }, i): StepTimes[] => {
      const timing = timings[i]!;
      // Each counted hit's own time (see SkillPartTiming hitTimes), if the part's hits are known
      const partHits = label
        ? hits.followUps.find((followUp) => followUp.label === label)?.hits
        : hits.main;
      const ownTimes =
        partHits &&
        (timing.hitTimes ?? (timing.hits.length === partHits.length ? timing.hits : undefined));
      const counted = partHits?.flatMap((hit, j) => (hit[4]?.uncounted ? [] : [j])) ?? [];
      if (timing.loop != null) {
        // A loop with hits before its first pass: the opening, then the pass from when it starts
        if (timing.openingHits && timing.opening != null) {
          const lead = stepStartDelay;
          return [
            {
              lead,
              hits: timing.openingHits.map((time) => lead + time),
              ...(timing.roll != null && { roll: lead + timing.roll }),
              ...(timing.earlyRolls && {
                earlyRolls: timing.earlyRolls.map((time) => lead + time),
              }),
              ...(timing.earlyRollStaysOpen && { earlyRollStaysOpen: true as const }),
              cycle: timing.opening,
            },
            { lead: 0, hits: timing.hits, cycle: timing.loop, loop: true },
          ];
        }
        return [
          {
            lead: 0,
            hits: timing.hits,
            cycle: timing.loop,
            loop: true,
            ...(timing.opening != null && { opening: timing.opening }),
          },
        ];
      }
      // An uncharged version starts once it's released, or else a step starts a frame after its press
      const lead = timing.start ?? stepStartDelay;
      const last = i === parts.length - 1;
      const nextButton = last ? repeat ?? "L2" : button;
      const buttonTime = nextButton ? timing[nextButton] : undefined;
      // A skill again (L2) waits for its own cancel, even if a right hand attack can start sooner (tested in
      // game: the One-Eyed Shield's Flame Spit, used again 278 frames after its last, at its L2 cancel
      // rather than its right hand attack cancel 10 frames earlier); an R1 or R2 follow-up can start at
      // either
      const next =
        buttonTime != null &&
        (nextButton === "L2" ||
          timing.rightHandAttack == null ||
          buttonTime <= timing.rightHandAttack)
          ? { attack: nextButton!, time: lead + buttonTime }
          : timing.rightHandAttack != null
          ? { attack: "R1/R2" as const, time: lead + timing.rightHandAttack }
          : undefined;
      // (skills' own L2 cancels, flags 103 and 104, aren't counted yet)
      const earliest = getEarliestAttack(
        lead,
        { R1: timing.R1, R2: timing.R2 },
        timing.rightHandAttack,
      );
      // A one-off is over once anything can follow it: an attack (another skill included), a roll,
      // blocking, or moving
      const oneOffEnd = [
        earliest?.time,
        next?.time,
        ...[timing.roll, timing.block, timing.move].map((time) =>
          time != null ? lead + time : undefined,
        ),
      ]
        .filter((time): time is number => time != null)
        .sort((a, b) => a - b)[0];
      const cutEnd =
        cutShort &&
        ("seconds" in cutShort ? [timing.roll] : [timing.roll, timing.block, timing.move])
          .filter((time): time is number => time != null)
          .map((time) => lead + time)
          .sort((a, b) => a - b)[0];
      return [
        {
          lead,
          hits: timing.hits.map((time) => lead + time),
          ...(ownTimes && {
            hitTimes: counted.map((j) => (ownTimes[j] != null ? lead + ownTimes[j]! : undefined)),
            approximate: counted.map((j) => !!timing.approximate?.includes(j)),
          }),
          ...(earliest && { earliest }),
          ...(timing.rightHandAttack != null && { rightHandAttack: lead + timing.rightHandAttack }),
          ...(timing.roll != null && { roll: lead + timing.roll }),
          ...(timing.earlyRolls && { earlyRolls: timing.earlyRolls.map((time) => lead + time) }),
          ...(timing.earlyRollStaysOpen && { earlyRollStaysOpen: true as const }),
          ...(timing.block != null && { block: lead + timing.block }),
          ...(timing.move != null && { move: lead + timing.move }),
          ...(last && cutShort
            ? cutEnd != null && { cycle: cutEnd, cutShort: true as const }
            : last && oneOff
            ? oneOffEnd != null && { cycle: oneOffEnd, cutShort: true as const }
            : !(last && noRepeat) &&
              next &&
              (last && timing.noStack != null && lead + timing.noStack > next.time
                ? { cycle: lead + timing.noStack, recast: next.time }
                : { cycle: next.time })),
          ...(i === 0 && timing.opening != null && { opening: timing.opening }),
        },
      ];
    },
  );
}

/**
 * @returns the timing parts of an attack: its step times, cycle times if all known, and each step's
 * stamina cost (each window's times the weapon's staminaRate, rounded down)
 */
function withSkillTiming(
  hits: SkillHits,
  skillRange: number,
  parts: SkillStepPart[],
  staminaRate = 1,
  hands?: "1h" | "2h",
): Pick<AttackData, "stepTimes" | "cycleTimes" | "stamina"> {
  const stepTimes = getSkillStepTimes(hits, skillRange, parts, hands);
  if (!stepTimes) return {};
  // (a loop's opening and pass are two steps of one part, whose stamina isn't known)
  const split = stepTimes.length !== parts.length;
  const cycleTimes = stepTimes.every((step) => step.cycle != null)
    ? stepTimes.map((step) => step.cycle!)
    : undefined;
  const charged = (costs?: number[]) =>
    costs?.reduce((sum, cost) => sum + chargedStamina(cost, staminaRate), 0);
  const stamina = parts.map(({ label }) =>
    charged(getPartTiming(hits, skillRange, label, hands)?.stamina),
  );
  // (unless its opening's was measured too)
  const loop = split ? getPartTiming(hits, skillRange, parts[0].label, hands) : undefined;
  const splitStamina = loop?.openingStamina &&
    loop.stamina && [charged(loop.openingStamina)!, charged(loop.stamina)!];
  return {
    stepTimes,
    ...(cycleTimes && { cycleTimes }),
    ...(splitStamina && { stamina: splitStamina }),
    ...(!split &&
      stamina.some((cost) => cost != null) && { stamina: stamina.map((cost) => cost ?? 0) }),
  };
}

/**
 * Chains that go back to a later step after their last (its number), tested in game; others start
 * over at their first (or stop, which takes the same time: their last steps can all be cancelled
 * into the skill again)
 */
const chainRepeatSteps: Partial<Record<string, number>> = {
  "Blood Blade": 2,
  "Lightning Ram": 2,
  "Reduvia Blood Blade": 2,
  "Sacred Ring of Light": 2,
  "Storm Blade": 2,
  "Surge of Faith": 2,
  Thunderbolt: 2,
};

/**
 * The button a follow-up is done with, going on to it from the main attack (held for a charged one,
 * e.g. Muleta's "Charged R2 #1")
 */
function getFollowUpButton(label: string): SkillStepPart["next"] {
  const attack = label.replace(/^Charged /, "");
  return attack.startsWith("R1") ? "R1" : attack.startsWith("R2") ? "R2" : "L2";
}

/**
 * @returns true for a skill whose main attack is a loop (e.g. Wild Strikes'), which is its own
 * choice, and each of its follow-ups another on its own, since how many passes come first is up to
 * the player
 */
function isLoopSkill(ashes: Ashes, skill: string) {
  const skillData = ashes.skills[skill];
  return [
    skillData?.generic,
    ...Object.values(skillData?.classes ?? {}),
    ...Object.values(skillData?.unique ?? {}),
  ].some((hits) => hits?.main.some((hit) => hit[4]?.kind === "Loop"));
}

/**
 * A weapon's version of a skill: its own (unique weapon), its weapon class's, or the generic one.
 * A version without a main attack of its own uses the generic one's (e.g. War Cry's roar).
 */
function getSkillHits(
  ashes: Ashes,
  skill: string,
  weapon: Pick<Weapon, "weaponName" | "weaponType" | "ammoNames">,
): SkillHits | undefined {
  const skillData = ashes.skills[skill];
  const version =
    skillData?.unique?.[weapon.weaponName] ??
    skillData?.classes?.[weapon.weaponType] ??
    skillData?.generic;
  // A bow's skill fired with ammunition that has its own hits for it
  const ammoHits = weapon.ammoNames
    ?.map((name) => version?.ammo?.[name])
    .find((ammoMain) => ammoMain);
  const hits = version && ammoHits ? { ...version, main: ammoHits } : version;
  if (hits && !hits.main.length && skillData?.generic?.main.length) {
    return { ...hits, main: skillData.generic.main };
  }
  return hits;
}

/**
 * Skills that are a stance (or a step) whose chain's attacks are R2s from it, though not labeled
 * "R2 ...", used again with L2: the first attack starts after the stance (build_ash_data.py
 * STANCE_OPENINGS), or the stance is the chain's first step, without hits (STANCE_STEPS). Tested in
 * game: Dynast's Finesse, and Stamp (Sweep)
 */
const stanceR2Skills: ReadonlySet<string> = new Set([
  "Dynast's Finesse",
  "Dynastic Sickleplay",
  "Stamp (Sweep)",
  "Stamp (Upward Cut)",
]);

/**
 * Stances' attacks (or chains, by their first step) that go back to it with its button, not through
 * the stance again (build_ash_data.py STANCE_ONCE). Tested in game: Muleta's R2 #2 goes on to R2 #1,
 * and Wing Stance's R1 to another R1 (or R2)
 */
const stanceRepeats: Partial<Record<string, readonly string[]>> = {
  Muleta: ["R2 #1", "Charged R2 #1"],
  "Wing Stance": ["R1"],
};

/** @returns the button a stance's attack (or chain) is repeated with, if not through the stance */
function getStanceRepeat(skill: string, label: string) {
  return stanceRepeats[skill]?.includes(label) ? getFollowUpButton(label) : undefined;
}

/**
 * Skills chosen as chains ("R2 chain", "Charged R2 chain") from their follow-ups "R2 #1", "R2 #2",
 * etc.: ones that buff the following R2s, and ones cast again as a follow-up (Carian Sovereignty's
 * "Uncharged" and "Charged" chains, and Torch Attack's)
 */
const chainSkills: ReadonlySet<string> = new Set([
  "War Cry",
  "Barbaric Roar",
  "Bloodhound's Finesse",
  "Braggart's Roar",
  "Blinkbolt: Long-hafted Axe",
  "Blinkbolt: Twinaxe",
  "Blood Blade",
  "Bloodblade Dance",
  "Carian Sovereignty",
  "Corpse Piler",
  "Cursed-Blood Slice",
  "Deadly Dance",
  "Double Slash",
  "Dynast's Finesse",
  "Dynastic Sickleplay",
  "Earthshaker",
  "Establish Order",
  "Flame Skewer",
  "Flaming Strike",
  "Glintblade Phalanx",
  "Glintstone Dart",
  "Glintstone Pebble",
  "Horn Calling: Storm",
  "Magma Guillotine",
  "Magma Shower",
  "Golden Crux",
  "I Command Thee, Kneel!",
  "Golden Land",
  "Hoarah Loux's Earthshaker",
  "Moon-and-Fire Stance",
  "Moonlight Greatsword",
  "Muleta",
  "Onze's Line of Stars",
  "Phantom Slash",
  "Promised Consort",
  "Raging Beast",
  "Rancor Slash",
  "Red Bear Hunt",
  "Reduvia Blood Blade",
  "Sacred Ring of Light",
  "Regal Roar",
  "Revenger's Blade",
  "Savage Lion's Claw",
  "Shadow Sunflower Headbutt",
  "Lightning Ram",
  "Shield Strike",
  "Shriek of Milos",
  "Solitary Moon Slash",
  "Spinning Gravity Thrust",
  "Stamp (Sweep)",
  "Stamp (Upward Cut)",
  "Storm Kick",
  "Surge of Faith",
  "Spinning Slash",
  "Starcaller Cry",
  "Storm Blade",
  "Stormcaller",
  "Sword Dance",
  "The Queen's Black Flame",
  "Tremendous Phalanx",
  "Thunderbolt",
  "Thunderstorm",
  "Torch Attack",
  "Troll's Roar",
  "Waterfowl Dance",
  "Waves of Darkness",
  "White Light Charge",
  "Bloodboon Ritual",
  "Bloodfiends' Bloodboon",
  "Great-Serpent Hunt",
  "Messmer's Assault",
]);

/**
 * The buff a skill gives its chains (SpEffectParam 1681 for War Cry, 1811 for Barbaric Roar):
 * ×1.075 physical attack power (physicsAttackPowerRate) and +5 Strength scaling
 * (changeStrengthPoint, not growing with upgrades). Tested in game on a Heavy Longsword +25 with 99
 * in every stat on the training dummy: War Cry's R2 #1 742 and charged R2 #1 973, Barbaric Roar's
 * R2 #1 (three hits) 1024, all exact. Shriek of Milos applies War Cry's (tested in game on the Sword of
 * Milos +10 with its enemy debuff: R2 #1 1738, R2 #2 1155). Braggart's Roar's (SpEffectParam 1861, with War Cry's R2s) is
 * ×1.1 physical attack power without a Strength bonus: two handed R2 #1 875 and charged R2 #1 1116.
 */
const chainBuffs: Partial<
  Record<string, { physicalRate: number; scaling: AttackData["scalingBonus"] }>
> = {
  "War Cry": { physicalRate: 1.075, scaling: { str: 0.05 } },
  "Barbaric Roar": { physicalRate: 1.075, scaling: { str: 0.05 } },
  "Braggart's Roar": { physicalRate: 1.1, scaling: undefined },
  "Shriek of Milos": { physicalRate: 1.075, scaling: { str: 0.05 } },
};

const chainSuffix = " chain";

/** @returns a step's times, all later by some time (e.g. after a skill's cast) */
function shiftStepTimes(step: StepTimes, by: number): StepTimes {
  const later = (time: number | undefined) => (time != null ? time + by : undefined);
  return {
    ...step,
    lead: step.lead + by,
    hits: step.hits.map((time) => time + by),
    ...(step.hitTimes && { hitTimes: step.hitTimes.map(later) }),
    ...(step.earliest && { earliest: { ...step.earliest, time: step.earliest.time + by } }),
    ...(step.rightHandAttack != null && { rightHandAttack: step.rightHandAttack + by }),
    ...(step.quickL2 != null && { quickL2: step.quickL2 + by }),
    ...(step.L2 != null && { L2: step.L2 + by }),
    ...(step.roll != null && { roll: step.roll + by }),
    ...(step.earlyRolls && { earlyRolls: step.earlyRolls.map((time) => time + by) }),
    ...(step.block != null && { block: step.block + by }),
    ...(step.move != null && { move: step.move + by }),
    ...(step.jump != null && { jump: step.jump + by }),
    ...(step.cycle != null && { cycle: step.cycle + by }),
    ...(step.recast != null && { recast: step.recast + by }),
  };
}

/**
 * Skills whose buff changes some of the weapon's own attacks, e.g. the Serpent Flail's Flare, O
 * Serpent's explosions on its R2s, rolling R1s, and powerstance L1s. Picked as a buff, each attack
 * it changes (SkillHits extraHits, asked for as "<attack> chain") is the skill's cast, then the
 * weapon's attack with its hits added, until each weapon's is spent, ending once anything can follow
 * to cast it again; the weapon's other attacks cast it again when it runs out (SkillHits upkeep). The
 * skill itself does no damage.
 */
export const weaponAttackSkills: ReadonlySet<string> = new Set(["Flare, O Serpent"]);

/**
 * @returns casting a weapon's own skill's buff again when it runs out, for a skill that has to be
 * (SkillHits upkeep, e.g. Flare, O Serpent's), or undefined
 */
export function getSkillUpkeep(ashes: Ashes, weaponName: string, skill: string) {
  const skillData = ashes.skills[skill];
  return (skillData?.unique?.[weaponName] ?? skillData?.generic)?.upkeep;
}

/**
 * Skills whose follow-ups are the weapon's R2s with the skill's buff (in the skill's own animations),
 * repeated with R2 rather than the skill
 */
const buffedAttackSkills: ReadonlySet<string> = new Set(["Golden Tempering"]);

/**
 * Skills that put a weapon buff on the weapon and change its R2s while it lasts: their R2 and charged
 * R2 chains are the weapon's R2s with the buff picked (App.tsx's r2Skill), so the picker only offers
 * the skill's own attack, if it does damage (e.g. Regal Roar's shockwave). Their R2s are timed from
 * the weapon's moveset (build_ash_data.py's get_moveset_timings), going on and repeated with R2.
 */
export const buffedR2Skills: ReadonlySet<string> = new Set([
  "War Cry",
  "Barbaric Roar",
  "Braggart's Roar",
  "Regal Roar",
  "Shriek of Milos",
  "Moonlight Greatsword",
]);

/**
 * Skills that are one of the weapon's own attacks, by attack: Shield Strike is the shield's R1
 * chain, one or two handed (tested in game: the Carian Thrusting Shield +25's two handed total
 * 2768 with 99 in every stat, and the Heater Shield's, with the R1s' stance). One handed, its own
 * rows have the one handed R1s' motion values. Torches' Torch Attack is their R2 chain only two
 * handed: it's the left hand's skill (SwordArtsParam 117 is grayed out in the right hand and two handed), with its own
 * animations one handed (build_ash_data.py), and a right hand torch's one handed L2 punches with the
 * empty left hand, but two handed L2 does the torch's two handed R2 chain (tested in game with
 * er-logger, 2026-11-28 16-00-34, a Torch +0 at 99 in every stat on the NG+1 dummy: 91 damage, 12.65
 * stance and 16 stamina a step, as its R2s; L2 held 82 frames didn't charge it).
 */
const movesetSkills: ReadonlyMap<string, { attack: AttackName; twoHandedOnly?: true }> = new Map([
  ["Shield Strike", { attack: "R1" }],
  ["Torch Attack", { attack: "R2", twoHandedOnly: true }],
]);

/**
 * @returns a chain of the weapon's own attacks pressed with L2 (movesetSkills), whose steps go on at
 * their right hand attack cancel, not at their own button's cancel (tested in game: a two handed
 * Torch's Torch Attack, er-logger 2026-11-28 16-00-34, its R2 #1 into #2 49-50 frames after #1's
 * animation started, buffered, at its right hand attack cancel's 48, not its R2 cancel's 44; #2
 * into #1 came 61-62 frames in, later than its cancel's early window, 54: see
 * data/in-game-tests.md)
 */
function pressedWithL2(attack: AttackData): AttackData {
  const stepTimes = attack.stepTimes?.map((step) =>
    step.rightHandAttack != null && !step.cutShort
      ? { ...step, cycle: step.rightHandAttack }
      : step,
  );
  const cycleTimes = stepTimes?.every((step) => step.cycle != null)
    ? stepTimes.map((step) => step.cycle!)
    : undefined;
  return { ...attack, stepTimes, cycleTimes };
}

/**
 * Chain skills whose chains are versions of the skill rather than attacks, labeled without "chain":
 * Revenger's Blade and Revenger's Blade (Charged), each followed by its R2
 */
const versionChainSkills: ReadonlySet<string> = new Set(["Revenger's Blade"]);

/**
 * @returns a follow-up's chain and step, e.g. ["Charged R2", 2] for "Charged R2 #2", or ["", 2] for
 * "#2" (a skill that's one chain, e.g. Double Slash)
 */
function getChainStep(label: string): [chain: string, step: number] | undefined {
  const match = label.match(/^(?:(.*) )?#(\d+)$/);
  return match ? [match[1] ?? "", +match[2]] : undefined;
}

/** True for skills with a hit that does damage in any version, unlike e.g. Assassin's Gambit */
function doesDamage(ashes: Ashes, skill: string) {
  const skillData = ashes.skills[skill];
  const versions = [
    skillData?.generic,
    ...Object.values(skillData?.classes ?? {}),
    ...Object.values(skillData?.unique ?? {}),
  ];
  // (or stance damage: e.g. the Verdigris Greatshield's Moore's Charge only does stance damage)
  return versions.some((hits) =>
    [...(hits?.main ?? []), ...(hits?.followUps.flatMap((followUp) => followUp.hits) ?? [])].some(
      ([motionValue, , stanceMotionValue, , details]) =>
        [motionValue, details?.flat, details?.buff, stanceMotionValue, details?.stance]
          .flat()
          .some((value) => value != null && value > 0),
    ),
  );
}

/** True for skills that only do damage with follow-ups in every version, e.g. Unsheathe */
function isStance(ashes: Ashes, skill: string, includeUnique = false) {
  const skillData = ashes.skills[skill];
  const versions = [
    skillData?.generic,
    ...Object.values(skillData?.classes ?? {}),
    ...(includeUnique ? Object.values(skillData?.unique ?? {}) : []),
  ].filter((hits) => hits != null);
  return (
    versions.length > 0 &&
    versions.every((hits) => !hits.main.length) &&
    !skillData?.generic?.main.length
  );
}

/** Ashes of War and skills, generated by scripts/build_ash_data.py */
export interface Ashes {
  ashes: { name: string; mounts: number[]; affinities: number[] }[];
  weapons: Record<
    string,
    {
      skill: string;
      canChange: boolean;
      types: number[];
      /** Which of a skill's animations it uses (see SkillHits timing) */
      skillRange?: number;
      /**
       * Its skills' stamina costs are multiplied by this (its staminaConsumptionRate), if not 1, like
       * its attacks' (tested in game: Lion's Claw on a Greatsword and a Short Sword)
       */
      staminaRate?: number;
      /**
       * Its critical hits' damage multiplier (its Critical stat over 100), if not 1, after defenses
       * (tested in game: Lifesteal Fist on the Hookclaws, Critical 110)
       */
      criticalRate?: number;
    }
  >;
  skills: Record<
    string,
    {
      generic?: SkillHits;
      classes?: Record<string, SkillHits>;
      unique?: Record<string, SkillHits>;
      /** True if the skill puts its own weapon buff on the weapon, replacing any other */
      weaponBuff?: boolean;
      /** A note shown with the skill's results, e.g. that it can hit more than counted */
      note?: string;
      /** A label shown with a fixed skill with one version, e.g. Dynast's Finesse's "Follow-up R2" */
      label?: string;
    }
  >;
}

const emptyAshes: Ashes = { ashes: [], weapons: {}, skills: {} };

/**
 * A skill's attack, or why there isn't one. A weapon whose skill does no damage is shown with the
 * reason (shown), rather than left out like one that can't use the skill.
 */
export type AshAttack =
  | { skill: string; attack: AttackData }
  | { unavailableReason: string; shown?: boolean };

/** Separates an Ash of War from a follow-up that counts with it in the picker's values */
const followUpSeparator = " + ";

/** @returns the picker value for an Ash of War with a follow-up that counts towards the total */
export function withFollowUp(ash: string, followUp: string) {
  return `${ash}${followUpSeparator}${followUp}`;
}

/** @returns an Ash of War picker value's Ash of War and counted follow-up, if any */
export function parseAshChoice(choice: string): [ash: string, followUp: string | undefined] {
  const [ash, followUp] = choice.split(followUpSeparator);
  return [ash, followUp];
}

/**
 * The Ash of War picker's choices: each Ash of War that does damage, and each with each of its
 * follow-ups (in any weapon class's version) counting towards the total. Stances (skills that only do damage with
 * follow-ups) have a choice for each follow-up instead, e.g. "Unsheathe (R1)". Weapons' built-in
 * skills aren't offered: those weapons always use them, a result for each version (getAshAttacks).
 */
export function getAshChoices(ashes: Ashes): { value: string; label: string }[] {
  return [...ashes.ashes.map(({ name }) => name), ...getBuiltInSkills(ashes)]
    .sort()
    .flatMap((name) => getSkillChoices(ashes, name, false));
}

/**
 * @returns skills that weapons taking Ashes of War come with but that aren't Ashes of War
 * themselves, e.g. flails' Spinning Chain, which only those weapons can use
 */
function getBuiltInSkills(ashes: Ashes) {
  const ashNames = new Set(ashes.ashes.map(({ name }) => name));
  return [
    ...new Set(
      Object.values(ashes.weapons)
        .filter((info) => info.canChange && !ashNames.has(info.skill))
        .map((info) => info.skill),
    ),
  ].sort();
}

/**
 * Skills always followed up, so the picker only offers them with each follow-up (e.g. Spinning
 * Strikes with its R1 or R2), not on their own
 */
/**
 * Skills whose follow-up is its own way of using it, not something done after it: each is offered
 * alone (e.g. the Shield of Night's Revenge of the Night, or its guard counter's bigger hit alone:
 * tested in game, the counter doesn't also do the skill's own hit)
 */
const separateFollowUpSkills: ReadonlySet<string> = new Set(["Revenge of the Night"]);

/**
 * Versions of skills that can't be used again right after themselves, by "skill|follow-up label"
 * ("skill|" for the skill itself): their values per second last until anything can follow them,
 * like one-off attacks (oneOffAttacks). Carian Retaliation needs an enemy's attack to parry each
 * time; a successful parry keeps the animation's own cancels (er-logger 2026-11-27 20-41-54, Magic
 * Sun Realm Shield +25: rolled out 50-52 frames into the animation after two parries and a miss,
 * its roll cancel 50), though its swords hit long after (122-125). Euporia Vortex's Luster Tiers use up the luster they need, so the next press is the plain
 * skill; Causality's Wrath has to be cast twice before even its Tier 1.
 */
const oneOffFollowUps: ReadonlySet<string> = new Set([
  "Carian Retaliation|",
  "Euporia Vortex|Luster Tier 1",
  "Euporia Vortex|Luster Tier 2",
  "Causality's Wrath|Tier 1",
  "Causality's Wrath|Tier 2",
  "Causality's Wrath|Tier 3",
]);

const followUpOnlySkills: ReadonlySet<string> = new Set([
  "Ghostflame Call",
  "Ghostflame Ignition",
  "Shriek of Milos",
]);

/**
 * A skill's choices for the Ash of War picker (see getAshChoices). @param builtIn true for a weapon's
 * built-in skill, which only needs choices for its follow-ups (its main attack is what it uses
 * anyway), from its weapons' own versions too
 */
function getSkillChoices(
  ashes: Ashes,
  name: string,
  builtIn: boolean,
): { value: string; label: string }[] {
  // A skill that's one of the weapon's own attacks, which it has no data of its own for
  if (movesetSkills.has(name) && !ashes.skills[name]) return [{ value: name, label: name }];
  if (!doesDamage(ashes, name)) return [];
  const skill = ashes.skills[name];
  if (buffedR2Skills.has(name)) {
    const mains = [
      skill?.generic,
      ...Object.values(skill?.classes ?? {}),
      ...Object.values(skill?.unique ?? {}),
    ].flatMap((hits) => hits?.main ?? []);
    return mains.some(([motionValue, , , , details]) =>
      [motionValue, details?.flat].flat().some((value) => value != null && value > 0),
    )
      ? [{ value: name, label: name }]
      : [];
  }
  // Weapons' own versions count for built-in skills, and for Ashes of War that only have those
  // (e.g. Overhead Stance, only the Great Katana's)
  const shared = [skill?.generic, ...Object.values(skill?.classes ?? {})].filter(Boolean);
  const unique = builtIn || !shared.length;
  const versions = [...shared, ...(unique ? Object.values(skill?.unique ?? {}) : [])];
  const followUps = [
    ...new Set(versions.flatMap((hits) => hits?.followUps.map(({ label }) => label) ?? [])),
  ];
  if (chainSkills.has(name)) {
    const chains = [...new Set(followUps.map((label) => getChainStep(label)?.[0]))].filter(
      (chain) => chain != null,
    );
    return [
      ...chains.map((chain) => ({
        value: withFollowUp(name, `${chain}${chainSuffix}`),
        // A skill that's one chain (e.g. Double Slash) is just its name
        label: !chain
          ? name
          : versionChainSkills.has(name)
          ? `${name} (${chain})`
          : `${name} (${chain} chain)`,
      })),
      // A stance's follow-ups that aren't chain steps, e.g. Moon-and-Fire Stance's R2
      ...(isStance(ashes, name, unique)
        ? followUps
            .filter((followUp) => !getChainStep(followUp))
            .map((followUp) => ({
              value: withFollowUp(name, followUp),
              label: `${name} (${followUp})`,
            }))
        : []),
    ];
  }
  // A loop, and each of its follow-ups on its own
  if (isLoopSkill(ashes, name)) {
    return [
      ...(builtIn ? [] : [{ value: name, label: name }]),
      ...followUps.map((followUp) => ({
        value: withFollowUp(name, followUp),
        label: `${name} (${followUp} follow-up)`,
      })),
    ];
  }
  if (separateFollowUpSkills.has(name)) {
    return [
      ...(builtIn ? [] : [{ value: name, label: name }]),
      ...followUps.map((followUp) => ({
        value: withFollowUp(name, followUp),
        label: `${name} ${followUp}`,
      })),
    ];
  }
  if (isStance(ashes, name, unique)) {
    return followUps.map((followUp) => ({
      value: withFollowUp(name, followUp),
      // An unlabeled version is the skill itself, e.g. Euporia Vortex beside its Luster Tiers
      label: followUp ? `${name} (${followUp})` : name,
    }));
  }
  return [
    ...(builtIn || followUpOnlySkills.has(name) ? [] : [{ value: name, label: name }]),
    ...followUps.map((followUp) => ({
      value: withFollowUp(name, followUp),
      label: `${name} with ${followUp} follow-up`,
    })),
  ];
}

/** A version of a weapon's fixed skill, e.g. Moonveil's Transient Moonlight R2 */
export interface SkillVariant {
  /** The picker's label for it, e.g. "Transient Moonlight (R2)" */
  label: string;
  /** What sets it apart, e.g. "R2" */
  short: string;
}

/**
 * The attacks a weapon makes with the chosen Ash of War: one, or for a weapon with a fixed skill
 * that has several versions (e.g. Moonveil's R1 and R2), one for each, so they can be compared
 */
export function getAshAttacks(
  ashes: Ashes,
  movesets: Movesets,
  weapon: Weapon,
  choice: string,
  twoHanding: boolean,
  chainWeight = 0.5,
  sumChains = false,
  limit?: ChainLimit,
): { ash: AshAttack; variant?: SkillVariant }[] {
  const build = (value: string, chainLimit?: ChainLimit) =>
    getAshAttack(ashes, movesets, weapon, value, twoHanding, chainWeight, sumChains, chainLimit);
  // The versions it has are told apart by their whole chains, so they don't change with the chain
  // cutoff, which cuts each one short (and leaves out one too slow for the time to dodge)
  const versionOf = (value: string) => {
    const whole = build(value);
    return { whole, ash: limit ? build(value, limit) : whole };
  };
  const chosen = versionOf(choice);
  const info = ashes.weapons[weapon.weaponName];
  if (!info || info.canChange || !("attack" in chosen.whole)) return [{ ash: chosen.ash }];

  const skill = info.skill;
  const attackKey = (ash: AshAttack) =>
    "attack" in ash ? JSON.stringify([ash.attack.steps, ash.attack.weights]) : undefined;
  // Its follow-ups' and chains' versions it has, then its main attack if that isn't one of them
  const variants: { ash: AshAttack; variant: SkillVariant }[] = [];
  const seen = new Set<string>();
  for (const { value, label } of getSkillChoices(ashes, skill, true)) {
    const { whole, ash } = versionOf(value);
    const key = attackKey(whole);
    if (key == null || seen.has(key)) continue;
    seen.add(key);
    // A skill that's one chain is just its name
    const short =
      label
        .slice(skill.length)
        .trim()
        .replace(/^\((.*)\)$/, "$1") || skill;
    variants.push({ ash, variant: { label, short } });
  }
  if (!seen.has(attackKey(chosen.whole)!) && !followUpOnlySkills.has(skill)) {
    variants.unshift({ ash: chosen.ash, variant: { label: skill, short: skill } });
  }
  if (variants.length > 1) return variants;
  // One version is just the skill's name, or with its label if it has one
  const label = ashes.skills[skill]?.label;
  return [
    { ash: chosen.ash, ...(label && { variant: { label: `${skill} (${label})`, short: label } }) },
  ];
}

/**
 * The skill a weapon uses with the chosen Ash of War, and its hits: the main attack counts, and
 * follow-ups are shown but not counted (weight 0)
 */
export function getAshAttack(
  ashes: Ashes,
  movesets: Movesets,
  weapon: Weapon,
  choice: string,
  twoHanding: boolean,
  /** For chains, how much each step counts relative to the one before it */
  chainWeight = 0.5,
  /** For chains, add up the steps rather than taking their weighted average */
  sumChains = false,
  /** For chains (the skill's own, or the weapon's it changes), how far they go */
  limit?: ChainLimit,
  /** For a powerstance attack, the left hand's weapon */
  offhandName?: string,
): AshAttack {
  const result = getSkillAttack(
    ashes,
    movesets,
    weapon,
    choice,
    twoHanding,
    chainWeight,
    sumChains,
    limit,
    offhandName,
  );
  // A skill can't be used at all without the weapon's requirements
  return "attack" in result
    ? { ...result, attack: { ...result.attack, needsRequirements: true } }
    : result;
}

/** getAshAttack, without needsRequirements */
function getSkillAttack(
  ashes: Ashes,
  movesets: Movesets,
  weapon: Weapon,
  choice: string,
  twoHanding: boolean,
  chainWeight: number,
  sumChains: boolean,
  limit?: ChainLimit,
  offhandName?: string,
): AshAttack {
  const [ash, countedFollowUp] = parseAshChoice(choice);
  const info = ashes.weapons[weapon.weaponName];
  if (!info) return { unavailableReason: "No skill data" };

  // Weapons with a fixed skill always use it
  let skill: string;
  if (!info.canChange) {
    skill = info.skill;
  } else {
    const ashInfo = ashes.ashes.find((candidate) => candidate.name === ash);
    // A built-in skill that isn't an Ash of War (e.g. flails' Spinning Chain), on its own weapons:
    // only Standard (or ones that can't be infused, e.g. torches), since other affinities come from an
    // Ash of War that replaces it
    const ownBuiltIn = !ashInfo && info.skill === ash;
    if (ownBuiltIn && weapon.affinityId > 0) {
      return { unavailableReason: `Only Standard has ${ash}` };
    }
    if (
      !ownBuiltIn &&
      (!ashInfo ||
        !ashInfo.mounts.includes(weapon.weaponType) ||
        !ashInfo.affinities.includes(Math.max(weapon.affinityId, 0)))
    ) {
      return { unavailableReason: `Can't take ${ash}` };
    }
    skill = ash;
  }

  const movesetSkill = movesetSkills.get(skill);
  const weaponAttack = movesetSkill && (twoHanding || !movesetSkill.twoHandedOnly);
  if (weaponAttack && countedFollowUp?.startsWith("Charged")) {
    return { unavailableReason: `Can't charge ${skill} two handed` };
  }
  const weaponChain =
    weaponAttack &&
    getAttackData(movesets, weapon, movesetSkill.attack, twoHanding, chainWeight, sumChains);
  if (weaponChain) {
    return {
      skill,
      attack: {
        ...pressedWithL2(weaponChain),
        stepLabels: weaponChain.steps.map((_, i) => (i ? `#${i + 1}` : `${skill} #1`)),
      },
    };
  }

  const hits = getSkillHits(ashes, skill, weapon);
  const hands = twoHanding ? "2h" : "1h";
  if (!hits || (!hits.main.length && !hits.followUps.length)) {
    // Shields', staves', and seals' default skill (SwordArtsParam 10)
    if (skill === "No Skill") return { unavailableReason: "No skill" };
    return { unavailableReason: `${skill} does no damage`, shown: true };
  }

  const physicalType = (type: number): PhysicalType =>
    allPhysicalTypes[type >= 4 ? info.types[type - 4] : type] ?? "standard";
  const toHit = ([motionValue, statusMotionValue, stanceMotionValue, type, details]: AshHit) => {
    // A critical hit's attack is multiplied by the weapon's Critical before defenses, its flat attack
    // too, but not weapon buffs' (eldenring.exe +6845a0, 2026-11-24)
    const criticalRate = (details?.critical && info.criticalRate) || 1;
    const motionValues =
      criticalRate === 1
        ? motionValue
        : Array.isArray(motionValue)
        ? motionValue.map((value) => value * criticalRate)
        : motionValue * criticalRate;
    const hit: AttackDataHit = {
      ...(Array.isArray(motionValues)
        ? { motionValue: Math.max(...motionValues), motionValues }
        : { motionValue: motionValues }),
      statusMotionValue,
      stanceMotionValue,
      physicalType: physicalType(type),
    };
    if (details?.flat) hit.flatAttack = details.flat.map((flat) => flat * criticalRate);
    if (details?.fixed) hit.fixedFlatAttack = true;
    if (details?.correct) hit.attackElementCorrect = details.correct;
    if (details?.influence) hit.attackElementInfluence = details.influence;
    if (details?.noTwoHandBonus) hit.noTwoHandBonus = true;
    if (details?.kind) hit.kind = details.kind;
    if (details?.tick) hit.tickInterval = details.tickInterval ?? 0;
    if (details?.tickDuration) hit.tickDuration = details.tickDuration;
    if (details?.tickDelay) hit.tickDelay = details.tickDelay;
    if (details?.notCounted) hit.notCounted = true;
    if (details?.critical) hit.critical = true;
    if (details?.stance) hit.flatStance = details.stance;
    if (details?.hpDamage) hit.hpDamage = details.hpDamage;
    if (details?.categories) hit.categories = details.categories;
    if (details?.status) hit.status = details.status;
    if (details?.scaledStatus) hit.scaledStatus = details.scaledStatus;
    if (details?.buffMotionValue != null) hit.buffMotionValue = details.buffMotionValue;
    if (details?.damageRates) hit.damageRates = details.damageRates;
    if (details?.buff) {
      const buffMotionValue = details.buffMotionValue ?? 100;
      hit.buffAttack = details.buff.map((value) => (value * buffMotionValue) / 100);
    }
    return hit;
  };

  // Hits that aren't counted (e.g. Promised Consort's small projectiles, which may miss) are left
  // out, and the first one's damage is shown in the note
  const countedHits = (stepHits: AshHit[]) => stepHits.filter((hit) => !hit[4]?.uncounted);
  const uncountedHit = [...hits.main, ...hits.followUps.flatMap((followUp) => followUp.hits)].find(
    (hit) => hit[4]?.uncounted,
  );
  const notedHit = uncountedHit && { notedHit: toHit(uncountedHit) };
  const followUps = hits.followUps.filter(
    (followUp) => !followUp.hands || followUp.hands === hands,
  );
  // A follow-up chosen with an Ash of War counts towards the total with the main attack. Fixed and
  // built-in skills don't use the chosen Ash of War, so they only count their main attack, or for a
  // stance (no main attack), its first follow-up.
  const counted = skill === ash ? countedFollowUp : undefined;
  // A skill whose R2s are the weapon's R2s with its buff is just its own attack unless one of those
  // chains is asked for (getBuffedR2Chain), which the buff picked applies to like any other attack
  const ownAttackOnly =
    (buffedR2Skills.has(skill) || weaponAttackSkills.has(skill)) && !counted?.endsWith(chainSuffix);
  if (
    ownAttackOnly &&
    !hits.main.some(([motionValue, , , , details]) =>
      [motionValue, details?.flat].flat().some((value) => value != null && value > 0),
    )
  ) {
    return {
      unavailableReason: `${skill} does no damage itself: pick its buff for ${
        weaponAttackSkills.has(skill) ? "the attacks it changes" : "its R2s"
      }`,
      shown: true,
    };
  }
  const stanceBase = getStanceBase(movesets, weapon);
  const skillRange = info.skillRange ?? 0;
  // Each call's timing, with its weapon's stamina rate
  const timingOf = (parts: SkillStepPart[]) =>
    withSkillTiming(hits, skillRange, parts, info.staminaRate, hands);
  // The skill's own weapon buff's flat attack (e.g. Sacred Blade's 90 holy), for the breakdown
  const skillBuff = [...hits.main, ...hits.followUps.flatMap((followUp) => followUp.hits)].find(
    ([, , , , details]) => details?.buff,
  )?.[4]?.buff;
  // The skill's own weapon buff replaces any other, e.g. a grease
  const ownBuff = {
    ...(skillBuff && { skillBuff }),
    ...((ashes.skills[skill]?.weaponBuff || hits.weaponBuff) &&
      !ownAttackOnly && { ownWeaponBuff: true }),
    ...((hits.note ?? ashes.skills[skill]?.note) && {
      note: hits.note ?? ashes.skills[skill]?.note,
    }),
    ...(!info.canChange && { fixedSkill: skill }),
  };

  // A chain skill's follow-up that isn't a chain step is chosen on its own, e.g. Moon-and-Fire
  // Stance's R2
  const ownFollowUp =
    !!counted && !counted.endsWith(chainSuffix) && followUps.some(({ label }) => label === counted);
  if (chainSkills.has(skill) && !ownFollowUp && !ownAttackOnly) {
    // A chain of follow-ups, e.g. War Cry's buffed R2s, weighted towards the first like other chains
    // Built-in skills (and choices from earlier versions) use the first chain
    const chain = counted?.endsWith(chainSuffix)
      ? counted.slice(0, -chainSuffix.length)
      : getChainStep(hits.followUps[0]?.label ?? "")?.[0] ?? "R2";
    const wholeChain = followUps
      .map((followUp) => ({ followUp, step: getChainStep(followUp.label) }))
      .filter(({ step }) => step?.[0] === chain)
      .sort((a, b) => a.step![1] - b.step![1])
      .map(({ followUp }) => followUp);
    if (!wholeChain.length) {
      // e.g. Braggart's Roar only changes two handed R2s
      const otherHands = hits.followUps.find(
        (followUp) => followUp.hands && getChainStep(followUp.label)?.[0] === chain,
      )?.hands;
      return {
        unavailableReason: otherHands
          ? `${otherHands === "2h" ? "Two" : "One"} handed only`
          : `No ${chain} chain for ${skill}`,
      };
    }
    // Each step goes on to the next with another skill
    // (a buffed R2 chain's with R2s, like the weapon's own R2s)
    // (a stance's with its next attack's button, R1 or R2, and the chain again from the stance,
    // with L2)
    const partsOf = (chainSteps: typeof wholeChain, cutShort?: ChainLimit): SkillStepPart[] =>
      chainSteps.map(({ label }, i) => ({
        ...(buffedR2Skills.has(skill)
          ? { label, next: "R2" as const, repeat: "R2" as const }
          : {
              label,
              next: stanceR2Skills.has(skill)
                ? ("R2" as const)
                : chainSteps[i + 1]?.button ?? getFollowUpButton(chainSteps[i + 1]?.label ?? ""),
              // (one that goes back to its first step with its button, after the stance once)
              ...(getStanceRepeat(skill, chainSteps[0]!.label) && {
                repeat: getStanceRepeat(skill, chainSteps[0]!.label),
              }),
            }),
        ...(cutShort && i === chainSteps.length - 1 && { cutShort }),
      }));
    // Cut short like the weapon's own chains (e.g. War Cry's R2s, in place of the weapon's)
    const { length, cut } = limitChainLength(wholeChain.length, limit, () => {
      const times = getSkillStepTimes(hits, skillRange, partsOf(wholeChain), hands);
      // (not a loop's, whose opening and pass are two steps of one part)
      return times?.length === wholeChain.length ? times : undefined;
    });
    if (!length) return { unavailableReason: tooSlowReason, shown: true };
    const steps = wholeChain.slice(0, length);
    // The buff's physical attack power multiplier is the same as multiplying physical motion values
    const buff = chainBuffs[skill];
    const toBuffedHit = (hit: AshHit) => {
      const result = toHit(hit);
      if (!buff) return result;
      const motionValues = [
        ...(result.motionValues ?? allDamageTypes.map(() => result.motionValue)),
      ];
      motionValues[AttackPowerType.PHYSICAL] *= buff.physicalRate;
      return { ...result, motionValue: Math.max(...motionValues), motionValues };
    };
    // (a step without hits, e.g. Stamp's stamp, isn't in the average: the weighting starts after it)
    const hitless = steps.filter((followUp) => !followUp.hits.length).length;
    const rawWeights = steps.map((followUp, i) =>
      followUp.hits.length ? chainWeight ** (i - hitless) : 0,
    );
    const totalWeight = rawWeights.reduce((sum, weight) => sum + weight, 0);
    return {
      skill,
      attack: {
        steps: steps.map((followUp) => countedHits(followUp.hits).map(toBuffedHit)),
        weights: sumChains ? steps.map(() => 1) : rawWeights.map((weight) => weight / totalWeight),
        chain: true,
        stepLabels: steps.map((followUp, i) =>
          i === 0 ? `${skill} ${followUp.label}` : followUp.label,
        ),
        stanceBase,
        ...ownBuff,
        ...notedHit,
        // The chain has its skill's buff, which replaces other weapon buffs (War Cry's on the weapon)
        ...(buff && { ownWeaponBuff: true }),
        ...(buff?.scaling && { scalingBonus: buff.scaling }),
        // Some chains go back to a later step, not the first
        // (one cut short doesn't start again)
        ...(chainRepeatSteps[skill] != null &&
          !cut && { repeatFrom: chainRepeatSteps[skill]! - 1 }),
        ...timingOf(partsOf(steps, cut ? limit : undefined)),
      },
    };
  }

  // The weapon's own attack, changed by the skill's buff (weaponAttackSkills): each step with the
  // buff and the skill's hits for that attack
  if (weaponAttackSkills.has(skill) && counted?.endsWith(chainSuffix)) {
    const attackName = counted.slice(0, -chainSuffix.length);
    // Powerstanced with another weapon (e.g. a Serpent Flail with a Flail), the buff is only on the
    // right hand's: the left's hits are without it
    const leftBuffed = !offhandName || offhandName === weapon.weaponName;
    const extraHits = hits.extraHits?.[`${attackName}|${twoHanding ? "2h" : "1h"}`]?.map((step) =>
      step.filter(({ left }) => leftBuffed || !left),
    );
    const weaponAttack =
      extraHits && (allAttacks as readonly string[]).includes(attackName)
        ? getAttackData(
            movesets,
            weapon,
            attackName as AttackName,
            twoHanding,
            chainWeight,
            sumChains,
            limit,
          )
        : undefined;
    const cast = hits.upkeep?.cast;
    if (!extraHits || !weaponAttack || cast == null) {
      return { unavailableReason: `${skill} doesn't change the ${attackName}` };
    }
    // Only the steps until each weapon's has been spent, cast again before each time, but a
    // powerstance chain goes on to its end (the Powerstance L1's explosions are on #1 and #2)
    const powerstance = attackName.startsWith("Powerstance");
    const stepCount = powerstance
      ? weaponAttack.steps.length
      : Math.min(extraHits.length, weaponAttack.steps.length);
    // Each weapon's fire is spent with its explosion: its hits in later steps are without it
    const explodedAt = (leftHand: boolean) => {
      const at = extraHits.findIndex((step) => step.some(({ left }) => !!left === leftHand));
      return at < 0 ? Infinity : at;
    };
    const lastBuffed = { right: explodedAt(false), left: leftBuffed ? explodedAt(true) : -1 };
    const withBuff = (hit: AttackDataHit, i: number) => ({
      ...hit,
      ...(skillBuff &&
        i <= lastBuffed[hit.leftHand ? "left" : "right"] && {
          buffAttack: skillBuff.map((value) => (value * (hit.buffMotionValue ?? 100)) / 100),
        }),
    });
    const versionHits = (label: string) =>
      countedHits(followUps.find((followUp) => followUp.label === label)?.hits ?? []);
    const steps = weaponAttack.steps
      .slice(0, stepCount)
      .map((step, i) => [
        ...step.map((hit) => withBuff(hit, i)),
        ...(extraHits[i] ?? []).flatMap(({ hit, left }) =>
          versionHits(hit).map((extra) => ({ ...toHit(extra), ...(left && { leftHand: true }) })),
        ),
      ]);
    const stepTimes = weaponAttack.stepTimes?.slice(0, stepCount).map((step, i) => {
      const weaponHits = weaponAttack.steps[i].length;
      const ownTimes =
        step.hitTimes?.length === weaponHits
          ? step.hitTimes
          : step.hits.length === weaponHits
          ? step.hits
          : [step.hits[0], ...Array(weaponHits - 1).fill(undefined)];
      const extraTimes = (extraHits[i] ?? []).flatMap(({ hit, time }) =>
        versionHits(hit).map(() => step.lead + time),
      );
      const last = i === stepCount - 1;
      // The last ends once the skill can be used again, to cast the buff again: at the attack's
      // quick L2 cancel for a quick skill, or else its normal one (tested in game: the Serpent
      // Flail's one handed R2 with Flare, O Serpent, a quick skill, its first hits 149 frames apart,
      // at its quick L2 cancel; its R1 and roll cancels would be 139), or else once anything can
      // follow it (like one-off attacks)
      const recast = hits.upkeep?.quickL2 ? step.quickL2 : step.L2;
      const freed =
        recast ??
        [step.earliest?.time, step.roll, step.block, step.move, step.jump]
          .filter((time): time is number => time != null)
          .sort((a, b) => a - b)[0];
      const timed: StepTimes = {
        ...step,
        hitTimes: [...ownTimes, ...extraTimes],
        approximate: [
          ...(step.approximate?.length === weaponHits
            ? step.approximate
            : Array(weaponHits).fill(false)),
          ...extraTimes.map(() => true),
        ],
        ...(last && { cycle: freed ?? step.cycle }),
      };
      // From the skill's press: its cast first
      return i === 0 ? shiftStepTimes(timed, cast) : timed;
    });
    const cycleTimes = stepTimes?.every((step) => step.cycle != null)
      ? stepTimes.map((step) => step.cycle!)
      : undefined;
    const rawWeights = steps.map((_, i) => chainWeight ** i);
    const totalWeight = rawWeights.reduce((sum, weight) => sum + weight, 0);
    return {
      skill,
      attack: {
        ...weaponAttack,
        steps,
        weights: sumChains ? steps.map(() => 1) : rawWeights.map((weight) => weight / totalWeight),
        ...(weaponAttack.stepLabels && { stepLabels: weaponAttack.stepLabels.slice(0, stepCount) }),
        chain: stepCount > 1 || undefined,
        ...(weaponAttack.stamina && { stamina: weaponAttack.stamina.slice(0, stepCount) }),
        ...(weaponAttack.leftStamina && {
          leftStamina: weaponAttack.leftStamina.slice(0, stepCount),
        }),
        ...(weaponAttack.hitStamina && { hitStamina: weaponAttack.hitStamina.slice(0, stepCount) }),
        stepTimes,
        cycleTimes,
        repeatFrom: undefined,
        ...ownBuff,
        ...notedHit,
        // TODO: the note's wording is to be decided
        note: powerstance
          ? `With ${skill} cast before each, each weapon's fire spent with its explosion, then cast again as soon as possible`
          : `With ${skill} cast before each, until each weapon's fire is spent, then cast again as soon as possible`,
      },
    };
  }

  const followUp = counted
    ? followUps.find(({ label }) => label === counted)
    : !hits.main.length
    ? followUps[0]
    : undefined;
  if (counted && !followUp) {
    return { unavailableReason: `No ${counted} follow-up to ${skill}` };
  }
  // The chosen follow-up's note, e.g. that it can hit more than counted
  const followUpNote = followUp?.note && { note: followUp.note };
  if (!hits.main.length) {
    // A stance's attack is its follow-up
    return {
      skill,
      attack: {
        steps: [countedHits(followUp!.hits).map(toHit)],
        weights: [1],
        stepLabels: [`${skill} ${followUp!.label}`],
        stanceBase,
        ...ownBuff,
        ...notedHit,
        ...followUpNote,
        // The skill's own animation's timing (repeated with its button where it's the weapon's attack
        // with the skill's buff, e.g. Golden Tempering's R2s)
        ...timingOf([
          {
            label: followUp!.label,
            ...(buffedAttackSkills.has(skill) && { repeat: "R2" as const }),
            // (or a stance's attack, with its button, e.g. Wing Stance's R1)
            ...(getStanceRepeat(skill, followUp!.label) && {
              repeat: getStanceRepeat(skill, followUp!.label),
            }),
            ...(oneOffFollowUps.has(`${skill}|${followUp!.label}`) && { oneOff: true }),
          },
        ]),
      },
    };
  }
  // A loop's follow-up is on its own: how many passes come before it is up to the player
  if (followUp && (isLoopSkill(ashes, skill) || separateFollowUpSkills.has(skill))) {
    return {
      skill,
      attack: {
        steps: [countedHits(followUp.hits).map(toHit)],
        weights: [1],
        stepLabels: [`${skill} ${followUp.label}`],
        stanceBase,
        ...ownBuff,
        ...notedHit,
        ...followUpNote,
        ...timingOf([{ label: followUp.label, noRepeat: true }]),
      },
    };
  }
  // A loop with an opening (e.g. Spinning Wheel): the opening, done once, and one pass, both counted
  // in full, the pass repeated for values per second
  const loopFrom = !followUp ? getPartTiming(hits, skillRange, "", hands)?.loopFrom : undefined;
  if (loopFrom != null) {
    return {
      skill,
      attack: {
        steps: [hits.main.slice(0, loopFrom), hits.main.slice(loopFrom)].map((part) =>
          countedHits(part).map(toHit),
        ),
        weights: [1, 1],
        stepLabels: [`${skill} opening`, "Loop"],
        repeatFrom: 1,
        stanceBase,
        ...ownBuff,
        ...notedHit,
        ...timingOf([{ label: "" }]),
      },
    };
  }
  // Only what counts is shown: the main attack, and the chosen follow-up, as a chain (weighted the
  // same way, or added up)
  return {
    skill,
    attack: {
      steps: [
        countedHits(hits.main).map(toHit),
        ...(followUp ? [countedHits(followUp.hits).map(toHit)] : []),
      ],
      weights: !followUp
        ? [1]
        : sumChains
        ? [1, 1]
        : [1 / (1 + chainWeight), chainWeight / (1 + chainWeight)],
      ...(followUp && { chain: true }),
      stepLabels: [skill, ...(followUp ? [followUp.label] : [])],
      stanceBase,
      ...ownBuff,
      ...notedHit,
      ...followUpNote,
      // The main attack goes on to the follow-up with its button
      ...timingOf(
        followUp
          ? [{ label: "", next: getFollowUpButton(followUp.label) }, { label: followUp.label }]
          : [{ label: "", ...(oneOffFollowUps.has(`${skill}|`) && { oneOff: true }) }],
      ),
    },
  };
}

let ashesPromise: Promise<Ashes> | undefined;

/**
 * Loads the Ash of War data
 */
export default function useAshes() {
  const [ashes, setAshes] = useState<Ashes>(emptyAshes);
  useEffect(() => {
    ashesPromise ??= fetch("/ashes.json").then((res) => res.json());
    ashesPromise.then(setAshes).catch(() => setAshes(emptyAshes));
  }, []);
  return ashes;
}
