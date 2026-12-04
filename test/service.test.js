// F1 / F2：页面商品 → 浮层数据、自动配对、加入清单（假 Woolworths 客户端，不联网）。
import { describe, expect, it } from "vitest";
import { BlockedError, FetchError } from "../app/lib/errors.js";
import { STALE_MS, WW_MATCH_TTL_MS, WW_MISS_TTL_MS, WW_REFRESH_MS, createService } from "../app/lib/service.js";
import { createStore, memoryArea } from "../app/lib/store.js";
import * as wwlib from "../app/lib/woolworths.js";
import { fx, nextDataOf } from "./fixtures.js";

const colesRaw = (file = "pdp_regular_1251527.html") => nextDataOf(fx(`coles/${file}`)).props.pageProps.product;
const wwRaw = (file = "detail_regular_724514.json") => JSON.parse(fx(`woolworths/${file}`));
const wwSearch = () => wwlib.parseSearchJson(fx("woolworths/search_cocobella.json"));

/** 假 Woolworths 客户端：记下调用；search / fetchProduct 的结果可替换。 */
function fakeWW() {
  const calls = [];
  const ww = {
    calls,
    searchResult: () => wwSearch(),
    detailResult: () => wwlib.parseDetail(wwRaw()),
    async search(q) { calls.push(["search", q]); return ww.searchResult(q); },
    async fetchProduct(id) { calls.push(["detail", id]); return ww.detailResult(id); },
  };
  return ww;
}

function setup() {
  const clock = { t: Date.parse("2026-11-29T00:00:00Z") };
  const area = memoryArea();
  let n = 0;
  const store = createStore({ area, now: () => clock.t, newId: () => `id${++n}` });
  const ww = fakeWW();
  const svc = createService({ store, ww, now: () => clock.t });
  return { svc, store, ww, clock, area };
}

describe("Coles 商品页", () => {
  it("不在清单：按条形码搜 Woolworths 一次，显示两家价格", async () => {
    const { svc, ww } = setup();
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(v.ok).toBe(true);
    expect(v.here).toMatchObject({ store: "coles", price_cents: 550, effective_cents: 550, source: "page" });
    expect(v.other).toMatchObject({ store: "woolworths", product_id: "724514", price_cents: 550, source: "check" });
    expect(v.cheaper).toBe("same");
    expect(v.item).toBeNull();
    expect(v.suggested_target_cents).toBe(550);
    expect(ww.calls).toEqual([["search", "9336243003166"]]);
  });

  it("同一件再看：用缓存，不再请求；缓存过期才再搜", async () => {
    const { svc, ww, clock } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(ww.calls).toHaveLength(1);
    clock.t += WW_MATCH_TTL_MS + 1;
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(ww.calls).toHaveLength(2);
  });

  it("Woolworths 没有同款：缓存 24 小时", async () => {
    const { svc, ww, clock } = setup();
    ww.searchResult = () => [];
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(v.other).toBeNull();
    expect(v.other_note).toMatch(/没有同一条形码/);
    clock.t += WW_MATCH_TTL_MS + 1;
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(ww.calls).toHaveLength(1);
    clock.t += WW_MISS_TTL_MS;
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(ww.calls).toHaveLength(2);
  });

  it("Woolworths 查不了：显示原因，不缓存失败", async () => {
    const { svc, ww } = setup();
    ww.searchResult = () => { throw new FetchError("woolworths", wwlib.NO_COOKIE_HINT); };
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(v.ok).toBe(true);
    expect(v.other).toBeNull();
    expect(v.other_note).toContain("woolworths.com.au");
    ww.searchResult = () => wwSearch();
    expect((await svc.pageProduct({ store: "coles", raw: colesRaw() })).other).not.toBeNull();
  });

  it("页面里没有条形码：不搜", async () => {
    const { svc, ww } = setup();
    const raw = { ...colesRaw(), gtin: null };
    const v = await svc.pageProduct({ store: "coles", raw });
    expect(v.other_note).toMatch(/条形码/);
    expect(ww.calls).toEqual([]);
  });

  it("多件优惠按折合价比较（Dine 猫粮：$10，2 件 $16）", async () => {
    const { svc, ww } = setup();
    ww.searchResult = () => [];
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw("pdp_multibuy_2741452.html") });
    expect(v.here).toMatchObject({ price_cents: 1000, effective_cents: 800, multibuy_qty: 2 });
    expect(v.suggested_target_cents).toBe(800);
  });

  it("页面数据坏了：返回错误，不抛", async () => {
    const { svc } = setup();
    expect(await svc.pageProduct({ store: "coles", raw: null })).toMatchObject({ ok: false });
    expect((await svc.pageProduct({ store: "coles", raw: { id: 1 } })).error).toMatch(/读不出/);
  });
});

