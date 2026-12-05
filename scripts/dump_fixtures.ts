/**
 * Writes the saved engine outputs (test/fixtures.ts): getWeaponAttack for every weapon, and
 * optimizeBuild for a sample of test/cases.ts's requests, as sent to a worker (withUsedLevelsOnly).
 * optimizer.test.ts's own calls are recorded separately (test/record.config.ts). Run with
 * `npm run fixtures` after a change that's meant to change results.
 */
import { readFileSync } from "node:fs";
import getWeaponAttack, { type Attributes, type Weapon } from "../src/calculator/calculator.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import { optimizeBuild, withUsedLevelsOnly, type BuildRequest } from "../src/optimizer/build.ts";
import { allCases } from "../test/cases.ts";
import { FixtureWriter, fixtureFiles } from "../test/fixtures.ts";

/** Every this many generated requests is saved, and every tenth of these also as a DPS curve */
const sampleEvery = 150;
/** Rare kinds of request, sampled this much more often so they aren't thinned out */
const rareEvery = 20;

/** Stat spreads for getWeaponAttack: below most requirements, balanced, and a few leaning ones */
const spreads: Attributes[] = [
  { str: 8, dex: 8, int: 8, fai: 8, arc: 8 },
  { str: 30, dex: 30, int: 30, fai: 30, arc: 30 },
  { str: 80, dex: 15, int: 9, fai: 12, arc: 7 },
  { str: 12, dex: 60, int: 45, fai: 9, arc: 25 },
  { str: 16, dex: 10, int: 20, fai: 70, arc: 55 },
];

function dumpCalculator(weapons: readonly Weapon[]) {
  const writer = new FixtureWriter();
  for (const weapon of weapons) {
    const { maxUpgradeLevel } = weapon;
    const levels = [...new Set([0, Math.floor(maxUpgradeLevel / 2), maxUpgradeLevel])];
    const cases = [];
    for (const upgradeLevel of levels) {
      for (const attributes of spreads) {
        for (const twoHanding of [false, true]) {
          const request = { attributes, twoHanding, upgradeLevel };
          cases.push({ request, result: getWeaponAttack({ weapon, ...request }) });
        }
      }
    }
    writer.add({ label: weapon.name, weapon, cases });
  }
  writer.write(fixtureFiles.calculator);
  return writer.size;
}

function isRare(request: BuildRequest) {
  // Spell buffs cast with a catalyst, and HP damage (critical hits and powerstance are common)
  return !!request.catalyst || !!request.buffs?.some((effect) => effect.hpDamage);
}

function dumpOptimizer() {
  const writer = new FixtureWriter();
  let index = 0;
  let saved = 0;
  for (const [label, request] of allCases()) {
    const every = isRare(request) ? rareEvery : sampleEvery;
    if (index++ % every) continue;
    const add = (label: string, request: BuildRequest) =>
      writer.add({ label, request: withUsedLevelsOnly(request), result: optimizeBuild(request) });
    add(label, request);
    // The page's DPS chart (worker.ts handleDpsRequest)
    if (request.attack && saved++ % 10 === 0) {
      add(`${label} | dps`, { ...request, fast: false, dpsCurve: true });
    }
  }
  writer.write(fixtureFiles.optimizer);
  return writer.size;
}

const weapons = decodeRegulationData(
  JSON.parse(
    readFileSync(new URL("../public/regulation-vanilla-v1.17.js", import.meta.url), "utf8"),
  ),
);
console.log(`calculator: ${dumpCalculator(weapons)} weapons`);
console.log(`optimizer: ${dumpOptimizer()} requests`);
