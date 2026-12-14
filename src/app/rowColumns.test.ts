import { describe, expect, it } from "vitest";
import { attackKey, groupValue, splitRowName, withoutGrip } from "./rowColumns.ts";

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

  it("takes the weapon's own name from the game data, wherever its affinity is in the name", () => {
    const name = "Bandit's Heavy Curved Sword +25 · R1";
    expect(splitRowName(name, "Heavy", " · ", "Bandit's Curved Sword").weapon).toBe(
      "Bandit's Curved Sword",
    );
    expect(splitRowName("Heavy Heavy Crossbow +25", "Heavy", " · ", "Heavy Crossbow").weapon).toBe(
      "Heavy Crossbow",
    );
  });
});

describe("withoutGrip", () => {
  it("drops one grip or both", () => {
    expect(withoutGrip("2H\u00a0R1")).toBe("R1");
    expect(withoutGrip("1H/2H\u00a0R2")).toBe("R2");
    expect(withoutGrip("R2")).toBe("R2");
  });
});

describe("attackKey", () => {
  it("has the grip the row really has, or both for a row the same either way", () => {
    expect(attackKey("2H\u00a0R1", true)).toBe("R1|2H");
    expect(attackKey("R1", true)).toBe("R1|2H");
    expect(attackKey("1H/2H\u00a0R2", false)).toBe("R2|1H/2H");
  });
});

describe("groupValue", () => {
  const parts = { weapon: "Falx", affinity: "Unique", upgrade: "+10", attack: "1H/2H\u00a0Charged R2" };

  it("groups attacks without their grips", () => {
    expect(groupValue(parts, "attack")).toBe("Charged R2");
    expect(groupValue({ ...parts, attack: "2H\u00a0Charged R2" }, "attack")).toBe("Charged R2");
  });

  it("groups by the other choices as they are", () => {
    expect(groupValue(parts, "weapon")).toBe("Falx");
    expect(groupValue(parts, "affinity")).toBe("Unique");
  });
});
