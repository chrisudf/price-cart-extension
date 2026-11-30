// F4 / F5：每日检查和到价通知（假 Woolworths 客户端、假通知，不联网）。
import { describe, expect, it } from "vitest";
import { HEALTH_ROUNDS, LOCK_MS, RunInProgress, alertNotification, nextDailyAt, runCheck } from "../app/lib/check.js";
import { BlockedError, FetchError, NotFoundError } from "../app/lib/errors.js";
import { createService } from "../app/lib/service.js";
import { createStore, memoryArea } from "../app/lib/store.js";
import * as wwlib from "../app/lib/woolworths.js";
import { fx, nextDataOf } from "./fixtures.js";

const colesRaw = (file = "pdp_regular_1251527.html") => nextDataOf(fx(`coles/${file}`)).props.pageProps.product;
const wwRaw = () => JSON.parse(fx("woolworths/detail_regular_724514.json"));
const wwAt = (price) => wwlib.parseDetail({ Product: { ...wwRaw().Product, Price: price, WasPrice: price } });

function setup() {
  const clock = { t: Date.parse("2026-11-29T02:00:00Z") };
  const area = memoryArea();
  let n = 0;
  const store = createStore({ area, now: () => clock.t, newId: () => `id${++n}` });
  const ww = {
    calls: [],
    price: 5.5,
    fail: null,
    async search() { return wwlib.parseSearchJson(fx("woolworths/search_cocobella.json")); },
    async fetchProduct(id) {
      ww.calls.push(id);
      if (ww.fail) throw ww.fail();
      return wwAt(ww.price);
    },
  };
  const sent = [];
  const notifier = { ok: true, notify: async (n) => { sent.push(n); return notifier.ok; } };
  const svc = createService({ store, ww, now: () => clock.t });
  const run = (extra = {}) => runCheck({ store, ww, notify: notifier.notify, now: () => clock.t, ...extra });
  return { store, ww, sent, notifier, svc, run, clock, area };
}

/** Coles 页面上加入 Cocobella（两家都记上），目标价 target。 */
async function addCocobella(ctx, target) {
  await ctx.svc.pageProduct({ store: "coles", raw: colesRaw() });
  const r = await ctx.svc.addItem({ store: "coles", product_id: "1251527", target_cents: target });
  ctx.ww.calls.length = 0;
  return r.item_id;
}

