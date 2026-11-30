// 导出 / 导入（F6）：清单备份、换电脑、从网页版搬过来（app/export.py 导出同一种格式）。
//
// 格式（version 1）：
// {
//   "format": "price-cart-export", "version": 1, "exported_at": ISO, "source": "extension" | "webapp",
//   "items": [{ title, target_cents, paused, count_multibuy, created_at,
//     "listings": [{ store, product_id, url, name, brand, size, gtin, image_url,
//       "snapshots": [{ first_at, at, status, price_cents, was_cents, unit_price_text, on_special, promo_text,
//                       available, multibuy_qty, multibuy_unit_cents, error, source }],
//       "alert": { state, last_alert_cents, target_cents_at_alert, last_alert_at } | null }] }]
// }
//
// 不导出：邮件设置（有 key）、缓存、节流 / 熔断状态、检查记录。
// 导入文件可能是别人给的：每个字段都校验，链接只认两家店的 https 地址，不合格的条目跳过并说明原因。

import { SNAPSHOT_STATUSES } from "./models.js";
import { SNAP_KEEP_MS } from "./store.js";

export const FORMAT = "price-cart-export";
export const VERSION = 1;
export const MAX_ITEMS = 500;
export const MAX_SNAPS_PER_LISTING = 2000;

const STORE_HOSTS = { coles: ["www.coles.com.au", "coles.com.au"], woolworths: ["www.woolworths.com.au", "woolworths.com.au"] };
const IMAGE_HOSTS = ["cdn.productimages.coles.com.au", "cdn0.woolworths.media", "cdn1.woolworths.media", "assets.woolworths.com.au"];

/** 导出当前清单（按显示顺序）。 */
export async function buildExport(store, { now = Date.now } = {}) {
  const items = [];
  for (const it of await store.listItems()) {
    const listings = [];
    for (const l of await store.listingsOf(it.id)) {
      listings.push({
        store: l.store, product_id: l.product_id, url: l.url, name: l.name, brand: l.brand, size: l.size,
        gtin: l.gtin, image_url: l.image_url,
        snapshots: await store.snapshots(l.id),
        alert: await store.kvGet(`alert:${l.id}`),
      });
    }
    items.push({ title: it.title, target_cents: it.target_cents, paused: it.paused, count_multibuy: it.count_multibuy,
      created_at: it.created_at, listings });
  }
  return { format: FORMAT, version: VERSION, exported_at: new Date(now()).toISOString(), source: "extension", items };
}

export class ImportError extends Error {
  constructor(message) {
    super(message);
    this.name = "ImportError";
  }
}

const isInt = (v) => Number.isInteger(v);
const optInt = (v) => v === null || v === undefined || isInt(v);
const optStr = (v, max = 300) => v === null || v === undefined || (typeof v === "string" && v.length <= max);
const strOrNull = (v) => (v === undefined || v === null || v === "" ? null : v);
const isoOk = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));

function httpsOn(url, hosts) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && hosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function cleanSnapshot(s) {
  if (!s || typeof s !== "object") return null;
  if (!SNAPSHOT_STATUSES.includes(s.status) || !isoOk(s.at)) return null;
  for (const k of ["price_cents", "was_cents", "multibuy_qty", "multibuy_unit_cents"]) if (!optInt(s[k])) return null;
  for (const k of ["unit_price_text", "promo_text", "error"]) if (!optStr(s[k])) return null;
  return {
    first_at: isoOk(s.first_at) ? s.first_at : s.at, at: s.at, source: s.source === "page" ? "page" : "check",
    status: s.status, price_cents: s.price_cents ?? null, was_cents: s.was_cents ?? null,
    unit_price_text: strOrNull(s.unit_price_text), on_special: !!s.on_special, promo_text: strOrNull(s.promo_text),
    available: !!s.available, multibuy_qty: s.multibuy_qty ?? null, multibuy_unit_cents: s.multibuy_unit_cents ?? null,
    ...(s.error ? { error: s.error } : {}),
  };
}

