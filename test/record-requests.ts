/**
 * Setup file (test/record.config.ts) that records the Ash of War and attack data calls optimizer.test.ts
 * makes (getAshAttack, getAshAttacks, getAttackData) with their results, as records for
 * fixtures/requests.jsonl.gz (test/requestFixtures.ts). They go to a file in node_modules/.cache, which
 * scripts/dump_request_fixtures.ts adds to the others. Calls with a weapon that isn't one of the game
 * data's, or with ammunition that isn't one of its groups (the test changed it), aren't recorded.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, expect, vi } from "vitest";
import { FixtureWriter, differences } from "./fixtures.ts";
import { Lookup, readGameData, recordedRequestsFile } from "./requestFixtures.ts";
import type { Weapon } from "../src/calculator/weapon.ts";
import type { AmmoGroup } from "../src/app/useAmmo.ts";

const encoder = new FixtureWriter();
const lines: string[] = [];
const callsPerTest = new Map<string, number>();
let skipped = 0;
let lookup: Lookup | undefined;

/** @returns the weapon as input (its name, and ammunition's key) if the game data has it as is */
function describeWeapon(weapon: Weapon): { weapon: string; ammo?: string } | undefined {
  lookup ??= new Lookup(readGameData(new URL("../public/", import.meta.url)));
  const ammoNames = (weapon as { ammoNames?: string[] }).ammoNames;
  let base = weapon.name;
  let ammo: string | undefined;
  if (ammoNames) {
    const group = [...lookup.ammoByKey.entries()].find(
      ([, candidate]: [string, AmmoGroup]) => candidate.names.join("/") === ammoNames.join("/"),
    );
    // (the name is "<weapon> (<ammunition label>)")
    const baseName = [...lookup.byName.keys()].find((name) => weapon.name.startsWith(`${name} (`));
    if (!group || !baseName) return undefined;
    ammo = group[0];
    base = baseName;
  }
  if (!lookup.byName.has(base)) return undefined;
  const same =
    differences(encoder.encode(lookup.weapon(base, ammo)), encoder.encode(weapon)).length === 0;
  return same ? { weapon: base, ...(ammo && { ammo }) } : undefined;
}

/** Records a call made by optimizer.test.ts itself (not by the code it tests) */
function record(kind: string, weapon: Weapon, input: Record<string, unknown>, output: unknown) {
  const caller = new Error().stack?.split("\n")[3] ?? "";
  if (!caller.includes("optimizer.test.ts")) return;
  const described = describeWeapon(weapon);
  if (!described) {
    skipped++;
    return;
  }
  const test = expect.getState().currentTestName ?? "(outside a test)";
  const call = (callsPerTest.get(test) ?? 0) + 1;
  callsPerTest.set(test, call);
  lines.push(
    JSON.stringify(
      encoder.encode({
        label: `${test} #${call}`,
        kind,
        input: { ...described, ...input },
        output,
      }),
    ),
  );
}

vi.mock("../src/app/useMovesets.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/app/useMovesets.ts")>();
  const getAttackData: typeof original.getAttackData = (
    movesets,
    weapon,
    attack,
    twoHanding,
    chainWeight,
    sumChains = false,
    limit,
  ) => {
    const output = original.getAttackData(
      movesets,
      weapon,
      attack,
      twoHanding,
      chainWeight,
      sumChains,
      limit,
    );
    record(
      "attackData",
      weapon,
      { attack, twoHanding, chainWeight, sumChains, ...(limit && { limit }) },
      output ?? null,
    );
    return output;
  };
  return { ...original, getAttackData };
});

vi.mock("../src/app/useAshes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/app/useAshes.ts")>();
  const getAshAttacks: typeof original.getAshAttacks = (
    ashes,
    movesets,
    weapon,
    choice,
    twoHanding,
    chainWeight = 0.5,
    sumChains = false,
    limit,
  ) => {
    const output = original.getAshAttacks(
      ashes,
      movesets,
      weapon,
      choice,
      twoHanding,
      chainWeight,
      sumChains,
      limit,
    );
    record(
      "ashAttacks",
      weapon,
      { choice, twoHanding, chainWeight, sumChains, ...(limit && { limit }) },
      output,
    );
    return output;
  };
  const getAshAttack: typeof original.getAshAttack = (
    ashes,
    movesets,
    weapon,
    choice,
    twoHanding,
    chainWeight = 0.5,
    sumChains = false,
    limit,
    offhandName,
  ) => {
    const output = original.getAshAttack(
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
    record(
      "ashAttack",
      weapon,
      {
        choice,
        twoHanding,
        chainWeight,
        sumChains,
        ...(limit && { limit }),
        ...(offhandName && { offhandName }),
      },
      output,
    );
    return output;
  };
  return { ...original, getAshAttacks, getAshAttack };
});

afterAll(() => {
  mkdirSync(new URL(".", recordedRequestsFile), { recursive: true });
  writeFileSync(recordedRequestsFile, lines.map((line) => line + "\n").join(""));
  console.log(`request building tests: ${lines.length} calls recorded, ${skipped} skipped`);
});