describe("每日检查", () => {
  it("只查 Woolworths，不碰 Coles；记一条 check 价格", async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    ctx.ww.price = 4.4;
    const r = await ctx.run();
    expect(ctx.ww.calls).toEqual(["724514"]);
    expect(r).toMatchObject({ checked: 1, failed: 0, triggered: 0, notified: false });
    const wl = await ctx.store.findListing("woolworths", "724514");
    expect((await ctx.store.latest(wl.id))).toMatchObject({ price_cents: 440, source: "check" });
    expect(ctx.sent).toEqual([]);
  });

  it("到价：一条通知，写最便宜的那家；下一轮同价不再通知；又降了再通知", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    expect((await ctx.run()).notified).toBe(true);
    expect(ctx.sent).toHaveLength(1);
    expect(ctx.sent[0].title).toBe("price-cart：Cocobella Coconut Water Straight Up 1L 到价了");
    expect(ctx.sent[0].message).toBe("Cocobella Coconut Water Straight Up 1L：Woolworths $4.40（目标 $5.00）");
    await ctx.run();
    expect(ctx.sent).toHaveLength(1);
    ctx.ww.price = 4;
    await ctx.run();
    expect(ctx.sent).toHaveLength(2);
    expect(ctx.sent[1].message).toContain("又降了");
  });

  it("两家都到价：只通知一次，下一轮两家都不再通知", async () => {
    const ctx = setup();
    await addCocobella(ctx, 600); // Coles $5.50 和 Woolworths $5.50 都 ≤ $6
    await ctx.run();
    await ctx.run();
    expect(ctx.sent).toHaveLength(1);
  });

  it("Coles 用页面上看到的价格判断（插件不请求 Coles）", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 9;
    await ctx.svc.pageProduct({ store: "coles", raw: { ...colesRaw(), pricing: { ...colesRaw().pricing, now: 3.3 } } });
    await ctx.run();
    expect(ctx.sent[0].message).toContain("Coles $3.30");
  });

  it("通知没发出去：不记已提醒，下一轮重发", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    ctx.notifier.ok = false;
    expect((await ctx.run()).notified).toBe(false);
    ctx.notifier.ok = true;
    await ctx.run();
    expect(ctx.sent).toHaveLength(2);
    expect(ctx.sent[1].message).toContain("$4.40");
  });

  it("暂停的条目不查、不通知", async () => {
    const ctx = setup();
    const id = await addCocobella(ctx, 600);
    await ctx.svc.updateItem({ item_id: id, patch: { paused: true } });
    await ctx.run();
    expect(ctx.ww.calls).toEqual([]);
    expect(ctx.sent).toEqual([]);
  });

  it("多件优惠：按折合价判断，通知写明买几件", async () => {
    const ctx = setup();
    await addCocobella(ctx, 400);
    ctx.ww.fetchProduct = async () => wwlib.parseDetail({ Product: { ...wwRaw().Product, Price: 5.5, WasPrice: 5.5,
      CentreTag: { MultibuyData: { Quantity: 2, Price: 7 } } } });
    await ctx.run();
    expect(ctx.sent[0].message).toContain("Woolworths 买满 2 件每件 $3.50");
  });

  it("商品下架（404）：记 not_found，不算店家失败", async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    ctx.ww.fail = () => new NotFoundError("woolworths", "商品不存在或已下架");
    const r = await ctx.run();
    expect(r).toMatchObject({ checked: 1, failed: 0 });
    const wl = await ctx.store.findListing("woolworths", "724514");
    expect((await ctx.store.latest(wl.id)).status).toBe("not_found");
  });

  it("被拦：这一轮不再请求后面的 Woolworths 商品", async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    await ctx.svc.pageProduct({ store: "woolworths", raw: { Product: { ...wwRaw().Product, Stockcode: 2, Barcode: "9300000000017" } } });
    await ctx.svc.addItem({ store: "woolworths", product_id: "2", target_cents: 300 });
    ctx.ww.calls.length = 0;
    ctx.ww.fail = () => new BlockedError("woolworths", "接口返回 403");
    const r = await ctx.run();
    expect(ctx.ww.calls).toHaveLength(1);
    expect(r).toMatchObject({ blocked: true, failed: 1 });
  });

  it(`Woolworths 连续 ${HEALTH_ROUNDS} 轮查不了：通知一次；恢复后重置`, async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    ctx.ww.fail = () => new FetchError("woolworths", wwlib.NO_COOKIE_HINT);
    await ctx.run();
    expect(ctx.sent).toEqual([]);
    await ctx.run();
    await ctx.run();
    expect(ctx.sent).toHaveLength(1);
    expect(ctx.sent[0].title).toMatch(/Woolworths 暂时查不了/);
    expect(ctx.sent[0].message).toContain("woolworths.com.au");
    ctx.ww.fail = null;
    await ctx.run();
    expect((await ctx.store.kvGet("health")).woolworths).toMatchObject({ consecutive_failures: 0, notified: false });
    ctx.ww.fail = () => new FetchError("woolworths", "x");
    await ctx.run();
    await ctx.run();
    expect(ctx.sent).toHaveLength(2);
  });

  it("没有 Woolworths 商品的轮次不算健康失败", async () => {
    const ctx = setup();
    ctx.ww.search = async () => [];
    await ctx.svc.pageProduct({ store: "coles", raw: colesRaw() });
    await ctx.svc.addItem({ store: "coles", product_id: "1251527", target_cents: 300 });
    await ctx.run();
    await ctx.run();
    expect(await ctx.store.kvGet("health")).toBeNull();
  });

  it("运行锁：上一轮没结束不能再开；超过 30 分钟的锁算失效；跑完释放", async () => {
    const ctx = setup();
    await ctx.store.kvSet({ "run:lock": { at: ctx.clock.t } });
    await expect(ctx.run()).rejects.toThrow(RunInProgress);
    ctx.clock.t += LOCK_MS;
    await ctx.run();
    expect(await ctx.store.kvGet("run:lock")).toBeNull();
  });

  it("出意外也释放锁、记一条带错误的检查记录", async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    ctx.ww.fail = () => new TypeError("bug");
    await expect(ctx.run()).rejects.toThrow(TypeError);
    expect(await ctx.store.kvGet("run:lock")).toBeNull();
    expect((await ctx.store.kvGet("runs")).at(-1).error).toBe("bug");
  });

  it("检查记录最多留 30 条", async () => {
    const ctx = setup();
    for (let i = 0; i < 35; i++) await ctx.run({ reason: "alarm" });
    const runs = await ctx.store.kvGet("runs");
    expect(runs).toHaveLength(30);
    expect(runs[0]).toMatchObject({ reason: "alarm", checked: 0 });
  });
});