describe("加入清单", () => {
  it("Coles 页面加入：带上按条形码配到的 Woolworths 同款，两边都记价格", async () => {
    const { svc, store, ww } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    const r = await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 450 });
    expect(r).toMatchObject({ ok: true, paired: true });
    const items = await store.listItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "Cocobella Coconut Water Straight Up 1L", target_cents: 450 });
    const ls = await store.listingsOf(items[0].id);
    expect(ls.map((l) => l.store).sort()).toEqual(["coles", "woolworths"]);
    for (const l of ls) expect((await store.latestOk(l.id)).price_cents).toBe(550);
    expect(ww.calls).toHaveLength(1); // 加入不再请求
  });

  it("加入后再看这页：显示条目和目标价；Woolworths 价格新鲜就不请求", async () => {
    const { svc, ww } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 450 });
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(v.item).toMatchObject({ target_cents: 450 });
    expect(v.other).toMatchObject({ store: "woolworths", price_cents: 550 });
    expect(ww.calls).toHaveLength(1);
  });

  it("Woolworths 价格超过 6 小时：在 Coles 页面上顺手查一次详情", async () => {
    const { svc, ww, clock, store } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 450 });
    clock.t += WW_REFRESH_MS + 1;
    ww.detailResult = () => wwlib.parseDetail({ Product: { ...wwRaw().Product, Price: 4.4 } });
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(ww.calls.at(-1)).toEqual(["detail", "724514"]);
    expect(v.other.price_cents).toBe(440);
    expect(v.cheaper).toBe("woolworths");
    const wl = await store.findListing("woolworths", "724514");
    expect((await store.snapshots(wl.id)).map((s) => s.price_cents)).toEqual([550, 440]);
  });

  it("刷新失败：仍显示旧价格，并说明原因", async () => {
    const { svc, ww, clock } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 450 });
    clock.t += STALE_MS + 1;
    ww.detailResult = () => { throw new BlockedError("woolworths", "接口返回 403"); };
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(v.other).toMatchObject({ price_cents: 550, stale: true });
    expect(v.other_note).toMatch(/暂时查不了/);
  });

  it("没先看过这页就加入：报错，不建条目", async () => {
    const { svc, store } = setup();
    expect(await svc.addItem({ store: "coles", product_id: "1", target_cents: 400 })).toMatchObject({ ok: false });
    expect(await store.listItems()).toEqual([]);
  });

  it("目标价不对、重复加入：返回错误，不抛", async () => {
    const { svc } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect((await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 0 })).error).toMatch(/目标价/);
    await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 400 });
    expect((await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 400 })).error).toMatch(/已经在清单/);
  });

  it("改目标价、移出清单", async () => {
    const { svc, store } = setup();
    await svc.pageProduct({ store: "coles", raw: colesRaw() });
    const { item_id } = await svc.addItem({ store: "coles", product_id: "1251527", target_cents: 450 });
    expect(await svc.setTarget({ item_id, target_cents: 300 })).toEqual({ ok: true });
    expect((await store.getItem(item_id)).target_cents).toBe(300);
    expect((await svc.setTarget({ item_id, target_cents: -1 })).ok).toBe(false);
    await svc.removeItem({ item_id });
    expect(await store.listItems()).toEqual([]);
  });
});

describe("Woolworths 商品页", () => {
  it("不在清单：不请求任何东西，给去 Coles 搜的链接", async () => {
    const { svc, ww } = setup();
    const v = await svc.pageProduct({ store: "woolworths", raw: wwRaw() });
    expect(v.here).toMatchObject({ store: "woolworths", price_cents: 550 });
    expect(v.other).toBeNull();
    expect(v.coles_search_url).toBe("https://www.coles.com.au/search/products?q=Cocobella%20Coconut%20Water%20Straight%20Up%201L");
    expect(ww.calls).toEqual([]);
  });

  it("标题：名称已带品牌就不重复加", async () => {
    const { svc, store } = setup();
    await svc.pageProduct({ store: "woolworths", raw: wwRaw() });
    await svc.addItem({ store: "woolworths", product_id: "724514", target_cents: 450 });
    expect((await store.listItems())[0].title).toBe("Cocobella Coconut Water Straight Up 1L");
  });

  it("加入后打开 Coles 同款页：按条形码自动归到同一条目", async () => {
    const { svc, store, ww } = setup();
    await svc.pageProduct({ store: "woolworths", raw: wwRaw() });
    const { item_id, paired } = await svc.addItem({ store: "woolworths", product_id: "724514", target_cents: 450 });
    expect(paired).toBe(false);
    const v = await svc.pageProduct({ store: "coles", raw: colesRaw() });
    expect(v.auto_paired).toBe(true);
    expect(v.item.id).toBe(item_id);
    expect((await store.listingsOf(item_id)).map((l) => l.store).sort()).toEqual(["coles", "woolworths"]);
    expect(ww.calls).toEqual([]); // Woolworths 价格是刚记的，不用查
    // 回到 Woolworths 页：显示刚在 Coles 页面看到的价格
    const back = await svc.pageProduct({ store: "woolworths", raw: wwRaw() });
    expect(back.other).toMatchObject({ store: "coles", price_cents: 550, source: "page" });
    expect(back.coles_search_url).toBeNull();
  });

  it("商品不存在的响应：返回错误", async () => {
    const { svc } = setup();
    const v = await svc.pageProduct({ store: "woolworths", raw: JSON.parse(fx("woolworths/detail_not_found.json")) });
    expect(v.ok).toBe(false);
  });
});

