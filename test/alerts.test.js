// E 组：到价状态机（同 tests/test_alerts.py）。目标价统一用 400 分 = $4.00。
import { describe, expect, it } from "vitest";
import { ABOVE, alertState, evaluate } from "../app/lib/alerts.js";
import { failedSnapshot, makeSnapshot } from "../app/lib/models.js";

const TARGET = 400;
const snap = (price, { available = true } = {}) => makeSnapshot("ok", { price_cents: price, available });
const mb = (price, { qty = 2, unit = 800, available = true } = {}) =>
  makeSnapshot("ok", { price_cents: price, available, multibuy_qty: qty, multibuy_unit_cents: unit });

/** 依次喂价格，返回每一步的提醒类型和最后的状态。 */
function run(prices, target = TARGET, state = ABOVE) {
  const kinds = [];
  for (const p of prices) {
    const d = evaluate(state, typeof p === "object" ? p : snap(p), target);
    kinds.push(d.alert);
    state = d.new_state;
  }
  return [kinds, state];
}

describe("到价", () => {
  it("E1 高于目标价不提醒", () => {
    const [kinds, state] = run([550]);
    expect(kinds).toEqual([null]);
    expect(state).toEqual(ABOVE);
  });

  it("E2 正好等于目标价也提醒", () => {
    const [kinds, state] = run([400]);
    expect(kinds).toEqual(["first"]);
    expect(state).toEqual(alertState("hit", 400, TARGET));
  });

  it("E3 同价不重复提醒", () => {
    expect(run([330, 330, 330])[0]).toEqual(["first", null, null]);
  });

  it("E4 比上次提醒时更低 → 再提醒", () => {
    const [kinds, state] = run([330, 300]);
    expect(kinds).toEqual(["first", "lower"]);
    expect(state.last_alert_cents).toBe(300);
  });

  it("涨了但仍在目标价以下不提醒，低于上次提醒价才提醒", () => {
    const [kinds, state] = run([330, 380, 350, 320]);
    expect(kinds).toEqual(["first", null, null, "lower"]);
    expect(state.last_alert_cents).toBe(320);
  });

  it("E5 回到目标价以上就重置", () => {
    const [kinds, state] = run([330, 550, 380]);
    expect(kinds).toEqual(["first", null, "first"]);
    expect(state.last_alert_cents).toBe(380);
  });

  it("E6 新条目一开始就低于目标价", () => {
    expect(evaluate(ABOVE, snap(250), TARGET).alert).toBe("first");
  });

  it("E7 改了目标价：之前的已提醒作废", () => {
    const hit = alertState("hit", 330, 400);
    expect(evaluate(hit, snap(330), 350).alert).toBe("first");
    const d = evaluate(hit, snap(330), 300);
    expect(d.alert).toBeNull();
    expect(d.new_state).toEqual(ABOVE);
  });

  it.each([ABOVE, alertState("hit", 330, TARGET)])("E8 缺货不提醒、状态不变（%j）", (prev) => {
    const d = evaluate(prev, snap(100, { available: false }), TARGET);
    expect(d.alert).toBeNull();
    expect(d.new_state).toBe(prev);
  });

  const unusable = [
    failedSnapshot("blocked", "Imperva"), failedSnapshot("error", "timeout"), failedSnapshot("not_found", "404"),
    snap(null), snap(0), snap(-50),
  ];
  for (const prev of [ABOVE, alertState("hit", 330, TARGET)]) {
    it.each(unusable)(`E9 不能用的快照不提醒、状态不变（prev=${prev.state}）%#`, (rec) => {
      const d = evaluate(prev, rec, TARGET);
      expect(d.alert).toBeNull();
      expect(d.new_state).toBe(prev);
    });
  }

  it("中间失败不会让同价重新提醒", () => {
    expect(run([330, failedSnapshot("blocked", "x"), 330])[0]).toEqual(["first", null, null]);
  });

  it("目标价必须为正", () => {
    expect(() => evaluate(ABOVE, snap(100), 0)).toThrow(RangeError);
    expect(() => evaluate(ABOVE, snap(100), null)).toThrow(RangeError);
  });

  it("快照状态要校验", () => {
    expect(() => makeSnapshot("weird")).toThrow(RangeError);
    expect(() => failedSnapshot("ok", "x")).toThrow(RangeError);
  });
});

describe("多件优惠算进到价（Dine 猫粮：单件 $10，Pick any 2 for $16 → 每件 $8）", () => {
  it("折合价到价", () => {
    const d = evaluate(ABOVE, mb(1000), 900);
    expect(d.alert).toBe("first");
    expect(d.multibuy_qty).toBe(2);
    expect(d.new_state.last_alert_cents).toBe(800);
  });

  it("条目关掉开关就只看单件价", () => {
    expect(evaluate(ABOVE, mb(1000), 900, { allowMultibuy: false }).alert).toBeNull();
  });

  it("单件就到价但折合更便宜：按折合价记", () => {
    const d = evaluate(ABOVE, mb(850, { unit: 800 }), 900);
    expect([d.alert, d.multibuy_qty, d.new_state.last_alert_cents]).toEqual(["first", 2, 800]);
    const d2 = evaluate(ABOVE, snap(850), 900);
    expect([d2.multibuy_qty, d2.new_state.last_alert_cents]).toEqual([null, 850]);
  });

  it.each([
    mb(1000, { unit: 1000 }), mb(1000, { unit: 1200 }), mb(1000, { qty: 1 }), mb(1000, { unit: 0 }),
    mb(1000, { available: false }),
  ])("不像样的多件优惠忽略 %#", (s) => {
    expect(evaluate(ABOVE, s, 900).alert).toBeNull();
  });

  it("多件优惠结束就像涨价一样重置", () => {
    expect(run([mb(1000), snap(1000), mb(1000)], 900)[0]).toEqual(["first", null, "first"]);
  });
});
