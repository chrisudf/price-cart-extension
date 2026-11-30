// B1–B8：Coles 解析器（同 tests/test_coles_parse.py），外加 content script 交来的商品对象。
import { describe, expect, it } from "vitest";
import * as coles from "../app/lib/coles.js";
import { BlockedError, NotFoundError, ParseError } from "../app/lib/errors.js";
import { editNextData, fx, nextDataOf } from "./fixtures.js";

const REGULAR = "coles/pdp_regular_1251527.html";

describe("商品页", () => {
  it("B1 正常价", () => {
    const p = coles.parseProductHtml(fx(REGULAR));
    expect(p.store).toBe("coles");
    expect(p.product_id).toBe("1251527");
    expect([p.brand, p.name, p.size]).toEqual(["Cocobella", "Coconut Water Straight Up", "1L"]);
    expect(p.price_cents).toBe(550);
    expect(p.was_cents).toBeNull();
    expect(p.on_special).toBe(false);
    expect(p.promo_text).toBeNull();
    expect(p.unit_price_text).toBe("$5.50/ 1L");
    expect(p.gtin).toBe("9336243003166");
    expect(p.available).toBe(true);
    expect(p.url).toBe("https://www.coles.com.au/product/cocobella-coconut-water-straight-up-1l-1251527");
    expect(p.image_url).toBe("https://cdn.productimages.coles.com.au/productimages/1/1251527.jpg");
  });

  it("B2 半价", () => {
    const p = coles.parseProductHtml(fx("coles/pdp_half_price_2739960.html"));
    expect([p.price_cents, p.was_cents]).toEqual([1325, 2650]);
    expect(p.on_special).toBe(true);
    expect(p.promo_text).toBe("1/2 Price");
    expect(p.gtin).toBe("9319185255008");
    expect([p.multibuy_qty, p.multibuy_unit_cents]).toEqual([null, null]);
  });

  it("B3 多件优惠：现价仍是单件价，优惠单独记", () => {
    const p = coles.parseProductHtml(fx("coles/pdp_multibuy_2741452.html"));
    expect(p.price_cents).toBe(1000);
    expect(p.was_cents).toBeNull();
    expect(p.on_special).toBe(false);
    expect(p.promo_text).toBe("Pick any 2 for $16");
    expect([p.multibuy_qty, p.multibuy_unit_cents]).toEqual([2, 800]);
    expect(p.gtin).toBe("9334214038285");
  });

  it("B4 缺货（来自搜索结果）", () => {
    const hits = Object.fromEntries(coles.parseSearchHtml(fx("coles/search_chips.html")).map((p) => [p.product_id, p]));
    expect(hits["1135480"].available).toBe(false);
    expect(hits["1135480"].price_cents).toBe(500);
  });

  it.each(["blocked_incapsula_iframe.html", "blocked_pardon_interruption.html"])("B5/B6 拦截页 %s 报被拦", (name) => {
    const html = fx(`coles/${name}`);
    expect(coles.isBlocked(html)).toBe(true);
    expect(() => coles.parseProductHtml(html)).toThrow(BlockedError);
    expect(() => coles.parseSearchHtml(html)).toThrow(BlockedError);
  });

  it("正常页面引用了 _Incapsula_Resource 也不能误判", () => {
    expect(coles.isBlocked(fx(REGULAR))).toBe(false);
  });

  it("B7 没有 pricing → ParseError", () => {
    const html = editNextData(fx(REGULAR), (d) => delete d.props.pageProps.product.pricing);
    expect(() => coles.parseProductHtml(html)).toThrow(/pricing/);
    expect(() => coles.parseProductHtml(html)).toThrow(ParseError);
  });

  it("B7 没有 pageProps → ParseError", () => {
    const html = editNextData(fx(REGULAR), (d) => delete d.props.pageProps);
    expect(() => coles.parseProductHtml(html)).toThrow(/pageProps/);
  });

  it("没有 __NEXT_DATA__ 也没有拦截标记 → ParseError", () => {
    expect(() => coles.parseProductHtml("<html><body>Something else</body></html>")).toThrow(/__NEXT_DATA__/);
  });

  it("product 为 null → NotFound", () => {
    const html = editNextData(fx(REGULAR), (d) => { d.props.pageProps.product = null; });
    expect(() => coles.parseProductHtml(html)).toThrow(NotFoundError);
  });
});

