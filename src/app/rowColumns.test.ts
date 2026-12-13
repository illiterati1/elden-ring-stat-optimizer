import { describe, expect, it } from "vitest";
import { splitRowName } from "./rowColumns.ts";

describe("splitRowName", () => {
  it("splits a name into its choices", () => {
    expect(splitRowName("Keen Uchigatana +25 · 2H R1", "Keen", " · ")).toEqual({
      weapon: "Uchigatana",
      affinity: "Keen",
      upgrade: "+25",
      attack: "2H R1",
    });
  });

  it("keeps the name of a Standard or affinity-less weapon", () => {
    expect(splitRowName("Uchigatana +25 · R1", "Standard", " · ").weapon).toBe("Uchigatana");
    expect(splitRowName("Moonveil +10", undefined, " · ")).toEqual({
      weapon: "Moonveil",
      affinity: "–",
      upgrade: "+10",
      attack: "",
    });
  });
});
