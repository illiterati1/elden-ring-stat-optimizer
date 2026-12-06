import { useEffect, useState } from "react";
import { allDamageTypes, WeaponType, type Weapon } from "../calculator/calculator.ts";
import { allPhysicalTypes } from "../optimizer/defense.ts";
import {
  getEarliestAttack,
  type AttackData,
  type AttackDataHit,
  type MoveStamina,
  type StepTimes,
} from "../optimizer/build.ts";

export const allAttacks = [
  "Standard Shot",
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
  "Jump Shot + Landing Shot",
  "Guard Counter",
  "Backstab",
  "Riposte",
  "Large Riposte",
  "Small Riposte",
  "Powerstance L1",
  "Powerstance Running L1",
  "Powerstance Rolling L1",
  "Powerstance Crouching L1",
  "Powerstance Backstep L1",
  "Powerstance Jumping L1",
  // On horseback, the left side's attacks are the right side's (timed by the right side's)
  "Mounted R1/L1",
  "Mounted R2/L2",
  "Mounted Charged R2/L2",
] as const;

export type AttackName = typeof allAttacks[number];

export type AttackChoice = AttackName;

/** Ranged weapons, whose Standard Shot fires their ammunition */
const rangedWeaponTypes: ReadonlySet<WeaponType> = new Set([
  WeaponType.LIGHT_BOW,
  WeaponType.BOW,
  WeaponType.GREATBOW,
  WeaponType.CROSSBOW,
  WeaponType.BALLISTA,
]);

/** Attacks that are chains of several steps, weighted towards the first */
export const chainAttacks: ReadonlySet<AttackName> = new Set([
  "R1",
  "R2",
  "Charged R2",
  "Powerstance L1",
  "Mounted R1/L1",
]);

/** Critical hits, which some enemies take less damage from */
const criticalAttacks: ReadonlySet<string> = new Set([
  "Backstab",
  "Riposte",
  "Large Riposte",
  "Small Riposte",
]);

/** Ripostes, which depend on the enemy (most get one of them, some none) */
export const riposteAttacks: ReadonlySet<string> = new Set([
  "Riposte",
  "Large Riposte",
  "Small Riposte",
]);

/**
 * Attacks done once from a block or a critical hit: the hits tooltip leaves out when the same
 * attack could start again, and their values per second last until the earliest attack, roll,
 * block, or movement can start
 */
export const oneOffAttacks: ReadonlySet<string> = new Set([
  "Guard Counter",
  "Backstab",
  "Riposte",
  "Large Riposte",
  "Small Riposte",
]);

/**
 * The button repeated for an attack's DPS, for attacks that can be repeated back to back (a chain
 * starts again after its last step). One-off attacks (oneOffAttacks) last until anything can
 * follow them, and others are repeated once a right hand attack (R1/R2) can start.
 */
const repeatButtons: Partial<Record<AttackName, keyof NonNullable<StepTiming["cancels"]>>> = {
  R1: "R1",
  R2: "R2",
  "Charged R2": "R2",
  "Powerstance L1": "L1",
  "Mounted R1/L1": "R1",
  "Mounted R2/L2": "R2",
  "Mounted Charged R2/L2": "R2",
};

/** Mounted attacks, whose L1 and L2 are their R1 and R2 on the left side */
export const mountedAttacks: ReadonlySet<string> = new Set([
  "Mounted R1/L1",
  "Mounted R2/L2",
  "Mounted Charged R2/L2",
]);

/**
 * Each step starts about a frame after the cancel into it opens. Tested in game on 60 fps
 * recordings, between hits: a Rapier's two handed R1 chain took 194 frames from its first hit to its
 * sixth (184 without the delay), a Longsword's one handed R1 chain 158 from its first to its fifth,
 * twice (150), then 79 to the next chain's first (78), and an Uchigatana's 152 and 151 (152). Not
 * for tapped R2s, whose start (from the press, with its lag) already has it: a Longsword's two
 * handed tapped R2 chain took 136 and 141 frames (142 with it, 138 without), about the 2.32s 50 of
 * them took by stopwatch.
 */
export const stepStartDelay = 1 / 30;

/**
 * Notes on attacks' timing, shown in the hits table. Mounted R1s don't slow down while Torrent
 * moves: logged in game (er-logger, 2026-11-22), a Longsword's mounted R1 chain started its steps
 * 39, 37, and 67 frames apart standing still, 39, 39, 68 dashing, and 40, 38, 68 moving without
 * dashing, as the cancels say (40, 38, 68); a Dagger's, Claymore's, and Zweihander's matched theirs
 * standing still and dashing too. (An earlier test without the logger had each R1 after the first
 * 7 frames later while running.) Mounted R2s don't slow down: they start at their charging window
 * anyway (an Uchigatana's repeated every 94 standing still, 95 running, 96 here).
 */

/**
 * Jumping attacks, from the jump press: the attack starts this long after it at the earliest (an
 * earlier press waits for it), and it lands this much later (its landing's recovery is the lighter
 * one, recorded with each jumping attack). Tested in game on 60 fps recordings of a Rapier's one
 * handed jumping R1 (its window at 10 frames into the swing, 30 fps): pressed 13 and 14 frames after
 * the jump, it hit at 36 and landed at 53, twice; pressed 3 frames after, it hit at 37. Assumed the
 * same for every weapon and jumping attack; logged on Rellana's Twin Blades' jumping R1 and R2 and a
 * Rapier's jumping R2 (2026-11-22: their windows open on time, their damage 1-4 frames later). (An
 * R1 after it is R1 2, tested on several weapons.)
 */
const jumpAttackStart = 14 / 60;
export const jumpAirTime = 53 / 60;
/**
 * The stamina of the movement an attack starts with, on top of the attack's own: a jumping attack's
 * jump (tested in game: 10, jumping before the Backhand Blade's one handed jumping R2, which costs 22
 * more), a rolling attack's roll (tested in game: 12), and a backstep attack's backstep (tested in
 * game: 8). Assumed not changed by the weapon's stamina rate. (A crouching attack plays the rolling attack's animation without rolling.)
 */
const jumpStamina: MoveStamina = { action: "jump", stamina: 10 };
const rollStamina: MoveStamina = { action: "roll", stamina: 12 };
const backstepStamina: MoveStamina = { action: "backstep", stamina: 8 };
const moveStamina: Partial<Record<AttackChoice, MoveStamina>> = {
  "Jumping R1": jumpStamina,
  "Jumping R2": jumpStamina,
  "Powerstance Jumping L1": jumpStamina,
  "Jump Shot + Landing Shot": jumpStamina,
  "Rolling R1": rollStamina,
  "Powerstance Rolling L1": rollStamina,
  "Backstep R1": backstepStamina,
  "Powerstance Backstep L1": backstepStamina,
};

/** An attack's data with its movement's stamina (moveStamina) added to its first step's and hit's */
function withMoveStamina(attack: AttackChoice, data: AttackData): AttackData {
  const move = moveStamina[attack];
  const first = data.stamina?.[0];
  if (!move || first == null) return data;
  const firstHits = data.hitStamina?.[0];
  return {
    ...data,
    stamina: [first + move.stamina, ...data.stamina!.slice(1)],
    ...(firstHits && {
      hitStamina: [
        [firstHits[0] + move.stamina, ...firstHits.slice(1)],
        ...data.hitStamina!.slice(1),
      ],
    }),
    moveStamina: move,
  };
}

