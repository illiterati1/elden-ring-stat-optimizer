/**
 * The app's request building as saved in fixtures/requests.jsonl.gz: what each kind of record's
 * input works out to through the WASM (`requestOutput`), for test/requests-fixtures.test.ts. The
 * native tests (crates/er-calc/tests/requests.rs) and the fixture updater (`npm run fixtures`,
 * crates/er-calc/src/bin/update_fixtures.rs) work them out with the same calls
 * (crates/er-calc/tests/common/outputs.rs).
 *
 * Weapons are written by name. A weapon that isn't one of the game data's (a ranged weapon with
 * ammunition, e.g. "Longbow (Arrow)") is written whole under the output's `derivedWeapons`, by its
 * name. The records saved from the TS's last live compare tests (enemySettings, buffPairs,
 * pickers, chainLimits, constants, pageData) name what they call in `input.call`.
 */
import * as wasm from "../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import { RustRequestBuilder } from "../src/app/rustRequests.ts";
import type { AppState } from "../src/app/useAppState.ts";

export type RequestKind =
  | "weapons"
  | "attackData"
  | "ammoWeapon"
  | "buffEffects"
  | "ashAttacks"
  | "ashAttack"
  | "weaponRequests"
  | "appRequests"
  | "enemySettings"
  | "buffPairs"
  | "pickers"
  | "chainLimits"
  | "constants"
  | "pageData";

export interface RequestRecord {
  label: string;
  kind: RequestKind;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  output: any;
}

