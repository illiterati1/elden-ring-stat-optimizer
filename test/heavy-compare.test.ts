/**
 * TEMPORARY one-off heavyweight comparison of the TS engine vs the Rust/WASM engine (not tracked).
 * Run: HEAVY=1 npx vitest run test/heavy-compare.test.ts
 * Env: STEP1 (default 4), STEP2 (20), COMBOS (14000), FRESH_EVERY (30), MAX_ROWS (30 per combo state)
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  getErrorResult,
  optimizeBuild,
  withUsedLevelsOnly,
  type BuildRequest,
} from "../src/optimizer/build.ts";
import { optimizeAttributes, type OptimizeOptions } from "../src/optimizer/optimizer.ts";
import { FixtureWriter, differences } from "./fixtures.ts";
import { allCases } from "./cases.ts";
import { loadGameData } from "../mcp/host.ts";
import { getAppRequests, getCatalysts, getOffhandBuffChoices } from "../src/app/appRequests.ts";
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
import { withAssumedStats } from "../src/app/weaponRequests.ts";
import { powerstancesWith } from "../src/app/weaponRequests.ts";

const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
const built = existsSync(new URL("er_calc_wasm_bg.wasm", pkg));

interface ErCalcWasm {
  initSync(options: { module: BufferSource }): unknown;
  optimizeBuild(request: BuildRequest): unknown;
  optimizeBuildCached(request: BuildRequest): unknown;
  dpsCurves(requests: BuildRequest[]): (Float64Array | undefined)[];
}

async function loadWasm() {
  const wasm = (await import(
    /* @vite-ignore */ new URL("er_calc_wasm.js", pkg).href
  )) as ErCalcWasm;
  wasm.initSync({ module: readFileSync(new URL("er_calc_wasm_bg.wasm", pkg)) });
  return wasm;
}

const tolerance = 1e-9;
const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

/** The TS worker's curve cache (worker.ts findCurve), fresh per group like a new worker */
async function makeTsFinder() {
  (globalThis as { self?: unknown }).self ??= { name: "" };
  const { getCacheKey } = await import("../src/optimizer/worker.ts");
  const cache = new Map<string, ReturnType<typeof optimizeAttributes>>();
  const stats = { hits: 0, misses: 0 };
  const find = (options: OptimizeOptions) => {
    const key = getCacheKey(options);
    let curve = cache.get(key);
    if (curve !== undefined) {
      cache.delete(key);
      stats.hits++;
    } else {
      stats.misses++;
      curve = optimizeAttributes(options);
      if (cache.size >= 4000) cache.delete(cache.keys().next().value!);
    }
    cache.set(key, curve);
    return curve;
  };
  return { find, stats };
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Group {
  cases = 0;
  diffCases = 0;
  tsErrors = 0;
  wasmThrows = 0;
  wasmErrorResults = 0;
  tsMs = 0;
  wasmMs = 0;
  byPath = new Map<string, number>();
  first: string[] = [];
  notes: string[] = [];
  constructor(readonly name: string) {}
  record(label: string, diffs: string[]) {
    if (!diffs.length) return;
    this.diffCases++;
    for (const d of diffs) {
      const path = d.split("  ")[0].replace(/\.\d+/g, ".#");
      this.byPath.set(path, (this.byPath.get(path) ?? 0) + 1);
      if (this.first.length < 20) this.first.push(`${label}  ${d}`.slice(0, 400));
    }
  }
  summary() {
    return [
      `== ${this.name}: ${this.cases} cases, ${this.diffCases} differing; TS errors ${this.tsErrors}, WASM throws ${this.wasmThrows}, WASM error results ${this.wasmErrorResults}; TS ${Math.round(this.tsMs)} ms, WASM ${Math.round(this.wasmMs)} ms`,
      ...this.notes.map((n) => `  note: ${n}`),
      ...[...this.byPath].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([p, n]) => `  path ${p}: ${n}`),
      ...this.first.map((f) => `  ${f}`),
    ].join("\n");
  }
}

const encoder = new FixtureWriter();
const enc = (value: unknown) => encoder.encode(value);
const isErrorResult = (r: unknown) =>
  typeof (r as { unavailableReason?: string })?.unavailableReason === "string" &&
  (r as { unavailableReason: string }).unavailableReason.startsWith("Calculation error");

