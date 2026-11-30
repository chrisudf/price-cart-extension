// A 组：输入识别和链接解析（同 tests/test_inputs.py）。
import { describe, expect, it } from "vitest";
import * as coles from "../app/lib/coles.js";
import { InputError, classify } from "../app/lib/inputs.js";
import * as ww from "../app/lib/woolworths.js";

const COLES = "https://www.coles.com.au/product/cocobella-coconut-water-straight-up-1l-1251527";
const WW = "https://www.woolworths.com.au/shop/productdetails/724514/cocobella-coconut-water-straight-up";

describe("链接解析", () => {
  it.each([
    COLES, `${COLES}?utm_source=app&pid=1`, `${COLES}#nutrition`, `${COLES}/`,
    "https://coles.com.au/product/cocobella-coconut-water-straight-up-1l-1251527",
    "HTTPS://WWW.COLES.COM.AU/Product/Cocobella-Coconut-Water-Straight-Up-1L-1251527",
    "https://www.coles.com.au/product/1251527",
  ])("A1/A2 Coles %s", (url) => {
    expect(coles.parseUrl(url)).toBe("1251527");
  });

  it("Coles 不带 slug 的链接在输入阶段拒绝", () => {
    expect(() => classify("https://www.coles.com.au/product/1251527")).toThrow(/不完整/);
  });

  it("slug 里有数字、小数点、撇号", () => {
    expect(coles.parseUrl("https://www.coles.com.au/product/fussy-cat-grain-free-adult-dry-cat-food-with-salmon-whitefish-and-olive-oil-2.5kg-2739960")).toBe("2739960");
    expect(coles.parseUrl("https://www.coles.com.au/product/cc's-corn-chips-taco-175g-1135480")).toBe("1135480");
  });

  it.each([
    WW, `${WW}?sortBy=Price`,
    "https://www.woolworths.com.au/shop/productdetails/724514",
    "https://www.woolworths.com.au/shop/productdetails/724514/",
    "https://woolworths.com.au/Shop/ProductDetails/724514/cocobella-coconut-water-straight-up",
  ])("A3 Woolworths %s", (url) => {
    expect(ww.parseUrl(url)).toBe("724514");
  });

  it.each([
    "https://www.coles.com.au/",
    "https://www.coles.com.au/search/products?q=cocobella",
    "https://www.coles.com.au/browse/drinks",
    "https://www.coles.com.au/product/no-digits-here",
    "https://www.woolworths.com.au/",
    "https://www.woolworths.com.au/shop/search/products?searchTerm=cocobella",
    "https://www.woolworths.com.au/shop/browse/drinks",
  ])("A4 非商品页 %s", (url) => {
    expect(coles.parseUrl(url)).toBeNull();
    expect(ww.parseUrl(url)).toBeNull();
    expect(() => classify(url)).toThrow(/不是商品页/);
  });

  it.each([
    "https://[www.coles.com.au/product/x-1251527",
    "see http://[::1/product/1 now",
    "https://www.coles.com.au]/product/x-1",
  ])("链接格式坏了 → InputError，不是别的异常：%s", (text) => {
    expect(() => classify(text)).toThrow(InputError);
    expect(() => classify(text)).toThrow(/格式不对/);
    expect(coles.parseUrl(text)).toBeNull();
    expect(ww.parseUrl(text)).toBeNull();
  });

  it("两家互不认对方的链接", () => {
    expect(coles.parseUrl(WW)).toBeNull();
    expect(ww.parseUrl(COLES)).toBeNull();
  });

  it.each([
    "https://www.aldi.com.au/product/123",
    "https://www.coles.com.au.evil.example/product/x-1251527",
    "https://www.amazon.com.au/dp/B000123",
  ])("A5 其他网站 %s", (url) => {
    expect(() => classify(url)).toThrow(/暂不支持/);
  });
});

describe("classify", () => {
  it.each([
    [`Check out Cocobella at Coles! ${COLES}?utm_source=share`, "coles", "1251527"],
    [`链接：${COLES}，快看`, "coles", "1251527"],
    [`(${WW}).`, "woolworths", "724514"],
    ["www.coles.com.au/product/cocobella-coconut-water-straight-up-1l-1251527", "coles", "1251527"],
    ["看这个 woolworths.com.au/shop/productdetails/724514", "woolworths", "724514"],
  ])("A6 从文案里抠链接：%s", (text, store, pid) => {
    const r = classify(text);
    expect(r.kind).toBe("url");
    expect([r.store, r.product_id]).toEqual([store, pid]);
    expect(r.url.startsWith("https://")).toBe(true);
  });

  it("A7 关键字去空白", () => {
    expect(classify("  dine   cat\tfood \n")).toEqual({ kind: "keyword", text: "dine cat food" });
  });

  it("带点的关键字不是链接", () => {
    expect(classify("Coca-Cola 1.25L")).toEqual({ kind: "keyword", text: "Coca-Cola 1.25L" });
  });

  it.each(["", "   ", null, undefined])("空输入 %j", (text) => {
    expect(() => classify(text)).toThrow(/请输入/);
  });

  it("关键字太长", () => {
    expect(() => classify("x".repeat(101))).toThrow(/太长/);
  });
});
