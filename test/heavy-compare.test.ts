/**
 * Heavyweight comparison of the TS engine vs the Rust/WASM engine, skipped unless HEAVY is set.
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
import { readGameData } from "./requestFixtures.ts";
import { generateAppStates, mulberry32, randomStats, withFilterVariant } from "./appStates.ts";
import { getAppRequests } from "../src/app/appRequests.ts";
import { withAssumedStats } from "../src/app/weaponRequests.ts";
import { RustRequestBuilder } from "../src/app/rustRequests.ts";
import { toNamedRequest } from "./toNamedRequest.ts";
import type { NamedRequest } from "../src/optimizer/worker.ts";
import { getLevelScalings, type Weapon } from "../src/calculator/weapon.ts";

const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
const built = existsSync(new URL("er_calc_wasm_bg.wasm", pkg));

interface ErCalcWasm {
  initSync(options: { module: BufferSource }): unknown;
  optimizeBuild(request: BuildRequest): unknown;
  optimizeBuildCached(request: NamedRequest): unknown;
  dpsCurves(requests: NamedRequest[]): (Float64Array | undefined)[];
  loadGameData(archive: Uint8Array): void;
}

async function loadWasm() {
  const wasm = (await import(
    /* @vite-ignore */ new URL("er_calc_wasm.js", pkg).href
  )) as ErCalcWasm;
  wasm.initSync({ module: readFileSync(new URL("er_calc_wasm_bg.wasm", pkg)) });
  // (the workers' entry points look the requests' weapon names up in it)
  wasm.loadGameData(readFileSync(new URL("../public/game-data.rkyv", import.meta.url)));
  return wasm;
}

const tolerance = 1e-9;
const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

/** The TS worker's curve cache key (worker.ts getCacheKey, before the worker ran only Rust) */
function getCacheKey({ weapon, spellBuffWeapon, ...options }: OptimizeOptions) {
  return JSON.stringify({
    weapon: [weapon.name, getLevelScalings(weapon, options.upgradeLevel)],
    spellBuffWeapon: spellBuffWeapon?.name,
    ...options,
  });
}

/** The TS worker's curve cache (worker.ts findCurve), fresh per group like a new worker */
async function makeTsFinder() {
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
      `== ${this.name}: ${this.cases} cases, ${this.diffCases} differing; TS errors ${
        this.tsErrors
      }, WASM throws ${this.wasmThrows}, WASM error results ${
        this.wasmErrorResults
      }; TS ${Math.round(this.tsMs)} ms, WASM ${Math.round(this.wasmMs)} ms`,
      ...this.notes.map((n) => `  note: ${n}`),
      ...[...this.byPath]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 30)
        .map(([p, n]) => `  path ${p}: ${n}`),
      ...this.first.map((f) => `  ${f}`),
    ].join("\n");
  }
}

const encoder = new FixtureWriter();
const enc = (value: unknown) => encoder.encode(value);
/**
 * Requests as JSON gives them, but with the game data's weapons by name (the same objects on both
 * sides; derived ones, like a bow with its arrows, whole), non-finite numbers as strings and typed
 * arrays as arrays, so a field only one side has still differs
 */
const encodeRequests = (value: unknown, weaponsByName: ReadonlyMap<string, Weapon>): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, v: unknown) =>
      typeof v === "number" && !Number.isFinite(v)
        ? String(v)
        : ArrayBuffer.isView(v)
        ? Array.from(v as Float64Array)
        : v && typeof v === "object" && weaponsByName.get((v as { name?: string }).name!) === v
        ? `game data weapon: ${(v as Weapon).name}`
        : v,
    ),
  );

const isErrorResult = (r: unknown) =>
  typeof (r as { unavailableReason?: string })?.unavailableReason === "string" &&
  (r as { unavailableReason: string }).unavailableReason.startsWith("Calculation error");