/** @returns what a call gives, or `{error}` with the message it throws (as the TS's were saved) */
function attempt(run: () => unknown) {
  try {
    return run();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Works out the records through the WASM (the engine must have its game data: test/setupEngine.ts) */
export class RequestOutputs {
  private readonly pageData = [wasm.getPageData(false), wasm.getPageData(true)];
  private readonly weaponNames = new Set<string>(
    this.pageData[0].weapons.map((weapon: { name: string }) => weapon.name),
  );
  private readonly buffKeys: string[] = this.pageData[0].buffs.map(
    (buff: { key: string }) => buff.key,
  );
  /** The appRequests records' states, by label (the pickers records name them) */
  private readonly states = new Map<string, AppState>();
  /** The last weaponRequests state's builder (the records of one state come together) */
  private last: { json: string; builder: RustRequestBuilder } | undefined;

  constructor(records: readonly RequestRecord[]) {
    for (const record of records) {
      if (record.kind === "appRequests") this.states.set(record.label, record.input.state);
    }
  }

  /** Frees the last builder */
  free() {
    this.last?.builder.free();
    this.last = undefined;
  }

  /** @param saved the saved output (pickers' canTwoHand names the weapons to check) */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  output(kind: RequestKind, input: any, saved?: unknown): unknown {
    switch (kind) {
      case "weapons":
        return [...this.weaponNames];
      case "attackData":
        return wasm.getAttackData(
          input.weapon,
          input.attack,
          input.twoHanding,
          input.chainWeight,
          input.sumChains,
          input.limit,
          input.ammo,
        );
      case "ammoWeapon":
        return wasm.getAmmoWeapon(input.weapon, input.ammo);
      case "buffEffects":
        return wasm.getBuffEffects(input.buffs, input.stackTier, input.health);
      case "ashAttacks":
        return attempt(() =>
          wasm.getAshAttacks(
            input.weapon,
            input.choice,
            input.twoHanding,
            input.chainWeight,
            input.sumChains,
            input.limit,
            input.ammo,
          ),
        );
      case "ashAttack":
        return attempt(() =>
          wasm.getAshAttack(
            input.weapon,
            input.choice,
            input.twoHanding,
            input.chainWeight,
            input.sumChains,
            input.limit,
            input.offhandName,
            input.ammo,
          ),
        );
      case "appRequests": {
        const builder = new RustRequestBuilder(input.state);
        try {
          const { requests, movesetsMissing, plan } = builder.appRequests();
          return { ...this.named(requests), movesetsMissing, plan };
        } finally {
          builder.free();
        }
      }
      case "weaponRequests": {
        const json = JSON.stringify(input.state);
        if (this.last?.json !== json) {
          this.free();
          this.last = { json, builder: new RustRequestBuilder(input.state) };
        }
        // (a ranged weapon by its name with the ammunition's label, as a pin has it)
        const name =
          input.ammo == null ? input.weapon : wasm.getAmmoWeapon(input.weapon, input.ammo).name;
        return this.named(
          this.last.builder.weaponRequests(name, input.unavailableReason, input.choice),
        );
      }
      default:
        return this.call(input, saved);
    }
  }

  /** The requests, with the weapons that aren't the game data's (ammunition's) under derivedWeapons */
  private named(requests: { weapon: string; offhand?: { weapon: string }; catalyst?: string }[]) {
    const derived: Record<string, unknown> = {};
    const add = (name: string | undefined) => {
      if (name != null && !this.weaponNames.has(name)) derived[name] = wasm.findWeapon(name);
    };
    for (const request of requests) {
      add(request.weapon);
      add(request.offhand?.weapon);
      add(request.catalyst);
    }
    return { requests, ...(Object.keys(derived).length > 0 && { derivedWeapons: derived }) };
  }

  /** The records saved from the TS's live compare tests */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private call(input: any, saved: unknown): unknown {
    switch (input.call) {
      case "getEnemySettings":
        return attempt(() =>
          wasm.getEnemySettings(input.area, input.enemy, input.ngPlus, input.radahnBeaten),
        );
      case "buffPairs":
        return {
          hpStops: Array.from(wasm.getHpStops([input.buff])),
          conflicts: this.buffKeys.filter((key) => wasm.buffsConflict(input.buff, key)),
        };
      case "getHpStops":
        return Array.from(wasm.getHpStops(input.buffs));
      case "pickers": {
        const state = this.states.get(input.appRequests)!;
        // (canTwoHand for each picked weapon the TS listed, which the native test checks,
        // without an attack and with each of the state's)
        const picked = ((saved as { canTwoHand?: [string][] })?.canTwoHand ?? []).map(
          ([name]) => name,
        );
        return {
          attackChoices: wasm.getAttackChoices(state),
          ashChoices: wasm.getUsableAshChoices(state),
          canTwoHand: picked.map((name) => [
            name,
            [undefined, ...state.attacks].map((attack) => wasm.canTwoHand(name, attack)),
          ]),
        };
      }
      case "canTwoHand":
        return wasm.canTwoHand(input.weapon, input.attack);
      case "chainLimits": {
        const attacks = ["R1", "R2", "Charged R2", "Powerstance L1"].map((name) => ({
          name,
          attack: wasm.getAttackData(input.weapon, name, input.twoHanding, 0.5, false, input.limit),
        }));
        return {
          attacks,
          ...(input.fixed && {
            fixed: attempt(() =>
              wasm.getAshAttacks(input.weapon, "fixed", input.twoHanding, 0.5, false, input.limit),
            ),
          }),
        };
      }
      case "getConstants":
        return wasm.getConstants();
      case "getCharacterLevel":
        return wasm.getCharacterLevel(input.stats);
      case "getPlannedStats":
        return wasm.getPlannedStats(input.stats, input.planned, input.base);
      case "toSpecialUpgradeLevel":
        return wasm.toSpecialUpgradeLevel(input.level);
      case "ngPlus":
        return {
          stanceRate: wasm.getNgPlusStanceRate(input.ngPlus),
          label: wasm.getNgPlusLabel(input.ngPlus),
        };
      case "parseAshChoice":
        return wasm.parseAshChoice(input.choice);
      case "withGrip":
        return wasm.withGrip(input.label, input.twoHanding);
      case "withUpgradeLevel":
        return wasm.withUpgradeLevel(
          input.maxUpgradeLevel === undefined
            ? undefined
            : { maxUpgradeLevel: input.maxUpgradeLevel },
          input.name,
          input.level,
        );
      case "pageData":
        return this.pageData[input.debug ? 1 : 0][input.field];
      case "getBuffStats":
        return {
          stats: wasm.getBuffStats(input.buffs),
          spellScalingAttribute: wasm.getSpellScalingAttribute(input.buffs),
        };
      case "getOffhandBuffChoices":
        return wasm.getOffhandBuffChoices({
          ...this.states.get("appRequests default")!,
          offhandWeapon: input.offhandWeapon,
          offhandAffinityId: input.offhandAffinityId,
        });
      default:
        throw new Error(`No call ${input.call}`);
    }
  }
}