/**
 * Rolling attacks, repeated by rolling at their roll cancel and attacking again from the roll (an
 * R1 at the rolling R1's R1 cancel is R1 #2 instead, tested in game). Movement is timed at a medium
 * equip load (30-70%), the commonest; there's no equip load setting yet. The rolling attack can
 * start this long into the medium roll (027110): its attack cancels (flags 4 and 16, both at 40).
 * Timed in game with presser.exe (2026-12-01, one handed Queelign's Greatsword): the roll started 2
 * frames after the button's release; at a medium load the rolling R1 started 41 to 43 frames into
 * it, and rolling again 40 to 44 frames into the rolling R1 started the roll 58 to 60 in (its roll
 * cancel at 60, early window 56): rolling R1s 99.5 to 103 frames apart (this gives 100). At a light
 * load the roll is 027100 (R1 flag 36, L1 38): R1 38 to 39 in, 94 to 98 apart; at a heavy load
 * 027120 (46): 47 to 49 in, 105 to 109 apart. Overloaded (027130) has no rolling attack: its plain
 * attack flag (66) opens with its R1 flag at 120, and an R1 pressed 110 frames in started a plain
 * R1 (030000) 121.4 to 122.4 in, 257 to 260 apart rolling again. Older 60 fps recordings fit the
 * light roll: two handed Greatsword rolling R1 → roll → rolling R1 hits 100 frames apart, Two
 * Daggers' powerstance rolling L1s 84 apart.
 *
 * Backstep attacks the same way, from the backstep (the roll button): their attack cancels' flags,
 * 18 frames into the medium load's backstep (027010), not its early windows at 14 (judged by equip
 * load: TAE 300 judge 1, 0.0 to 1.0), which weren't taken at 30.5% or 43.1% (the R1 20 frames in
 * either way). The game's equip load judge (eldenring.exe +68cfc0, from load / max load r) is how
 * far r is into its band, clamped to 0 to 1: r / 0.3 when light, (r - 0.7) / 0.3 when heavy, 0 when
 * overloaded (fully early), but for medium (r - 0) / (1 - (0.3 + 0.7)), a division by zero, so
 * infinity, clamped to 1: medium never opens them early. So the heavy backstep R1 (027020: early
 * window 24 to 30) started 25.8 to 26.4 frames in at 70.6%, 27.7 to 28.6 at 80.3% and 31.3 to 32.5
 * at 99.3% (24.1, 26.1 and 29.9, + 2). Backstepping again from it started the backstep 57 to 58 in
 * either way, so backstep R1s 85 to 86 and 90 to 91 frames apart. All timed in game with
 * presser.exe (2026-12-01, one handed Queelign's Greatsword). At 43.1%: the backstep started 2
 * frames after the button's release, an R1 4 to 20 frames into it started the backstep R1 20 frames
 * in (earlier was ignored: flag 87 opens at 4), and backstepping again from 48 frames into the
 * backstep R1 started the backstep at 58 (its roll's early window at 56): backstep R1s 78 frames
 * apart (this gives 78). At a light load (7.5) the backstep is 027000, whose R1 flag is at 28 (no
 * early window): R1s 7 to 20 frames in started it 30 frames in (flag 87 at 8). At an overloaded
 * load (027030) there's no backstep attack: an R1 pressed 90 frames in started a plain R1 (030000)
 * 101.6 to 102.4 in, from flag 66 at 100 (a plain attack, as late in the other backsteps: 90
 * medium, 82 heavy), before its R1 flag at 106. L1s are at 32 (light), 18 (medium) and 50 (heavy).
 * Assumed the same as the R1 for the powerstance backstep L1.
 */
const rollButtonAttackStarts: Partial<Record<AttackName, number>> = {
  "Rolling R1": 40 / 60,
  "Powerstance Rolling L1": 40 / 60,
  "Backstep R1": 18 / 60,
  "Powerstance Backstep L1": 18 / 60,
};

/**
 * Running attacks, timed from the press of the dash (the roll button, held with a direction): the
 * attack can start this long after it (an earlier one is a plain attack), and repeated by holding
 * the dash through the attack, which runs again at its move cancel (flag 11), where the next
 * running attack can start at once (so its cycle leaves out the dash). Timed in game with
 * presser.exe (2026-12-02, one handed Queelign's Greatsword, holding W and Shift together): an R1
 * pressed 24 or more frames after the press started the running R1 (030200) 1.5 to 3 frames after
 * it (26 here), earlier a plain R1 (030000); the same for R2 (running R2 030210, earlier an R2
 * 030500). Holding them through, an R1 pressed 80.6 or more frames into the running R1 started
 * another 83 to 85 frames after the first (its move cancel's early window at 80, flag at 84: 82
 * here), earlier R1 2 (from its R1 cancel, not modeled); an R2 88 or more frames into the running
 * R2, 91 to 93 after (early window 88, flag 92: 90 here), earlier an R2 (030500 from 75 frames in,
 * before that 030501). So a frame or two quicker here than in game. Assumed the same for the
 * powerstance running L1.
 */
const runningAttackStart = 24 / 60;
const runningAttacks: ReadonlySet<AttackName> = new Set([
  "Running R1",
  "Running R2",
  "Powerstance Running L1",
]);

/**
 * Crouching attacks (the rolling attack's hits, in their own animation where the weapon has one),
 * repeated by crouching at their jump (or crouch) cancel and attacking again this long after the
 * crouch starts: the crouch's (a003 390000) attack flags (4 and 16). Timed in game with presser.exe
 * (2026-12-01, one handed Queelign's Greatsword): the crouch started 2 frames after the press (not
 * the release), an R1 0 to 16 frames into it started the crouching R1 18 frames in, and crouching
 * again from 50 frames into the crouching R1 started the crouch at 63 (its jump cancel at 60.6):
 * crouching R1s 81 frames apart (this gives 80.6). Earlier 60 fps recordings (two handed Greatsword:
 * 88, 87, 88 and 88 apart, 51 from the crouch press to the hit) are a frame under this (88.6, 53).
 * Assumed the same for the powerstance crouching L1.
 */
const crouchingAttackStart = 16 / 60;
/**
 * Crouching attacks and the rolling attacks whose hits they copy. Where a weapon's crouching attack
 * hits differently (e.g. the Falx's two handed one), the data leaves it out.
 */
const crouchingAttacks: Partial<Record<AttackName, AttackName>> = {
  "Crouching R1": "Rolling R1",
  "Powerstance Crouching L1": "Powerstance Rolling L1",
};

/**
 * The hits table's notes on where attacks are timed from: a jumping attack from the jump press, and
 * a rolling or crouching attack from the roll or crouch press, with how long the roll or crouch
 * takes until the attack is pressed (its start delay, then the attack's start into it)
 */
const movementNote = (movement: string, start: number) =>
  `Timed from the ${movement} press, not the attack press: the ${movement} takes ` +
  `${+(stepStartDelay + start).toFixed(2)}s until the attack can be pressed`;
const crouchingNote = movementNote("crouch", crouchingAttackStart);
const jumpingNote = "Timed from the jump press, not the attack press";
const runningNote =
  "Timed from the dash press, not the attack press: the dash takes " +
  `${+runningAttackStart.toFixed(2)}s until a running attack can be pressed`;
export const attackTimingNotes: Partial<Record<string, string>> = {
  "Rolling R1": movementNote("roll", rollButtonAttackStarts["Rolling R1"]!),
  "Powerstance Rolling L1": movementNote("roll", rollButtonAttackStarts["Powerstance Rolling L1"]!),
  "Backstep R1": movementNote("backstep", rollButtonAttackStarts["Backstep R1"]!),
  "Powerstance Backstep L1": movementNote(
    "backstep",
    rollButtonAttackStarts["Powerstance Backstep L1"]!,
  ),
  "Crouching R1": crouchingNote,
  "Powerstance Crouching L1": crouchingNote,
  "Jumping R1": jumpingNote,
  "Jumping R2": jumpingNote,
  "Powerstance Jumping L1": jumpingNote,
  "Running R1": runningNote,
  "Running R2": runningNote,
  "Powerstance Running L1": runningNote,
};

