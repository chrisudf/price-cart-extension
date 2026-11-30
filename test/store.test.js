// 存储层：条目、商品、价格记录去重、自动归并、缓存（内存版 area，不碰 chrome.*）。
import { describe, expect, it } from "vitest";
import * as coles from "../app/lib/coles.js";
import { failedSnapshot, makeProduct, snapshotFromProduct } from "../app/lib/models.js";
import { gtinMatch } from "../app/lib/pairing.js";
const sameGtin = (a, b) => gtinMatch(a, b) !== null;
import { SNAP_KEEP_MS, StoreInputError, createStore, memoryArea } from "../app/lib/store.js";
import * as ww from "../app/lib/woolworths.js";
import { fx } from "./fixtures.js";

const C = () => coles.parseProductHtml(fx("coles/pdp_regular_1251527.html"));
const W = () => ww.parseDetailJson(fx("woolworths/detail_regular_724514.json"));

function setup() {
  const clock = { t: Date.parse("2026-11-29T00:00:00Z") };
  let n = 0;
  const area = memoryArea();
  const store = createStore({ area, now: () => clock.t, newId: () => `id${++n}` });
  return { store, area, clock };
}

describe("条目", () => {
  it("migrate 写版本号；数据比插件新就报错", async () => {
    const { store, area } = setup();
    await store.migrate();
    expect(area.data.schema).toBe(1);
    area.data.schema = 99;
    await expect(store.migrate()).rejects.toThrow(/升级插件/);
  });

  it("新条目放最前", async () => {
    const { store } = setup();
    await store.addItem({ title: "A", target_cents: 400, products: [C()] });
    await store.addItem({ title: "B", target_cents: 400, products: [W()] });
    expect((await store.listItems()).map((i) => i.title)).toEqual(["B", "A"]);
  });

  it("两家一起加：一个条目两个商品", async () => {
    const { store } = setup();
    const { item, listings } = await store.addItem({ title: " Cocobella 1L ", target_cents: 450, products: [C(), W()] });
    expect(item.title).toBe("Cocobella 1L");
    expect(listings.map((l) => l.store)).toEqual(["coles", "woolworths"]);
    expect((await store.listingsOf(item.id))).toHaveLength(2);
    expect(await store.findListing("woolworths", "724514")).toMatchObject({ item_id: item.id, gtin: "9336243003166" });
  });

  it.each([0, -1, 4.5, null, "400"])("目标价 %j 不收", async (t) => {
    const { store } = setup();
    await expect(store.addItem({ title: "x", target_cents: t, products: [C()] })).rejects.toThrow(StoreInputError);
  });

  it("同一件商品不能加两次", async () => {
    const { store } = setup();
    await store.addItem({ title: "x", target_cents: 400, products: [C()] });
    await expect(store.addItem({ title: "y", target_cents: 400, products: [C()] })).rejects.toThrow(/已经在清单/);
  });

  it("改目标价；不能改别的字段", async () => {
    const { store } = setup();
    const { item } = await store.addItem({ title: "x", target_cents: 400, products: [C()] });
    expect((await store.updateItem(item.id, { target_cents: 350 })).target_cents).toBe(350);
    await expect(store.updateItem(item.id, { id: "hack" })).rejects.toThrow(StoreInputError);
    await expect(store.updateItem(item.id, { target_cents: 0 })).rejects.toThrow(StoreInputError);
  });

  it("删除条目连带删除商品、价格记录和到价状态", async () => {
    const { store, area } = setup();
    const { item, listings } = await store.addItem({ title: "x", target_cents: 400, products: [C(), W()] });
    for (const l of listings) await store.recordSnapshot(l.id, snapshotFromProduct(C()), "page");
    area.data[`alert:${listings[0].id}`] = { state: "hit" };
    await store.removeItem(item.id);
    expect(await store.listItems()).toEqual([]);
    expect(Object.keys(area.data).filter((k) => k.startsWith("snap:") || k.startsWith("alert:"))).toEqual([]);
  });

  it("并发加入不会互相覆盖", async () => {
    const { store } = setup();
    await Promise.all([
      store.addItem({ title: "a", target_cents: 400, products: [C()] }),
      store.addItem({ title: "b", target_cents: 400, products: [W()] }),
    ]);
    expect(await store.listItems()).toHaveLength(2);
  });
});