describe("通知文案和时间", () => {
  it("多件到价：标题写件数，最便宜的在前（由调用方排好）", () => {
    const n = alertNotification([
      { item: { title: "A", target_cents: 500 }, listing: { store: "coles" }, kind: "first", price: 300, qty: null },
      { item: { title: "B", target_cents: 900 }, listing: { store: "woolworths" }, kind: "lower", price: 800, qty: 2 },
    ]);
    expect(n.title).toBe("price-cart：2 件到价");
    expect(n.message).toBe("A：Coles $3.00（目标 $5.00）\nB：Woolworths 买满 2 件每件 $8.00（目标 $9.00，又降了）");
  });

  it("下一次每日检查：今天 12 点没过就今天，过了就明天", () => {
    const at = (h, m = 0) => new Date(2026, 10, 29, h, m).getTime();
    expect(nextDailyAt(at(9))).toBe(at(12));
    expect(nextDailyAt(at(12))).toBe(new Date(2026, 10, 30, 12).getTime());
    expect(nextDailyAt(at(13))).toBe(new Date(2026, 10, 30, 12).getTime());
  });
});

describe("邮件提醒", () => {
  function withEmail(ctx, result) {
    const mails = [];
    const sendEmail = async (email, key) => { mails.push({ email, key }); return typeof result === "function" ? result() : result; };
    return { mails, run: () => ctx.run({ sendEmail }) };
  }

  it("到价：系统通知和邮件一起发，邮件带幂等键", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    const { mails, run } = withEmail(ctx, { ok: true });
    const r = await run();
    expect(r).toMatchObject({ notified: true, emailed: true, email_error: null });
    expect(mails).toHaveLength(1);
    expect(mails[0].email.subject).toBe(ctx.sent[0].title);
    expect(mails[0].email.text).toContain("Woolworths $4.40");
    expect(mails[0].key).toMatch(/^price-cart-alert-/);
  });

  it("系统通知没出来、邮件发出去了：算已提醒，下一轮不重发", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    ctx.notifier.ok = false;
    const { mails, run } = withEmail(ctx, { ok: true });
    await run();
    await run();
    expect(mails).toHaveLength(1);
  });

  it("邮件失败、系统通知成功：算已提醒，记下邮件错误", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    const { mails, run } = withEmail(ctx, { ok: false, error: "Resend 不认这个 API key" });
    const r = await run();
    expect(r).toMatchObject({ notified: true, emailed: false, email_error: "Resend 不认这个 API key" });
    await run();
    expect(mails).toHaveLength(1);
  });

  it("两个都没发出去：下一轮重发", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    ctx.notifier.ok = false;
    const { mails, run } = withEmail(ctx, { ok: false, error: "x" });
    await run();
    await run();
    expect(mails).toHaveLength(2);
  });

  it("邮件没打开（返回 null）：只看系统通知", async () => {
    const ctx = setup();
    await addCocobella(ctx, 500);
    ctx.ww.price = 4.4;
    const { run } = withEmail(ctx, null);
    expect(await run()).toMatchObject({ notified: true, emailed: null });
  });

  it("没到价不发邮件", async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    const { mails, run } = withEmail(ctx, { ok: true });
    await run();
    expect(mails).toEqual([]);
  });

  it("Woolworths 连续查不了：也发邮件", async () => {
    const ctx = setup();
    await addCocobella(ctx, 300);
    ctx.ww.fail = () => new FetchError("woolworths", "x");
    const { mails, run } = withEmail(ctx, { ok: true });
    await run();
    await run();
    expect(mails).toHaveLength(1);
    expect(mails[0].email.subject).toMatch(/Woolworths 暂时查不了/);
    expect(mails[0].key).toMatch(/^price-cart-health-/);
  });
});