/** Why an attack is left out with a time to dodge set: a roll can't start in time after it */
export const tooSlowReason =
  "No attack can be performed quickly enough to roll within the time to dodge";

/** Chains cut short: to a number of steps, or the steps that fit a time budget */
export type ChainLimit = { steps: number } | { seconds: number };

/** @returns the earlier of two times, either of which may be unknown */
function earlier(a: number | undefined, b: number | undefined) {
  return a == null ? b : b == null ? a : Math.min(a, b);
}

/**
 * @returns each step's times, or undefined if the timings don't have them all. A chain cut short
 * (cutShort, the limit that cut it) doesn't start again: cut to a number of steps, its last step
 * lasts until anything but an attack can follow it (a roll, blocking, moving, or a jump); cut to a
 * time to dodge, until a roll can start.
 */
function getStepTimes(
  attack: AttackName,
  timing: StepTiming[] | undefined,
  stepCount: number,
  cutShort?: ChainLimit,
  catalyst = false,
): StepTimes[] | undefined {
  if (!timing || timing.length < stepCount) return undefined;
  const button = repeatButtons[attack];
  const mounted = mountedAttacks.has(attack);
  return timing.slice(0, stepCount).map((step, i) => {
    // From the jump press: the attack, and its landing recovery once it lands; repeated by jumping
    // again
    const { landing } = step;
    if (landing) {
      const lead = jumpAttackStart + stepStartDelay;
      const rightHandAttack =
        landing.rightHandAttack != null ? jumpAirTime + landing.rightHandAttack : undefined;
      const earliest = getEarliestAttack(0, undefined, rightHandAttack, undefined, false, catalyst);
      const repeat = landing.jump;
      return {
        lead,
        hits: step.hits.map((time) => lead + time),
        ...(earliest && { earliest }),
        ...(rightHandAttack != null && { rightHandAttack }),
        ...(landing.roll != null && { roll: jumpAirTime + landing.roll }),
        ...(landing.block != null && { block: jumpAirTime + landing.block }),
        ...(landing.move != null && { move: jumpAirTime + landing.move }),
        ...(repeat != null && { cycle: jumpAirTime + repeat }),
      };
    }
    // A rolling, backstep or crouching attack's from the roll, backstep or crouch press: the
    // movement starts after the step start delay, the attack is pressed once it can start, and its
    // animation starts after the step start delay again; repeated by rolling or backstepping again
    // at its roll cancel, or crouching at its jump (crouch) cancel. A running attack's from the dash
    // press, pressed once it can start (no movement animation to wait for: the dash's time is from
    // the press); repeated by dashing on through it, at its move cancel
    const rollingStart = !mounted ? rollButtonAttackStarts[attack] : undefined;
    const crouchingStart = crouchingAttacks[attack] != null ? crouchingAttackStart : undefined;
    const movementStart = rollingStart ?? crouchingStart;
    const running = runningAttacks.has(attack);
    const lead =
      (step.start ?? stepStartDelay) +
      (movementStart != null ? stepStartDelay + movementStart : 0) +
      (running ? runningAttackStart : 0);
    const cut = cutShort != null && i === stepCount - 1;
    // Its own button's cancel, or for R1 and R2, the right hand attack cancel if that comes first (tested in game:
    // the Miséricorde's and the Pike's two handed R2 chains go on at the right hand attack cancel, long before their
    // R2 cancels: 26, 88, 142 and 52, 136, 232, 316 frames, 25, 86, 138 and 55, 143, 238, 321 in game;
    // powerstance L1 chains don't, e.g. the Short Spear's, 168 frames as its L1 cancels say, but go
    // on at the left hand attack cancel if that comes first, e.g. a Dagger's)
    const ownCancel =
      button && !cut
        ? button === "L1"
          ? earlier(step.cancels?.L1, step.leftHandAttack)
          : step.cancels?.[button]
        : undefined;
    const own =
      ownCancel != null &&
      (button === "R1" || button === "R2") &&
      step.rightHandAttack != null &&
      step.rightHandAttack < ownCancel
        ? undefined
        : ownCancel;
    // Without a right hand attack cancel, an attack that isn't repeated with its own button goes on at
    // its R1 or R2 cancel, whichever's first (e.g. the Greatsword's rolling R1 and guard counter,
    // which only have those); a chain waits for its own (or the animation's end: the Backhand
    // Blade's R2 2 can go on to an R1 sooner, but not an R2, tested in game)
    const rightHand =
      step.rightHandAttack ??
      (button
        ? undefined
        : ([step.cancels?.R1, step.cancels?.R2]
            .filter((time) => time != null)
            .sort((a, b) => a! - b!)[0] as number | undefined));
    const earliest = getEarliestAttack(
      lead,
      step.cancels,
      step.rightHandAttack,
      step.leftHandAttack,
      mounted,
      catalyst,
    );
    // A one-off attack is over once anything can follow it: an attack, a roll, blocking, moving, or a
    // jump (or crouch); the last step of a chain cut to a number of steps, once anything but an
    // attack can; and one cut to a time to dodge, once a roll can start. (On horseback, only
    // attacks: see below. A mounted chain cut to a number of steps goes on to a right hand attack.)
    const anyButAttack = !mounted ? [step.roll, step.block, step.move, step.jump] : [];
    const freed =
      cut && "seconds" in cutShort
        ? step.roll
        : oneOffAttacks.has(attack) || cut
        ? [...(cut ? [] : [earliest && earliest.time - lead]), ...anyButAttack]
            .filter((time): time is number => time != null)
            .sort((a, b) => a - b)[0]
        : undefined;
    const moved = cut
      ? undefined
      : rollingStart != null
      ? step.roll
      : crouchingStart != null
      ? step.jump
      : running
      ? step.move
      : undefined;
    const repeat = freed ?? moved ?? own ?? rightHand ?? step.end;
    return {
      lead,
      hits: step.hits.map((time) => lead + time),
      ...(earliest && { earliest }),
      ...(step.rightHandAttack != null && { rightHandAttack: lead + step.rightHandAttack }),
      ...(step.quickL2 != null && { quickL2: lead + step.quickL2 }),
      ...(step.L2 != null && { L2: lead + step.L2 }),
      // (on horseback there's no rolling or blocking, and moving doesn't end an attack the same
      // way, though the animations have their flags)
      ...(step.roll != null && !mounted && { roll: lead + step.roll }),
      ...(step.block != null && !mounted && { block: lead + step.block }),
      ...(step.move != null && !mounted && { move: lead + step.move }),
      ...(step.jump != null && !mounted && { jump: lead + step.jump }),
      // (a running attack's dash is only before the first: the next one runs on from the last)
      ...(repeat != null && { cycle: lead + repeat - (running ? runningAttackStart : 0) }),
      ...(cut && { cutShort: true as const }),
    };
  });
}

/**
 * @returns how many of a chain's steps it's limited to, and whether it's cut short (doesn't start
 * again): a number of steps, cut short at the whole chain's length or less (more repeats the whole
 * chain); or the steps that fit a time to dodge, from the first attack until a roll can start after
 * them (none if a roll can't start in time after the first), cut short unless the whole chain fits.
 * Mounted chains can't roll, so a time to dodge doesn't limit them.
 */
