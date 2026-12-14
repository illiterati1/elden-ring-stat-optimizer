import { describe, expect, it } from "vitest";
import {
  attackLabels,
  getCompareAxes,
  getCompareDims,
  getVaryingDims,
  isDetermined,
  isResultsView,
  pivotCompare,
  shadeAlpha,
  shadeRange,
  type CompareItem,
} from "./compareGrid.ts";

const item = (
  weapon: string,
  affinity: string,
  attack: string,
  value: number | undefined,
  upgrade = "+25",
): CompareItem<string> => ({
  parts: { weapon, affinity, upgrade, attack },
  value,
  row: `${affinity} ${weapon} ${upgrade} ${attack}`,
});

describe("isResultsView", () => {
  it("knows the views", () => {
    expect(isResultsView("table")).toBe(true);
    expect(isResultsView("compare")).toBe(true);
    expect(isResultsView("grid")).toBe(false);
    expect(isResultsView(undefined)).toBe(false);
  });
});

describe("getCompareAxes", () => {
  const saved = { rows: "weapon", columns: "affinity" } as const;

  it("defaults to weapons by affinities, split by attack", () => {
    expect(getCompareAxes(["weapon", "affinity", "attack"], saved)).toEqual({
      rows: "weapon",
      columns: "affinity",
      panels: "attack",
      collapsed: [],
    });
  });

  it("keeps the saved axes, swapped", () => {
    expect(getCompareAxes(["weapon", "affinity"], { rows: "affinity", columns: "weapon" })).toEqual(
      { rows: "affinity", columns: "weapon", panels: null, collapsed: [] },
    );
  });

  it("falls back from axes that don't vary, never using one twice", () => {
    expect(getCompareAxes(["affinity", "attack"], saved)).toEqual({
      rows: "affinity",
      columns: "attack",
      panels: null,
      collapsed: [],
    });
    expect(getCompareAxes(["weapon", "attack"], { rows: "attack", columns: "attack" })).toEqual({
      rows: "attack",
      columns: "weapon",
      panels: null,
      collapsed: [],
    });
  });

  it("collapses a fourth choice", () => {
    expect(getCompareAxes(["weapon", "affinity", "upgrade", "attack"], saved)).toEqual({
      rows: "weapon",
      columns: "affinity",
      panels: "attack",
      collapsed: ["upgrade"],
    });
  });
});