describe("content script 交来的商品对象", () => {
  it("和整页解析结果一致", () => {
    const raw = nextDataOf(fx(REGULAR)).props.pageProps.product;
    expect(coles.productFromPage(raw)).toEqual(coles.parseProductHtml(fx(REGULAR)));
  });

  it.each([null, undefined])("%j → NotFound", (raw) => {
    expect(() => coles.productFromPage(raw)).toThrow(NotFoundError);
  });

  it("不是对象、缺 id → ParseError", () => {
    expect(() => coles.toProduct("x")).toThrow(ParseError);
    expect(() => coles.toProduct({ name: "x", pricing: {} })).toThrow(/id/);
  });
});

describe("B8 搜索页（插件不抓，只用来核对链接规则）", () => {
  it("cocobella", () => {
    const hits = coles.parseSearchHtml(fx("coles/search_cocobella.html"));
    expect(hits).toHaveLength(10);
    expect(hits[0].product_id).toBe("1251527");
    expect(hits[0].price_cents).toBe(550);
    expect(hits.every((p) => p.store === "coles" && p.gtin === null)).toBe(true);
  });

  it("跳过横幅位、ID 不重复", () => {
    const html = fx("coles/search_chips.html");
    const ids = coles.parseSearchHtml(html).map((p) => p.product_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(40);
    expect(html.replaceAll(" ", "")).toContain('"_type":"SINGLE_TILE"');
  });

  it("搜索结果里 was: 0 表示没有原价", () => {
    const hits = Object.fromEntries(coles.parseSearchHtml(fx("coles/search_chips.html")).map((p) => [p.product_id, p]));
    const smiths = hits["2358275"]; // Pick any 2 for $7
    expect(smiths.was_cents).toBeNull();
    expect(smiths.on_special).toBe(false);
    expect([smiths.multibuy_qty, smiths.multibuy_unit_cents]).toEqual([2, 350]);
    const doritos = hits["4382634"];
    expect([doritos.price_cents, doritos.was_cents, doritos.promo_text]).toEqual([425, 850, "1/2 Price"]);
  });

  it("重复 ID 去重", () => {
    const html = editNextData(fx("coles/search_cocobella.html"), (d) => {
      const r = d.props.pageProps.searchResults.results;
      r.push({ ...r[0] });
    });
    expect(coles.parseSearchHtml(html)).toHaveLength(10);
  });

  it("空结果", () => {
    const html = editNextData(fx("coles/search_cocobella.html"), (d) => { d.props.pageProps.searchResults.results = []; });
    expect(coles.parseSearchHtml(html)).toEqual([]);
  });
});

describe("链接规则", () => {
  const unescape = (s) => s.replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');

  it.each(["search_chips.html", "search_cat_food.html", "search_cocobella.html"])("和 %s 里的官方链接逐个一致", (name) => {
    const html = fx(`coles/${name}`);
    const official = {};
    for (const [, h] of html.matchAll(/href="\/product\/([^"]+)"/g)) {
      official[h.split("-").pop()] = `https://www.coles.com.au/product/${unescape(h)}`;
    }
    const hits = coles.parseSearchHtml(html);
    expect(hits.length).toBeGreaterThan(0);
    for (const p of hits) expect(p.url).toBe(official[p.product_id]);
  });

  it("拼法", () => {
    expect(coles.productUrl("Red Rock Deli", "Potato Chips Party Bag Honey Soy & Chicken", "290g", 3168639))
      .toBe("https://www.coles.com.au/product/red-rock-deli-potato-chips-party-bag-honey-soy-and-chicken-290g-3168639");
    expect(coles.productUrl(null, "Bananas", null, "123")).toBe("https://www.coles.com.au/product/bananas-123");
  });

  it("canonicalUrl 去掉参数、锚点、结尾斜杠，路径小写", () => {
    expect(coles.canonicalUrl("https://coles.com.au/Product/Cocobella-1L-1251527/?pid=1#x"))
      .toBe("https://www.coles.com.au/product/cocobella-1l-1251527");
  });
});
