import { expect, it } from "vitest";
import * as wasm from "../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import { getWeapon } from "./engineApi.ts";
import { toNamedRequest } from "./toNamedRequest.ts";
import type { BuildResult, Limits, WeaponRequest } from "../src/engine/types.ts";

const noLimits: Limits = {
  maxLevels: 30,
  minGainPerLevel: null,
  minRelativeGainPerLevel: null,
  runeBudget: null,
  targetValue: null,
  targetPotential: null,
  minPotentialPerRemainingLevel: null,
};
const optimizeBuild = (request: WeaponRequest) =>
  wasm.optimizeBuildCached(toNamedRequest(request)) as BuildResult;

const request = (fast: boolean): WeaponRequest => ({
  weapon: getWeapon("Uchigatana"),
  regularUpgradeLevel: 25,
  twoHanding: false,
  startLevel: 9,
  currentLevel: 9,
  attributes: { str: 12, dex: 15, int: 9, fai: 9, arc: 7 },
  bonusAttributes: { str: 0, dex: 0, int: 0, fai: 0, arc: 0 },
  objective: "totalAttack",
  limits: noLimits,
  fast,
});

it("a real optimize result's no-respec path crosses the WASM as typed arrays", () => {
  const { curve, pathFinalValue } = optimizeBuild(request(false));
  expect(curve.path).toBeDefined();
  expect(curve.path!.values).toBeInstanceOf(Float64Array);
  expect(curve.path!.allocations).toBeInstanceOf(curve.allocations!.constructor);
  expect(curve.path!.allocations.length).toBe(curve.path!.values.length * 5);
  expect(typeof pathFinalValue).toBe("number");
});

it("a fast mode result has no path", () => {
  const result = optimizeBuild(request(true));
  expect("path" in result.curve).toBe(false);
  expect("pathFinalValue" in result).toBe(false);
});
