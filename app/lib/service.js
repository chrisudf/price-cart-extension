// service worker 的业务逻辑（F1 浮层、F2 加入清单）。不碰 chrome.* API：存储和 Woolworths 客户端都注入，
// sw.js 只负责接线，所以这里能直接用 vitest 测。
//
// 底线（docs/EXTENSION_PLAN.md 第 1 节）：Coles 只读页面已有的数据，这里从不请求 Coles；
// Woolworths 只按条形码搜、查详情，走 woolworths.createClient 的节流和熔断。

import * as coles from "./coles.js";
import { pickEffective } from "./alerts.js";
import { StoreError } from "./errors.js";
import { snapshotFromProduct } from "./models.js";
import { checkUnitPrice } from "./unitprice.js";
import { findWwMatch, gtinMatch, normalizeGtin } from "./pairing.js";
import { StoreInputError } from "./store.js";
import { ImportError, buildExport, validateImport } from "./transfer.js";
import * as woolworths from "./woolworths.js";

const HOUR = 3600 * 1000;
export const WW_REFRESH_MS = 6 * HOUR;   // Coles 页面上显示的 Woolworths 价格超过这么久就顺手查一次
export const WW_MATCH_TTL_MS = 6 * HOUR; // 按条形码搜到同款：缓存这么久
export const WW_MISS_TTL_MS = 24 * HOUR; // 没有同款：缓存这么久
export const STALE_MS = 7 * 24 * HOUR;   // 超过这么久的价格在浮层上标"旧"

const STORE_NAMES = { coles: "Coles", woolworths: "Woolworths" };

/** 品牌 + 名称 + 规格；Woolworths 的名称本身已经带品牌，不重复加。 */
export function displayTitle(product) {
  const { brand, name, size } = product;
  const withBrand = brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name;
  return [withBrand, size].filter(Boolean).join(" ");
}

export function colesSearchUrl(product) {
  return `${coles.BASE}/search/products?q=${encodeURIComponent(displayTitle(product))}`;
}

const recentKey = (store, productId) => `${store}:${productId}`;

/** 一家店的价格，给浮层用：单件价、参与比较的价格（可能是多件优惠折合价）、什么时候看到的。 */
function side(store, info, snap, { countMultibuy = true, seenAt, source, now }) {
  if (!snap) return null;
  const price = snap.status === "ok" && snap.available ? snap.price_cents : null;
  const [effective, qty] = pickEffective(price, snap.multibuy_qty, snap.multibuy_unit_cents, { allowMultibuy: countMultibuy });
  // 店家的单价文字偶尔算错（Woolworths 60 片装写成 $1,975.00 / 100EA）：能核对就核对
  const unit = checkUnitPrice(snap.price_cents, snap.unit_price_text, info.size);
  return {
    store, store_name: STORE_NAMES[store], name: info.name, url: info.url, product_id: info.product_id,
    status: snap.status, available: snap.available, price_cents: snap.price_cents, was_cents: snap.was_cents,
    promo_text: snap.promo_text, unit_price_text: unit.text,
    unit_price_corrected: unit.corrected, unit_price_original: unit.original,
    effective_cents: effective, multibuy_qty: qty,
    seen_at: seenAt, source, stale: seenAt ? now - Date.parse(seenAt) > STALE_MS : false,
  };
}

function cheaper(a, b) {
  if (!a || !b || a.effective_cents === null || b.effective_cents === null) return null;
  if (a.effective_cents === b.effective_cents) return "same";
  return a.effective_cents < b.effective_cents ? a.store : b.store;
}

const errorText = (e) => (e instanceof StoreError ? e.detail : e && e.message) || String(e);

/**
 * @param {object} deps
 * @param {ReturnType<import("./store.js").createStore>} deps.store
 * @param {{search: Function, fetchProduct: Function}} deps.ww  woolworths.createClient() 的结果
 * @param {() => number} [deps.now]
 */
