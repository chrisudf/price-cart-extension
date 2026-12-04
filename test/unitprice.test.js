// 单价核对：店家的单价文字明显算错时，改显示按规格算的。
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as coles from "../app/lib/coles.js";
import { checkUnitPrice, parseSize, parseUnitText } from "../app/lib/unitprice.js";
import * as ww from "../app/lib/woolworths.js";
import { fx } from "./fixtures.js";

describe("解析", () => {
  it.each([
    ["$1,975.00 / 100EA", { cents: 197500, qty: 100, dim: "count", base: 100 }],
    ["$32.92/ 100ea", { cents: 3292, qty: 100, dim: "count", base: 100 }],
    ["$5.50 / 1L", { cents: 550, qty: 1, dim: "volume", base: 1000 }],
    ["$0.78/ 100g", { cents: 78, qty: 100, dim: "mass", base: 100 }],
    ["$4.00/1KG", { cents: 400, qty: 1, dim: "mass", base: 1000 }],
    ["$2.10 / 1EA", { cents: 210, qty: 1, dim: "count", base: 1 }],
  ])("单价 %s", (text, want) => {
    expect(parseUnitText(text)).toMatchObject(want);
  });

  it.each(["", null, "1/2 Price", "$5.50", "$5 / 1 bunch"])("看不懂的单价 %j → null", (t) => {
    expect(parseUnitText(t)).toBeNull();
  });

  it.each([
    ["60 pack", { dim: "count", base: 60 }],
    ["24 Pack", { dim: "count", base: 24 }],
    ["100 tablets", { dim: "count", base: 100 }],
    ["500g", { dim: "mass", base: 500 }],
    ["2.5 Kg", { dim: "mass", base: 2500 }],
    ["1L", { dim: "volume", base: 1000 }],
    ["350mL", { dim: "volume", base: 350 }],
    ["7x85g", { dim: "mass", base: 595 }],
    ["60g x 7 pack", { dim: "mass", base: 420 }],
    ["375mL x 10 pack", { dim: "volume", base: 3750 }],
  ])("规格 %s", (size, want) => {
    expect(parseSize(size)).toEqual(want);
  });

  it.each(["", null, "each", "Large", "1 bunch"])("看不懂的规格 %j → null", (s) => {
    expect(parseSize(s)).toBeNull();
  });
});

describe("核对", () => {
  it("2026-11-30 实测：Woolworths Swisse 钙片 60 片 $19.75 写成 $1,975.00 / 100EA → 改成 $32.92 / 100EA", () => {
    expect(checkUnitPrice(1975, "$1,975.00 / 100EA", "60 pack")).toEqual(
      { text: "$32.92 / 100EA", corrected: true, original: "$1,975.00 / 100EA" });
  });

  it("同一件在 Coles 写的 $32.92/ 100ea 是对的：不动", () => {
    expect(checkUnitPrice(1975, "$32.92/ 100ea", "60 Pack")).toEqual({ text: "$32.92/ 100ea", corrected: false, original: null });
  });

  it("按重量 / 容量的也核对：差太多就改", () => {
    expect(checkUnitPrice(550, "$5.50 / 1L", "1L").corrected).toBe(false);
    expect(checkUnitPrice(550, "$55.00 / 1L", "1L")).toMatchObject({ text: "$5.50 / 1L", corrected: true });
    expect(checkUnitPrice(450, "$0.03 / 100g", "1.5kg")).toMatchObject({ text: "$0.30 / 100g", corrected: true });
  });

  it("差得不多（一半以内）不动：店家可能按沥干重之类别的口径算", () => {
    expect(checkUnitPrice(400, "$1.20 / 100g", "400g").corrected).toBe(false); // 自己算 $1.00
  });

  it("单位对不上（7 Pack 却按 100g 计价）、读不出规格、没价格：不动", () => {
    expect(checkUnitPrice(1000, "$1.68/ 100g", "7 Pack").corrected).toBe(false);
    expect(checkUnitPrice(1000, "$1.68/ 100g", null).corrected).toBe(false);
    expect(checkUnitPrice(null, "$1,975.00 / 100EA", "60 pack")).toMatchObject({ text: "$1,975.00 / 100EA", corrected: false });
    expect(checkUnitPrice(1975, null, "60 pack")).toEqual({ text: null, corrected: false, original: null });
  });

  it("Woolworths 的 60g x 7 pack 写法也能核对", () => {
    expect(checkUnitPrice(700, "$11.67 / 100g", "60g x 7 pack")).toMatchObject({ text: "$1.67 / 100g", corrected: true });
  });

  it("单位是 1 个：$2.00 / 1EA", () => {
    expect(checkUnitPrice(1200, "$12.00 / 1EA", "6 pack")).toMatchObject({ text: "$2.00 / 1EA", corrected: true });
  });
});

describe("测试数据里的全部商品：不能误判", () => {
  it("两家的真实单价文字一个都不被改", () => {
    const all = [];
    for (const f of readdirSync(new URL("./fixtures/coles/", import.meta.url))) {
      if (f.startsWith("blocked")) continue;
      const html = fx(`coles/${f}`);
      all.push(...(f.startsWith("pdp_") ? [coles.parseProductHtml(html)] : coles.parseSearchHtml(html)));
    }
    for (const f of readdirSync(new URL("./fixtures/woolworths/", import.meta.url))) {
      if (f.includes("not_found")) continue;
      const text = fx(`woolworths/${f}`);
      all.push(...(f.startsWith("detail_") ? [ww.parseDetailJson(text)] : ww.parseSearchJson(text)));
    }
    expect(all.length).toBeGreaterThan(200);
    const checkable = all.filter((p) => {
      const u = parseUnitText(p.unit_price_text);
      const s = parseSize(p.size);
      return u && s && u.dim === s.dim;
    });
    expect(checkable.length).toBeGreaterThan(150);
    expect(all.filter((p) => checkUnitPrice(p.price_cents, p.unit_price_text, p.size).corrected)).toEqual([]);
  });
});