function getChainLength(
  attack: AttackName,
  timing: StepTiming[] | undefined,
  stepCount: number,
  limit: ChainLimit | undefined,
): { length: number; cut: boolean } {
  if (!limit || !chainAttacks.has(attack) || ("seconds" in limit && mountedAttacks.has(attack))) {
    return { length: stepCount, cut: false };
  }
  return limitChainLength(stepCount, limit, () => getStepTimes(attack, timing, stepCount));
}

/**
 * @returns how many of a chain's steps it's limited to, and whether it's cut short (see
 * getChainLength), from the whole chain's step times (needed only for a time to dodge)
 */
export function limitChainLength(
  stepCount: number,
  limit: ChainLimit | undefined,
  getTimes: () => StepTimes[] | undefined,
): { length: number; cut: boolean } {
  const whole = { length: stepCount, cut: false };
  if (!limit) return whole;
  if ("steps" in limit) {
    const steps = Math.max(1, Math.floor(limit.steps));
    return steps > stepCount ? whole : { length: steps, cut: true };
  }
  const times = getTimes();
  if (!times) return whole;
  // Not even the first step, if a roll can't start after it in time
  if (times[0]?.roll != null && times[0].roll > limit.seconds + 1e-9)
    return { length: 0, cut: true };
  let elapsed = 0;
  let count = 0;
  for (const step of times) {
    if (step.roll == null || elapsed + step.roll > limit.seconds + 1e-9) break;
    count++;
    if (step.cycle == null) break;
    elapsed += step.cycle;
  }
  const length = Math.max(1, count);
  return { length, cut: length < stepCount };
}

/**
 * Flails' weapon hits do 12.5% more damage at the start of their hit windows (the sweet spot), in
 * the steps whose animations mark it (StepTiming sweetSpot): not their backstabs, ripostes, or
 * mounted charged R2, or Spinning Chain (the Flail +25's spin tested at 419, no bonus). Tested in game at 99 in every stat on the training dummy: the Serpent Flail +10's
 * first one handed R1 644 and R2 811 (572 and 721 without), and 493 and 618 at 99 Dexterity and 21
 * Faith (438 and 548 without); a Flail +25's too.
 */
const flailSweetSpotRate = 1.125;

/** @returns whether a step's hit is in its sweet spot (StepTiming sweetSpot) */
const inSweetSpot = (sweetSpot: true | boolean[] | undefined, hit: number) =>
  sweetSpot === true || !!sweetSpot?.[hit];

/** Attacks that are always one handed, whatever the two handing setting */
const oneHandedAttacks: ReadonlySet<string> = new Set([
  "Powerstance L1",
  "Powerstance Running L1",
  "Powerstance Rolling L1",
  "Powerstance Crouching L1",
  "Powerstance Backstep L1",
  "Powerstance Jumping L1",
]);

/**
 * [motion value, status motion value, stance motion value, physical type index, details?]. The
 * motion value is a list of one per damage type (by AttackPowerType) if they differ.
 */
type MovesetHit = [
  number | number[],
  number,
  number,
  number,
  {
    /** Flat attack for each damage type */
    flat?: number[];
    /** What kind of hit this is, if it isn't the weapon itself, e.g. "Projectile" */
    kind?: string;
    /** True if this hit doesn't get two handing's Strength bonus */
    noTwoHandBonus?: boolean;
    /** Which stats scale this hit's flat attack, if not the weapon's own */
    correct?: Weapon["attackElementCorrect"];
    /** Attack subcategories, which some buffs only apply to */
    categories?: number[];
    /** How much of a weapon buff's flat attack the hit gets, in percent, if not 100 */
    buffMotionValue?: number;
    /** True for a powerstance hit with the left hand's weapon */
    leftHand?: boolean;
    /** For a left hand hit, its behavior judge ID, to look up the left hand's weapon's own row */
    judge?: number;
  }?,
];

/** When things happen in an attack step, from scripts/check_animations.py's get_timings */
export interface StepTiming {
  /** For tapped R2s, how long after the press the step starts (the rest are from its start) */
  start?: number;
  hits: number[];
  /** The stamina the step costs */
  stamina?: number;
  /** How much of the step's stamina the left hand's weapon costs (powerstance attacks) */
  leftStamina?: number;
  /** For steps of more than one hit, what each of the moveset's hits costs */
  hitStamina?: number[];
  /**
   * True if its hits are in a flail's sweet spot (flailSweetSpotRate), or whether each is (by hit)
   * if only some are
   */
  sweetSpot?: true | boolean[];
  /** When it can be cancelled into each of R1, R2, and L1 that it can */
  cancels?: Partial<Record<"R1" | "R2" | "L1", number>>;
  /** Without an R1/R2 cancel (rightHandAttack), when the animation ends */
  end?: number;
  /** When any right hand attack (R1 or R2) can start */
  rightHandAttack?: number;
  /** When any left hand attack can start (L1, or on horseback L1 or L2) */
  leftHandAttack?: number;
  /** When a quick skill (L2) can start (the animations' flag 103), and any other (104) */
  quickL2?: number;
  L2?: number;
  roll?: number;
  /** When blocking can start */
  block?: number;
  /** When moving can end the animation */
  move?: number;
  /** When a jump (or crouch) can start */
  jump?: number;
  /**
   * For jumping attacks, when an R1/R2, a roll, blocking, moving, and another jump can start after
   * landing (the time in the air depends on the jump, not the animations: see jumpAirTime)
   */
  landing?: {
    rightHandAttack?: number;
    roll?: number;
    block?: number;
    move?: number;
    jump?: number;
  };
}

/** A weapon's basic attacks, generated by scripts/build_moveset_data.py */
interface Moveset {
  stance: number;
  /** The base stance damage of the weapon's other affinities, if not the standard affinity's */
  affinityStance?: number;
  /** The weapon's own physical damage type, as an index into allPhysicalTypes */
  type: number;
  /** Set for weapons that can't be two handed */
  oneHanded?: true;
  /** A ranged weapon's stamina rate, which its shots' cost (its ammunition's) is multiplied by */
  staminaRate?: number;
  "1h"?: Partial<Record<AttackName, MovesetHit[][]>>;
  "2h"?: Partial<Record<AttackName, MovesetHit[][]>>;
  /**
   * Each attack step's timing from the game's animations, in seconds from the step's start: when
   * each hit's window opens, the earliest attack it can be cancelled into and when, when an R1/R2
   * can start, and when a roll can (not used yet)
   */
  timing?: Partial<Record<"1h" | "2h", Partial<Record<AttackName, StepTiming[]>>>>;
  /**
   * The weapon's own motion value, stance motion value, stamina cost and physical type (if its row
   * has one) for each behavior judge ID of the left hand's powerstance hits, for when it's in the left
   * hand with another weapon
   */
  leftHandRows?: Record<string, [number, number, number, number?]>;
}

export type Movesets = Record<string, Moveset>;

type Pooled<T> = { [Attack in keyof T]: number };

/**
 * public/movesets.json: each distinct step list is stored once in the pool (many weapons share
 * animations), and the weapons' attacks hold their step lists' indices in the pool (scripts/movesets_file.py)
 */
export interface MovesetsFile {
  pool: (MovesetHit[][] | StepTiming[])[];
  weapons: Record<
    string,
    Omit<Moveset, "1h" | "2h" | "timing"> & {
      "1h"?: Pooled<Moveset["1h"]>;
      "2h"?: Pooled<Moveset["2h"]>;
      timing?: Partial<Record<"1h" | "2h", Pooled<NonNullable<Moveset["timing"]>["1h"]>>>;
    }
  >;
}

