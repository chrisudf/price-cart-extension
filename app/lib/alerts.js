// 到价判断状态机（docs/PLAN.md 第 4 节；逐行同 app/alerts.py）。纯函数，不碰存储、不发通知。
//
// 每个商品（listing）一个状态：above（没到价）/ hit（已经提醒过）。
// evaluate(上次状态, 本次快照, 目标价) → 新状态 + 要不要提醒。

/**
 * @typedef {object} AlertState
 * @property {"above"|"hit"} state
 * @property {number|null} last_alert_cents        上次提醒时的价格
 * @property {number|null} target_cents_at_alert   上次提醒时的目标价；目标价变了就重置
 * @property {string|null} last_alert_at           通知发出后才写
 */
export function alertState(state = "above", lastAlertCents = null, targetCentsAtAlert = null, lastAlertAt = null) {
  return Object.freeze({ state, last_alert_cents: lastAlertCents, target_cents_at_alert: targetCentsAtAlert,
    last_alert_at: lastAlertAt });
}

export const ABOVE = alertState();

/** 能参与判断的单件价：抓成功、有货、价格为正。否则 null。 */
export function usablePrice(snap) {
  if (snap.status !== "ok" || !snap.available) return null;
  if (snap.price_cents === null || snap.price_cents === undefined || snap.price_cents <= 0) return null;
  return snap.price_cents;
}

/**
 * 单件价 + 多件优惠 → [每件多少分, 要买几件（单件价时为 null）]。
 * 判断、清单、通知都用这一个规则，免得几处不一致。
 */
export function pickEffective(price, multibuyQty, multibuyUnitCents, { allowMultibuy = true } = {}) {
  if (price === null || price === undefined) return [null, null];
  if (allowMultibuy && multibuyQty && multibuyQty >= 2 && multibuyUnitCents
      && multibuyUnitCents > 0 && multibuyUnitCents < price) {
    return [multibuyUnitCents, multibuyQty];
  }
  return [price, null];
}

export function effectivePrice(snap, { allowMultibuy = true } = {}) {
  return pickEffective(usablePrice(snap), snap.multibuy_qty, snap.multibuy_unit_cents, { allowMultibuy });
}

/**
 * @returns {{new_state: AlertState, alert: null|"first"|"lower", multibuy_qty: number|null}}
 */
export function evaluate(prev, snap, targetCents, { allowMultibuy = true } = {}) {
  if (!(targetCents > 0)) throw new RangeError("目标价必须为正");
  // 用户改了目标价：之前的"已提醒"作废，按新目标价重新判断
  if (prev.state === "hit" && prev.target_cents_at_alert !== targetCents) prev = ABOVE;
  const [price, qty] = effectivePrice(snap, { allowMultibuy });
  if (price === null) return decision(prev);                 // 抓取失败 / 被拦 / 缺货 / 没价格：不提醒，状态不变
  if (price > targetCents) return decision(ABOVE);           // 没到价（或者回到目标价以上）：重置
  if (prev.state === "above") return decision(alertState("hit", price, targetCents), "first", qty);
  if (prev.last_alert_cents === null || price < prev.last_alert_cents) {
    return decision(alertState("hit", price, targetCents), "lower", qty);  // 比上次提醒时更低
  }
  return decision(prev);                                     // 已提醒过，价格没有更低
}

const decision = (newState, alert = null, multibuyQty = null) => ({ new_state: newState, alert, multibuy_qty: multibuyQty });
