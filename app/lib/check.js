// 每日检查（F4）和到价通知（F5）。规则同 docs/PLAN.md 第 4 节和 app/check.py，按插件的情况改了几处：
//
// - 只查 Woolworths（详情接口，走客户端的节流和熔断）；Coles 从不请求，用用户在页面上看到的最新价格判断。
// - 一轮最多一条汇总通知（打开了邮件提醒的话同时发一封邮件）；有一个发出去了才记"已提醒"，都没发出去下一轮重来。
// - Woolworths 连续 2 轮一个都没查成功 → 一条"Woolworths 暂时查不了"通知，只发一次，恢复后重置。
// - 运行锁：上一轮还没结束（30 分钟内开始的）就不再开一轮。
// - 暂停的条目不查、不提醒。
//
// 不碰 chrome.* API：store、ww 客户端、notify、sendEmail 都注入。

import { ABOVE, evaluate } from "./alerts.js";
import { BlockedError, NotFoundError, StoreError } from "./errors.js";
import { failedSnapshot, snapshotFromProduct } from "./models.js";
import { alertEmail, plainEmail } from "./email.js";
import { fmt } from "./money.js";

export const LOCK_MS = 30 * 60 * 1000;
export const HEALTH_ROUNDS = 2;
export const RUNS_KEEP = 30;
const STORE_NAMES = { coles: "Coles", woolworths: "Woolworths" };

export class RunInProgress extends Error {
  constructor() {
    super("已经有一轮检查在跑了");
    this.name = "RunInProgress";
  }
}

/**
 * @param {object} deps
 * @param {ReturnType<import("./store.js").createStore>} deps.store
 * @param {{fetchProduct: Function}} deps.ww
 * @param {(n: {id: string, title: string, message: string}) => Promise<boolean>} deps.notify  发出去了返回 true
 * @param {(email: {subject: string, text: string, html: string}, idempotencyKey: string) => Promise<{ok: boolean, error?: string} | null>} [deps.sendEmail]
 *        邮件提醒；没打开时返回 null。系统通知和邮件**有一个发出去**就算已提醒
 * @param {() => number} [deps.now]
 * @param {string} [deps.reason]  "alarm" | "manual"
 */