/**
 * @returns the movesets in public/movesets.json (as parsed, which this changes in place), with the
 * pool's step lists put in place of their indices: equal attacks share one step list, so nothing may
 * change them
 */
export function expandMovesets({ pool, weapons }: MovesetsFile): Movesets {
  // (in place: ~3 ms for the ~33,000 step lists, rather than ~10 ms building new objects)
  const expand = (attacks: Record<string, unknown> | undefined) => {
    for (const attack in attacks) attacks[attack] = pool[attacks[attack] as number];
  };
  for (const entry of Object.values(weapons)) {
    expand(entry["1h"]);
    expand(entry["2h"]);
    expand(entry.timing?.["1h"]);
    expand(entry.timing?.["2h"]);
  }
  return weapons as unknown as Movesets;
}

/** The weapon's base stance damage: its ammunition's if it fires any, or its affinity's */
export function getStanceBase(movesets: Movesets, weapon: Weapon): number {
  const moveset = movesets[weapon.weaponName];
  return (
    weapon.ammoStance ??
    (weapon.affinityId !== 0 ? moveset?.affinityStance : undefined) ??
    moveset?.stance ??
    0
  );
}

/**
 * @returns what a stamina cost takes from the stamina bar, times the weapon's stamina rate: rounded
 * down, as stamina is a whole number (seen in game: Loretta's Slash's 15 and 20 at the Loretta's War
 * Sickle's 1.1 take 16 and 22), with a little leeway for floating point (200 × 1.035 is 207)
 */
export function chargedStamina(cost: number, rate = 1): number {
  return Math.floor(cost * rate + 1e-6);
}

/**
 * @returns a powerstance attack with its left hand hits using the off hand weapon's own attack rows:
 * the right hand weapon's animations decide the hits, but each hand's weapon has its own motion values
 * and stance for them (e.g. a Wakizashi's L1 #1 with a katana, 115 and 80, not the katana's 90 and 40),
 * scaled by the ratio of the two weapons' rows, its own stamina cost for them, and its own physical
 * type (tested on the NG+1 dummy, er-logger 2026-11-29: a Warpick's hits with a Stone Club did pierce)
 */
export function withOffhandRows(
  attack: AttackData,
  movesets: Movesets,
  mainWeaponName: string,
  offhandWeaponName: string,
): AttackData {
  const mainRows = movesets[mainWeaponName]?.leftHandRows;
  const offhandRows = movesets[offhandWeaponName]?.leftHandRows;
  if (!mainRows || !offhandRows || mainWeaponName === offhandWeaponName) return attack;
  const rowsOf = (hit: AttackDataHit) =>
    hit.leftHand && hit.judge != null
      ? { main: mainRows[hit.judge], offhand: offhandRows[hit.judge] }
      : undefined;
  // Rounded, so 90 × 115 / 90 is 115
  const scale = (value: number, rate: number) => Math.round(value * rate * 1e6) / 1e6;
  const steps = attack.steps.map((step) =>
    step.map((hit) => {
      const { main, offhand } = rowsOf(hit) ?? {};
      if (!main || !offhand || !main[0]) return hit;
      const rate = offhand[0] / main[0];
      const stanceRate = main[1] ? offhand[1] / main[1] : 1;
      return {
        ...hit,
        motionValue: scale(hit.motionValue, rate),
        ...(hit.motionValues && {
          motionValues: hit.motionValues.map((motionValue) => scale(motionValue, rate)),
        }),
        stanceMotionValue: scale(hit.stanceMotionValue, stanceRate),
        ...(offhand[3] != null && {
          physicalType: allPhysicalTypes[offhand[3]] ?? hit.physicalType,
        }),
      };
    }),
  );
  // Each left hand hit's stamina is the off hand weapon's for its row instead of the main weapon's
  const staminaChange = attack.steps.map((step) =>
    step.map((hit) => {
      const { main, offhand } = rowsOf(hit) ?? {};
      return main && offhand ? offhand[2] - main[2] : 0;
    }),
  );
  const round = (value: number) => Math.round(value * 100) / 100;
  const stepChange = (i: number) => staminaChange[i].reduce((sum, change) => sum + change, 0);
  return {
    ...attack,
    steps,
    ...(attack.stamina && {
      stamina: attack.stamina.map((total, i) =>
        total == null ? total : round(total + stepChange(i)),
      ),
    }),
    ...(attack.leftStamina && {
      leftStamina: attack.leftStamina.map((left, i) => round(left + stepChange(i))),
    }),
    ...(attack.hitStamina && {
      hitStamina: attack.hitStamina.map((costs, i) =>
        costs?.map((cost, j) => round(cost + (staminaChange[i][j] ?? 0))),
      ),
    }),
  };
}

/** Weapons that are always two handed */
const twoHandedWeaponTypes: WeaponType[] = [
  WeaponType.LIGHT_BOW,
  WeaponType.BOW,
  WeaponType.GREATBOW,
  WeaponType.BALLISTA,
];

/** @returns false for weapons that can't be two handed, e.g. the Grafted Dragon */
export function canTwoHand(movesets: Movesets, weapon: Weapon, attack?: string) {
  return !movesets[weapon.weaponName]?.oneHanded && !(attack && oneHandedAttacks.has(attack));
}

/**
 * A bow shot's timing from the press: when its arrow fires, the next shot, and a roll or block.
 * Measured in game rather than read from the animations, so without when moving can end it (the
 * animations' movement cancel, StepTiming move): not measured yet
 */
interface BowShot {
  release: number;
  /** For several bolts fired one after another (the Pulley Crossbow's), the time between them */
  spacing?: number;
  cycle: number;
  roll: number;
  block: number;
  /** Its hits' times depend on the distance (shown with ~) */
  approximate?: true;
}

/**
 * Bows' shots: the arrow fires as the release animation (36000) starts, after drawing, and the release
 * can be cancelled into another attack, a roll, or a block (its TAE). Measured in game at 60 fps:
 * - the Longbow's animations (a44): the shot hits 65 frames after the press at point blank (the
 *   release at 63, after the step start delay), cancelled 36 frames in (so a shot every 99), a roll
 *   or block at 48. Also the Albinauric Bow's (its own, a230, doesn't exist), and the Black Bow's and
 *   Ansbach's Longbow's (a231, the same cancels: tested on the Black Bow, 65 frames to the hit and
 *   then every 99)
 * - light bows' (a51): 50 frames to the hit, then every 73 (its release cancelled 25 frames in; the
 *   TAE says 26), a roll at 42, a block at 46. Also the Harp Bow's (its a232 doesn't exist)
 * - greatbows' (a45): 127 frames to the hit, then every 220, a roll 78 frames into the release, a
 *   block 88. Logged 2026-11-24 with Radahn's Spears: the Greatbow's hits at 513, 737, and 958 from
 *   a press at 386 (its release animation at 509, 734, 954), the Lion Greatbow's 126 frames after a
 *   press, and 131 then every 225, 222, and 220 with R2 mashed. An earlier measurement (hits at 336,
 *   558, 778, and 998 from a press at 181: 155 frames to the first) was wrong for the first shot
 * - crossbows' (a46: reloading, 39730, then the shot, 39700): unloaded, 75 frames to the hit, then
 *   every 110.5 (the Heavy Crossbow's hits at 1266, 1375, and 1487 from a press at 1191), a roll or
 *   block 40 frames into the shot. Also the Full Moon Crossbow's, whose own reload (a236) can be
 *   cancelled as soon (tested: 75 frames, then every 111)
 * - the Pulley Crossbow's (a233): its 3 bolts 10 frames apart, unloaded 78 frames to the first,
 *   then every 118.5 (hits at 664, 684, 779, 799, 901, and 921 from a press at 586: first and third
 *   bolts)
 * - the Spread Crossbow's (a235, its bolts at once): unloaded 95 frames to the hit, then every 137.5
 *   (hits at 667, 805, and 942 from a press at 572)
 * - the Repeating Crossbow's (a935's reload): unloaded 74 frames to the hit, then every 111 (hits at
 *   274, 383, and 496 from a press at 200)
 *   Crossbows' shots are timed loaded (loadedCrossbowShot); these unloaded times give their cycles
 * - ballistae's (a52: shot 37100): 85 frames to the hit, then every 263.5 (the Jar Cannon's hits at
 *   491, 755, and 1018 from an R2 at 406; its shot can be cancelled into another 180 frames in, so
 *   83 + 180), a roll or block 190 frames into the shot. The Hand Ballista and Rabbath's Cannon
 *   share the Jar Cannon's animations but for which projectile they fire. The Hand Ballista's bolt
 *   hits 3 frames sooner (its hits at 857, 1148, and 1411 from an R2 at 775: 82 frames, then 291,
 *   the second R2 presumably pressed late, and 263), so its release at 80. Rabbath's Cannon's
 *   (its own shot, a261's 37100, the same as the others') is slower all round: hits at 665, 933,
 *   and 1199 from an R2 at 577 (88 frames, then 268 and 266), so its release at 86 and a shot
 *   every 267. The data doesn't say why (a longer cycle as well as a later hit, so not just a
 *   slower projectile)
 */
