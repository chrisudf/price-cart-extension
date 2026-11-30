// B9–B12：Woolworths 解析器（同 tests/test_ww_parse.py）。
import { describe, expect, it } from "vitest";
import { BlockedError, NotFoundError, ParseError } from "../app/lib/errors.js";
import * as ww from "../app/lib/woolworths.js";
import { editJson, fx } from "./fixtures.js";

const REGULAR = "woolworths/detail_regular_724514.json";
const byId = (list) => Object.fromEntries(list.map((p) => [p.product_id, p]));

describe("详情", () => {
  it("B9 正常价", () => {
    const p = ww.parseDetailJson(fx(REGULAR));
    expect(p.store).toBe("woolworths");
    expect(p.product_id).toBe("724514");
    expect([p.brand, p.size]).toEqual(["Cocobella", "1L"]);
    expect(p.price_cents).toBe(550);
    expect(p.was_cents).toBeNull(); // WasPrice == Price
    expect(p.on_special).toBe(false);
    expect(p.promo_text).toBeNull();
    expect(p.unit_price_text).toBe("$5.50 / 1L");
    expect(p.gtin).toBe("9336243003166");
    expect(p.available).toBe(true);
    expect(p.url).toBe("https://www.woolworths.com.au/shop/productdetails/724514/cocobella-coconut-water-straight-up");
    expect(p.image_url.endsWith("/724514.jpg")).toBe(true);
  });

  it("parseDetail 接已解析的对象（content script 旁听到的响应）", () => {
    expect(ww.parseDetail(JSON.parse(fx(REGULAR)))).toEqual(ww.parseDetailJson(fx(REGULAR)));
  });

  it("B10 半价", () => {
    const p = ww.parseDetailJson(fx("woolworths/detail_half_price_6062016.json"));
    expect([p.price_cents, p.was_cents]).toEqual([135, 270]);
    expect(p.on_special).toBe(true);
    expect(p.promo_text).toBe("1/2 Price");
    expect(p.gtin).toBe("8886467114618");
  });

  it("普通特价用 HeaderTag", () => {
    const rrd = byId(ww.parseSearchJson(fx("woolworths/search_chips.json")))["781394"];
    expect([rrd.price_cents, rrd.was_cents]).toEqual([360, 600]);
    expect(rrd.on_special).toBe(true);
    expect(rrd.promo_text).toBe("Save $2.40");
  });

  it("缺货", () => {
    const p = ww.parseDetailJson(editJson(fx(REGULAR), (d) => Object.assign(d.Product, { IsAvailable: false, Price: null, WasPrice: null })));
    expect([p.available, p.price_cents, p.was_cents]).toEqual([false, null, null]);
  });

  it("B11 商品不存在", () => {
    expect(() => ww.parseDetailJson(fx("woolworths/detail_not_found.json"))).toThrow(NotFoundError);
    expect(() => ww.parseDetailJson('{"Product": null}')).toThrow(NotFoundError);
  });

  it("没有 Price 字段 → ParseError", () => {
    const text = editJson(fx(REGULAR), (d) => delete d.Product.Price);
    expect(() => ww.parseDetailJson(text)).toThrow(/Price/);
    expect(() => ww.parseDetailJson(text)).toThrow(ParseError);
  });

  it("结构不对 → ParseError", () => {
    expect(() => ww.parseDetailJson('{"Something": 1}')).toThrow(ParseError);
    expect(() => ww.parseDetailJson("not json at all")).toThrow(ParseError);
    expect(() => ww.parseDetailJson("[1]")).toThrow(ParseError);
  });

  it("Akamai 拦截页 → BlockedError", () => {
    const html = "<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY>You don't have permission</BODY></HTML>";
    expect(() => ww.parseDetailJson(html)).toThrow(BlockedError);
    expect(() => ww.parseSearchJson(html)).toThrow(BlockedError);
  });
});

describe("B12 搜索", () => {
  it("cocobella 第一条带条形码", () => {
    const hits = ww.parseSearchJson(fx("woolworths/search_cocobella.json"));
    expect(hits[0].product_id).toBe("724514");
    expect(hits[0].gtin).toBe("9336243003166");
    expect(hits.every((p) => p.store === "woolworths")).toBe(true);
  });

  it("ID 不重复", () => {
    const ids = ww.parseSearchJson(fx("woolworths/search_chips.json")).map((p) => p.product_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(20);
  });

  it("重复 ID 去重", () => {
    const base = ww.parseSearchJson(fx("woolworths/search_cocobella.json"));
    const dup = ww.parseSearchJson(editJson(fx("woolworths/search_cocobella.json"), (d) => d.Products.push(d.Products[0])));
    expect(dup).toHaveLength(base.length);
  });

  it.each(['{"Products": null, "SearchResultsCount": 0}', '{"Products": [], "SearchResultsCount": 0}'])("空结果 %s", (body) => {
    expect(ww.parseSearchJson(body)).toEqual([]);
  });

  it("没有 Products 键 → ParseError", () => {
    expect(() => ww.parseSearchJson('{"SearchResultsCount": 3}')).toThrow(/Products/);
  });
});

describe("多件优惠：MultibuyData.Price 是买 Quantity 件的总价", () => {
  it("详情", () => {
    const p = ww.parseDetailJson(fx("woolworths/detail_multibuy_793315.json"));
    expect([p.price_cents, p.multibuy_qty, p.multibuy_unit_cents]).toEqual([2300, 2, 1500]); // 单件 $23，2 for $30
    expect(p.promo_text).toBe("2 for $30.00");
    expect(p.on_special).toBe(false);
  });

  it("和店家给的折合单价对得上：10×375mL=3.75L，$15/3.75L = $4.00/1L", () => {
    const raw = JSON.parse(fx("woolworths/detail_multibuy_793315.json")).Product;
    expect(raw.CentreTag.MultibuyData.CupTag).toBe("$4.00/1L");
    const p = ww.parseDetailJson(fx("woolworths/detail_multibuy_793315.json"));
    expect(Math.round((p.multibuy_unit_cents / 100 / 3.75) * 100) / 100).toBe(4);
  });

  it("搜索结果里有的有、有的没有", () => {
    const hits = byId(ww.parseSearchJson(fx("woolworths/search_soft_drink_multibuy.json")));
    expect([hits["32731"].price_cents, hits["32731"].multibuy_qty, hits["32731"].multibuy_unit_cents]).toEqual([450, 2, 225]);
    expect([hits["140090"].multibuy_qty, hits["140090"].multibuy_unit_cents]).toEqual([null, null]);
  });

  it("每件折合四舍五入到分；没有促销文字时用总价拼", () => {
    const body = JSON.stringify({ Product: { Stockcode: 1, Name: "x", Price: 4, WasPrice: 4, IsAvailable: true,
      CentreTag: { MultibuyData: { Quantity: 3, Price: 10 } } } });
    const p = ww.parseDetailJson(body);
    expect([p.multibuy_qty, p.multibuy_unit_cents, p.promo_text]).toEqual([3, 333, "3 for $10.00"]);
  });

  it("半分向上：2 件 $0.05 → 每件 3 分", () => {
    const body = JSON.stringify({ Product: { Stockcode: 1, Name: "x", Price: 1, IsAvailable: true,
      CentreTag: { MultibuyData: { Quantity: 2, Price: 0.05 } } } });
    expect(ww.parseDetailJson(body).multibuy_unit_cents).toBe(3);
  });
});