function cleanAlert(a) {
  if (!a || typeof a !== "object" || !["above", "hit"].includes(a.state)) return null;
  if (!optInt(a.last_alert_cents) || !optInt(a.target_cents_at_alert)) return null;
  return { state: a.state, last_alert_cents: a.last_alert_cents ?? null, target_cents_at_alert: a.target_cents_at_alert ?? null,
    last_alert_at: isoOk(a.last_alert_at) ? a.last_alert_at : null };
}

/** 一个条目 → 干净的条目；不合格返回原因（字符串）。 */
function cleanItem(raw, nowMs) {
  if (!raw || typeof raw !== "object") return "不是对象";
  const title = typeof raw.title === "string" ? raw.title.trim().replace(/\s+/g, " ") : "";
  if (!title || title.length > 120) return "标题为空或太长";
  if (!isInt(raw.target_cents) || raw.target_cents <= 0) return "目标价不对";
  if (!Array.isArray(raw.listings) || raw.listings.length < 1 || raw.listings.length > 2) return "商品数不对（要 1–2 个）";
  const listings = [];
  for (const l of raw.listings) {
    if (!l || !STORE_HOSTS[l.store]) return "店名不对";
    if (listings.some((x) => x.store === l.store)) return "同一家店出现两次";
    if (typeof l.product_id !== "string" && !isInt(l.product_id)) return "商品 ID 不对";
    const productId = String(l.product_id);
    if (!/^\d{1,12}$/.test(productId)) return "商品 ID 不对";
    if (!httpsOn(l.url, STORE_HOSTS[l.store])) return `${l.store} 的链接不是这家店的地址`;
    if (typeof l.name !== "string" || !l.name.trim() || l.name.length > 200) return "商品名不对";
    for (const k of ["brand", "size", "gtin"]) if (!optStr(l[k], 120)) return `${k} 不对`;
    if (l.gtin && !/^\d{6,14}$/.test(l.gtin)) return "条形码不对";
    const image = l.image_url && httpsOn(l.image_url, IMAGE_HOSTS) ? l.image_url : null;
    const cutoff = nowMs - SNAP_KEEP_MS;
    let snaps = (Array.isArray(l.snapshots) ? l.snapshots : []).map(cleanSnapshot).filter(Boolean)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const last = snaps[snaps.length - 1];
    snaps = snaps.filter((s) => Date.parse(s.at) >= cutoff);
    if (!snaps.length && last) snaps = [last]; // 最新一条永远留着（同 store.recordSnapshot）
    listings.push({
      store: l.store, product_id: productId, url: l.url, name: l.name.trim(), brand: strOrNull(l.brand),
      size: strOrNull(l.size), gtin: strOrNull(l.gtin), image_url: image,
      snapshots: snaps.slice(-MAX_SNAPS_PER_LISTING), alert: cleanAlert(l.alert),
    });
  }
  return {
    title, target_cents: raw.target_cents, paused: !!raw.paused, count_multibuy: raw.count_multibuy !== false,
    created_at: isoOk(raw.created_at) ? raw.created_at : new Date(nowMs).toISOString(), listings,
  };
}

/**
 * 校验导入文件（已经 JSON.parse 过的对象）。
 * @returns {{items: object[], rejected: {title: string, reason: string}[], source: string}}
 */
export function validateImport(data, { now = Date.now } = {}) {
  if (!data || typeof data !== "object" || data.format !== FORMAT) throw new ImportError("这个文件不是 price-cart 导出的");
  if (data.version !== VERSION) {
    throw new ImportError(data.version > VERSION ? "这个文件是更新版本的 price-cart 导出的，请先升级插件" : "看不懂这个文件的版本");
  }
  if (!Array.isArray(data.items)) throw new ImportError("文件里没有清单");
  if (data.items.length > MAX_ITEMS) throw new ImportError(`条目太多了（最多 ${MAX_ITEMS} 个）`);
  const items = [];
  const rejected = [];
  for (const raw of data.items) {
    const r = cleanItem(raw, now());
    if (typeof r === "string") rejected.push({ title: String((raw && raw.title) || "（没有标题）").slice(0, 80), reason: r });
    else items.push(r);
  }
  return { items, rejected, source: data.source === "webapp" ? "webapp" : "extension" };
}