const longbowShot: BowShot = {
  release: 63 / 60,
  cycle: 99 / 60,
  roll: (63 + 48) / 60,
  block: (63 + 48) / 60,
};
const shortbowShot: BowShot = {
  release: 48 / 60,
  cycle: 73 / 60,
  roll: (48 + 42) / 60,
  block: (48 + 46) / 60,
};
const greatbowShot: BowShot = {
  release: 125 / 60,
  cycle: 220 / 60,
  roll: (125 + 78) / 60,
  block: (125 + 88) / 60,
};
/**
 * A loaded crossbow's shot: raising it (a46's 37010, 24 frames; the Spread Crossbow's a235 has its
 * own, as long), then the shot (37000, 26 frames after the press), its bolt hitting 3 frames later
 * at point blank. Approximate, as the bolt's flight depends on the distance: logged at 60 fps, 3-9
 * frames after the shot starts (Heavy Crossbow, 2026-11-25 21-10-13), 8.5 (Pulley Crossbow,
 * 20-00-45), 11 (Repeating Crossbow) and 13 (Spread Crossbow, 20-58-48). The shot can be cancelled
 * 40 frames in (its TAE). Its cycle is the measured one with a reload each time, as when shooting
 * again and again
 */
const loadedCrossbowShot = (cycle: number, spacing?: number): BowShot => ({
  release: 29 / 60 - stepStartDelay,
  ...(spacing && { spacing }),
  cycle,
  roll: (24 + 40) / 60,
  block: (24 + 40) / 60,
  approximate: true,
});
const crossbowShot = loadedCrossbowShot(110.5 / 60);
const pulleyCrossbowShot = loadedCrossbowShot(118.5 / 60, 10 / 60);
const spreadCrossbowShot = loadedCrossbowShot(137.5 / 60);
const repeatingCrossbowShot = loadedCrossbowShot(111 / 60);
const ballistaShot: BowShot = {
  release: 83 / 60,
  cycle: 263.5 / 60,
  roll: (83 + 190) / 60,
  block: (83 + 190) / 60,
};
const handBallistaShot: BowShot = { ...ballistaShot, release: 80 / 60 };
const rabbathsCannonShot: BowShot = {
  release: 86 / 60,
  cycle: 267 / 60,
  roll: (86 + 190) / 60,
  block: (86 + 190) / 60,
};
const shortbowWeapons: ReadonlySet<string> = new Set([
  "Shortbow",
  "Misbegotten Shortbow",
  "Red Branch Shortbow",
  "Composite Bow",
  "Bone Bow",
  "Harp Bow",
]);
const bowShots = new Map<string, BowShot>([
  ...[
    "Longbow",
    "Horn Bow",
    "Erdtree Bow",
    "Serpent Bow",
    "Pulley Bow",
    "Albinauric Bow",
    "Black Bow",
    "Ansbach's Longbow",
  ].map((name) => [name, longbowShot] as const),
  ...[...shortbowWeapons].map((name) => [name, shortbowShot] as const),
  ...["Lion Greatbow", "Golem Greatbow", "Erdtree Greatbow", "Greatbow", "Igon's Greatbow"].map(
    (name) => [name, greatbowShot] as const,
  ),
  ...[
    "Soldier's Crossbow",
    "Light Crossbow",
    "Heavy Crossbow",
    "Arbalest",
    "Crepus's Black-Key Crossbow",
    "Full Moon Crossbow",
  ].map((name) => [name, crossbowShot] as const),
  ["Pulley Crossbow", pulleyCrossbowShot],
  ["Spread Crossbow", spreadCrossbowShot],
  ["Repeating Crossbow", repeatingCrossbowShot],
  ["Hand Ballista", handBallistaShot],
  ["Jar Cannon", ballistaShot],
  ["Rabbath's Cannon", rabbathsCannonShot],
]);

function getBowShotTimes(weapon: Weapon, count = 1): StepTimes | undefined {
  const shot = bowShots.get(weapon.weaponName);
  if (!shot) return undefined;
  const lead = stepStartDelay;
  const hits = shot.spacing
    ? Array.from({ length: count }, (_, i) => lead + shot.release + i * shot.spacing!)
    : [lead + shot.release];
  return {
    lead,
    hits,
    ...(shot.approximate && { hitTimes: hits, approximate: hits.map(() => true) }),
    earliest: { attack: "R1/R2", time: shot.cycle },
    rightHandAttack: shot.cycle,
    roll: shot.roll,
    block: shot.block,
    cycle: shot.cycle,
  };
}

/**
 * A light bow's jump shot and then a shot as soon as it lands, repeated (measured in game on a
 * Shortbow at 60 fps: from the jump press at 1513 (R1 4 frames later, as soon as it can be), hits at
 * 1546, 1602, 1660, 1716, 1777, 1834, 1894, and 1951, so the jump shot 33 frames after the jump
 * press, the landing shot 56.5 after it, and a pair every 116)
 */
const jumpLandingShotPair = 116 / 60;
/**
 * Bows with light bows' moveset, which can do it: light bows, and the Black Bow and Ansbach's
 * Longbow (bows with light bows' animations, a51; the same timing, tested in game: jump shots 29
 * and 32 frames after a fresh jump press, landing shots 54-57 after them, a pair every 115-119)
 */
const jumpLandingShotWeapons: ReadonlySet<string> = new Set([
  ...shortbowWeapons,
  "Black Bow",
  "Ansbach's Longbow",
]);
const jumpShotHit = 33 / 60;
const landingShotDelay = 56.5 / 60;
function getJumpLandingShotTimes(): StepTimes {
  return {
    lead: stepStartDelay,
    hits: [jumpShotHit, jumpShotHit + landingShotDelay],
    earliest: { attack: "R1/R2", time: jumpLandingShotPair },
    rightHandAttack: jumpLandingShotPair,
    cycle: jumpLandingShotPair,
  };
}

