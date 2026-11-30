// Woolworths：商品详情和搜索都走它网站自己用的 JSON 接口（robots.txt 没有禁止 /apis/）。
// 解析部分同 app/stores/woolworths.py；抓取客户端按 X0 实测重写（docs/EXTENSION_PLAN.md 第 6 节）：
//
// - 用浏览器自己的 cookie（credentials: "include"），不管 cookie、不存盘、不开会话。
//   X0：带 cookie 正常；隔夜约 21 小时后仍正常；浏览器从没去过 Woolworths 时（没有 cookie）立即失败。
// - 网络错误或超时：访问一次首页再试一次（Python 版的预案，X0 两次都没用上，保留）。
// - 429 / 5xx：指数退避重试；403 或拦截页：熔断，冷却一小时内不再请求。
// - 节流：两次请求间隔 ≥ gap（含抖动）。下一次最早什么时候能发存在 state 里，
//   service worker 被回收再醒来也接得上；同一个 worker 里的并发调用排队。

import { BlockedError, FetchError, FetchTimeout, NotFoundError, ParseError } from "./errors.js";
import { makeProduct } from "./models.js";
import { toCents, fmt } from "./money.js";

export const STORE = "woolworths";
export const HOSTS = new Set(["woolworths.com.au", "www.woolworths.com.au"]);
export const BASE = "https://www.woolworths.com.au";
export const HOME = `${BASE}/`;

const PATH_RE = /^\/shop\/productdetails\/(\d+)(?:\/[^/]*)?\/?$/i;

/** 商品链接 → stockcode；不是 Woolworths 商品页（包括链接本身不合法）返回 null。 */
export function parseUrl(url) {
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    return null;
  }
  if (!HOSTS.has(u.hostname.toLowerCase())) return null;
  const m = PATH_RE.exec(u.pathname);
  return m ? m[1] : null;
}

export function productUrl(stockcode, urlFriendlyName) {
  return `${BASE}/shop/productdetails/${stockcode}${urlFriendlyName ? `/${urlFriendlyName}` : ""}`;
}

