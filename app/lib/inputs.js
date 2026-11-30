// 判断用户粘贴的是商品链接还是关键字（同 app/inputs.py）。插件的清单页可以直接粘贴链接加商品。

import * as coles from "./coles.js";
import * as woolworths from "./woolworths.js";

const STORES = { [coles.STORE]: coles, [woolworths.STORE]: woolworths };
export const STORE_NAMES = Object.freeze({ [coles.STORE]: "Coles", [woolworths.STORE]: "Woolworths" });
export const MAX_KEYWORD_LEN = 100;

// 只认 ASCII 字符：从中文分享文案里抠链接时，"，快看" 这类全角字符不会被并进链接
const URL_RE = /(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i;
const BARE_RE = /\b(?:coles|woolworths)\.com\.au\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*/i;
const TRAILING = ".,;:!?)]'\"";

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

function extractUrl(text) {
  const m = URL_RE.exec(text) || BARE_RE.exec(text);
  if (!m) return null;
  let url = m[0];
  while (url && TRAILING.includes(url[url.length - 1])) url = url.slice(0, -1);
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** @returns {{kind: "url", store: string, product_id: string, url: string} | {kind: "keyword", text: string}} */
export function classify(text) {
  const s = (text ?? "").trim();
  if (!s) throw new InputError("请输入商品链接或关键字");
  const url = extractUrl(s);
  if (url === null) {
    const keyword = s.replace(/\s+/g, " ");
    if (keyword.length > MAX_KEYWORD_LEN) throw new InputError(`关键字太长了（最多 ${MAX_KEYWORD_LEN} 个字符）`);
    return { kind: "keyword", text: keyword };
  }
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw new InputError(`链接格式不对：${url}`);
  }
  for (const [store, mod] of Object.entries(STORES)) {
    if (!mod.HOSTS.has(host)) continue;
    const productId = mod.parseUrl(url);
    if (productId === null) {
      throw new InputError(`这是 ${STORE_NAMES[store]} 的链接，但不是商品页；请打开具体商品再复制链接`);
    }
    if (store === coles.STORE && !coles.hasSlug(url)) {
      throw new InputError("Coles 链接不完整：请复制商品页地址栏里带商品名称的完整链接");
    }
    return { kind: "url", store, product_id: productId, url };
  }
  throw new InputError(`暂不支持这个网站：${host || url}（目前只支持 Coles 和 Woolworths）`);
}
