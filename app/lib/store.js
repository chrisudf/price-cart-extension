// 插件的数据都在 chrome.storage.local 里（docs/EXTENSION_PLAN.md 第 4 节）。这里只依赖一个
// "area" 接口（get / set / remove，形状和 chrome.storage.local 一样），测试时换成内存实现。
//
// 键：
//   schema                 版本号
//   items                  比价条目数组 {id, title, target_cents, paused, count_multibuy, position, created_at}
//   listings               某家店的具体商品 {id, item_id, store, product_id, url, name, brand, size, gtin, image_url}
//   snap:<listing_id>      价格记录数组（旧 → 新）；价格没变只更新最后一条的 at
//   alert:<listing_id>     到价状态（alerts.js）
//   recent                 最近在页面上看到的商品（加入清单时用），最多 RECENT_MAX 个
//   wwgtin:<gtin>          按条形码搜 Woolworths 的结果缓存

export const SCHEMA = 1;
export const SNAP_KEEP_MS = 365 * 24 * 3600 * 1000;
export const RECENT_MAX = 50;

// 这些字段一样就算"价格没变"
const SNAP_FIELDS = ["status", "price_cents", "was_cents", "unit_price_text", "on_special", "promo_text",
  "available", "multibuy_qty", "multibuy_unit_cents"];
const LISTING_META = ["url", "name", "brand", "size", "image_url"];
const ITEM_PATCHABLE = new Set(["title", "target_cents", "paused", "count_multibuy"]);

export class StoreInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreInputError";
  }
}

const iso = (ms) => new Date(ms).toISOString();

function checkTarget(cents) {
  if (!Number.isInteger(cents) || cents <= 0) throw new StoreInputError("目标价要是大于 0 的金额");
}

/**
 * @param {object} deps
 * @param {{get: Function, set: Function, remove: Function}} deps.area  chrome.storage.local 或替身
 * @param {() => number} [deps.now]
 * @param {() => string} [deps.newId]
 */
