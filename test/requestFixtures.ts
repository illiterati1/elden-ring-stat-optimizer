/**
 * The app's request building as saved in fixtures/requests.jsonl.gz: what each kind of record's
 * input works out to (`computeRequestOutput`), shared by the script that writes the file
 * (scripts/dump_request_fixtures.ts) and the tests that check it (test/requests-fixtures.test.ts).
 *
 * Weapons are written by name. A weapon that isn't one of the game data's (a ranged weapon with
 * ammunition, from `withAmmo`) is written whole under the output's `derivedWeapons`, by its name.
 */
import { readFileSync } from "node:fs";
import { decodeRegulationData } from "../src/regulationData.ts";
import type { Weapon } from "../src/calculator/weapon.ts";
import type { BuildRequest } from "../src/optimizer/build.ts";
import { getAppRequests, type GameData } from "../src/app/appRequests.ts";
import type { AppState } from "../src/app/useAppState.ts";
import { getAmmoKey, withAmmo, type AmmoGroup } from "../src/app/useAmmo.ts";
import { getAshAttack, getAshAttacks } from "../src/app/useAshes.ts";
import { getBuffEffects, getBuffKey, type StackTier } from "../src/app/useBuffs.ts";
import { expandMovesets, getAttackData, type ChainLimit } from "../src/app/useMovesets.ts";
import type { RowChoice } from "../src/app/pins.ts";

/** The game JSON files in public/ (the TS engine's data) */
const gameJsonFiles = {
  weapons: "regulation-vanilla-v1.17.js",
  buffs: "buffs.json",
  ammo: "ammo.json",
  ashes: "ashes.json",
  enemyAreas: "enemies.json",
  movesets: "movesets.json",
  buffable: "buffable.json",
} as const;

/** Where test/record-requests.ts leaves the calls optimizer.test.ts makes, for the dump to add */
export const recordedRequestsFile = new URL(
  "../node_modules/.cache/requests-tests.jsonl",
  import.meta.url,
);

export type RequestKind =
  | "weapons"
  | "attackData"
  | "ammoWeapon"
  | "buffEffects"
  | "ashAttacks"
  | "ashAttack"
  | "weaponRequests"
  | "appRequests";

export interface RequestRecord {
  label: string;
  kind: RequestKind;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  output: any;
}

/**
 * @returns the game data the page loads, read from a folder (mcp/host.ts's loadGameData, which node
 * can't import without a bundler)
 */
export function readGameData(folder: URL): GameData {
  const read = (file: string) => JSON.parse(readFileSync(new URL(file, folder), "utf8"));
  return {
    weapons: decodeRegulationData(read(gameJsonFiles.weapons)),
    buffs: read(gameJsonFiles.buffs).buffs,
    ammo: read(gameJsonFiles.ammo),
    ashes: read(gameJsonFiles.ashes),
    enemyAreas: read(gameJsonFiles.enemyAreas).areas,
    movesets: expandMovesets(read(gameJsonFiles.movesets)),
    buffable: read(gameJsonFiles.buffable),
  };
}

/** Weapons by name, and ammunition by key */
export class Lookup {
  readonly byName = new Map<string, Weapon>();
  readonly ammoByKey = new Map<string, AmmoGroup>();

  constructor(readonly data: GameData) {
    for (const weapon of data.weapons) {
      if (this.byName.has(weapon.name)) throw new Error(`Two weapons named ${weapon.name}`);
      this.byName.set(weapon.name, weapon);
    }
    for (const group of data.ammo) this.ammoByKey.set(getAmmoKey(group), group);
  }

  /** @returns the weapon, firing the ammunition if given */
  weapon(name: string, ammo?: string) {
    const weapon = this.byName.get(name);
    if (!weapon) throw new Error(`No weapon named ${name}`);
    if (ammo == null) return weapon;
    const group = this.ammoByKey.get(ammo);
    if (!group) throw new Error(`No ammunition ${ammo}`);
    return withAmmo(weapon, group);
  }

  /** @returns the requests with weapons by name, and the weapons that aren't in the game data */
  named(requests: readonly BuildRequest[]) {
    const derived: Record<string, Weapon> = {};
    const name = (weapon: Weapon) => {
      if (this.byName.get(weapon.name) !== weapon) derived[weapon.name] = weapon;
      return weapon.name;
    };
    const named = requests.map((request) => ({
      ...request,
      weapon: name(request.weapon),
      ...(request.offhand && {
        offhand: { ...request.offhand, weapon: name(request.offhand.weapon) },
      }),
      ...(request.catalyst && { catalyst: name(request.catalyst) }),
    }));
    return { requests: named, ...(Object.keys(derived).length > 0 && { derivedWeapons: derived }) };
  }
}

export interface AttackInput {
  weapon: string;
  /** The ammunition's key, for a ranged weapon that fires some */
  ammo?: string;
  twoHanding: boolean;
  chainWeight: number;
  sumChains: boolean;
  limit?: ChainLimit;
}

let lastState:
  | { json: string; data: GameData; requests: ReturnType<typeof getAppRequests> }
  | undefined;

/** getAppRequests, remembering the last state's (the records of one state come together) */
function appRequests(state: AppState, data: GameData) {
  const json = JSON.stringify(state);
  if (lastState?.json !== json || lastState.data !== data) {
    lastState = { json, data, requests: getAppRequests(state, data) };
  }
  return lastState.requests;
}

/**
 * @returns what a record's input works out to, or `{error: message}` if the TS throws on it
 * (kept as the saved output, so a port can be held to it)
 */
export function computeRequestOutput(
  kind: RequestKind,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: any,
  lookup: Lookup,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  const { data } = lookup;
  try {
    switch (kind) {
      case "weapons":
        return data.weapons.map((weapon) => weapon.name);
      case "attackData": {
        const i = input as AttackInput & { attack: string };
        return (
          getAttackData(
            data.movesets,
            lookup.weapon(i.weapon, i.ammo),
            i.attack as never,
            i.twoHanding,
            i.chainWeight,
            i.sumChains,
            i.limit,
          ) ?? null
        );
      }
      case "ammoWeapon":
        return lookup.weapon(input.weapon, input.ammo);
      case "buffEffects": {
        const buffs = (input.buffs as string[]).map((key) => {
          const buff = data.buffs.find((candidate) => getBuffKey(candidate) === key);
          if (!buff) throw new Error(`No buff ${key}`);
          return buff;
        });
        return getBuffEffects(buffs, input.stackTier as StackTier, input.health);
      }
      case "ashAttacks": {
        const i = input as AttackInput & { choice: string };
        return getAshAttacks(
          data.ashes,
          data.movesets,
          lookup.weapon(i.weapon, i.ammo),
          i.choice,
          i.twoHanding,
          i.chainWeight,
          i.sumChains,
          i.limit,
        );
      }
      case "ashAttack": {
        const i = input as AttackInput & { choice: string; offhandName?: string };
        return getAshAttack(
          data.ashes,
          data.movesets,
          lookup.weapon(i.weapon, i.ammo),
          i.choice,
          i.twoHanding,
          i.chainWeight,
          i.sumChains,
          i.limit,
          i.offhandName,
        );
      }
      case "weaponRequests": {
        const { getWeaponRequests } = appRequests(input.state, data);
        const requests = getWeaponRequests(
          lookup.weapon(input.weapon, input.ammo),
          input.unavailableReason,
          input.choice as RowChoice,
        );
        return lookup.named(requests);
      }
      case "appRequests": {
        const { requests, movesetsMissing, plan } = appRequests(input.state, data);
        return { ...lookup.named(requests), movesetsMissing, plan };
      }
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