/**
 * A jumping shot's timing from the jump press, with R1 pressed early in the jump: its (first) hit at
 * point blank, the time between bolts fired one after another, when it lands, its landing's cancels
 * (TAE), and when the next jump shot can start. A crossbow reloads after landing (R1 at its
 * landing's attack cancel) and jumps at its reload's jump cancel; one jumping unloaded doesn't shoot
 */
interface JumpShot {
  hit: number;
  spacing?: number;
  land: number;
  landing: { rightHandAttack: number; roll: number; block: number };
  cycle: number;
}
/**
 * Logged at 60 fps (2026-11-25 20-32-11, from the jump press; its animation starts 1 frame later):
 * - light bows' (a51; Shortbow, two handed): hit 37, landing (33071) at 50, a jump every 70-73
 *   (landing's jump cancel 20). The Black Bow's and Ansbach's Longbow's (light bows' jump, see
 *   jumpLandingShotWeapons; log 21-10-13, two handed): hit 33-36, landing at 52, a jump every 73-74
 * - bows' (a44; Longbow, two handed): hit 48 (also 47-49 in log 19-51-14), landing at 53, a jump
 *   every 99-100 (its jump cancel 46)
 * - crossbows' (a46; Soldier's Crossbow): hit 53, landing (31071) at 52, R1 reloading at 80 (its
 *   attack cancel 26), the next jump at 123 (the reload's jump cancel 40). The Repeating Crossbow's
 *   the same (20-58-48: hits 53 with R1 12 frames after the jump, 55-57 with R1 later; reloads at 79,
 *   jumps every 122-126). The Full Moon Crossbow's assumed the same
 * - the Pulley Crossbow's (a233): bolts at 49.5, 59.5, and 69.5 (logs 19-51-14 and 20-58-48: 49-51,
 *   58-60, 67-71), landing at 63-64, reloading at 89, the next jump at 155 (65-68 after the reload,
 *   though its TAE's jump cancel is at 46)
 * - the Spread Crossbow's (a235): hit 48-50 with R1 4-5 frames after the jump (log 21-10-13; 55-61
 *   with R1 18-25 after it in 20-58-48), reloading at 81, a jump every 150 (69 after the reload: its
 *   jump cancel 66)
 */
const lightBowJumpShot: JumpShot = {
  hit: 37 / 60,
  land: 50 / 60,
  landing: { rightHandAttack: 10 / 60, roll: 20 / 60, block: 20 / 60 },
  cycle: 71 / 60,
};
const bowJumpShot: JumpShot = {
  hit: 48 / 60,
  land: 53 / 60,
  landing: { rightHandAttack: 38 / 60, roll: 46 / 60, block: 46 / 60 },
  cycle: 100 / 60,
};
const crossbowLanding = { rightHandAttack: 26 / 60, roll: 34 / 60, block: 34 / 60 };
const crossbowJumpShot: JumpShot = {
  hit: 53 / 60,
  land: 52 / 60,
  landing: crossbowLanding,
  cycle: 123 / 60,
};
const jumpShots = new Map<string, JumpShot>([
  ...[...shortbowWeapons].map((name) => [name, lightBowJumpShot] as const),
  ...["Black Bow", "Ansbach's Longbow"].map(
    (name) =>
      [name, { ...lightBowJumpShot, hit: 34.5 / 60, land: 52 / 60, cycle: 74 / 60 }] as const,
  ),
  ...["Longbow", "Horn Bow", "Erdtree Bow", "Serpent Bow", "Pulley Bow", "Albinauric Bow"].map(
    (name) => [name, bowJumpShot] as const,
  ),
  ...[
    "Soldier's Crossbow",
    "Light Crossbow",
    "Heavy Crossbow",
    "Arbalest",
    "Crepus's Black-Key Crossbow",
    "Full Moon Crossbow",
    "Repeating Crossbow",
  ].map((name) => [name, crossbowJumpShot] as const),
  [
    "Pulley Crossbow",
    { hit: 49.5 / 60, spacing: 10 / 60, land: 63 / 60, landing: crossbowLanding, cycle: 155 / 60 },
  ],
  ["Spread Crossbow", { ...crossbowJumpShot, hit: 49 / 60, cycle: 150 / 60 }],
]);
function getJumpShotTimes(weapon: Weapon, count = 1): StepTimes | undefined {
  const shot = jumpShots.get(weapon.weaponName);
  if (!shot) return undefined;
  const rightHandAttack = shot.land + shot.landing.rightHandAttack;
  return {
    lead: jumpAttackStart + stepStartDelay,
    hits: Array.from(
      { length: shot.spacing ? count : 1 },
      (_, i) => shot.hit + i * (shot.spacing ?? 0),
    ),
    earliest: { attack: "R1/R2", time: rightHandAttack },
    rightHandAttack,
    roll: shot.land + shot.landing.roll,
    block: shot.land + shot.landing.block,
    cycle: shot.cycle,
  };
}

/**
 * Each weapon's attack data by its arguments, as it doesn't depend on the other settings (stats,
 * enemy, buffs…) that rebuild the requests. Callers don't change what they're given.
 */
const attackDataCache = new WeakMap<
  Movesets,
  WeakMap<Weapon, Map<string, AttackData | undefined>>
>();

/**
 * @param chainWeight how much each step of a chain counts relative to the one before it
 * @param sumChains add up a chain's steps rather than taking their weighted average
 * @returns the weapon's data for an attack, or undefined if it doesn't have that attack (or, with a
 * time to dodge, it can't roll in time after its first step)
 */
export function getAttackData(
  movesets: Movesets,
  weapon: Weapon,
  attack: AttackChoice,
  twoHanding: boolean,
  chainWeight: number,
  sumChains = false,
  limit?: ChainLimit,
): AttackData | undefined {
  let byWeapon = attackDataCache.get(movesets);
  if (!byWeapon) attackDataCache.set(movesets, (byWeapon = new WeakMap()));
  let cache = byWeapon.get(weapon);
  if (!cache) byWeapon.set(weapon, (cache = new Map()));
  const key = JSON.stringify([attack, twoHanding, chainWeight, sumChains, limit]);
  if (cache.has(key)) return cache.get(key);
  const data = buildAttackData(movesets, weapon, attack, twoHanding, chainWeight, sumChains, limit);
  cache.set(key, data);
  return data;
}