describe("清单页（F3）", () => {
  async function withItem(target = 450) {
    const ctx = setup();
    await ctx.svc.pageProduct({ store: "coles", raw: colesRaw() });
    const { item_id } = await ctx.svc.addItem({ store: "coles", product_id: "1251527", target_cents: target });
    return { ...ctx, item_id };
  }

  it("空清单", async () => {
    const { svc } = setup();
    expect(await svc.listView()).toEqual({ ok: true, items: [], counts: { total: 0, hit: 0, needs_visit: 0 } });
  });

  it("两家价格、Coles 在前、哪家便宜、到价标记；不发请求", async () => {
    const { svc, ww, item_id } = await withItem(550);
    const calls = ww.calls.length;
    const v = await svc.listView();
    expect(ww.calls).toHaveLength(calls);
    expect(v.items).toHaveLength(1);
    const row = v.items[0];
    expect(row).toMatchObject({ id: item_id, target_cents: 550, cheaper: "same", best_cents: 550, hit: true, coles_search_url: null });
    expect(row.sides.map((s) => s.store)).toEqual(["coles", "woolworths"]);
    expect(row.sides[0]).toMatchObject({ price_cents: 550, source: "page", needs_visit: false });
    expect(v.counts).toEqual({ total: 1, hit: 1, needs_visit: 0 });
  });

  it("没到目标价不标到价", async () => {
    const { svc } = await withItem(400);
    expect((await svc.listView()).items[0].hit).toBe(false);
  });

  it("Coles 价格超过 7 天：提示去看一下", async () => {
    const { svc, clock } = await withItem();
    clock.t += STALE_MS + 1;
    const row = (await svc.listView()).items[0];
    expect(row.sides[0]).toMatchObject({ store: "coles", stale: true, needs_visit: true });
    expect(row.sides[1]).toMatchObject({ store: "woolworths", stale: true, needs_visit: false });
  });

  it("只有 Woolworths 的条目：给去 Coles 搜的链接", async () => {
    const { svc } = setup();
    await svc.pageProduct({ store: "woolworths", raw: wwRaw() });
    await svc.addItem({ store: "woolworths", product_id: "724514", target_cents: 400 });
    const row = (await svc.listView()).items[0];
    expect(row.sides).toHaveLength(1);
    expect(row.cheaper).toBeNull();
    expect(row.coles_search_url).toContain("/search/products?q=Cocobella");
  });

  it("多件优惠开关影响比较价格和到价", async () => {
    const { svc, ww } = setup();
    ww.searchResult = () => [];
    await svc.pageProduct({ store: "coles", raw: colesRaw("pdp_multibuy_2741452.html") });
    const { item_id } = await svc.addItem({ store: "coles", product_id: "2741452", target_cents: 900 });
    expect((await svc.listView()).items[0]).toMatchObject({ best_cents: 800, hit: true });
    await svc.updateItem({ item_id, patch: { count_multibuy: false } });
    expect((await svc.listView()).items[0]).toMatchObject({ best_cents: 1000, hit: false, count_multibuy: false });
  });

  it("暂停的条目不算进到价和待看数", async () => {
    const { svc, item_id, clock } = await withItem(550);
    clock.t += STALE_MS + 1;
    await svc.updateItem({ item_id, patch: { paused: true } });
    const v = await svc.listView();
    expect(v.items[0].paused).toBe(true);
    expect(v.counts).toMatchObject({ hit: 0, needs_visit: 0 });
  });

  it("改标题：去空白；空的、太长的不收；不认识的字段忽略", async () => {
    const { svc, store, item_id } = await withItem();
    expect(await svc.updateItem({ item_id, patch: { title: "  椰子水   1L ", position: -99 } })).toEqual({ ok: true });
    const item = await store.getItem(item_id);
    expect(item.title).toBe("椰子水 1L");
    expect(item.position).not.toBe(-99);
    expect((await svc.updateItem({ item_id, patch: { title: "  " } })).error).toMatch(/不能为空/);
    expect((await svc.updateItem({ item_id, patch: { title: "x".repeat(121) } })).error).toMatch(/太长/);
    expect((await svc.updateItem({ item_id, patch: { target_cents: 0 } })).ok).toBe(false);
    expect((await svc.updateItem({ item_id: "nope", patch: { paused: true } })).error).toMatch(/不存在/);
  });
});

