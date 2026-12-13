import { describe, expect, it } from "vitest";
import { getGroupedLines, groupRows, isGroupBy } from "./rowGroups.ts";

/** Rows as "weapon affinity", in the table's order */
const rows = [
  "Uchi Keen",
  "Uchi Heavy",
  "Long Keen",
  "Uchi Quality",
  "Uchi Standard",
  "Uchi Blood",
  "Long Heavy",
];
const byWeapon = (row: string) => row.split(" ")[0];

describe("groupRows", () => {
  it("orders groups by their best row, keeping the order within each", () => {
    expect(groupRows(rows, byWeapon)).toEqual([
      {
        key: "Uchi",
        rows: ["Uchi Keen", "Uchi Heavy", "Uchi Quality", "Uchi Standard", "Uchi Blood"],
      },
      { key: "Long", rows: ["Long Keen", "Long Heavy"] },
    ]);
    expect(groupRows([], byWeapon)).toEqual([]);
  });
});

describe("getGroupedLines", () => {
  const groups = groupRows(rows, byWeapon);
  const names = (lines: ReturnType<typeof getGroupedLines<string>>["lines"]) =>
    lines.map((line) => (line.kind === "row" ? line.row : `more ${line.group} ${line.hidden}`));

  it("shows a closed group's first 3 rows and a button for the rest", () => {
    const { lines, total } = getGroupedLines(groups, new Set(), 200);
    expect(names(lines)).toEqual([
      "Uchi Keen",
      "Uchi Heavy",
      "Uchi Quality",
      "more Uchi 2",
      "Long Keen",
      "Long Heavy",
    ]);
    expect(total).toBe(5);
    expect(lines[0]).toMatchObject({ groupStart: true, first: true });
    expect(lines[1]).toMatchObject({ groupStart: false, first: false });
    expect(lines[4]).toMatchObject({ groupStart: true, first: false });
  });

  it("shows all of a flat group's rows, without a button", () => {
    const flat = [{ key: "", rows: ["a", "b", "c", "d", "e"], flat: true }];
    const { lines, total } = getGroupedLines(flat, new Set(), 200);
    expect(names(lines)).toEqual(["a", "b", "c", "d", "e"]);
    expect(total).toBe(5);
  });

  it("shows an open group's rows, with its button to show fewer", () => {
    const { lines, total } = getGroupedLines(groups, new Set(["Uchi"]), 200);
    expect(names(lines).slice(0, 6)).toEqual([
      "Uchi Keen",
      "Uchi Heavy",
      "Uchi Quality",
      "Uchi Standard",
      "Uchi Blood",
      "more Uchi 2",
    ]);
    expect(lines[5]).toMatchObject({ open: true });
    expect(total).toBe(7);
  });

  it("shows a group of 4 whole, rather than a button for one row", () => {
    const four = groupRows(rows.slice(0, 5), byWeapon);
    expect(names(getGroupedLines(four, new Set(), 200).lines)).toEqual([
      "Uchi Keen",
      "Uchi Heavy",
      "Uchi Quality",
      "Uchi Standard",
      "Long Keen",
    ]);
  });

  it("counts the row limit in the rows the groups show", () => {
    const { lines, total } = getGroupedLines(groups, new Set(), 4);
    expect(names(lines)).toEqual([
      "Uchi Keen",
      "Uchi Heavy",
      "Uchi Quality",
      "more Uchi 2",
      "Long Keen",
    ]);
    expect(total).toBe(5);
  });
});

describe("isGroupBy", () => {
  it("accepts only the options", () => {
    expect(isGroupBy("weapon")).toBe(true);
    expect(isGroupBy("upgrade")).toBe(false);
    expect(isGroupBy(undefined)).toBe(false);
  });
});
