// X5 / F6：导出、导入。标准文件 tests/fixtures/export/webapp_v1.json 由 Python 的 tests/test_export.py 生成，
// 这里导入同一个文件，网页版 → 插件这条路两边各测一半。
import { describe, expect, it } from "vitest";
import { createService } from "../app/lib/service.js";
import { createStore, memoryArea } from "../app/lib/store.js";
import { FORMAT, MAX_ITEMS, validateImport } from "../app/lib/transfer.js";
import * as wwlib from "../app/lib/woolworths.js";
import { fx, nextDataOf } from "./fixtures.js";

const WEBAPP = () => JSON.parse(fx("export/webapp_v1.json"));
const NOW = Date.parse("2026-11-30T06:00:00Z");

function setup(now = NOW) {
  const clock = { t: now };
  let n = 0;
  const area = memoryArea();
  const store = createStore({ area, now: () => clock.t, newId: () => `id${++n}` });
  const ww = { search: async () => wwlib.parseSearchJson(fx("woolworths/search_cocobella.json")), fetchProduct: async () => { throw new Error("不该请求"); } };
  const svc = createService({ store, ww, now: () => clock.t });
  return { store, svc, area, clock };
}

describe("从网页版导入（标准文件）", () => {
  it("条目、两家商品、价格历史、到价状态、暂停和多件优惠开关都带过来，顺序不变", async () => {
    const { svc, store } = setup();
    const r = await svc.importData({ data: WEBAPP() });
    expect(r).toMatchObject({ ok: true, source: "webapp", added: ["Cocobella 椰子水 1L", "Dine 猫粮 7x85g"], skipped: [] });
    const items = await store.listItems();
    expect(items.map((i) => i.title)).toEqual(["Cocobella 椰子水 1L", "Dine 猫粮 7x85g"]);
    expect(items[1]).toMatchObject({ paused: true, count_multibuy: false, target_cents: 900 });
    const coles = await store.findListing("coles", "1251527");
    expect((await store.snapshots(coles.id)).map((s) => [s.status, s.price_cents])).toEqual([["ok", 550], ["blocked", null], ["ok", 330]]);
    expect(await store.kvGet(`alert:${coles.id}`)).toMatchObject({ state: "hit", last_alert_cents: 330 });
    expect((await store.latestOk((await store.findListing("woolworths", "724514")).id)).price_cents).toBe(550);
  });

  it("导入后清单页能正常显示（Coles $3.30 便宜）", async () => {
    const { svc } = setup();
    await svc.importData({ data: WEBAPP() });
    const row = (await svc.listView()).items[0];
    expect(row).toMatchObject({ cheaper: "coles", best_cents: 330, hit: true });
  });

  it("导入后打开 Coles 商品页：认得是清单里的条目", async () => {
    const { svc } = setup();
    await svc.importData({ data: WEBAPP() });
    const v = await svc.pageProduct({ store: "coles", raw: nextDataOf(fx("coles/pdp_regular_1251527.html")).props.pageProps.product });
    expect(v.item).toMatchObject({ title: "Cocobella 椰子水 1L", target_cents: 400 });
  });

  it("再导入一次：全部跳过，不重复", async () => {
    const { svc, store } = setup();
    await svc.importData({ data: WEBAPP() });
    const r = await svc.importData({ data: WEBAPP() });
    expect(r.added).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toEqual(["清单里已经有这件商品了", "清单里已经有这件商品了"]);
    expect(await store.listItems()).toHaveLength(2);
  });

  it("导入的条目接在现有条目后面", async () => {
    const { svc, store } = setup();
    await svc.pageProduct({ store: "woolworths", raw: { Product: { ...JSON.parse(fx("woolworths/detail_regular_724514.json")).Product, Stockcode: 9, Barcode: "9300000000017" } } });
    await svc.addItem({ store: "woolworths", product_id: "9", target_cents: 100 });
    await svc.importData({ data: WEBAPP() });
    expect((await store.listItems()).map((i) => i.title)).toEqual(["Cocobella Coconut Water Straight Up 1L", "Cocobella 椰子水 1L", "Dine 猫粮 7x85g"]);
  });
});

