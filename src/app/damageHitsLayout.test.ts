import { describe, expect, it } from "vitest";
import { AttackPowerType, type BreakdownRow } from "../engine/types.ts";
import { getDamageHitsLayout } from "./damageHitsLayout.ts";
import type { HitRow } from "./hitRows.ts";

const row = (damageType: AttackPowerType, over: Partial<BreakdownRow> = {}): BreakdownRow => ({
  damageType,
  base: 100,
  attributes: {},
  penalized: false,
  total: 100,
  maximized: false,
  ...over,
});

const hitRow = (
  damage: number | undefined,
  damageByType?: Partial<Record<AttackPowerType, number>>,
): HitRow =>
  ({
    step: 0,
    hit: damage == null ? undefined : { damage, damageByType },
  } as unknown as HitRow);

const phys = row(AttackPowerType.PHYSICAL, {
  base: 100.9,
  attributes: { str: 20.5, dex: 10 },
  total: 131.4,
});
const fire = row(AttackPowerType.FIRE, { base: 50, attributes: { str: 5 }, total: 55 });

describe("getDamageHitsLayout", () => {
  it("lays out two types with attribute rows", () => {
    const { columns, arRows } = getDamageHitsLayout([phys, fire], [], "damage");
    expect(columns.map((c) => c.damageType)).toEqual([
      AttackPowerType.PHYSICAL,
      AttackPowerType.FIRE,
    ]);
    expect(arRows.map((r) => r.label)).toEqual(["Base", "Str", "Dex", "AR"]);
    expect(arRows[0].cells).toEqual(["100", "50"]);
    expect(arRows[1].cells).toEqual(["+20", "+5"]);
    expect(arRows[2].cells).toEqual(["+10", null]);
    expect(arRows[3].cells).toEqual(["131", "55"]);
    expect(arRows[3].total).toBe("186");
  });

  it("splits a hit by type, flooring each", () => {
    const { hitCells } = getDamageHitsLayout(
      [phys, fire],
      [hitRow(390, { [AttackPowerType.PHYSICAL]: 301.7, [AttackPowerType.FIRE]: 88.9 })],
      "damage",
    );
    expect(hitCells[0]).toEqual({ cells: ["301", "88"], total: "390" });
  });

  it("adds hit-only types after the breakdown's, with empty AR cells and a Buff row", () => {
    const l = getDamageHitsLayout(
      [phys],
      [hitRow(150, { [AttackPowerType.PHYSICAL]: 100, [AttackPowerType.LIGHTNING]: 50 })],
      "damage",
    );
    expect(l.columns.map((c) => c.damageType)).toEqual([
      AttackPowerType.PHYSICAL,
      AttackPowerType.LIGHTNING,
    ]);
    expect(l.arRows.at(-1)!.cells).toEqual(["131", null]);
    expect(l.hitCells[0].cells).toEqual(["100", "50"]);
  });

  it("shows buff row only when present", () => {
    const l = getDamageHitsLayout([row(AttackPowerType.FIRE, { buff: 30, total: 130 })], [], "damage");
    expect(l.arRows.map((r) => r.label)).toEqual(["Base", "Buff", "AR"]);
    expect(l.arRows[1].cells).toEqual(["+30"]);
  });

  it("keeps the best row for spell scaling", () => {
    const l = getDamageHitsLayout(
      [row(AttackPowerType.MAGIC, { total: 90 }), row(AttackPowerType.HOLY, { total: 110 })],
      [],
      "scaling",
    );
    expect(l.columns.map((c) => c.damageType)).toEqual([AttackPowerType.HOLY]);
    expect(l.arRows.map((r) => r.label)).toEqual(["Base", "Scaling"]);
    expect(l.arRows[1].total).toBe("110");
  });

  it("gives null cells for a row without a hit", () => {
    const l = getDamageHitsLayout([phys, fire], [hitRow(undefined)], "damage");
    expect(l.hitCells[0]).toEqual({ cells: [null, null], total: null });
  });

  it("never makes status types columns", () => {
    const l = getDamageHitsLayout(
      [phys, row(AttackPowerType.BLEED)],
      [hitRow(100, { [AttackPowerType.PHYSICAL]: 100, [AttackPowerType.FROST]: 40 })],
      "damage",
    );
    expect(l.columns.map((c) => c.damageType)).toEqual([AttackPowerType.PHYSICAL]);
  });

  it("shows flat-only dashes", () => {
    const l = getDamageHitsLayout([row(AttackPowerType.FIRE, { flatOnly: true })], [], "damage");
    expect(l.arRows[0].cells).toEqual([null]);
    expect(l.arRows.at(-1)!.cells).toEqual([null]);
  });
});
