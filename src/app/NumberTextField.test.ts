import { describe, expect, it } from "vitest";
import { stepValue } from "./NumberTextField.tsx";

describe("number field steps", () => {
  it("steps by a decimal step without floating point drift", () => {
    let value = 0;
    for (let i = 1; i <= 10; i++) {
      value = stepValue(value, 0.1, 1);
      expect(value).toBe(i / 10);
    }
    expect(stepValue(0.7000000000000001, 0.1, -1)).toBe(0.6);
    expect(stepValue(0.30000000000000004, 0.1, 1)).toBe(0.4);
    expect(stepValue(0.25, 0.1, 1)).toBe(0.3);
    expect(stepValue(0.25, 0.1, -1)).toBe(0.2);
    expect(stepValue(5, 100000, 1)).toBe(100000);
  });
});
