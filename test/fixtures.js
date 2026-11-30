// 测试数据在 test/fixtures/：只含解析器用到的字段的精简版（scripts/trim-fixtures.mjs 生成，原始整页不公开）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("./fixtures/", import.meta.url));
const NEXT_RE = /(<script id="__NEXT_DATA__"[^>]*>)([\s\S]*?)(<\/script>)/;

export const fx = (rel) => readFileSync(ROOT + rel, "utf8");

/** 改 Coles 页面里的 __NEXT_DATA__（mutate 原地改对象），造"店家改版"之类的样本。 */
export function editNextData(html, mutate) {
  const m = NEXT_RE.exec(html);
  const data = JSON.parse(m[2]);
  mutate(data);
  const start = m.index + m[1].length;
  return html.slice(0, start) + JSON.stringify(data) + html.slice(start + m[2].length);
}

/** 取出 Coles 页面里的 __NEXT_DATA__ 对象（模拟 content script 交来的数据）。 */
export const nextDataOf = (html) => JSON.parse(NEXT_RE.exec(html)[2]);

export const editJson = (text, mutate) => {
  const d = JSON.parse(text);
  mutate(d);
  return JSON.stringify(d);
};