function load(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    // Akamai 拦截时给的是 HTML（"Access Denied"），不是 JSON
    if (text.includes("Access Denied") || text.slice(0, 500).toLowerCase().includes("<html")) {
      throw new BlockedError(STORE, "被 Woolworths 的反爬（Akamai）拦了");
    }
    throw new ParseError(STORE, "返回的不是 JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ParseError(STORE, "返回的 JSON 不是对象");
  return data;
}

/**
 * CentreTag.MultibuyData → [买几件, 每件折合多少分, 总价分]。
 * MultibuyData.Price 是"买 Quantity 件的总价"（用 CupTag 反推核对过，见测试）。
 */
function multibuy(raw) {
  const data = (raw.CentreTag || {}).MultibuyData || {};
  const qty = data.Quantity;
  const total = toCents(data.Price);
  if (!Number.isInteger(qty) || qty < 2 || !total) return [null, null, null];
  const unit = Math.floor((2 * total + qty) / (2 * qty)); // 四舍五入到分（半分向上），整数运算
  return [qty, unit, total];
}

/** CentreTag.TagContent 是一小段 HTML，如 "2 for $30.00 - $4.00/1L"；取 " - " 前面那半句。 */
function tagText(raw) {
  const html = (raw.CentreTag || {}).TagContent || "";
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text.split(" - ")[0].trim() || null;
}

/** Woolworths 的商品对象（详情接口的 Product，或搜索结果里的一项）→ Product。 */
export function toProduct(raw) {
  if (!raw || raw.Stockcode === undefined || raw.Stockcode === null) throw new ParseError(STORE, "商品数据缺字段 Stockcode");
  if (raw.Name === undefined) throw new ParseError(STORE, "商品数据缺字段 Name");
  const stockcode = String(raw.Stockcode);
  if (!("Price" in raw)) throw new ParseError(STORE, `商品 ${stockcode} 没有 Price 字段`);
  const price = toCents(raw.Price);
  let was = toCents(raw.WasPrice);
  // 不打折时 WasPrice 等于 Price，统一成 null
  if (was !== null && (price === null || was <= price)) was = null;
  const [qty, unit, total] = multibuy(raw);
  let promo = raw.IsHalfPrice ? "1/2 Price" : null;
  if (promo === null && was !== null) promo = (raw.HeaderTag || {}).Content || null;
  if (promo === null && qty) promo = tagText(raw) || `${qty} for ${fmt(total)}`;
  return makeProduct({
    store: STORE,
    product_id: stockcode,
    name: raw.Name,
    brand: raw.Brand || null,
    size: raw.PackageSize || null,
    url: productUrl(stockcode, raw.UrlFriendlyName),
    gtin: raw.Barcode || null,
    price_cents: price,
    was_cents: was,
    unit_price_text: raw.CupString || null,
    on_special: was !== null,
    promo_text: promo,
    available: !!raw.IsAvailable,
    multibuy_qty: qty,
    multibuy_unit_cents: unit,
    image_url: raw.MediumImageFile || null,
  });
}

/** /apis/ui/product/detail/{stockcode} 的响应正文 → Product。 */
export function parseDetailJson(text) {
  return parseDetail(load(text));
}

/** 已经解析成对象的详情响应（content script 旁听到的页面请求）→ Product。 */
export function parseDetail(data) {
  const raw = data.Product;
  if (!raw) {
    const message = ((data.ResponseStatus || {}).Message || "").toLowerCase();
    if (message.includes("not found") || "Product" in data) throw new NotFoundError(STORE, "商品不存在或已下架");
    throw new ParseError(STORE, "响应里没有 Product 字段");
  }
  return toProduct(raw);
}

/** /apis/ui/Search/products 的响应正文 → 商品列表（带条形码），按 stockcode 去重。 */
export function parseSearchJson(text) {
  const data = load(text);
  if (!("Products" in data)) throw new ParseError(STORE, "搜索响应里没有 Products 字段");
  const products = [];
  const seen = new Set();
  for (const group of data.Products || []) {
    for (const raw of (group || {}).Products || []) {
      const code = String(raw.Stockcode);
      if (seen.has(code)) continue;
      seen.add(code);
      products.push(toProduct(raw));
    }
  }
  return products;
}

// —— 抓取客户端 ——

export const DEFAULTS = Object.freeze({
  gap: 4000,          // 毫秒；同 Python 版 DEFAULT_GAP
  jitter: 0.2,
  timeout: 15000,     // 毫秒；同 Python 版 API_TIMEOUT
  retries: 2,         // 429 / 5xx 重试次数
  backoff: 2000,      // 毫秒；第 n 次重试前等 backoff × 2^(n-1)
  cooldown: 60 * 60 * 1000, // 熔断后一小时内不再请求
});

export const NO_COOKIE_HINT = "连不上 Woolworths：请先在这个浏览器里打开一次 woolworths.com.au";

const isTimeout = (e) => e && (e.name === "TimeoutError" || e.name === "AbortError");

/**
 * @param {object} deps
 * @param {typeof fetch} deps.fetch
 * @param {{get: () => Promise<object|undefined>, set: (v: object) => Promise<void>}} deps.state
 *        节流和熔断状态的持久化（插件里接 chrome.storage.local 的一个键）
 * @param {() => number} [deps.now]  毫秒时间戳
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {() => number} [deps.rand]
 */
export function createClient({ fetch, state, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  rand = Math.random, ...options }) {
  const cfg = { ...DEFAULTS, ...options };
  let queue = Promise.resolve(); // 同一个 worker 里的调用排队，节流状态的读写不会交错

  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  async function loadState() {
    return { next_at: null, tripped_until: null, blocked_reason: null, ...((await state.get()) || {}) };
  }

  async function trip(reason) {
    const s = await loadState();
    await state.set({ ...s, tripped_until: now() + cfg.cooldown, blocked_reason: reason });
    return new BlockedError(STORE, reason);
  }

  /** 发一个请求：熔断检查 → 节流 → fetch（带超时）。返回 Response；网络错误原样抛出。 */
  async function send(url, init) {
    const s = await loadState();
    if (s.tripped_until !== null && now() < s.tripped_until) {
      throw new BlockedError(STORE, `被拦后冷却中，暂不请求（${s.blocked_reason}）`);
    }
    const delay = s.next_at === null ? 0 : Math.max(0, s.next_at - now());
    if (delay > 0) await sleep(delay);
    await state.set({ ...s, tripped_until: null, blocked_reason: null,
      next_at: now() + cfg.gap * (1 + cfg.jitter * rand()) });
    return fetch(url, { credentials: "include", ...init, signal: AbortSignal.timeout(cfg.timeout) });
  }

  /** 调接口：429/5xx 退避重试；网络错误或超时先访问首页再试一次；403 / 拦截页熔断。 */
  async function api(method, path, body) {
    const init = { method, headers: { Accept: "application/json" } };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const url = BASE + path;
    let rewarmed = false;
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await send(url, init);
      } catch (e) {
        if (e instanceof BlockedError) throw e;
        if (!rewarmed) {
          rewarmed = true;
          await warm();
          attempt--; // 首页重试不占 5xx 的重试次数
          continue;
        }
        if (isTimeout(e)) throw new FetchTimeout(STORE, `请求超时：${path}`);
        throw new FetchError(STORE, `${NO_COOKIE_HINT}（${e.name}: ${e.message}）`);
      }
      if (res.status === 403) throw await trip(`接口返回 403：${path}`);
      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        if (attempt >= cfg.retries) throw new FetchError(STORE, `HTTP ${res.status}：${path}`);
        await sleep(cfg.backoff * 2 ** attempt);
        continue;
      }
      if (res.status !== 200 && res.status !== 404) throw new FetchError(STORE, `HTTP ${res.status}：${path}`);
      return res.text();
    }
  }

  /** 访问一次首页（让浏览器有机会拿到 / 刷新 cookie）。失败不抛，交给接口重试的结果说话；被拦则熔断。 */
  async function warm() {
    try {
      const res = await send(HOME, { method: "GET" });
      if (res.status === 403) throw await trip("首页返回 403");
      const head = (await res.text()).slice(0, 2000);
      if (head.includes("Access Denied")) throw await trip("首页返回 Access Denied");
    } catch (e) {
      if (e instanceof BlockedError) throw e;
    }
  }

  async function parsed(fn, text) {
    try {
      return fn(text);
    } catch (e) {
      if (e instanceof BlockedError) throw await trip("接口返回了拦截页");
      throw e;
    }
  }

  return {
    fetchProduct: (stockcode) => serial(async () =>
      parsed(parseDetailJson, await api("GET", `/apis/ui/product/detail/${encodeURIComponent(stockcode)}`))),
    search: (keyword, pageSize = 24) => serial(async () =>
      parsed(parseSearchJson, await api("POST", "/apis/ui/Search/products",
        { SearchTerm: keyword, PageSize: pageSize, PageNumber: 1, SortType: "TraderRelevance" }))),
    /** 熔断还要多少毫秒解除；没熔断为 0。 */
    blockedFor: async () => {
      const s = await loadState();
      return s.tripped_until === null ? 0 : Math.max(0, s.tripped_until - now());
    },
  };
}