describe.skipIf(!built || !process.env.HEAVY)("heavy TS vs WASM comparison", () => {
  it(
    "compares",
    async () => {
      const wasm = await loadWasm();
      const groups: Group[] = [];
      const fresh = new Group(
        "fresh (uncached) WASM optimizeBuild vs cached WASM, subset of all groups",
      );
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
          actual = wasm.optimizeBuildCached(toNamedRequest(request));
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
          fresh.record(
            `[${group.name}] ${label}`,
            differences(encodedActual, enc(freshResult), "", tolerance),
          );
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
        group.notes.push(
          `TS cache hits ${stats.hits}, misses ${stats.misses} (allCases total ${i})`,
        );
        console.log(group.summary());
        const repeat = new Group(
          `1r. last ${recent.length} of group 1 again (WASM cache hits) vs TS`,
        );
        groups.push(repeat);
        for (const { label, request, expected } of recent) {
          repeat.cases++;
          const start = performance.now();
          let actual: unknown;
          try {
            actual = wasm.optimizeBuildCached(toNamedRequest(request));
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
            result = wasm.dpsCurves(batch.map(({ request }) => toNamedRequest(request)));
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
          const expected = compareOne(
            group,
            label,
            { ...trimmed, fast: false, dpsCurve: true },
            find,
          ) as {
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
        // Each state's requests built by the TS getAppRequests and by Rust (RustRequestBuilder, as
        // the page and the MCP server build them), before optimizing the TS's
        const requestGroup = new Group("3q. each state's requests: TS getAppRequests vs Rust");
        groups.push(requestGroup, group);
        // (the TS's game data; the engine has the same from game-data.rkyv: test/setupEngine.ts)
        const data = readGameData(new URL("../public/", import.meta.url));
        const weaponsByName = new Map(data.weapons.map((weapon) => [weapon.name, weapon]));
        let requestsCompared = 0;
        const compareRequests = (label: string, state: Parameters<typeof getAppRequests>[0]) => {
          requestGroup.cases++;
          let start = performance.now();
          let ts: ReturnType<typeof getAppRequests> | undefined;
          let tsError: unknown;
          try {
            ts = getAppRequests(state, data);
          } catch (error) {
            tsError = error;
            requestGroup.tsErrors++;
          }
          requestGroup.tsMs += performance.now() - start;
          start = performance.now();
          let rust: ReturnType<RustRequestBuilder["appRequests"]> | undefined;
          let rustError: unknown;
          try {
            const builder = new RustRequestBuilder(state);
            try {
              rust = builder.appRequests();
            } finally {
              builder.free();
            }
          } catch (error) {
            rustError = error;
            requestGroup.wasmThrows++;
          }
          requestGroup.wasmMs += performance.now() - start;
          if (tsError !== undefined || rustError !== undefined) {
            const describe = (error: unknown) =>
              error === undefined
                ? "no error"
                : error instanceof Error
                ? `Error: ${error.message}`
                : `not an Error: ${String(error)}`;
            requestGroup.record(
              label,
              differences(describe(tsError), describe(rustError), ".error", tolerance),
            );
            return;
          }
          requestsCompared += ts!.requests.length;
          const { requests, movesetsMissing, plan } = ts!;
          requestGroup.record(
            label,
            differences(
              encodeRequests(
                { requests: requests.map(toNamedRequest), movesetsMissing, plan },
                weaponsByName,
              ),
              encodeRequests(
                {
                  requests: rust!.requests,
                  movesetsMissing: rust!.movesetsMissing,
                  plan: rust!.plan,
                },
                weaponsByName,
              ),
              "",
              tolerance,
            ),
          );
        };
        const rng = mulberry32(20261205);
        const shuffle = <T>(list: readonly T[]) => {
          const out = [...list];
          for (let k = out.length - 1; k > 0; k--) {
            const j = Math.floor(rng() * (k + 1));
            [out[k], out[j]] = [out[j], out[k]];
          }
          return out;
        };
        const sizes: Record<string, number> = {};
        const kinds: Record<string, number> = {};
        let states = 0;
        let fixedCount = 0;
        let limitVariants = 0;
        const { find, stats } = await makeTsFinder();
        // (the states share rng with the code below, which draws numbers of its own between them)
        for (const { state, kind, selected, maximal } of generateAppStates(data, rng, Infinity)) {
          if (group.cases >= target) break;
          states++;
          kinds[kind] = (kinds[kind] ?? 0) + 1;
          sizes[maximal ? "maximal" : String(selected.length)] =
            (sizes[maximal ? "maximal" : String(selected.length)] ?? 0) + 1;
          const catalyst = state.catalyst;
          compareRequests(
            `state ${states} | ${kind} | ${selected.map((b) => b.name).join("+")}`,
            state,
          );
          // and with weapon filters on (no random numbers drawn, so the states stay the same)
          const filtered = withFilterVariant(state, states);
          compareRequests(`state ${states} | ${kind} | filters ${filtered.name}`, filtered.state);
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
              req = withAssumedStats(req, randomStats(rng).stats);
            }
            const label = `${req.row?.name ?? req.weapon.name} | ${kind} | buffs ${selected
              .map((b) => b.name)
              .join("+")}${catalyst ? ` | cat ${catalyst}` : ""}`;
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
          `${states} states; kinds ${JSON.stringify(kinds)}; stack sizes ${JSON.stringify(
            sizes,
          )}; fixedAttributes ${fixedCount}; limit variants ${limitVariants}; TS cache hits ${
            stats.hits
          }, misses ${stats.misses}`,
        );
        requestGroup.notes.push(`${requestsCompared} requests compared`);
        console.log(requestGroup.summary());
        console.log(group.summary());
      }

      groups.push(fresh);
      console.log("\n\n######## SUMMARY\n" + groups.map((g) => g.summary()).join("\n"));
      expect(groups.every((g) => g.cases > 0)).toBe(true);
      // (the requests are compared before optimizing: the rest are reported only)
      expect(groups.find((g) => g.name.startsWith("3q."))!.diffCases).toBe(0);
    },
    6 * 3600_000,
  );
});
