// Coles：商品页是 Next.js，数据在 <script id="__NEXT_DATA__"> 里（同 app/stores/coles.py 的解析部分）。
//
// 插件从不请求 Coles（docs/EXTENSION_PLAN.md 第 1 节）：content script 把页面里已有的商品对象
// （首屏的 __NEXT_DATA__，或站内跳转后 next.router 里的）原样交过来，这里只负责解析。
// parseProductHtml / parseSearchHtml 只用来跑现有的整页测试数据和核对链接规则。

import { BlockedError, NotFoundError, ParseError } from "./errors.js";
import { makeProduct } from "./models.js";
import { toCents } from "./money.js";

export const STORE = "coles";
export const HOSTS = new Set(["coles.com.au", "www.coles.com.au"]);
export const BASE = "https://www.coles.com.au";
export const IMAGE_BASE = "https://cdn.productimages.coles.com.au/productimages";

// Imperva 拦截时返回 HTTP 200，两种页面：iframe 页、"Pardon Our Interruption" 验证页。
const BLOCK_MARKERS = ["_Incapsula_Resource", "Incapsula incident", "Pardon Our Interruption"];
const NEXT_RE = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/;
const PATH_RE = /^\/product\/(?:.+-)?(\d+)\/?$/i;

export function isBlocked(html) {
  return !html.includes("__NEXT_DATA__") && BLOCK_MARKERS.some((m) => html.includes(m));
}

function parse(url) {
  try {
    return new URL(String(url).trim());
  } catch {
    return null;
  }
}

/** 商品链接 → 商品 ID；不是 Coles 商品页（包括链接本身不合法）返回 null。 */
export function parseUrl(url) {
  const u = parse(url);
  if (!u || !HOSTS.has(u.hostname.toLowerCase())) return null;
  const m = PATH_RE.exec(u.pathname);
  return m ? m[1] : null;
}

/** 去掉查询参数和锚点：robots.txt 禁止带 ?pid= / ?utm_source 等参数。 */
export function canonicalUrl(url) {
  const u = new URL(String(url).trim());
  return `${BASE}${u.pathname.replace(/\/+$/, "").toLowerCase()}`;
}

/** robots.txt 只允许 /product/<slug>-<id>，不带 slug 的 /product/<id> 不收。 */
export function hasSlug(url) {
  const u = parse(url);
  return !!u && u.pathname.replace(/^\/product\//, "").includes("-");
}

/** 按 Coles 的规则拼商品链接：品牌 + 名称 + 规格，小写，& → and，空白 → -（117 个官方链接核对过）。 */
export function productUrl(brand, name, size, productId) {
  const words = [brand, name, size].filter(Boolean).join(" ").toLowerCase().replaceAll("&", "and");
  return `${BASE}/product/${words.trim().replace(/\s+/g, "-")}-${productId}`;
}

function nextData(html) {
  const m = NEXT_RE.exec(html);
  if (!m) {
    if (isBlocked(html)) throw new BlockedError(STORE, "被 Coles 的反爬（Imperva）拦了");
    throw new ParseError(STORE, "页面里没有 __NEXT_DATA__");
  }
  try {
    return JSON.parse(m[1]);
  } catch (e) {
    throw new ParseError(STORE, `__NEXT_DATA__ 不是合法 JSON：${e.message}`);
  }
}

function pagePropsOf(data) {
  const props = data && data.props && data.props.pageProps;
  if (!props || typeof props !== "object") throw new ParseError(STORE, "__NEXT_DATA__ 里没有 props.pageProps");
  return props;
}

// 搜索结果里"没有原价"写成 0，商品页里写成 null，统一成 null
const cents = (pricing, key) => toCents(pricing[key]) || null;

const promoText = (pricing) => pricing.offerDescription || pricing.priceDescription || null;

/** Coles 的商品对象（__NEXT_DATA__ 的 pageProps.product，或搜索结果里的一项）→ Product。 */
export function toProduct(raw, { gtin } = {}) {
  if (!raw || typeof raw !== "object") throw new ParseError(STORE, "商品数据不是对象");
  if (raw.id === undefined || raw.id === null) throw new ParseError(STORE, "商品数据缺字段 id");
  if (raw.name === undefined) throw new ParseError(STORE, "商品数据缺字段 name");
  const productId = String(raw.id);
  const pricing = raw.pricing;
  if (!pricing || typeof pricing !== "object") throw new ParseError(STORE, `商品 ${productId} 没有 pricing 字段`);
  const price = cents(pricing, "now");
  let was = cents(pricing, "was");
  if (was !== null && (price === null || was <= price)) was = null;
  const multi = pricing.multiBuyPromotion || {};
  const images = raw.imageUris || [];
  return makeProduct({
    store: STORE,
    product_id: productId,
    name: raw.name,
    brand: raw.brand || null,
    size: raw.size || null,
    url: productUrl(raw.brand, raw.name, raw.size, productId),
    gtin: gtin === undefined ? raw.gtin || null : gtin,
    price_cents: price,
    was_cents: was,
    unit_price_text: pricing.comparable || null,
    on_special: was !== null,
    promo_text: promoText(pricing),
    available: !!raw.availability,
    multibuy_qty: multi.minQuantity ?? null,
    multibuy_unit_cents: toCents(multi.reward),
    image_url: images.length && images[0].uri ? `${IMAGE_BASE}${images[0].uri}` : null,
  });
}

/** content script 交来的商品对象 → Product；null 表示页面里没有商品（已下架）。 */
export function productFromPage(raw) {
  if (!raw) throw new NotFoundError(STORE, "页面里没有商品数据（可能已下架）");
  return toProduct(raw);
}

/** 整页 HTML → Product（测试数据用）。 */
export function parseProductHtml(html) {
  return productFromPage(pagePropsOf(nextData(html)).product);
}

/** 搜索页 HTML → 商品列表（不含条形码）。插件不抓搜索页，这里只用来核对链接规则。 */
export function parseSearchHtml(html) {
  const results = (pagePropsOf(nextData(html)).searchResults || {}).results;
  if (results === undefined || results === null) throw new ParseError(STORE, "搜索页里没有 searchResults.results");
  const products = [];
  const seen = new Set();
  for (const raw of results) {
    if (raw._type !== "PRODUCT" || seen.has(String(raw.id))) continue;
    seen.add(String(raw.id));
    products.push(toProduct(raw, { gtin: null }));
  }
  return products;
}
