// D 组：按条形码跨店配对（同 tests/test_pairing.py）。
import { describe, expect, it } from "vitest";
import * as coles from "../app/lib/coles.js";
import { BlockedError } from "../app/lib/errors.js";
import { makeProduct } from "../app/lib/models.js";
import { MAX_CANDIDATES, findWwMatch, gtinMatch, normalizeGtin, sameProduct, validGtin14 } from "../app/lib/pairing.js";
import * as ww from "../app/lib/woolworths.js";
import { fx } from "./fixtures.js";

const cocobellaColes = () => coles.parseProductHtml(fx("coles/pdp_regular_1251527.html"));
const wwHits = () => ww.parseSearchJson(fx("woolworths/search_cocobella.json"));

/** 替身：按查询词返回预设结果（或抛异常），并记下查询了什么。 */
function fakeWW(responses) {
  const queries = [];
  return {
    queries,
    async search(keyword) {
      queries.push(keyword);
      const r = responses[keyword] ?? [];
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

describe("D3 条形码归一化", () => {
  it.each([
    ["9336243003166", "09336243003166"],
    ["9336243003166", " 9336243003166 "],
    [9336243003166, "9336243003166"],
  ])("%j ≡ %j", (a, b) => {
    expect(normalizeGtin(a)).not.toBeNull();
    expect(normalizeGtin(a)).toBe(normalizeGtin(b));
  });

  it.each([null, undefined, "", "0000000", "abc", "12345"])("%j 不能用", (v) => {
    expect(normalizeGtin(v)).toBeNull();
  });

  it("sameProduct", () => {
    const ww1l = wwHits().find((p) => p.product_id === "724514");
    expect(sameProduct(cocobellaColes(), ww1l)).toBe(true);
    const noGtin = makeProduct({ ...ww1l, gtin: null });
    expect(sameProduct(noGtin, noGtin)).toBe(false); // 两边都没条形码不能算同一件
  });
});

describe("findWwMatch", () => {
  it("D1 条形码精确命中，即使不是第一条；命中就不再按名称搜", async () => {
    const hits = wwHits();
    const shuffled = [...hits.slice(1), hits[0]];
    const fake = fakeWW({ "9336243003166": shuffled });
    const r = await findWwMatch(cocobellaColes(), fake);
    expect(r.match.product_id).toBe("724514");
    expect(r.reason).toBeNull();
    expect(fake.queries).toEqual(["9336243003166"]);
  });

  it("D4 同品牌不同规格（1L 对 1L×6）条形码不同，不配", async () => {
    const six = wwHits().filter((p) => p.product_id === "986332");
    expect(six).toHaveLength(1);
    expect(six[0].gtin).not.toBe(cocobellaColes().gtin);
    expect((await findWwMatch(cocobellaColes(), fakeWW({ "9336243003166": six }))).match).toBeNull();
  });

  it("D5 没命中：按「品牌 名称 规格」再搜，给最多 5 个候选", async () => {
    const fake = fakeWW({ "Cocobella Coconut Water Straight Up 1L": wwHits() });
    const r = await findWwMatch(cocobellaColes(), fake);
    expect(r.match).toBeNull();
    expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    expect(r.reason).toMatch(/手动/);
    expect(fake.queries).toEqual(["9336243003166", "Cocobella Coconut Water Straight Up 1L"]);
  });

  it("浮层自动配对不要候选：只发一个请求", async () => {
    const fake = fakeWW({});
    const r = await findWwMatch(cocobellaColes(), fake, { withCandidates: false });
    expect(r.match).toBeNull();
    expect(r.candidates).toEqual([]);
    expect(fake.queries).toEqual(["9336243003166"]);
  });

  it("没有条形码就不搜", async () => {
    const fake = fakeWW({});
    const r = await findWwMatch(makeProduct({ ...cocobellaColes(), gtin: null }), fake);
    expect(r.match).toBeNull();
    expect(r.reason).toMatch(/条形码/);
    expect(fake.queries).toEqual([]);
  });

  it("D6 Woolworths 被拦：不抛，返回原因", async () => {
    const fake = fakeWW({ "9336243003166": new BlockedError("woolworths", "接口返回 403") });
    const r = await findWwMatch(cocobellaColes(), fake);
    expect(r.match).toBeNull();
    expect(r.candidates).toEqual([]);
    expect(r.failed).toBe(true);
    expect(r.reason).toMatch(/暂时查不了/);
  });

  it("不是店家错误的异常照常抛出（程序 bug 不能被吞掉）", async () => {
    const fake = { search: async () => { throw new TypeError("bug"); } };
    await expect(findWwMatch(cocobellaColes(), fake)).rejects.toThrow(TypeError);
  });
});

describe("GTIN-14 包装位变体（2026-11-29 实测：Woolworths 把一些商品的条形码存成 GTIN-14）", () => {
  // Coles 页面上的条形码 → Woolworths 搜索结果里的 Barcode
  const REAL = [
    ["9310179006767", "19310179006764"], // Golden Circle Golden Pash
    ["3415581105360", "13415581105367"], // Häagen-Dazs Strawberries & Cream
    ["9300639617725", "19300639617722"], // Tasmanian Heritage Club Cheddar
  ];

  it.each(REAL)("%s ≈ %s → variant（两个方向都认）", (coles, ww) => {
    expect(gtinMatch(coles, ww)).toBe("variant");
    expect(gtinMatch(ww, coles)).toBe("variant");
  });

  it("完全一样 / 只差前导零 → exact", () => {
    expect(gtinMatch("9336243003166", "09336243003166")).toBe("exact");
  });

  it("中间 12 位不同 → 不是（Dine 7 联包 9334214038285 vs Woolworths 19334214038299）", () => {
    expect(gtinMatch("9334214038285", "19334214038299")).toBeNull();
  });

  it("校验码不对的不认作变体", () => {
    expect(gtinMatch("9310179006767", "19310179006765")).toBeNull();
    expect(gtinMatch("9310179006760", "19310179006764")).toBeNull();
  });

  it("包装位 9（称重商品）不认", () => {
    expect(validGtin14("99310179006760")).toBe(true);
    expect(gtinMatch("9310179006767", "99310179006760")).toBeNull();
  });

  it.each([null, "", "abc", "12345"])("没法用的条形码 %j → null", (v) => {
    expect(gtinMatch(v, "9310179006767")).toBeNull();
  });

  it("findWwMatch：完全一样的优先；没有时认变体，kind 标 variant", async () => {
    const coles = makeProduct({ ...cocobellaColes(), gtin: "9310179006767" });
    const variant = makeProduct({ ...wwHits()[0], product_id: "7556", gtin: "19310179006764" });
    const exact = makeProduct({ ...wwHits()[0], product_id: "1", gtin: "9310179006767" });
    expect(await findWwMatch(coles, fakeWW({ "9310179006767": [variant] }), { withCandidates: false }))
      .toMatchObject({ kind: "variant", match: { product_id: "7556" } });
    expect(await findWwMatch(coles, fakeWW({ "9310179006767": [variant, exact] })))
      .toMatchObject({ kind: "exact", match: { product_id: "1" } });
  });
});
