// 金额一律用整数分：5.5 → 550。比较和存储都用分，只在显示时转回元（同 app/money.py）。

/**
 * 店家给的价格（number / 字符串）→ 整数分；null、undefined、空串 → null。
 * 按十进制字符串算，不用 Math.round(x * 100)：0.29 * 100 = 28.999999999999996。
 * 第三位小数四舍五入（半分向上）。
 */
export function toCents(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") throw new TypeError(`价格不能是布尔值：${value}`);
  const text = String(value).trim().replace(/^\$/, "");
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text);
  if (!m || (m[2] === "" && !m[3])) throw new RangeError(`看不懂的价格：${JSON.stringify(value)}`);
  const sign = m[1] === "-" ? -1 : 1;
  const whole = Number(m[2] || "0");
  const frac = (m[3] || "").padEnd(3, "0");
  let cents = whole * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1;
  return sign * cents || 0;
}

/** 550 → "$5.50"；null → "—"。 */
export function fmt(cents) {
  if (cents === null || cents === undefined) return "—";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
