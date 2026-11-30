// 跨店配对：同一件商品在两家的条形码相同（同 app/pairing.py）。
//
// - Coles → Woolworths：Woolworths 能按条形码搜，一次请求就能精确配上。
// - Woolworths → Coles：插件不请求 Coles；用户打开 Coles 商品页时，按条形码自动归到同一条目。

import { StoreError } from "./errors.js";

export const MAX_CANDIDATES = 5;

/** 去掉非数字和前导零：GTIN-13 "9336243003166" 和 GTIN-14 "09336243003166" 是同一个。 */
export function normalizeGtin(value) {
  const digits = String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return digits.length >= 6 ? digits : null;
}

/** GTIN 校验码对不对（补齐到 14 位后算；GTIN-8/12/13 前面补 0 不影响校验码）。 */
export function validGtin14(digits14) {
  if (!/^\d{14}$/.test(digits14)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(digits14[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(digits14[13]);
}

/**
 * 两个条形码是不是同一件商品：
 * - "exact"：去掉前导零后完全一样；
 * - "variant"：一个是另一个加了包装位的 GTIN-14（2026-11-29 实测：Coles 9310179006767，
 *   Woolworths 存成 19310179006764——前面多一位 "1"、校验码重算，中间 12 位一样）。两个校验码都要对，
 *   包装位只认 0–8（9 是称重商品）。
 * - null：不是。
 */
export function gtinMatch(a, b) {
  const na = normalizeGtin(a);
  const nb = normalizeGtin(b);
  if (na === null || nb === null) return null;
  if (na === nb) return "exact";
  const pa = String(a).replace(/\D/g, "").padStart(14, "0");
  const pb = String(b).replace(/\D/g, "").padStart(14, "0");
  if (!validGtin14(pa) || !validGtin14(pb)) return null;
  if (pa[0] === "9" || pb[0] === "9") return null;
  return pa.slice(1, 13) === pb.slice(1, 13) ? "variant" : null;
}

export function sameProduct(a, b) {
  return gtinMatch(a.gtin, b.gtin) !== null;
}

/**
 * 拿 Coles 商品的条形码去 Woolworths 搜。ww 是 woolworths.createClient() 的结果（或有 search() 的替身）。
 * 先认完全一样的条形码，再认只差包装位的（kind: "variant"，浮层上提示核对规格）。
 *
 * withCandidates：条形码没命中时，再按「品牌 名称 规格」搜一次，给最多 5 个候选让人挑（多一个请求，
 * 浮层自动配对时不用，用户点"找相近的"时才用）。
 * Woolworths 暂时查不了（被拦、网络错误）时不抛，返回原因，先只记 Coles。
 *
 * @returns {Promise<{match: object|null, kind: "exact"|"variant"|null, candidates: object[], reason: string|null, failed: boolean}>}
 */
export async function findWwMatch(colesProduct, ww, { withCandidates = true } = {}) {
  if (normalizeGtin(colesProduct.gtin) === null) return result({ reason: "Coles 商品页里没有条形码，没法自动配对" });
  try {
    const hits = await ww.search(colesProduct.gtin);
    for (const kind of ["exact", "variant"]) {
      const hit = hits.find((h) => gtinMatch(colesProduct.gtin, h.gtin) === kind);
      if (hit) return result({ match: hit, kind });
    }
    if (!withCandidates) return result({ reason: "Woolworths 没有同一条形码的商品" });
    const words = [colesProduct.brand, colesProduct.name, colesProduct.size].filter(Boolean).join(" ");
    const candidates = (await ww.search(words)).slice(0, MAX_CANDIDATES);
    return result({ candidates, reason: "Woolworths 没有同一条形码的商品；下面是名称相近的，可以手动选" });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return result({ reason: `Woolworths 暂时查不了，先只记 Coles：${e.detail}`, failed: true });
  }
}

const result = ({ match = null, kind = null, candidates = [], reason = null, failed = false }) =>
  ({ match, kind, candidates, reason, failed });