describe("按条形码归到同一条", () => {
  it("另一家已有同条形码的条目 → by gtin", async () => {
    const { store } = setup();
    const { item } = await store.addItem({ title: "x", target_cents: 400, products: [W()] });
    const f = await store.findItemFor(C(), sameGtin);
    expect(f).toMatchObject({ by: "gtin", listing: null });
    expect(f.item.id).toBe(item.id);
    const l = await store.attachListing(item.id, C());
    expect((await store.findItemFor(C(), sameGtin)).by).toBe("listing");
    expect(l.store).toBe("coles");
  });

  it("没有条形码、或条形码对不上 → 不归并", async () => {
    const { store } = setup();
    await store.addItem({ title: "x", target_cents: 400, products: [W()] });
    expect(await store.findItemFor(makeProduct({ ...C(), gtin: null }), sameGtin)).toBeNull();
    expect(await store.findItemFor(makeProduct({ ...C(), gtin: "9300000000001" }), sameGtin)).toBeNull();
  });

  it("条目里已经有这家店的另一个商品 → 不自动归并", async () => {
    const { store } = setup();
    await store.addItem({ title: "x", target_cents: 400, products: [W(), makeProduct({ ...C(), product_id: "999" })] });
    expect(await store.findItemFor(C(), sameGtin)).toBeNull();
  });
});

describe("价格记录", () => {
  it("价格没变只更新最后一条的时间；变了才追加", async () => {
    const { store, clock } = setup();
    const { listings } = await store.addItem({ title: "x", target_cents: 400, products: [C()] });
    const id = listings[0].id;
    await store.recordSnapshot(id, snapshotFromProduct(C()), "page");
    clock.t += 3600e3;
    await store.recordSnapshot(id, snapshotFromProduct(C()), "page");
    let list = await store.snapshots(id);
    expect(list).toHaveLength(1);
    expect(list[0].first_at).toBe("2026-11-29T00:00:00.000Z");
    expect(list[0].at).toBe("2026-11-29T01:00:00.000Z");
    await store.recordSnapshot(id, snapshotFromProduct(makeProduct({ ...C(), price_cents: 330 })), "page");
    list = await store.snapshots(id);
    expect(list.map((r) => r.price_cents)).toEqual([550, 330]);
  });

  it("latestOk 跳过失败的记录", async () => {
    const { store } = setup();
    const { listings } = await store.addItem({ title: "x", target_cents: 400, products: [W()] });
    const id = listings[0].id;
    await store.recordSnapshot(id, snapshotFromProduct(W()), "check");
    await store.recordSnapshot(id, failedSnapshot("blocked", "403"), "check");
    expect((await store.latestOk(id)).price_cents).toBe(550);
    expect((await store.snapshots(id)).at(-1).error).toBe("403");
  });

  it("超过一年的记录删掉，但最新一条永远留着", async () => {
    const { store, clock } = setup();
    const { listings } = await store.addItem({ title: "x", target_cents: 400, products: [C()] });
    const id = listings[0].id;
    await store.recordSnapshot(id, snapshotFromProduct(C()), "page");
    clock.t += SNAP_KEEP_MS + 1;
    await store.recordSnapshot(id, snapshotFromProduct(makeProduct({ ...C(), price_cents: 330 })), "page");
    expect((await store.snapshots(id)).map((r) => r.price_cents)).toEqual([330]);
    clock.t += SNAP_KEEP_MS + 1;
    await store.recordSnapshot(id, snapshotFromProduct(makeProduct({ ...C(), price_cents: 330 })), "page");
    expect(await store.snapshots(id)).toHaveLength(1);
  });

  it("店家改名：顺手更新名称；条形码原来没有才补", async () => {
    const { store } = setup();
    const { listings } = await store.addItem({ title: "x", target_cents: 400, products: [makeProduct({ ...C(), gtin: null })] });
    const l = await store.refreshListing(listings[0].id, makeProduct({ ...C(), name: "New Name" }));
    expect(l.name).toBe("New Name");
    expect(l.gtin).toBe("9336243003166");
    const l2 = await store.refreshListing(listings[0].id, makeProduct({ ...C(), gtin: "1234567890123" }));
    expect(l2.gtin).toBe("9336243003166");
  });
});

describe("最近看到的商品、缓存", () => {
  it("recent 最多 50 个，同一个键覆盖", async () => {
    const { store, area } = setup();
    for (let i = 0; i < 60; i++) await store.rememberRecent(`k${i}`, i);
    await store.rememberRecent("k59", "again");
    expect(area.data.recent).toHaveLength(50);
    expect(await store.recall("k59")).toBe("again");
    expect(await store.recall("k0")).toBeNull();
  });

  it("缓存按时间失效；null 也能缓存", async () => {
    const { store, clock } = setup();
    await store.cacheSet("a", null);
    expect(await store.cacheGet("a", 1000)).toBeNull();
    clock.t += 1001;
    expect(await store.cacheGet("a", 1000)).toBeUndefined();
    expect(await store.cacheGet("missing", 1000)).toBeUndefined();
  });
});