export function createService({ store, ww, now = Date.now }) {
  const iso = () => new Date(now()).toISOString();

  /** Coles 页面上找 Woolworths 同款：先看缓存，再按条形码搜一次。返回 {match, note}。 */
  async function wwByBarcode(product) {
    const gtin = normalizeGtin(product.gtin);
    if (gtin === null) return { match: null, note: "Coles 页面里没有条形码，没法找 Woolworths 同款" };
    // 键里带版本：2026-11-29 修了 GTIN-14 配不上的 bug，之前缓存的"没有同款"作废
    const key = `wwgtin2:${gtin}`;
    const hit = await store.cacheGet(key, WW_MATCH_TTL_MS);
    if (hit) return { match: hit.match, kind: hit.kind, at: hit.at, note: null };
    const miss = await store.cacheGet(key, WW_MISS_TTL_MS);
    if (miss === null) return { match: null, note: "Woolworths 没有同一条形码的商品" };
    const r = await findWwMatch(product, ww, { withCandidates: false });
    if (r.failed) return { match: null, note: r.reason, failed: true };
    await store.cacheSet(key, r.match ? { match: r.match, kind: r.kind, at: iso() } : null);
    return { match: r.match, kind: r.kind, at: iso(), note: r.match ? null : r.reason };
  }

  /** 已经在清单里的 Woolworths 商品：价格太旧就顺手查一次详情。 */
  async function freshWw(listing) {
    let snap = await store.latestOk(listing.id);
    if (snap && now() - Date.parse(snap.at) <= WW_REFRESH_MS) return { snap, note: null };
    try {
      const p = await ww.fetchProduct(listing.product_id);
      await store.refreshListing(listing.id, p);
      snap = await store.recordSnapshot(listing.id, snapshotFromProduct(p), "check");
      return { snap, note: null };
    } catch (e) {
      return { snap, note: `Woolworths 暂时查不了：${errorText(e)}` };
    }
  }

  /**
   * content script 报告"页面上是这件商品"。
   * @param {{store: "coles"|"woolworths", raw: object}} msg  raw：Coles 的商品对象 / Woolworths 详情接口的响应对象
   */
  async function pageProduct({ store: storeName, raw }) {
    let product;
    try {
      product = storeName === "coles" ? coles.productFromPage(raw) : woolworths.parseDetail(raw);
    } catch (e) {
      return { ok: false, error: `读不出这页的价格：${errorText(e)}` };
    }
    const t = iso();
    let found = await store.findItemFor(product, (a, b) => gtinMatch(a, b) !== null);
    let autoPaired = false;
    if (found && found.by === "gtin") {
      found = { ...found, listing: await store.attachListing(found.item.id, product) };
      autoPaired = true;
    }
    if (found) {
      await store.refreshListing(found.listing.id, product);
      await store.recordSnapshot(found.listing.id, snapshotFromProduct(product), "page");
    }
    const item = found ? found.item : null;
    const countMultibuy = item ? item.count_multibuy : true;
    const opts = (seenAt, source) => ({ countMultibuy, seenAt, source, now: now() });
    const here = side(product.store, product, snapshotFromProduct(product), opts(t, "page"));

    let other = null;
    let otherNote = null;
    let otherProduct = null;
    const otherListing = item
      ? (await store.listingsOf(item.id)).find((l) => l.store !== product.store) || null
      : null;

    if (product.store === "coles") {
      if (otherListing) {
        const { snap, note } = await freshWw(otherListing);
        other = side("woolworths", otherListing, snap, opts(snap && snap.at, snap && snap.source));
        otherNote = note;
      } else {
        const r = await wwByBarcode(product);
        otherNote = r.note;
        if (r.match) {
          otherProduct = r.match;
          other = side("woolworths", r.match, snapshotFromProduct(r.match), opts(r.at, "check"));
          if (r.kind === "variant") {
            otherNote = `Woolworths 的条形码多一位包装位，按同一件配上了${r.match.size ? `（Woolworths 规格：${r.match.size}）` : ""}，请核对规格`;
          }
        }
      }
    } else if (otherListing) {
      const snap = await store.latestOk(otherListing.id);
      other = side("coles", otherListing, snap, opts(snap && snap.at, snap && snap.source));
      if (!snap) otherNote = "还没在 Coles 页面上看到过这件的价格";
    } else {
      otherNote = "Coles 的价格要你自己打开那件商品才看得到";
    }

    await store.rememberRecent(recentKey(product.store, product.product_id), { product, otherProduct });

    return {
      ok: true,
      here,
      other,
      other_note: otherNote,
      cheaper: cheaper(here, other),
      coles_search_url: product.store === "woolworths" && !otherListing ? colesSearchUrl(product) : null,
      auto_paired: autoPaired,
      item: item && { id: item.id, title: item.title, target_cents: item.target_cents, paused: item.paused,
        count_multibuy: item.count_multibuy },
      suggested_target_cents: here.effective_cents,
    };
  }

  /** 浮层上点"加入清单"：这件商品 + 按条形码配上的 Woolworths 同款（如果有）一起建一个条目。 */
  async function addItem({ store: storeName, product_id, target_cents }) {
    const seen = await store.recall(recentKey(storeName, product_id));
    if (!seen) return { ok: false, error: "找不到这件商品，请刷新页面再试" };
    const { product, otherProduct } = seen;
    const products = [product];
    if (otherProduct && !(await store.findListing(otherProduct.store, otherProduct.product_id))) products.push(otherProduct);
    try {
      const { item, listings } = await store.addItem({ title: displayTitle(product), target_cents, products });
      for (const l of listings) {
        const p = products.find((x) => x.store === l.store);
        await store.recordSnapshot(l.id, snapshotFromProduct(p), p === product ? "page" : "check");
      }
      return { ok: true, item_id: item.id, paired: listings.length === 2 };
    } catch (e) {
      if (e instanceof StoreInputError) return { ok: false, error: e.message };
      throw e;
    }
  }

  async function setTarget({ item_id, target_cents }) {
    try {
      await store.updateItem(item_id, { target_cents });
      return { ok: true };
    } catch (e) {
      if (e instanceof StoreInputError) return { ok: false, error: e.message };
      throw e;
    }
  }

  async function removeItem({ item_id }) {
    await store.removeItem(item_id);
    return { ok: true };
  }

  /** 清单页（F3）能改的：标题、目标价、暂停、多件优惠也算到价。 */
  async function updateItem({ item_id, patch }) {
    const allowed = ["title", "target_cents", "paused", "count_multibuy"];
    const clean = {};
    for (const k of allowed) if (patch && k in patch) clean[k] = patch[k];
    if ("title" in clean) {
      clean.title = String(clean.title || "").trim().replace(/\s+/g, " ");
      if (!clean.title) return { ok: false, error: "标题不能为空" };
      if (clean.title.length > 120) return { ok: false, error: "标题太长了（最多 120 个字）" };
    }
    for (const k of ["paused", "count_multibuy"]) if (k in clean) clean[k] = !!clean[k];
    try {
      await store.updateItem(item_id, clean);
      return { ok: true };
    } catch (e) {
      if (e instanceof StoreInputError) return { ok: false, error: e.message };
      throw e;
    }
  }

  /**
   * 清单页（F3）：每个条目两家的最新价格、参与比较的价格、哪家便宜、到没到目标价。
   * 只读存储，不发任何请求。
   */
  async function listView() {
    const items = await store.listItems();
    const rows = [];
    for (const item of items) {
      const sides = [];
      for (const l of await store.listingsOf(item.id)) {
        const snap = await store.latestOk(l.id);
        const s = snap
          ? side(l.store, l, snap, { countMultibuy: item.count_multibuy, seenAt: snap.at, source: snap.source, now: now() })
          : { store: l.store, store_name: STORE_NAMES[l.store], name: l.name, url: l.url, product_id: l.product_id,
            status: null, price_cents: null, effective_cents: null, multibuy_qty: null, seen_at: null, stale: true };
        // Coles 的价格只在用户打开页面时更新：太旧就提示去看一下（Woolworths 由每日检查负责）
        s.needs_visit = l.store === "coles" && (!snap || s.stale);
        sides.push(s);
      }
      sides.sort((a, b) => (a.store === "coles" ? 0 : 1) - (b.store === "coles" ? 0 : 1));
      const priced = sides.filter((s) => s.effective_cents !== null);
      const best = priced.length ? priced.reduce((a, b) => (b.effective_cents < a.effective_cents ? b : a)) : null;
      rows.push({
        id: item.id, title: item.title, target_cents: item.target_cents, paused: item.paused,
        count_multibuy: item.count_multibuy, sides,
        cheaper: sides.length === 2 ? cheaper(sides[0], sides[1]) : null,
        best_cents: best ? best.effective_cents : null,
        best_store: best ? best.store : null,
        hit: !!best && best.effective_cents <= item.target_cents,
        coles_search_url: sides.some((s) => s.store === "coles") ? null : colesSearchUrl({ name: item.title }),
      });
    }
    return {
      ok: true,
      items: rows,
      counts: { total: rows.length, hit: rows.filter((r) => r.hit && !r.paused).length,
        needs_visit: rows.filter((r) => !r.paused && r.sides.some((s) => s.needs_visit)).length },
    };
  }

  /** 导出（F6）：整个清单，含价格历史和到价状态，不含邮件设置。 */
  async function exportData() {
    return { ok: true, data: await buildExport(store, { now }) };
  }

  /** 导入（F6）：校验 → 跳过已在清单里的 → 写入。data 是 JSON.parse 过的对象。 */
  async function importData({ data }) {
    let checked;
    try {
      checked = validateImport(data, { now });
    } catch (e) {
      if (e instanceof ImportError) return { ok: false, error: e.message };
      throw e;
    }
    const { added, skipped } = await store.importItems(checked.items);
    return { ok: true, source: checked.source, added, skipped: [...skipped, ...checked.rejected] };
  }

  return { pageProduct, addItem, setTarget, removeItem, updateItem, listView, exportData, importData };
}
