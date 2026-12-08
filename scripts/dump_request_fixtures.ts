/**
 * Writes fixtures/requests.jsonl.gz: what the app's request building returns (test/requestFixtures.ts)
 * for many inputs, so the Rust port can be checked against it. Everything is seeded, so the file is
 * the same every run. Runs under vite-node (the app's modules import images), with `npm run fixtures`.
 */
import { readFileSync } from "node:fs";
// (first: the app modules below read the game constants from the engine when they load)
import "../test/setupEngine.ts";
import { allAttacks, type ChainLimit } from "../src/app/useMovesets.ts";
import { weaponTypeAmmoClasses, getAmmoKey } from "../src/app/useAmmo.ts";
import { fixedSkillsChoice, getAshChoices, ashAttack } from "../src/app/useAshes.ts";
import { getBuffKey, getHpStops, stackTiers, type Buff } from "../src/app/useBuffs.ts";
import { defaultAppState, type AppState } from "../src/app/useAppState.ts";
import type { Weapon } from "../src/calculator/weapon.ts";
import { appStates, mulberry32, withFilterVariant } from "../test/appStates.ts";
import { FixtureWriter, fixtureFiles } from "../test/fixtures.ts";
import {
  Lookup,
  computeRequestOutput,
  readGameData,
  recordedRequestsFile,
  type RequestKind,
} from "../test/requestFixtures.ts";

const weaponRequestsSettings: Partial<AppState>[] = JSON.parse(
  readFileSync(new URL("../test/weaponRequestsSettings.json", import.meta.url), "utf8"),
);

/** Every this many of heavy-compare's states is run through getAppRequests */
const appRequestsEvery = 10;
/** Every this many attackData inputs gets the chain options (sums, limits) */
const chainOptionsEvery = 20;
/** Every this many Ash of War inputs is saved (all of them are too many for the file's size) */
const ashEvery = Number(process.env.ASH_EVERY ?? 1);
/** How many of heavy-compare's states weaponRequests are saved for */
const weaponRequestStates = 50;
const stateCount = 14000;

const data = readGameData(new URL("../public/", import.meta.url));
const lookup = new Lookup(data);
const writer = new FixtureWriter(true);
const counts = new Map<RequestKind, number>();
let errors = 0;

function save(label: string, kind: RequestKind, input: unknown) {
  const output = computeRequestOutput(kind, input, lookup);
  if (output && typeof output === "object" && "error" in output) errors++;
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
  writer.add({ label, kind, input, output });
}

/** One version of each weapon (the first), for the inputs that don't depend on its affinity */
const baseWeapons: Weapon[] = [];
{
  const seen = new Set<string>();
  for (const weapon of data.weapons) {
    if (!seen.has(weapon.weaponName)) {
      seen.add(weapon.weaponName);
      baseWeapons.push(weapon);
    }
  }
}
const movesetWeapons = baseWeapons.filter((weapon) => data.movesets[weapon.weaponName]);
const rangedWeapons = baseWeapons.filter((weapon) => weaponTypeAmmoClasses.has(weapon.weaponType));

// ---- weapons
save("weapons", "weapons", {});

// ---- attackData: every moveset weapon with every attack and grip; every so often with chain options
{
  const chainOptions: { sumChains: boolean; limit?: ChainLimit }[] = [
    { sumChains: true },
    { sumChains: false, limit: { steps: 2 } },
    { sumChains: false, limit: { seconds: 3 } },
  ];
  let index = 0;
  for (const weapon of movesetWeapons) {
    for (const attack of allAttacks) {
      for (const twoHanding of [false, true]) {
        const input = {
          weapon: weapon.name,
          attack,
          twoHanding,
          chainWeight: 0.5,
          sumChains: false,
        };
        save(
          `attackData ${weapon.name} ${attack} ${twoHanding ? "2h" : "1h"}`,
          "attackData",
          input,
        );
        if (index++ % chainOptionsEvery === 0) {
          for (const options of chainOptions) {
            save(
              `attackData ${weapon.name} ${attack} ${twoHanding ? "2h" : "1h"} ${JSON.stringify(
                options,
              )}`,
              "attackData",
              { ...input, ...options },
            );
          }
        }
      }
    }
  }
}

// ---- ammoWeapon: every bow and crossbow with each ammunition group it fires
for (const weapon of rangedWeapons) {
  for (const group of data.ammo.filter(
    (group) => group.class === weaponTypeAmmoClasses.get(weapon.weaponType),
  )) {
    save(`ammoWeapon ${weapon.name} ${getAmmoKey(group)}`, "ammoWeapon", {
      weapon: weapon.name,
      ammo: getAmmoKey(group),
    });
  }
}

// ---- buffEffects: each buff alone at each stack tier and HP stop, then seeded random combinations
{
  const rng = mulberry32(20261206);
  const input = (buffs: Buff[], stackTier: number, health: number) => ({
    buffs: buffs.map(getBuffKey),
    stackTier,
    health,
  });
  for (const buff of data.buffs) {
    for (const stackTier of stackTiers) {
      for (const health of [100, ...getHpStops([buff])].filter(
        (h, i, all) => all.indexOf(h) === i,
      )) {
        save(
          `buffEffects ${getBuffKey(buff)} tier ${stackTier} hp ${health}`,
          "buffEffects",
          input([buff], stackTier, health),
        );
      }
    }
  }
  for (let i = 0; i < 300; i++) {
    const buffs = [
      ...new Set(
        Array.from(
          { length: 2 + Math.floor(rng() * 7) },
          () => data.buffs[Math.floor(rng() * data.buffs.length)],
        ),
      ),
    ];
    const stops = getHpStops(buffs);
    const health = stops.length ? stops[Math.floor(rng() * stops.length)] : 100;
    save(
      `buffEffects combination ${i}`,
      "buffEffects",
      input(buffs, Math.floor(rng() * 4), health),
    );
  }
}

