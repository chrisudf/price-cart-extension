// B13：金额一律换成整数分，不能被浮点误差带偏（同 tests/test_money.py）。
import { describe, expect, it } from "vitest";
import { fmt, toCents } from "../app/lib/money.js";

describe("toCents", () => {
  it.each([
    [5.5, 550], [0.84, 84], [3.3, 330],
    [0.29, 29], // 0.29 * 100 = 28.999999999999996，直接取整会变 28
    [13.25, 1325], [10, 1000],
    [1.005, 101], // 半分向上
    ["3.30", 330], ["$3.30", 330], [" 2 ", 200], [0, 0], [".5", 50], ["7.", 700],
  ])("%j → %i", (value, cents) => {
    expect(toCents(value)).toBe(cents);
  });

  it.each([null, undefined, ""])("%j → null", (value) => {
    expect(toCents(value)).toBeNull();
  });

  it("rejects garbage", () => {
    expect(() => toCents("abc")).toThrow(RangeError);
    expect(() => toCents(".")).toThrow(RangeError);
    expect(() => toCents("1e3")).toThrow(RangeError);
    expect(() => toCents(true)).toThrow(TypeError);
  });
});

describe("fmt", () => {
  it.each([[550, "$5.50"], [5, "$0.05"], [1000, "$10.00"], [0, "$0.00"], [-120, "-$1.20"], [null, "—"]])(
    "%j → %s", (cents, text) => {
      expect(fmt(cents)).toBe(text);
    });
});