describe("pivotCompare", () => {
  const items = [
    item("Uchi", "Keen", "R1", 300),
    item("Long", "Heavy", "R1", 280),
    item("Uchi", "Heavy", "R1", 250),
    item("Uchi", "Keen", "R2", 400),
    item("Long", "Keen", "R2", 200),
    item("Long", "Heavy", "R2", 380),
  ];

  it("puts ranked values in rank order, then the table's", () => {
    const ranked = [
      { ...item("Uchi", "Keen", "R1", 300), rank: { attack: 1 } },
      { ...item("Uchi", "Keen", "Skill A", 350), rank: { attack: 2 } },
      { ...item("Uchi", "Keen", "R2", 400), rank: { attack: 0 } },
      { ...item("Uchi", "Keen", "Skill B", 380), rank: { attack: 2 } },
      { ...item("Long", "Keen", "R1", 200), rank: { attack: 1 } },
    ];
    const grids = pivotCompare(ranked, { rows: "weapon", columns: "attack", panels: null });
    expect(grids.panels[0].columns).toEqual(["R2", "R1", "Skill A", "Skill B"]);
    expect(grids.panels[0].rows.map((row) => row.key)).toEqual(["Uchi", "Long"]);
  });

  it("lays out rows and columns in the table's order, a panel per value", () => {
    const grids = pivotCompare(items, { rows: "weapon", columns: "affinity", panels: "attack" });
    expect(grids.panels.map((panel) => panel.columns)).toEqual([
      ["Keen", "Heavy"],
      ["Keen", "Heavy"],
    ]);
    expect(grids.merged).toEqual({ over: [], other: false });
    expect(grids.min).toBe(200);
    expect(grids.max).toBe(400);
    const values = grids.panels.map((panel) => [
      panel.key,
      panel.rows.map((row) => [row.key, ...row.cells.map((cell) => cell?.value)]),
    ]);
    expect(values).toEqual([
      [
        "R1",
        [
          ["Uchi", 300, 250],
          ["Long", undefined, 280],
        ],
      ],
      [
        "R2",
        [
          ["Uchi", 400, undefined],
          ["Long", 200, 380],
        ],
      ],
    ]);
  });

  it("marks the best cell in each row, ties included", () => {
    const grids = pivotCompare([...items, item("Long", "Keen", "R1", 280)], {
      rows: "weapon",
      columns: "affinity",
      panels: "attack",
    });
    const best = grids.panels[0].rows.map((row) => row.cells.map((cell) => cell?.best));
    expect(best).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("keeps the best result of a choice left over", () => {
    const grids = pivotCompare(
      [item("Uchi", "Keen", "R1", 300, "+25"), item("Uchi", "Keen", "R1", 320, "+24")],
      { rows: "weapon", columns: "affinity", panels: null },
    );
    expect(grids.merged).toEqual({ over: [], other: true });
    expect(grids.panels).toHaveLength(1);
    expect(grids.panels[0].key).toBeNull();
    expect(grids.panels[0].rows[0].cells[0]).toEqual({
      value: 320,
      row: "Keen Uchi +24 R1",
      best: true,
    });
  });

  it("leaves out results without a value, and rows, columns and panels left empty", () => {
    const grids = pivotCompare(
      [
        item("Uchi", "Keen", "R1", 300),
        item("Uchi", "Blood", "R1", undefined),
        item("Long", "Keen", "R1", undefined),
        item("Long", "Keen", "R2", undefined),
      ],
      { rows: "weapon", columns: "affinity", panels: "attack" },
    );
    expect(grids.panels).toEqual([
      {
        key: "R1",
        columns: ["Keen"],
        rows: [{ key: "Uchi", cells: [{ value: 300, row: "Keen Uchi +25 R1", best: true }] }],
      },
    ]);
  });

  it("leaves out a column empty in one panel but not another", () => {
    const grids = pivotCompare(
      [
        item("Uchi", "Keen", "R1", 300),
        item("Uchi", "Heavy", "R1", undefined),
        item("Uchi", "Keen", "R2", 400),
        item("Uchi", "Heavy", "R2", 380),
      ],
      { rows: "weapon", columns: "affinity", panels: "attack" },
    );
    expect(grids.panels.map((panel) => [panel.key, panel.columns])).toEqual([
      ["R1", ["Keen"]],
      ["R2", ["Keen", "Heavy"]],
    ]);
    expect(grids.panels[0].rows[0].cells).toHaveLength(1);
  });

  it("has no scale without values", () => {
    const grids = pivotCompare([], { rows: "weapon", columns: "affinity", panels: null });
    expect(grids).toEqual({ merged: { over: [], other: false }, panels: [] });
  });
});

describe("shadeAlpha", () => {
  it("runs from the low shade to the high one", () => {
    expect(shadeAlpha(100, 100, 200)).toBeCloseTo(shadeRange.low);
    expect(shadeAlpha(200, 100, 200)).toBeCloseTo(shadeRange.high);
    expect(shadeAlpha(150, 100, 200)).toBeCloseTo((shadeRange.low + shadeRange.high) / 2);
    expect(shadeAlpha(150, 150, 150)).toBeCloseTo((shadeRange.low + shadeRange.high) / 2);
  });
});

describe("merged cells", () => {
  const items = [
    item("Uchi", "Keen", "R1", 300, "+25"),
    item("Uchi", "Keen", "R1", 320, "+24"),
    item("Long", "Keen", "R1", 200),
    item("Long", "Keen", "R1", 210),
  ];

  it("tells the choices left over cells were merged over, and merges over nothing else", () => {
    const axes = {
      rows: "weapon",
      columns: "affinity",
      panels: null,
      collapsed: ["upgrade"],
    } as const;
    expect(pivotCompare(items.slice(0, 2), axes).merged).toEqual({
      over: ["upgrade"],
      other: false,
    });
    expect(pivotCompare(items, axes).merged).toEqual({ over: ["upgrade"], other: true });
  });
});

describe("getVaryingDims", () => {
  it("finds the choices the items differ in", () => {
    expect(getVaryingDims([item("Uchi", "Keen", "R1", 1), item("Long", "Keen", "R2", 1)])).toEqual([
      "weapon",
      "attack",
    ]);
    expect(getVaryingDims([item("Uchi", "Keen", "R1", 1)])).toEqual([]);
  });
});

describe("attackLabels", () => {
  it("shows the grip only when the rows differ in it", () => {
    expect(attackLabels(["R1|1H", "R2|1H"])).toEqual(
      new Map([
        ["R1|1H", "R1"],
        ["R2|1H", "R2"],
      ]),
    );
    expect(attackLabels(["R1|1H", "R1|2H", "Unsheathe|2H"])).toEqual(
      new Map([
        ["R1|1H", "1H\u00a0R1"],
        ["R1|2H", "2H\u00a0R1"],
        ["Unsheathe|2H", "2H\u00a0Unsheathe"],
      ]),
    );
  });
});

describe("getCompareDims", () => {
  // Rivers of Blood is somber (+10) and Unique: its upgrade and affinity go with the weapon
  const items = ["R1", "R2"].flatMap((attack) => [
    ...["Uchi", "Long"].flatMap((weapon) =>
      ["Keen", "Heavy"].map((affinity) => item(weapon, affinity, attack, 1)),
    ),
    item("Rivers", "Unique", attack, 1, "+10"),
  ]);

  it("checks whether one choice determines another", () => {
    expect(isDetermined(items, "upgrade", "weapon")).toBe(true);
    expect(isDetermined(items, "affinity", "weapon")).toBe(false);
    expect(isDetermined(items, "weapon", "upgrade")).toBe(false);
    expect(isDetermined(items, "attack", "affinity")).toBe(false);
  });

  it("leaves out a choice another determines", () => {
    expect(getVaryingDims(items)).toEqual(["weapon", "affinity", "upgrade", "attack"]);
    expect(getCompareDims(items)).toEqual(["weapon", "affinity", "attack"]);
  });

  it("keeps an upgrade that varies within a weapon", () => {
    const levels = [item("Uchi", "Keen", "R1", 1, "+24"), ...items];
    expect(getCompareDims(levels)).toEqual(["weapon", "affinity", "upgrade", "attack"]);
  });

  it("of two choices that determine each other, keeps the preferred", () => {
    const pair = [item("Uchi", "Keen", "R1", 1), item("Rivers", "Unique", "R1", 1, "+10")];
    expect(getCompareDims(pair)).toEqual(["weapon"]);
  });
});