// ---- ashAttacks: every weapon with each skill choice and grip, and each fixed skill's own
{
  const choices = getAshChoices(data.ashes).map(({ value }) => value);
  let index = 0;
  for (const weapon of baseWeapons) {
    for (const choice of [...choices, fixedSkillsChoice]) {
      for (const twoHanding of [false, true]) {
        if (index++ % ashEvery) continue;
        save(`ashAttacks ${weapon.name} ${choice} ${twoHanding ? "2h" : "1h"}`, "ashAttacks", {
          weapon: weapon.name,
          choice,
          twoHanding,
          chainWeight: 0.5,
          sumChains: false,
        });
      }
    }
  }
}

// ---- weaponRequests: each attack kind, a skill, and each grip, for the default state and some of
// heavy-compare's states; ammunition, off hand and catalyst come from the state
{
  const states: [string, AppState][] = [["default", defaultAppState]];
  let index = 0;
  for (const state of appStates(data, undefined, stateCount)) {
    if (index % Math.floor(stateCount / weaponRequestStates) === 0) {
      states.push([`state ${index}`, state]);
    }
    index++;
  }
  const choices = getAshChoices(data.ashes).map(({ value }) => value);
  const rng = mulberry32(20261207);
  const saveWeapons = (label: string, state: AppState, names: string[]) => {
    for (const name of names) {
      const weapon =
        data.weapons.find(
          (candidate) => candidate.weaponName === name && candidate.affinityId === 0,
        ) ?? data.weapons.find((candidate) => candidate.weaponName === name);
      if (!weapon) continue;
      // Ranged weapons fire the first selected ammunition they can, or aren't available
      const ammoClass = weaponTypeAmmoClasses.get(weapon.weaponType);
      const group =
        ammoClass &&
        data.ammo.find(
          (group) => group.class === ammoClass && state.selectedAmmo.includes(getAmmoKey(group)),
        );
      const ammo = group ? getAmmoKey(group) : undefined;
      const unavailableReason = ammoClass && !group ? "No ammunition selected" : undefined;
      const upgradeLevel = state.upgradeLevels[0] ?? 25;
      const rows = [
        ...allAttacks.map((attack) => ({ attack: attack as string, ashOfWar: "" })),
        { attack: ashAttack, ashOfWar: "" },
        ...[0, 1].map(() => ({
          attack: ashAttack,
          ashOfWar: choices[Math.floor(rng() * choices.length)],
        })),
      ];
      for (const row of rows) {
        for (const twoHanding of [false, true]) {
          save(
            `weaponRequests ${label} ${weapon.name} ${row.attack} ${row.ashOfWar} ${
              twoHanding ? "2h" : "1h"
            }`,
            "weaponRequests",
            {
              state,
              weapon: weapon.name,
              ...(ammo && { ammo }),
              ...(unavailableReason && { unavailableReason }),
              choice: { ...row, upgradeLevel, twoHanding },
            },
          );
        }
      }
    }
  };
  for (const [label, state] of states) {
    const names =
      label === "default"
        ? ["Uchigatana", "Longbow", "Moonveil", "Twinned Knight Swords", "Staff of the Guilty"]
        : state.selectedWeapons.slice(0, 2);
    const withAmmoState =
      label === "default" ? { ...state, selectedAmmo: [getAmmoKey(data.ammo[0])] } : state;
    saveWeapons(label, withAmmoState, names);
  }
}

// ---- appRequests: the default state, the weaponRequests tests' settings, and some of heavy-compare's
save("appRequests default", "appRequests", { state: defaultAppState });
weaponRequestsSettings.forEach((settings, i) => {
  save(`appRequests weaponRequests.test.ts #${i}`, "appRequests", {
    state: { ...defaultAppState, ...settings },
  });
});
{
  let index = 0;
  for (const state of appStates(data, undefined, stateCount)) {
    if (index % appRequestsEvery === 0)
      save(`appRequests state ${index}`, "appRequests", { state });
    index++;
  }
}

// ---- the calls optimizer.test.ts makes (recorded by test/record-requests.ts, which runs first)
let recorded;
try {
  recorded = readFileSync(recordedRequestsFile, "utf8").trimEnd().split("\n");
} catch {
  throw new Error("Run `npm run fixtures`, which records optimizer.test.ts's calls first");
}
for (const line of recorded) {
  const record = JSON.parse(line);
  counts.set(record.kind, (counts.get(record.kind) ?? 0) + 1);
  writer.add(record);
}

// ---- appRequests with weapon filters on: other states of heavy-compare's (the ones between those
// above), each with a kind of filter or a few (withFilterVariant). After the rest, so the records
// above stay as they were.
{
  let index = 0;
  let variant = 0;
  for (const state of appStates(data, undefined, stateCount)) {
    if (index % appRequestsEvery === appRequestsEvery / 2) {
      const filtered = withFilterVariant(state, variant++);
      save(`appRequests state ${index} filters ${filtered.name}`, "appRequests", {
        state: filtered.state,
      });
    }
    index++;
  }
}

writer.write(fixtureFiles.requests);
for (const [kind, count] of counts) console.log(`requests ${kind}: ${count}`);
console.log(`requests: ${writer.size} records, ${errors} with an error`);