describe.skipIf(!built || !process.env.HEAVY)("heavy TS vs WASM comparison", () => {
  it("compares", async () => {
    const wasm = await loadWasm();
    const groups: Group[] = [];
    const fresh = new Group("fresh (uncached) WASM optimizeBuild vs cached WASM, subset of all groups");
    const freshEvery = env("FRESH_EVERY", 30);
    let freshCounter = 0;

    /** One request through TS (cached finder) and WASM (cached), compared */
    const compareOne = (
      group: Group,
      label: string,
      request: BuildRequest,
      find: (o: OptimizeOptions) => ReturnType<typeof optimizeAttributes>,
    ) => {
      group.cases++;
      let start = performance.now();
      let expected: unknown;
      try {
        expected = optimizeBuild(request, find);
      } catch (error) {
        group.tsErrors++;
        if (group.notes.length < 5) group.notes.push(`TS threw on ${label}: ${error}`);
        expected = getErrorResult(request, error);
      }
      group.tsMs += performance.now() - start;
      start = performance.now();
      let actual: unknown;
      try {
        actual = wasm.optimizeBuildCached(request);
      } catch (error) {
        group.wasmThrows++;
        actual = `error: ${error}`;
      }
      group.wasmMs += performance.now() - start;
      if (isErrorResult(actual)) group.wasmErrorResults++;
      const encodedActual = enc(actual);
      group.record(label, differences(enc(expected), encodedActual, "", tolerance));
      if (++freshCounter % freshEvery === 0) {
        fresh.cases++;
        let freshResult: unknown;
        start = performance.now();
        try {
          freshResult = wasm.optimizeBuild(request);
        } catch (error) {
          fresh.wasmThrows++;
          // An uncached error throws; the cached path gives an error result instead
          freshResult = isErrorResult(actual) ? actual : `error: ${error}`;
        }
        fresh.wasmMs += performance.now() - start;
        fresh.record(`[${group.name}] ${label}`, differences(encodedActual, enc(freshResult), "", tolerance));
      }
      return expected;
    };

    // ---- 1. Every STEP1-th case of allCases, cached WASM vs TS
    {
      const step = env("STEP1", 4);
      const group = new Group(`1. allCases every ${step}th`);
      groups.push(group);
      const { find, stats } = await makeTsFinder();
      let i = 0;
      // The last ones, asked again: their curves are all in the WASM cache (4000) by then
      const recent: { label: string; request: BuildRequest; expected: unknown }[] = [];
      for (const [label, request] of allCases()) {
        if (i++ % step !== 0) continue;
        const trimmed = withUsedLevelsOnly(request);
        const expected = compareOne(group, label, trimmed, find);
        recent.push({ label, request: trimmed, expected: enc(expected) });
        if (recent.length > 2500) recent.shift();
      }
      group.notes.push(`TS cache hits ${stats.hits}, misses ${stats.misses} (allCases total ${i})`);
      console.log(group.summary());
      const repeat = new Group(`1r. last ${recent.length} of group 1 again (WASM cache hits) vs TS`);
      groups.push(repeat);
      for (const { label, request, expected } of recent) {
        repeat.cases++;
        const start = performance.now();
        let actual: unknown;
        try {
          actual = wasm.optimizeBuildCached(request);
        } catch (error) {
          repeat.wasmThrows++;
          actual = `error: ${error}`;
        }
        repeat.wasmMs += performance.now() - start;
        repeat.record(label, differences(expected, enc(actual), "", tolerance));
      }
      console.log(repeat.summary());
    }

    // ---- 2. DPS variant on every STEP2-th case, plus dpsCurves vs TS curve.dps
    {
      const step = env("STEP2", 20);
      const group = new Group(`2. DPS (fast:false, dpsCurve:true) every ${step}th`);
      const curves = new Group(`2b. dpsCurves() vs TS curve.dps every ${step}th`);
      groups.push(group, curves);
      const { find } = await makeTsFinder();
      let i = 0;
      let batch: { label: string; request: BuildRequest; dps: unknown }[] = [];
      let withDps = 0;
      const flush = () => {
        if (!batch.length) return;
        const start = performance.now();
        let result: (Float64Array | undefined)[] | string;
        try {
          result = wasm.dpsCurves(batch.map(({ request }) => request));
        } catch (error) {
          curves.wasmThrows += batch.length;
          result = `error: ${error}`;
        }
        curves.wasmMs += performance.now() - start;
        batch.forEach(({ label, dps }, j) => {
          curves.cases++;
          const actual = typeof result === "string" ? result : result[j];
          if (actual) withDps++;
          curves.record(label, differences(enc(dps), enc(actual), "", tolerance));
        });
        batch = [];
      };
      for (const [label, request] of allCases()) {
        if (i++ % step !== 0) continue;
        const trimmed = withUsedLevelsOnly(request);
        const expected = compareOne(group, label, { ...trimmed, fast: false, dpsCurve: true }, find) as {
          curve?: { dps?: Float64Array };
          unavailableReason?: string;
        };
        // (dpsCurves gives undefined where TS throws)
        const dps = isErrorResult(expected) ? undefined : expected.curve?.dps;
        batch.push({ label, request: trimmed, dps });
        if (batch.length >= 50) flush();
      }
      flush();
      curves.notes.push(`${withDps} curves with DPS`);
      console.log(group.summary());
      console.log(curves.summary());
    }

    // ---- 3. Buff combinations, through the app's own request building (getAppRequests)
    {
      const target = env("COMBOS", 14000);
      const maxRows = env("MAX_ROWS", 30);
      const group = new Group(`3. buff combos via getAppRequests (target ${target})`);
      groups.push(group);
      const data = loadGameData(new URL("../public/", import.meta.url));
      const { weapons, buffs, ammo, ashes, buffable, enemyAreas } = data;
      const rng = mulberry32(20261205);
      const pickOne = <T,>(list: readonly T[]) => list[Math.floor(rng() * list.length)];
      const shuffle = <T,>(list: readonly T[]) => {
        const out = [...list];
        for (let k = out.length - 1; k > 0; k--) {
          const j = Math.floor(rng() * (k + 1));
          [out[k], out[j]] = [out[j], out[k]];
        }
        return out;
      };
      const byName = new Map<string, (typeof weapons)[number]>();
      for (const weapon of weapons) if (!byName.has(weapon.weaponName)) byName.set(weapon.weaponName, weapon);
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
        "R1", "R2", "Charged R2", "Running R1", "Running R2", "Rolling R1", "Crouching R1",
        "Backstep R1", "Jumping R1", "Jumping R2", "Guard Counter", "Backstab", "Riposte",
        "Large Riposte", "Small Riposte", "Mounted R1/L1", "Mounted R2/L2",
      ] as const;
      const psAttacks = [
        "Powerstance L1", "Powerstance Running L1", "Powerstance Rolling L1",
        "Powerstance Crouching L1", "Powerstance Backstep L1", "Powerstance Jumping L1",
      ] as const;

      /** A valid stack: the BuffSettings pickers' rules (caps, one per slot/type, conflicts, groups) */
      const pickBuffs = (size: number, weaponNames: Set<string>, weaponBuffFirst: boolean) => {
        const selected: Buff[] = [];
        const count = (pred: (b: Buff) => boolean) => selected.filter(pred).length;
        const groupedPicker = (b: Buff) =>
          b.kind === "debuff" ? "debuff" : b.kind === "weaponEffect" ? "weaponEffect" : b.type === "unique" ? "unique" : undefined;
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

      const randomStats = () => {
        const cls = pickOne(Object.keys(startingClasses)) as keyof typeof startingClasses;
        const stats = { ...startingClasses[cls] };
        for (const a of ["str", "dex", "int", "fai", "arc"] as const) {
          if (rng() < 0.5) stats[a] = Math.min(99, stats[a] + Math.floor(rng() * 40));
        }
        return { cls, stats };
      };

      const sizes: Record<string, number> = {};
      const kinds: Record<string, number> = {};
      let states = 0;
      let fixedCount = 0;
      let limitVariants = 0;
      const { find, stats } = await makeTsFinder();
      while (group.cases < target) {
        states++;
        const kind = pickOne(["melee", "melee", "melee", "catalyst", "ranged", "powerstance", "powerstance", "paired", "unique"]);
        kinds[kind] = (kinds[kind] ?? 0) + 1;
        let selectedWeapons: string[] = [];
        let offhandWeapon: string | null = null;
        let attacks: string[] = [];
        let selectedAmmo: string[] = [];
        const someAttacks = (n: number) => shuffle(meleeAttacks).slice(0, n);
        if (kind === "melee") {
          const type = pickOne(types);
          const ofType = melee.filter((w) => w.weaponType === type);
          selectedWeapons = shuffle(ofType).slice(0, 1 + Math.floor(rng() * 3)).map((w) => w.weaponName);
          attacks = ["R1", ...someAttacks(1 + Math.floor(rng() * 3))];
        } else if (kind === "catalyst") {
          selectedWeapons = shuffle(catalystList).slice(0, 2).map((w) => w.weaponName);
          attacks = ["R1", ...someAttacks(2)];
        } else if (kind === "ranged") {
          const bow = pickOne(ranged);
          selectedWeapons = [bow.weaponName];
          const cls = weaponTypeAmmoClasses.get(bow.weaponType);
          selectedAmmo = shuffle(ammo.filter((g) => g.class === cls)).slice(0, 2).map(getAmmoKey);
          attacks = ["Standard Shot", "R1", ...someAttacks(1)];
        } else if (kind === "powerstance") {
          const main = pickOne(melee.filter((w) => !w.paired));
          const partners = melee.filter((w) => powerstancesWith(main, w));
          const off = rng() < 0.2 ? main : pickOne(partners.length ? partners : [main]);
          selectedWeapons = [main.weaponName];
          offhandWeapon = off.weaponName;
          attacks = [...shuffle(psAttacks).slice(0, 2), "R1", ...someAttacks(1)];
        } else if (kind === "paired") {
          selectedWeapons = shuffle(pairedList).slice(0, 2).map((w) => w.weaponName);
          attacks = ["R1", ...someAttacks(2)];
        } else {
          selectedWeapons = shuffle(uniqueSkillWeapons).slice(0, 2);
          attacks = ["R1", ...someAttacks(1)];
        }
        const weaponNames = new Set(selectedWeapons);
        const maximal = rng() < 0.15;
        const size = maximal ? 1000 : 3 + Math.floor(rng() * 8);
        const selected = pickBuffs(size, weaponNames, rng() < 0.75);
        const sizeKey = maximal ? `max(${selected.length})` : String(selected.length);
        sizes[maximal ? "maximal" : String(selected.length)] = (sizes[maximal ? "maximal" : String(selected.length)] ?? 0) + 1;
        void sizeKey;
        const spellScaling = getSpellScalingAttribute(selected.filter((b) => b.type === "weapon"));
        let catalyst = "";
        if (spellScaling && rng() < 0.85) {
          catalyst = pickOne(
            catalysts.filter((w) => (spellScaling === "int" ? w.sorceryTool : w.incantationTool)),
          ).weaponName;
        }
        const hpStops = getHpStops(selected);
        const { cls, stats } = randomStats();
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
            physicalNegation: { standard: 10, slash: Math.floor(rng() * 40) - 10, strike: -10, pierce: 20 },
            enemyHp: rng() < 0.5 ? Math.floor(500 + rng() * 30000) : 0,
            enemyTypes: rng() < 0.3 ? [pickOne(["star", "death", "ancientDragon", "dragon"] as const)] : [],
          };
        }
        const offhandBuffChoices = offhandWeapon
          ? getOffhandBuffChoices(weapons.find((w) => w.weaponName === offhandWeapon), data)
          : [];
        const limitsRoll = rng();
        const state: AppState = {
          ...defaultAppState,
          startingClass: cls,
          stats,
          buffs: selected.map(getBuffKey),
          stackTier: (selected.some(hasStackTiers) ? Math.floor(rng() * 4) : 3) as AppState["stackTier"],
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
          offhandBuff: offhandBuffChoices.length && rng() < 0.6 ? getBuffKey(pickOne(offhandBuffChoices)) : null,
          chainWeight: pickOne([0, 0.5, 1]),
          sumChains: rng() < 0.3,
          selectedWeapons,
          affinityIds: [...new Set([0, -1, pickOne([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])])],
          selectedAmmo,
          weaponTypes: [],
          onlyBuffable: false,
        };
        let requests: BuildRequest[];
        try {
          requests = getAppRequests(state, data).requests;
        } catch (error) {
          group.notes.push(`getAppRequests threw: ${error}`);
          continue;
        }
        for (const request of shuffle(requests).slice(0, maxRows)) {
          let req = request;
          if (rng() < 0.08) {
            fixedCount++;
            req = withAssumedStats(req, randomStats().stats);
          }
          const label = `${req.row?.name ?? req.weapon.name} | ${kind} | buffs ${selected.map((b) => b.name).join("+")}${catalyst ? ` | cat ${catalyst}` : ""}`;
          const trimmed = withUsedLevelsOnly(req);
          compareOne(group, label, trimmed, find);
          // The same curves with other limits (curve cache hits on both sides)
          if (rng() < 0.3) {
            limitVariants++;
            const variant: BuildRequest = {
              ...trimmed,
              limits: {
                maxLevels: rng() < 0.5 ? Math.floor(rng() * 60) : null,
                minGainPerLevel: rng() < 0.2 ? rng() * 2 : null,
                minRelativeGainPerLevel: rng() < 0.2 ? rng() * 0.01 : null,
                runeBudget: rng() < 0.3 ? Math.floor(rng() * 2e6) : null,
                targetValue: rng() < 0.15 ? 200 + rng() * 800 : null,
                targetPotential: rng() < 0.15 ? 50 + rng() * 45 : null,
                minPotentialPerRemainingLevel: rng() < 0.15 ? rng() * 0.5 : null,
              },
              meetRequirements: rng() < 0.5,
            };
            compareOne(group, `${label} | limits variant`, variant, find);
          }
        }
      }
      group.notes.push(
        `${states} states; kinds ${JSON.stringify(kinds)}; stack sizes ${JSON.stringify(sizes)}; fixedAttributes ${fixedCount}; limit variants ${limitVariants}; TS cache hits ${stats.hits}, misses ${stats.misses}`,
      );
      console.log(group.summary());
    }

    groups.push(fresh);
    console.log("\n\n######## SUMMARY\n" + groups.map((g) => g.summary()).join("\n"));
    expect(groups.every((g) => g.cases > 0)).toBe(true);
  }, 6 * 3600_000);
});