function buildAttackData(
  movesets: Movesets,
  weapon: Weapon,
  attack: AttackChoice,
  twoHanding: boolean,
  chainWeight: number,
  sumChains: boolean,
  limit: ChainLimit | undefined,
): AttackData | undefined {
  const moveset = movesets[weapon.weaponName];
  if (!moveset) return undefined;
  // A catalyst's R1 casts its spell, so its melee strikes (its moveset's R1 chain) are its R2, and
  // its jumping R1 is a jumping cast (its moveset has no jumping R1 animation). The same on
  // horseback: its mounted R1 casts, and its mounted melee (its moveset's mounted R1) is its R2.
  const catalyst =
    weapon.weaponType === WeaponType.GLINTSTONE_STAFF ||
    weapon.weaponType === WeaponType.SACRED_SEAL;
  if (catalyst) {
    if (attack === "R1" || attack === "Jumping R1" || attack === "Mounted R1/L1") return undefined;
    if (attack === "R2") attack = "R1";
    else if (attack === "Mounted R2/L2") attack = "Mounted R1/L1";
  }
  // Only ranged weapons shoot
  const standardShot = attack === "Standard Shot";
  if (standardShot && !rangedWeaponTypes.has(weapon.weaponType)) return undefined;
  // A light bow's, bow's, or crossbow's jumping shot is its shot with 0.96 times the attack power
  // (SpEffect 436 in its jumping animations, e.g. a44's 33030; tested in game: a Longbow's does 293
  // with Arrows where its shot does 309), so 96% of its motion value (status and stance unchanged)
  const jumpingShot =
    attack === "Jumping R1" &&
    (weapon.weaponType === WeaponType.LIGHT_BOW ||
      weapon.weaponType === WeaponType.BOW ||
      weapon.weaponType === WeaponType.CROSSBOW);
  // A light bow's jump shot and then its landing shot (see getJumpLandingShotTimes)
  const jumpLandingShot =
    attack === "Jump Shot + Landing Shot" && jumpLandingShotWeapons.has(weapon.weaponName);
  if (attack === "Jump Shot + Landing Shot" && !jumpLandingShot) return undefined;
  if (standardShot || jumpingShot || jumpLandingShot) {
    // One hit, or one for each bolt of a spread shot
    const { count, motionValue, statusMotionValue, stanceMotionValue } = weapon.ammoShots ?? {
      count: 1,
      motionValue: 100,
      statusMotionValue: 100,
      stanceMotionValue: 100,
    };
    const hit = {
      motionValue: jumpingShot ? (motionValue * 96) / 100 : motionValue,
      statusMotionValue,
      stanceMotionValue,
      physicalType: weapon.ammoPhysicalType ?? allPhysicalTypes[moveset.type] ?? "standard",
      // Most of a paired weapon's two handed attacks don't get two handing's Strength bonus
      ...(weapon.paired && { noTwoHandBonus: true }),
    };
    // Attack subcategories for buffs: ammunition (105) and two handed attacks (120)
    const categories = [
      ...(weapon.ammoStance != null ? [105] : []),
      ...(twoHanding && !weapon.paired ? [120] : []),
    ];
    const shotTimes = jumpingShot
      ? getJumpShotTimes(weapon, count)
      : jumpLandingShot
      ? getJumpLandingShotTimes()
      : getBowShotTimes(weapon, count);
    const shots = (shotHit: typeof hit) =>
      Array.from({ length: count }, () =>
        categories.length ? { ...shotHit, categories } : shotHit,
      );
    // Each shot costs its ammunition's stamina, times the weapon's rate, rounded down (two for the
    // jump shot and its landing shot), or a several-bolt shot's own cost (the Pulley Crossbow's 30,
    // the Spread Crossbow's 15, standing or jumping: see build_ammo_data.py)
    const ammoStamina = weapon.ammoShots?.stamina ?? weapon.ammoStamina;
    const shotStamina =
      ammoStamina != null ? chargedStamina(ammoStamina, moveset.staminaRate) : undefined;
    return withMoveStamina(attack, {
      ...(shotStamina != null && { stamina: [jumpLandingShot ? shotStamina * 2 : shotStamina] }),
      steps: [
        jumpLandingShot
          ? [...shots({ ...hit, motionValue: (motionValue * 96) / 100 }), ...shots(hit)]
          : shots(hit),
      ],
      weights: [1],
      stanceBase: getStanceBase(movesets, weapon),
      ...(shotTimes && { stepTimes: [shotTimes], cycleTimes: [shotTimes.cycle!] }),
    });
  }
  const twoHanded =
    (twoHanding && canTwoHand(movesets, weapon, attack)) ||
    twoHandedWeaponTypes.includes(weapon.weaponType);
  const [preferred, fallback] = twoHanded ? (["2h", "1h"] as const) : (["1h", "2h"] as const);
  // A crouching attack left out of the hands' data (it hits differently from the rolling attack)
  // isn't the other hands'
  const rolling = crouchingAttacks[attack];
  if (rolling && moveset[preferred]?.[rolling] && !moveset[preferred]?.[attack]) return undefined;
  const hands = moveset[preferred]?.[attack] ? preferred : fallback;
  const allSteps = moveset[hands]?.[attack];
  if (!allSteps) return undefined;
  const timing = moveset.timing?.[hands]?.[attack];
  // A chain cut short doesn't go on to its next step or start again
  const chain = getChainLength(attack, timing, allSteps.length, limit);
  if (!chain.length) return undefined;
  const steps = allSteps.slice(0, chain.length);
  const stepTimes = getStepTimes(
    attack,
    timing,
    steps.length,
    chain.cut ? limit : undefined,
    catalyst,
  );
  const cycleTimes = stepTimes?.every((step) => step.cycle != null)
    ? stepTimes.map((step) => step.cycle!)
    : undefined;

  const rawWeights = steps.map((_, i) => (chainAttacks.has(attack) ? chainWeight ** i : 1));
  const totalWeight = rawWeights.reduce((sum, weight) => sum + weight, 0);
  return withMoveStamina(attack, {
    steps: steps.map((step, stepIndex) =>
      step.map(
        ([motionValue, statusMotionValue, stanceMotionValue, physicalType, details], hitIndex) => ({
          ...(details?.flat && { flatAttack: details.flat }),
          ...(details?.kind && { kind: details.kind }),
          ...(details?.noTwoHandBonus && { noTwoHandBonus: true }),
          ...(details?.correct && { attackElementCorrect: details.correct }),
          ...(details?.categories && { categories: details.categories }),
          ...(details?.buffMotionValue != null && { buffMotionValue: details.buffMotionValue }),
          ...(details?.leftHand && { leftHand: true }),
          ...(details?.judge != null && { judge: details.judge }),
          // A flail's weapon hits are counted at its sweet spot, where their windows open in one
          ...(inSweetSpot(timing?.[stepIndex]?.sweetSpot, hitIndex) &&
            !details?.kind && { damageRates: allDamageTypes.map(() => flailSweetSpotRate) }),
          ...(Array.isArray(motionValue)
            ? { motionValue: Math.max(...motionValue), motionValues: motionValue }
            : { motionValue }),
          statusMotionValue,
          stanceMotionValue,
          physicalType: allPhysicalTypes[physicalType] ?? "standard",
        }),
      ),
    ),
    weights:
      sumChains && chainAttacks.has(attack)
        ? steps.map(() => 1)
        : rawWeights.map((weight) => weight / totalWeight),
    ...(chainAttacks.has(attack) && { chain: true }),
    stanceBase: getStanceBase(movesets, weapon),
    ...(timing?.some((step) => step.stamina != null) && {
      stamina: steps.map((_, i) => timing[i]?.stamina),
    }),
    ...(timing?.some((step) => step.leftStamina != null) && {
      leftStamina: steps.map((_, i) => timing[i]?.leftStamina ?? 0),
    }),
    ...(timing?.some((step) => step.hitStamina) && {
      hitStamina: steps.map((_, i) => timing[i]?.hitStamina),
    }),
    ...(stepTimes && { stepTimes }),
    ...(cycleTimes && { cycleTimes }),
    ...(criticalAttacks.has(attack) && { critical: attack }),
  });
}

let movesetsTextPromise: Promise<string> | undefined;
let movesetsPromise: Promise<Movesets> | undefined;

/** The moveset data file's text (fetched once: the Rust engine reads it too) */
export function loadMovesetsText() {
  movesetsTextPromise ??= fetch("/movesets.json").then((res) => res.text());
  return movesetsTextPromise;
}

/**
 * Loads the moveset data
 */
export default function useMovesets() {
  const [movesets, setMovesets] = useState<Movesets>({});
  useEffect(() => {
    movesetsPromise ??= loadMovesetsText()
      .then((text) => JSON.parse(text))
      .then(expandMovesets);
    movesetsPromise.then(setMovesets).catch(() => setMovesets({}));
  }, []);
  return movesets;
}