describe("GTIN-14 包装位变体（2026-11-29 修的 bug）", () => {
  const golden = () => ({ ...colesRaw(), id: 999001, name: "Golden Pash Fruit Drink", brand: "Golden Circle", size: "1L", gtin: "9310179006767" });
  const wwGolden = () => ({ Product: { ...wwRaw().Product, Stockcode: 7556, Name: "Golden Circle Golden Pash Fruit Drink",
    Barcode: "19310179006764", PackageSize: "1L", Price: 3, WasPrice: 3 } });

  it("Coles 页：Woolworths 的条形码多一位包装位也能配上，并提示核对规格", async () => {
    const { svc, ww } = setup();
    ww.searchResult = () => [wwlib.parseDetail(wwGolden())];
    const v = await svc.pageProduct({ store: "coles", raw: golden() });
    expect(v.other).toMatchObject({ store: "woolworths", product_id: "7556", price_cents: 300 });
    expect(v.other_note).toMatch(/包装位.*1L.*核对规格/);
    // 缓存命中时照样提示
    const again = await svc.pageProduct({ store: "coles", raw: golden() });
    expect(again.other_note).toMatch(/包装位/);
    expect(ww.calls).toHaveLength(1);
  });

  it("只记了 Coles 的条目，打开 Woolworths 的变体条形码页面也能自动归到同一条", async () => {
    const { svc, ww, store } = setup();
    ww.searchResult = () => [];
    await svc.pageProduct({ store: "coles", raw: golden() });
    const { item_id } = await svc.addItem({ store: "coles", product_id: "999001", target_cents: 250 });
    const v = await svc.pageProduct({ store: "woolworths", raw: wwGolden() });
    expect(v.auto_paired).toBe(true);
    expect((await store.listingsOf(item_id)).map((l) => l.store).sort()).toEqual(["coles", "woolworths"]);
  });

  it("旧版本缓存的“没有同款”不再生效（缓存键换了版本）", async () => {
    const { svc, ww, store } = setup();
    await store.cacheSet("wwgtin:9310179006767", null);
    ww.searchResult = () => [wwlib.parseDetail(wwGolden())];
    const v = await svc.pageProduct({ store: "coles", raw: golden() });
    expect(v.other).not.toBeNull();
  });
});

describe("单价核对（2026-11-30 Woolworths Swisse 60 片装写成 $1,975.00 / 100EA）", () => {
  it("Coles 页上显示的 Woolworths 同款：改成按规格算的单价，并保留原文", async () => {
    const { svc, ww } = setup();
    const swisse = () => ({ Product: { ...wwRaw().Product, Stockcode: 6025930, Name: "Swisse Ultiboost Calcium + D3 + K2 Tablets",
      Brand: "Swisse", PackageSize: "60 pack", Barcode: "9300000000017", Price: 19.75, WasPrice: 39.5, IsHalfPrice: true,
      CupString: "$1,975.00 / 100EA" } });
    ww.searchResult = () => [wwlib.parseDetail(swisse())];
    const raw = { ...colesRaw(), id: 1085315, name: "Ultiboost Calcium + D3 + K2", brand: "Swisse", size: "60 Pack", gtin: "9300000000017",
      pricing: { now: 19.75, was: 39.5, comparable: "$32.92/ 100ea", priceDescription: "1/2 Price" } };
    const v = await svc.pageProduct({ store: "coles", raw });
    expect(v.here).toMatchObject({ unit_price_text: "$32.92/ 100ea", unit_price_corrected: false });
    expect(v.other).toMatchObject({ unit_price_text: "$32.92 / 100EA", unit_price_corrected: true, unit_price_original: "$1,975.00 / 100EA" });
    expect(v.cheaper).toBe("same");
  });
});
