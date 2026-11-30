// 两家店解析出来的统一结构，以及一次抓价的记录（同 app/models.py）。金额都是整数分。
// 字段名用 snake_case，和 Python 版、以及 chrome.storage 里存的结构一致。

export const SNAPSHOT_STATUSES = Object.freeze(["ok", "blocked", "not_found", "error"]);

/**
 * @typedef {object} Product  某家店的一个具体商品在某一刻的样子
 * @property {"coles"|"woolworths"} store
 * @property {string} product_id      Coles 商品 ID / Woolworths stockcode
 * @property {string} name
 * @property {string|null} brand
 * @property {string|null} size
 * @property {string} url
 * @property {string|null} gtin       条形码；Coles 搜索结果里没有
 * @property {number|null} price_cents
 * @property {number|null} was_cents  原价；只在确实高于现价时才有值
 * @property {string|null} unit_price_text
 * @property {boolean} on_special     现价确实低于原价（多件优惠不算）
 * @property {string|null} promo_text
 * @property {boolean} available
 * @property {number|null} multibuy_qty
 * @property {number|null} multibuy_unit_cents
 * @property {string|null} image_url
 */

/** 补齐可选字段并冻结。 */
export function makeProduct(fields) {
  return Object.freeze({ multibuy_qty: null, multibuy_unit_cents: null, image_url: null, ...fields });
}

/**
 * 某个商品一次抓价（或在页面上看到一次）的结果。失败也记一条（status ≠ ok）。
 * @returns {Readonly<object>}
 */
export function makeSnapshot(status, fields = {}) {
  if (!SNAPSHOT_STATUSES.includes(status)) throw new RangeError(`未知的快照状态：${status}`);
  return Object.freeze({
    status, price_cents: null, was_cents: null, unit_price_text: null, on_special: false,
    promo_text: null, available: false, multibuy_qty: null, multibuy_unit_cents: null, error: null,
    ...fields,
  });
}

export function snapshotFromProduct(p) {
  return makeSnapshot("ok", {
    price_cents: p.price_cents, was_cents: p.was_cents, unit_price_text: p.unit_price_text,
    on_special: p.on_special, promo_text: p.promo_text, available: p.available,
    multibuy_qty: p.multibuy_qty, multibuy_unit_cents: p.multibuy_unit_cents,
  });
}

export function failedSnapshot(status, error) {
  if (status === "ok") throw new RangeError("失败的快照不能是 ok");
  return makeSnapshot(status, { error });
}