describe("插件导出 → 再导入（换电脑）", () => {
  it("来回一趟数据不变；不带邮件设置、缓存、检查记录", async () => {
    const a = setup();
    await a.svc.importData({ data: WEBAPP() });
    await a.store.kvSet({ "settings:email": { api_key: "re_secret_123456789" }, runs: [{}], "pacer:woolworths": {} });
    await a.store.cacheSet("wwgtin2:1", null);
    const { data } = await a.svc.exportData();
    expect(data).toMatchObject({ format: FORMAT, version: 1, source: "extension", exported_at: "2026-11-30T06:00:00.000Z" });
    const text = JSON.stringify(data);
    for (const word of ["re_secret", "settings:email", "wwgtin", "pacer", "runs"]) expect(text).not.toContain(word);

    const b = setup();
    const r = await b.svc.importData({ data: JSON.parse(text) });
    expect(r.added).toHaveLength(2);
    const strip = async (s) => {
      const out = [];
      for (const it of await s.listItems()) {
        const ls = [];
        for (const l of await s.listingsOf(it.id)) ls.push({ ...l, id: 0, item_id: 0, snaps: await s.snapshots(l.id), alert: await s.kvGet(`alert:${l.id}`) });
        out.push({ ...it, id: 0, position: 0, ls });
      }
      return out;
    };
    expect(await strip(b.store)).toEqual(await strip(a.store));
  });
});

describe("导入校验（文件可能是别人给的）", () => {
  const withItem = (patch) => {
    const d = WEBAPP();
    d.items = [{ ...d.items[0], ...patch }];
    return d;
  };
  const withListing = (patch) => {
    const d = WEBAPP();
    d.items = [{ ...d.items[0], listings: [{ ...d.items[0].listings[0], ...patch }] }];
    return d;
  };
  const reason = (d) => validateImport(d, { now: () => NOW }).rejected[0]?.reason;

  it("不是 price-cart 的文件、版本不对、条目太多：整个拒绝", async () => {
    const { svc } = setup();
    expect((await svc.importData({ data: { hello: 1 } })).error).toMatch(/不是 price-cart 导出的/);
    expect((await svc.importData({ data: { ...WEBAPP(), version: 2 } })).error).toMatch(/升级插件/);
    expect((await svc.importData({ data: { ...WEBAPP(), items: Array(MAX_ITEMS + 1).fill({}) } })).error).toMatch(/太多/);
    expect((await svc.importData({ data: null })).ok).toBe(false);
  });

  it("链接必须是这家店的 https 地址", () => {
    expect(reason(withListing({ url: "https://evil.example/product/1" }))).toMatch(/不是这家店的地址/);
    expect(reason(withListing({ url: "http://www.coles.com.au/product/x-1" }))).toMatch(/不是这家店的地址/);
    expect(reason(withListing({ url: "javascript:alert(1)" }))).toMatch(/不是这家店的地址/);
    expect(reason(withListing({ store: "aldi" }))).toMatch(/店名/);
  });

  it("图片只认两家的图片服务器，别的去掉（不拒绝整个条目）", () => {
    const r = validateImport(withListing({ image_url: "https://tracker.example/x.png" }), { now: () => NOW });
    expect(r.items[0].listings[0].image_url).toBeNull();
  });

  it("目标价、标题、商品 ID、条形码、同一家店两次", () => {
    expect(reason(withItem({ target_cents: 0 }))).toMatch(/目标价/);
    expect(reason(withItem({ target_cents: 4.5 }))).toMatch(/目标价/);
    expect(reason(withItem({ title: "  " }))).toMatch(/标题/);
    expect(reason(withListing({ product_id: "12a" }))).toMatch(/商品 ID/);
    expect(reason(withListing({ gtin: "abc" }))).toMatch(/条形码/);
    const d = WEBAPP();
    d.items = [{ ...d.items[0], listings: [d.items[0].listings[0], d.items[0].listings[0]] }];
    expect(reason(d)).toMatch(/两次/);
  });

  it("坏掉的价格记录丢掉，其余照常；超过一年的删掉但最新一条留着", () => {
    const old = { first_at: "2024-01-01T00:00:00Z", at: "2024-01-01T00:00:00Z", status: "ok", price_cents: 100, available: true };
    const bad = { at: "nope", status: "ok" };
    const weird = { at: "2026-11-01T00:00:00Z", status: "weird" };
    let r = validateImport(withListing({ snapshots: [old, bad, weird] }), { now: () => NOW });
    expect(r.items[0].listings[0].snapshots.map((s) => s.price_cents)).toEqual([100]);
    const fresh = { ...old, first_at: "2026-11-20T00:00:00Z", at: "2026-11-20T00:00:00Z", price_cents: 200 };
    r = validateImport(withListing({ snapshots: [fresh, old] }), { now: () => NOW });
    expect(r.items[0].listings[0].snapshots.map((s) => s.price_cents)).toEqual([200]);
  });

  it("一个条目坏了不影响其他条目", async () => {
    const { svc } = setup();
    const d = WEBAPP();
    d.items[0] = { ...d.items[0], target_cents: -1 };
    const r = await svc.importData({ data: d });
    expect(r.added).toEqual(["Dine 猫粮 7x85g"]);
    expect(r.skipped).toEqual([{ title: "Cocobella 椰子水 1L", reason: "目标价不对" }]);
  });
});
