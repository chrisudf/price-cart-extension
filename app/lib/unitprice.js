// 单价核对：两家网站给的单价文字（Coles `pricing.comparable`、Woolworths `CupString`）原样显示，
// 但店家偶尔会算错——2026-11-30 实测 Woolworths 的 Swisse 钙片 60 片装 $19.75，网站上写
// "$1,975.00 / 100EA"（把整盒当成 1 个），正确是 $32.92 / 100 个。
//
// 做法：能从规格里读出数量、单位又对得上时（个 ↔ 个、g/kg ↔ g/kg、mL/L ↔ mL/L），用售价自己算一遍；
// 和店家写的差一半以上，就改显示自己算的，并注明。读不出来或单位对不上（比如 "7 Pack" 却按 100g 计价）就不动。

import { fmt } from "./money.js";

const UNIT = {
  ea: ["count", 1], each: ["count", 1],
  g: ["mass", 1], kg: ["mass", 1000],
  ml: ["volume", 1], l: ["volume", 1000],
};
const COUNT_WORDS = "pack|pk|ea|each|tablets?|capsules?|caps|tabs|count|ct|pieces?|pcs";

/** "$1,975.00 / 100EA"、"$5.50/ 1L"、"$0.78/ 100g" → {cents, qty, dim, base}；看不懂返回 null。 */
export function parseUnitText(text) {
  const m = /^\s*\$\s*([\d,]+(?:\.\d+)?)\s*(?:\/|per)\s*(\d+(?:\.\d+)?)?\s*(kg|g|ml|l|ea|each)\s*$/i.exec(String(text || ""));
  if (!m) return null;
  const [dim, factor] = UNIT[m[3].toLowerCase()];
  const qty = m[2] ? Number(m[2]) : 1;
  return { cents: Math.round(Number(m[1].replace(/,/g, "")) * 100), qty, unit: m[3], dim, base: qty * factor };
}

/** "60 pack"、"500g"、"2.5 Kg"、"1L"、"7x85g" → {dim, base}（个数 / 克 / 毫升）；看不懂返回 null。 */
export function parseSize(size) {
  const s = String(size || "").trim().toLowerCase();
  let m = /^(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/.exec(s);
  if (m) {
    const [dim, factor] = UNIT[m[3]];
    return { dim, base: Number(m[1]) * Number(m[2]) * factor };
  }
  // Woolworths 的写法："60g x 7 pack"、"375mL x 10 pack"
  m = /^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\s*x\s*(\d+)\s*(?:pack|pk)?$/.exec(s);
  if (m) {
    const [dim, factor] = UNIT[m[2]];
    return { dim, base: Number(m[1]) * factor * Number(m[3]) };
  }
  m = /^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/.exec(s);
  if (m) {
    const [dim, factor] = UNIT[m[2]];
    return { dim, base: Number(m[1]) * factor };
  }
  m = new RegExp(`^(\\d+)\\s*(?:${COUNT_WORDS})$`).exec(s);
  if (m) return { dim: "count", base: Number(m[1]) };
  return null;
}

/**
 * 核对店家的单价文字。
 * @returns {{text: string|null, corrected: boolean, original: string|null}}
 *   corrected 时 text 是自己算的（"$32.92 / 100EA"），original 是店家写的。
 */
export function checkUnitPrice(priceCents, unitText, size) {
  const keep = { text: unitText || null, corrected: false, original: null };
  if (!unitText || !(priceCents > 0)) return keep;
  const unit = parseUnitText(unitText);
  const pack = parseSize(size);
  if (!unit || !pack || unit.dim !== pack.dim || !(pack.base > 0)) return keep;
  const expected = Math.round((priceCents * unit.base) / pack.base);
  if (!(expected > 0)) return keep;
  const ratio = unit.cents / expected;
  if (ratio >= 0.5 && ratio <= 2) return keep; // 差得不多：店家可能按别的口径算（比如沥干重），照原样
  return { text: `${fmt(expected)} / ${unit.qty}${unit.unit}`, corrected: true, original: unitText };
}