export async function runCheck({ store, ww, notify, sendEmail = null, now = Date.now, reason = "manual" }) {
  const iso = () => new Date(now()).toISOString();

  /** 系统通知 + 邮件（打开了的话）。返回有没有至少一个发出去。 */
  async function deliver(notification, email, key) {
    const shown = await notify(notification);
    let emailed = null;
    let emailError = null;
    const r = sendEmail ? await sendEmail(email, key) : null;
    if (r) {
      emailed = !!r.ok;
      if (!r.ok) emailError = r.error || "没发出去";
    }
    return { shown, emailed, emailError, delivered: shown || emailed === true };
  }
  let acquired = false;
  await store.kvUpdate("run:lock", (lock) => {
    if (lock && now() - lock.at < LOCK_MS) return lock;
    acquired = true;
    return { at: now() };
  });
  if (!acquired) throw new RunInProgress();

  const run = { started_at: iso(), reason, checked: 0, failed: 0, blocked: false, triggered: 0, notified: false, emailed: null, email_error: null, error: null };
  try {
    const items = (await store.listItems()).filter((i) => !i.paused);

    // 1. 查 Woolworths
    let wwTried = 0;
    let wwOk = 0;
    let wwError = null;
    for (const item of items) {
      for (const l of await store.listingsOf(item.id)) {
        if (l.store !== "woolworths") continue;
        if (run.blocked) break; // 被拦了：这一轮不再请求，没轮到的不记
        wwTried++;
        try {
          const p = await ww.fetchProduct(l.product_id);
          await store.refreshListing(l.id, p);
          await store.recordSnapshot(l.id, snapshotFromProduct(p), "check");
          wwOk++;
          run.checked++;
        } catch (e) {
          if (!(e instanceof StoreError)) throw e;
          const status = e instanceof BlockedError ? "blocked" : e instanceof NotFoundError ? "not_found" : "error";
          await store.recordSnapshot(l.id, failedSnapshot(status, e.detail), "check");
          if (status === "not_found") { run.checked++; continue; } // 商品的问题，不是店家的问题
          run.failed++;
          wwError = e.detail;
          if (status === "blocked") run.blocked = true;
        }
      }
    }

    // 2. 判断到价：每个条目里每家的最新价格（Coles 是用户在页面上看到的）
    const hits = [];
    const nextStates = {};
    for (const item of items) {
      let best = null;
      const keys = [];
      for (const l of await store.listingsOf(item.id)) {
        const snap = await store.latest(l.id);
        if (!snap) continue;
        const prev = (await store.kvGet(`alert:${l.id}`)) || ABOVE;
        const d = evaluate(prev, snap, item.target_cents, { allowMultibuy: item.count_multibuy });
        nextStates[`alert:${l.id}`] = d.new_state;
        if (d.alert) {
          keys.push(`alert:${l.id}`);
          const hit = { item, listing: l, kind: d.alert, price: d.new_state.last_alert_cents, qty: d.multibuy_qty };
          if (!best || hit.price < best.price) best = hit;
        }
      }
      // 同一条目两家都到价：通知里只写最便宜的那家，两家都记"已提醒"
      if (best) hits.push({ ...best, keys });
    }
    run.triggered = hits.length;

    // 3. 发通知（和邮件）；有一个发出去了才记"已提醒"
    const notifiedKeys = new Set();
    if (hits.length) {
      hits.sort((a, b) => a.price - b.price);
      const n = alertNotification(hits);
      const d = await deliver(n, alertEmail(hits, n), `price-cart-alert-${run.started_at}`);
      Object.assign(run, { notified: d.shown, emailed: d.emailed, email_error: d.emailError });
      if (d.delivered) {
        for (const h of hits) for (const k of h.keys) notifiedKeys.add(k);
      }
    }
    // 到价但没发出去的：保持原状态（下一轮重来）；其余（重置、没变）照常写
    const writes = {};
    for (const [key, state] of Object.entries(nextStates)) {
      if (state.state === "hit" && !notifiedKeys.has(key)) {
        const prev = (await store.kvGet(key)) || ABOVE;
        const sameHit = prev.state === "hit" && prev.last_alert_cents === state.last_alert_cents
          && prev.target_cents_at_alert === state.target_cents_at_alert;
        if (!sameHit) continue;
      }
      writes[key] = notifiedKeys.has(key) ? { ...state, last_alert_at: iso() } : state;
    }
    if (Object.keys(writes).length) await store.kvSet(writes);

    // 4. 店家健康：这一轮请求过 Woolworths、却一个都没成功，算一轮失败
    if (wwTried) {
      const health = await store.kvUpdate("health", (h) => {
        const ww0 = (h && h.woolworths) || { consecutive_failures: 0, last_ok_at: null, notified: false };
        const next = wwOk
          ? { consecutive_failures: 0, last_ok_at: iso(), notified: false }
          : { ...ww0, consecutive_failures: ww0.consecutive_failures + 1 };
        return { ...(h || {}), woolworths: next };
      }, {});
      const w = health.woolworths;
      if (!wwOk && w.consecutive_failures >= HEALTH_ROUNDS && !w.notified) {
        const n = { id: "price-cart-health", title: "price-cart：Woolworths 暂时查不了",
          message: `连续 ${w.consecutive_failures} 轮没查成功：${wwError}` };
        const d = await deliver(n, plainEmail(n.title, n.message), `price-cart-health-${run.started_at}`);
        if (d.emailError && !run.email_error) run.email_error = d.emailError;
        if (d.delivered) await store.kvUpdate("health", (h) => ({ ...h, woolworths: { ...h.woolworths, notified: true } }), {});
      }
    }
  } catch (e) {
    run.error = String((e && e.message) || e);
    throw e;
  } finally {
    run.finished_at = iso();
    await store.kvUpdate("runs", (runs) => [...(runs || []), run].slice(-RUNS_KEEP), []);
    await store.kvSet({ "run:lock": null });
  }
  return run;
}

/** 一轮一条汇总通知：最划算的在前。 */
export function alertNotification(hits) {
  const line = (h) => {
    const each = h.qty ? `买满 ${h.qty} 件每件 ${fmt(h.price)}` : fmt(h.price);
    const lower = h.kind === "lower" ? "，又降了" : "";
    return `${h.item.title}：${STORE_NAMES[h.listing.store]} ${each}（目标 ${fmt(h.item.target_cents)}${lower}）`;
  };
  return {
    id: "price-cart-alert",
    title: hits.length === 1 ? `price-cart：${hits[0].item.title} 到价了` : `price-cart：${hits.length} 件到价`,
    message: hits.map(line).join("\n"),
  };
}

/** 下一次每日检查的时间：今天或明天的 hour:00（本地时间）。 */
export function nextDailyAt(nowMs, hour = 12) {
  const d = new Date(nowMs);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  return d.getTime();
}