export function createStore({ area, now = Date.now, newId = () => crypto.randomUUID() }) {
  let queue = Promise.resolve();
  // 读-改-写放进同一个队列：service worker 里几个页面同时发消息时不会互相覆盖
  const tx = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  const get1 = async (key, fallback) => {
    const v = (await area.get(key))[key];
    return v === undefined ? fallback : v;
  };
  const items = () => get1("items", []);
  const listings = () => get1("listings", []);

  async function migrate() {
    return tx(async () => {
      const v = await get1("schema", 0);
      if (v > SCHEMA) throw new Error(`数据版本 ${v} 比插件新（${SCHEMA}），请升级插件`);
      if (v < 1) await area.set({ schema: 1, items: await items(), listings: await listings() });
    });
  }

  async function listItems() {
    return [...(await items())].sort((a, b) => a.position - b.position);
  }

  async function findListing(store, productId) {
    return (await listings()).find((l) => l.store === store && l.product_id === String(productId)) || null;
  }

  async function listingsOf(itemId) {
    return (await listings()).filter((l) => l.item_id === itemId);
  }

  async function getItem(itemId) {
    return (await items()).find((i) => i.id === itemId) || null;
  }

  /**
   * 页面上的商品对应清单里的哪个条目：先按 店+商品ID，再按条形码找另一家已有的条目。
   * sameGtin(a, b)：两个条形码算不算同一件（pairing.gtinMatch，认只差包装位的 GTIN-14）。
   * @returns {Promise<{item: object, listing: object|null, by: "listing"|"gtin"} | null>}
   */
  async function findItemFor(product, sameGtin) {
    const all = await listings();
    const own = all.find((l) => l.store === product.store && l.product_id === product.product_id);
    if (own) return { item: await getItem(own.item_id), listing: own, by: "listing" };
    if (!product.gtin) return null;
    const other = all.find((l) => l.store !== product.store && l.gtin && sameGtin(product.gtin, l.gtin));
    if (!other) return null;
    // 那个条目已经有这家店的另一个商品了（同条形码不同 ID 的罕见情况）：不自动归并
    if (all.some((l) => l.item_id === other.item_id && l.store === product.store)) return null;
    return { item: await getItem(other.item_id), listing: null, by: "gtin" };
  }

  const listingFrom = (itemId, p) => ({
    id: newId(), item_id: itemId, store: p.store, product_id: p.product_id, url: p.url, name: p.name,
    brand: p.brand, size: p.size, gtin: p.gtin, image_url: p.image_url,
  });

  /** 新条目放最前；products 是一家或两家的 Product（同一件商品）。 */
  async function addItem({ title, target_cents, products, count_multibuy = true }) {
    checkTarget(target_cents);
    if (!products.length) throw new StoreInputError("没有商品");
    return tx(async () => {
      const [its, ls] = [await items(), await listings()];
      for (const p of products) {
        if (ls.some((l) => l.store === p.store && l.product_id === p.product_id)) {
          throw new StoreInputError("这件商品已经在清单里了");
        }
      }
      const item = {
        id: newId(), title: (title || "").trim() || products[0].name, target_cents, paused: false,
        count_multibuy, position: its.length ? Math.min(...its.map((i) => i.position)) - 1 : 0, created_at: iso(now()),
      };
      const added = products.map((p) => listingFrom(item.id, p));
      await area.set({ items: [...its, item], listings: [...ls, ...added] });
      return { item, listings: added };
    });
  }

  /** 给已有条目补上另一家的商品（按条形码自动归到同一条）。 */
  async function attachListing(itemId, product) {
    return tx(async () => {
      const ls = await listings();
      if (!(await getItem(itemId))) throw new StoreInputError("条目不存在");
      if (ls.some((l) => l.item_id === itemId && l.store === product.store)) {
        throw new StoreInputError("这个条目已经有这家店的商品了");
      }
      if (ls.some((l) => l.store === product.store && l.product_id === product.product_id)) {
        throw new StoreInputError("这件商品已经在清单里了");
      }
      const listing = listingFrom(itemId, product);
      await area.set({ listings: [...ls, listing] });
      return listing;
    });
  }

  /** 店家改了名称 / 链接 / 图片：顺手更新；条形码原来没有才补上。 */
  async function refreshListing(listingId, product) {
    return tx(async () => {
      const ls = await listings();
      const i = ls.findIndex((l) => l.id === listingId);
      if (i < 0) return null;
      const next = { ...ls[i] };
      for (const k of LISTING_META) if (product[k]) next[k] = product[k];
      if (!next.gtin && product.gtin) next.gtin = product.gtin;
      if (LISTING_META.every((k) => next[k] === ls[i][k]) && next.gtin === ls[i].gtin) return ls[i];
      ls[i] = next;
      await area.set({ listings: ls });
      return next;
    });
  }

  /** 记一条价格。和上一条一样就只把上一条的 at 往后挪。source: "page" | "check"。 */
  async function recordSnapshot(listingId, snap, source) {
    return tx(async () => {
      const key = `snap:${listingId}`;
      const at = iso(now());
      const list = [...(await get1(key, []))];
      const last = list[list.length - 1];
      if (last && SNAP_FIELDS.every((f) => last[f] === snap[f])) {
        list[list.length - 1] = { ...last, at, source };
      } else {
        const rec = { first_at: at, at, source };
        for (const f of SNAP_FIELDS) rec[f] = snap[f];
        if (snap.error) rec.error = snap.error;
        list.push(rec);
      }
      const cutoff = now() - SNAP_KEEP_MS;
      const kept = list.filter((r, idx) => idx === list.length - 1 || Date.parse(r.at) >= cutoff);
      await area.set({ [key]: kept });
      return kept[kept.length - 1];
    });
  }

  async function snapshots(listingId) {
    return get1(`snap:${listingId}`, []);
  }

  /** 最近一次成功的价格记录（被拦 / 出错的不算）。 */
  async function latestOk(listingId) {
    const list = await snapshots(listingId);
    for (let i = list.length - 1; i >= 0; i--) if (list[i].status === "ok") return list[i];
    return null;
  }

  async function updateItem(itemId, patch) {
    for (const k of Object.keys(patch)) if (!ITEM_PATCHABLE.has(k)) throw new StoreInputError(`不能改 ${k}`);
    if ("target_cents" in patch) checkTarget(patch.target_cents);
    return tx(async () => {
      const its = await items();
      const i = its.findIndex((x) => x.id === itemId);
      if (i < 0) throw new StoreInputError("条目不存在");
      its[i] = { ...its[i], ...patch };
      await area.set({ items: its });
      return its[i];
    });
  }

  async function removeItem(itemId) {
    return tx(async () => {
      const ls = await listings();
      const gone = ls.filter((l) => l.item_id === itemId);
      await area.set({ items: (await items()).filter((i) => i.id !== itemId), listings: ls.filter((l) => l.item_id !== itemId) });
      await area.remove(gone.flatMap((l) => [`snap:${l.id}`, `alert:${l.id}`]));
    });
  }

  /** 最近在页面上看到的商品：加入清单时从这里取，不用页面再传一遍。 */
  async function rememberRecent(key, value) {
    return tx(async () => {
      const recent = (await get1("recent", [])).filter((r) => r.key !== key);
      recent.push({ key, at: now(), value });
      await area.set({ recent: recent.slice(-RECENT_MAX) });
    });
  }

  async function recall(key) {
    const hit = (await get1("recent", [])).find((r) => r.key === key);
    return hit ? hit.value : null;
  }

  async function cacheGet(key, maxAgeMs) {
    const v = await get1(key, null);
    return v && now() - v.at <= maxAgeMs ? v.value : undefined;
  }

  async function cacheSet(key, value) {
    await area.set({ [key]: { at: now(), value } });
  }

  /** 最近一条价格记录（成功失败都算）。 */
  async function latest(listingId) {
    const list = await snapshots(listingId);
    return list.length ? list[list.length - 1] : null;
  }

  // 其他小状态（到价状态 alert:<id>、店家健康 health、检查记录 runs、运行锁 run:lock）
  const kvGet = (key, fallback = null) => get1(key, fallback);
  const kvSet = (entries) => tx(() => area.set(entries));
  /** 原子地读-改-写一个键：fn(旧值) → 新值；返回新值。 */
  const kvUpdate = (key, fn, fallback = null) => tx(async () => {
    const next = await fn(await get1(key, fallback));
    await area.set({ [key]: next });
    return next;
  });

  /**
   * 导入（transfer.validateImport 校验过的条目）：已经在清单里的商品（店 + 商品 ID）跳过整个条目；
   * 导入的条目接在现有条目后面，保持文件里的顺序。价格记录和到价状态原样写入。
   * @returns {Promise<{added: string[], skipped: {title: string, reason: string}[]}>}
   */
  async function importItems(imported) {
    return tx(async () => {
      const its = await items();
      const ls = await listings();
      const taken = new Set(ls.map((l) => `${l.store}:${l.product_id}`));
      let pos = its.length ? Math.max(...its.map((i) => i.position)) : -1;
      const added = [];
      const skipped = [];
      const writes = {};
      for (const it of imported) {
        const keys = it.listings.map((l) => `${l.store}:${l.product_id}`);
        if (keys.some((k) => taken.has(k))) {
          skipped.push({ title: it.title, reason: "清单里已经有这件商品了" });
          continue;
        }
        keys.forEach((k) => taken.add(k));
        const item = { id: newId(), title: it.title, target_cents: it.target_cents, paused: it.paused,
          count_multibuy: it.count_multibuy, position: ++pos, created_at: it.created_at };
        its.push(item);
        for (const l of it.listings) {
          const listing = { id: newId(), item_id: item.id, store: l.store, product_id: l.product_id, url: l.url,
            name: l.name, brand: l.brand, size: l.size, gtin: l.gtin, image_url: l.image_url };
          ls.push(listing);
          if (l.snapshots.length) writes[`snap:${listing.id}`] = l.snapshots;
          if (l.alert) writes[`alert:${listing.id}`] = l.alert;
        }
        added.push(it.title);
      }
      if (added.length) await area.set({ ...writes, items: its, listings: ls });
      return { added, skipped };
    });
  }

  return {
    importItems,
    migrate, listItems, findListing, listingsOf, getItem, findItemFor, addItem, attachListing, refreshListing,
    recordSnapshot, snapshots, latestOk, latest, updateItem, removeItem, rememberRecent, recall, cacheGet, cacheSet,
    kvGet, kvSet, kvUpdate,
  };
}

/** 内存版 area（测试和预览用），行为和 chrome.storage.local 一致：存的是拷贝。 */
export function memoryArea(initial = {}) {
  const data = structuredClone(initial);
  const pick = (keys) => {
    if (keys === null || keys === undefined) return structuredClone(data);
    const list = Array.isArray(keys) ? keys : [keys];
    const out = {};
    for (const k of list) if (k in data) out[k] = structuredClone(data[k]);
    return out;
  };
  return {
    data,
    get: async (keys) => pick(keys),
    set: async (obj) => { Object.assign(data, structuredClone(obj)); },
    remove: async (keys) => { for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k]; },
  };
}
