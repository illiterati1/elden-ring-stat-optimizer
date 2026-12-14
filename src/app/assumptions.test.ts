import { describe, expect, it } from "vitest";
import { getAssumptions, getChoiceColumns, type RowAssumption } from "./assumptions.ts";

const row = (overrides: Partial<RowAssumption> = {}): RowAssumption => ({
  applicable: true,
  finalLevel: 59,
  levels: 50,
  reason: "maxLevels",
  planLevel: 9,
  startLevel: 9,
  attack: "R1 chain",
  chain: { sum: false, weight: 0.5 },
  twoHanding: false,
  upgradeLevel: 25,
  affinity: "–",
  attackColumn: "R1",
  buffs: [],
  enemy: { ngPlus: 0, customDefenses: false },
  ...overrides,
});
const text = (rows: RowAssumption[]) =>
  getAssumptions(rows)
    .map((sentence) => sentence.map((segment) => segment.text).join(""))
    .join(" ");

describe("getAssumptions", () => {
  it("tells the default scenario", () => {
    expect(text([row(), row(), row({ applicable: false })])).toBe(
      "From level 9 to 59, stopped by the level limit. R1 chain, chain steps weighted 0.5, one-handed, at +25, with no buffs, against no enemy.",
    );
  });

  it("says a somber weapon's upgrade level as it is", () => {
    expect(text([row({ upgradeLevel: 10 })])).toContain("at +10,");
  });

  it("says nothing without a row with a result", () => {
    expect(getAssumptions([])).toEqual([]);
    expect(getAssumptions([row({ applicable: false })])).toEqual([]);
  });

  it("leaves out what rows differ in", () => {
    expect(
      text([row({ finalLevel: 40, levels: 31 }), row({ twoHanding: true, upgradeLevel: 10 })]),
    ).toBe(
      "From level 9, stopped by the level limit. R1 chain, chain steps weighted 0.5, with no buffs, against no enemy.",
    );
  });

  it("leaves out a phrase a frozen pin has differently", () => {
    const frozen = row({
      buffs: ["Golden Vow"],
      enemy: { name: "Margit", ngPlus: 2, customDefenses: false },
      planLevel: 40,
    });
    expect(text([row(), frozen])).toBe(
      "To level 59, stopped by the level limit. R1 chain, chain steps weighted 0.5, one-handed, at +25.",
    );
    // (the same enemy and buffs on every row are told)
    expect(text([frozen, frozen])).toContain("with Golden Vow, against Margit in NG+2.");
  });

  it("leaves out the attack of a pin with another one", () => {
    expect(text([row(), row({ attack: "R2", chain: null })])).toBe(
      "From level 9 to 59, stopped by the level limit. One-handed, at +25, with no buffs, against no enemy.",
    );
  });

  it("uses each row's real grip", () => {
    expect(text([row({ twoHanding: true }), row({ twoHanding: true })])).toContain("two-handed");
    expect(text([row({ twoHanding: false }), row({ twoHanding: true })])).not.toContain("handed");
  });

  it("says planned stats, and names many buffs", () => {
    expect(
      text([
        row({
          planLevel: 40,
          reason: "runeBudget",
          buffs: ["Golden Vow", "Flame, Grant Me Strength"],
          enemy: { ngPlus: 0, customDefenses: true },
        }),
      ]),
    ).toContain("From level 40 (planned; now level 9) to 59, stopped by the rune budget.");
    expect(text([row({ buffs: ["a", "b", "c"] })])).toContain("with 3 buffs");
    expect(text([row({ enemy: { ngPlus: 0, customDefenses: true } })])).toContain(
      "against custom defenses",
    );
  });

  it("links values to their panels", () => {
    const [first, second] = getAssumptions([row()]);
    expect(first.filter((s) => s.section).map((s) => [s.text, s.section])).toEqual([
      ["level 9", "character"],
      ["59", "limits"],
      ["the level limit", "limits"],
    ]);
    expect(second.some((s) => s.section === "enemy")).toBe(true);
  });

  it("has a column or a phrase for each choice, never neither", () => {
    const rows = [
      row({ affinity: "Keen" }),
      row({ affinity: "Heavy", upgradeLevel: 10, attackColumn: "2H R1" }),
    ];
    expect(getChoiceColumns(rows)).toEqual({
      affinity: true,
      upgrade: true,
      attack: true,
      noRespec: false,
    });
    const phrases = text(rows);
    expect(phrases).not.toContain("affinity");
    expect(phrases).not.toContain("at +");

    const same = [row({ affinity: "Keen" }), row({ affinity: "Keen" })];
    expect(getChoiceColumns(same)).toEqual({
      affinity: false,
      upgrade: false,
      attack: false,
      noRespec: false,
    });
    expect(text(same)).toContain("Keen affinity, R1 chain");
    // (Standard goes unsaid)
    expect(text([row({ affinity: "Standard" }), row({ affinity: "Standard" })])).not.toContain(
      "affinity",
    );
    // (a row without a result doesn't count)
    expect(
      getChoiceColumns([
        row({ affinity: "Keen" }),
        row({ applicable: false, affinity: "Heavy", upgradeLevel: 10 }),
      ]),
    ).toEqual({
      affinity: false,
      upgrade: false,
      attack: false,
      noRespec: false,
    });
  });

  it("shows No respec only if some row loses by never respeccing, and says so otherwise", () => {
    const lossless = [row({ noRespecLoss: false }), row({ noRespecLoss: false })];
    expect(getChoiceColumns(lossless).noRespec).toBe(false);
    expect(text(lossless)).toContain("stopped by the level limit; no respec needed.");

    const mixed = [row({ noRespecLoss: false }), row({ noRespecLoss: true })];
    expect(getChoiceColumns(mixed).noRespec).toBe(true);
    expect(text(mixed)).not.toContain("respec");

    // (without the column, or a path, nothing is said)
    expect(getChoiceColumns([row()]).noRespec).toBe(false);
    expect(text([row()])).not.toContain("respec");
    expect(text([row({ noRespecLoss: false }), row()])).not.toContain("respec");
  });
});
