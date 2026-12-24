import { describe, expect, it } from "vitest";
import { hasThousandsDots, roundTo2Decimals } from "./numbers";

describe("roundTo2Decimals", () => {
  it.each([
    [165.1651389, 165.17],
    [113.425926, 113.43],
    [1.005, 1.01],
    [386.81, 386.81],
    [36000, 36000],
    [0, 0],
  ])("%d becomes %d", (raw, expected) => {
    expect(roundTo2Decimals(raw)).toBe(expected);
  });
});

describe("hasThousandsDots", () => {
  it("recognises thousands dots and leaves real decimals alone", () => {
    expect(["33.500", "1.250.000", "-5.000"].map(hasThousandsDots)).toEqual([true, true, true]);
    expect(["165.1651389", "386.81", "0.125", "33500", "1234.567"].map(hasThousandsDots)).toEqual([false, false, false, false, false]);
  });
});
