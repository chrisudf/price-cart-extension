// C 组：Woolworths 抓取客户端（节流 / 重试 / 首页重试 / 熔断），假 fetch + 假时钟，不联网。
// 对应 tests/test_clients.py 和 tests/test_session.py 里仍适用于插件的部分；cookie 会话相关的不搬（插件用浏览器的 cookie）。
import { describe, expect, it } from "vitest";
import { BlockedError, FetchError, FetchTimeout, NotFoundError } from "../app/lib/errors.js";
import { DEFAULTS, NO_COOKIE_HINT, createClient } from "../app/lib/woolworths.js";
import { fx } from "./fixtures.js";

const DETAIL = fx("woolworths/detail_regular_724514.json");
const SEARCH = fx("woolworths/search_cocobella.json");
const HOME_HTML = "<html><head><title>Woolworths</title></head><body>woolworths</body></html>";
const ACCESS_DENIED = "<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD></HTML>";

const timeoutError = () => Object.assign(new Error("signal timed out"), { name: "TimeoutError" });

/**
 * 造一个客户端。handler(url, init, n) 返回 [status, body]，或抛异常（模拟网络错误 / 超时）。
 * 返回 { client, calls, clock, store }；store 是持久化的节流 / 熔断状态，可以传给下一个客户端（模拟 worker 重启）。
 */
function setup(handler, { store = { value: undefined }, clock = { t: 1_000_000, sleeps: [] }, ...opts } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, at: clock.t });
    const out = await handler(url, init, calls.length);
    const [status, body] = out;
    return new Response(body, { status });
  };
  const client = createClient({
    fetch,
    state: { get: async () => store.value, set: async (v) => { store.value = v; } },
    now: () => clock.t,
    sleep: async (ms) => { clock.sleeps.push(ms); clock.t += ms; },
    rand: () => 0,
    ...opts,
  });
  return { client, calls, clock, store };
}

const isHome = (url) => url === "https://www.woolworths.com.au/";

describe("正常请求", () => {
  it("详情：带浏览器 cookie、要 JSON、15 秒超时", async () => {
    const { client, calls } = setup(() => [200, DETAIL]);
    const p = await client.fetchProduct("724514");
    expect(p.product_id).toBe("724514");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://www.woolworths.com.au/apis/ui/product/detail/724514");
    expect(calls[0].init.credentials).toBe("include");
    expect(calls[0].init.headers.Accept).toBe("application/json");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("不先访问首页（X0：浏览器有 cookie 就直接能用）", async () => {
    const { client, calls } = setup(() => [200, DETAIL]);
    await client.fetchProduct("724514");
    expect(calls.some((c) => isHome(c.url))).toBe(false);
  });

  it("搜索：POST 关键字", async () => {
    const { client, calls } = setup(() => [200, SEARCH]);
    const hits = await client.search("9336243003166");
    expect(hits[0].gtin).toBe("9336243003166");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body)).toEqual(
      { SearchTerm: "9336243003166", PageSize: 24, PageNumber: 1, SortType: "TraderRelevance" });
  });

  it("404 → NotFound", async () => {
    const { client } = setup(() => [404, fx("woolworths/detail_not_found.json")]);
    await expect(client.fetchProduct("1")).rejects.toThrow(NotFoundError);
  });
});

describe("节流", () => {
  it("两次请求间隔 ≥ gap", async () => {
    const { client, calls } = setup(() => [200, DETAIL]);
    await client.fetchProduct("1");
    await client.fetchProduct("2");
    await client.fetchProduct("3");
    expect(calls[1].at - calls[0].at).toBe(DEFAULTS.gap);
    expect(calls[2].at - calls[1].at).toBe(DEFAULTS.gap);
  });

  it("同时发起的调用排队，不会挤在一起", async () => {
    const { client, calls } = setup(() => [200, DETAIL]);
    await Promise.all([client.fetchProduct("1"), client.fetchProduct("2"), client.search("x").catch(() => {})]);
    expect(calls).toHaveLength(3);
    expect(calls[1].at - calls[0].at).toBe(DEFAULTS.gap);
    expect(calls[2].at - calls[1].at).toBe(DEFAULTS.gap);
  });

  it("service worker 重启后接着上次的间隔（状态存在 state 里）", async () => {
    const first = setup(() => [200, DETAIL]);
    await first.client.fetchProduct("1");
    const second = setup(() => [200, DETAIL], { store: first.store, clock: first.clock });
    await second.client.fetchProduct("2");
    expect(second.calls[0].at - first.calls[0].at).toBe(DEFAULTS.gap);
  });

  it("抖动：间隔 = gap × (1 + jitter × rand)", async () => {
    const { client, calls } = setup(() => [200, DETAIL], { rand: () => 1 });
    await client.fetchProduct("1");
    await client.fetchProduct("2");
    expect(calls[1].at - calls[0].at).toBe(DEFAULTS.gap * (1 + DEFAULTS.jitter));
  });
});

describe("重试", () => {
  it("5xx / 429 指数退避重试，成功就返回", async () => {
    const { client, calls, clock } = setup((url, init, n) => (n <= 2 ? [n === 1 ? 503 : 429, "busy"] : [200, DETAIL]));
    expect((await client.fetchProduct("724514")).product_id).toBe("724514");
    expect(calls).toHaveLength(3);
    expect(clock.sleeps).toContain(DEFAULTS.backoff);
    expect(clock.sleeps).toContain(DEFAULTS.backoff * 2);
    expect(calls.some((c) => isHome(c.url))).toBe(false); // 5xx 不走首页重试
  });

  it("5xx 一直不好 → FetchError，最多 1 + retries 次", async () => {
    const { client, calls } = setup(() => [500, "err"]);
    await expect(client.fetchProduct("1")).rejects.toThrow(FetchError);
    expect(calls).toHaveLength(1 + DEFAULTS.retries);
  });

  it("其他 4xx 不重试", async () => {
    const { client, calls } = setup(() => [400, "bad"]);
    await expect(client.fetchProduct("1")).rejects.toThrow(/HTTP 400/);
    expect(calls).toHaveLength(1);
  });
});

describe("网络错误和超时：访问一次首页再试一次", () => {
  it("超时 → 首页 → 重试成功", async () => {
    const { client, calls } = setup((url, init, n) => {
      if (n === 1) throw timeoutError();
      return isHome(url) ? [200, HOME_HTML] : [200, DETAIL];
    });
    expect((await client.fetchProduct("724514")).product_id).toBe("724514");
    expect(calls.map((c) => (isHome(c.url) ? "home" : "api"))).toEqual(["api", "home", "api"]);
  });

  it("超时两次 → FetchTimeout，不无限重试", async () => {
    const { client, calls } = setup((url) => {
      if (isHome(url)) return [200, HOME_HTML];
      throw timeoutError();
    });
    await expect(client.fetchProduct("1")).rejects.toThrow(FetchTimeout);
    expect(calls).toHaveLength(3);
  });

  it("没有 cookie 时（X0：立即 Failed to fetch）→ 提示先打开一次 Woolworths", async () => {
    const { client, calls } = setup((url) => {
      if (isHome(url)) return [200, HOME_HTML];
      throw new TypeError("Failed to fetch");
    });
    const err = await client.fetchProduct("1").catch((e) => e);
    expect(err).toBeInstanceOf(FetchError);
    expect(err).not.toBeInstanceOf(BlockedError); // 不是被拦，不熔断
    expect(err.detail).toContain(NO_COOKIE_HINT);
    expect(calls).toHaveLength(3);
    expect(await client.blockedFor()).toBe(0);
  });

  it("首页本身也连不上：照样只重试一次", async () => {
    const { client, calls } = setup(() => { throw new TypeError("Failed to fetch"); });
    await expect(client.fetchProduct("1")).rejects.toThrow(FetchError);
    expect(calls).toHaveLength(3);
  });
});

describe("熔断", () => {
  it("接口 403 → 被拦，冷却期内不再发请求", async () => {
    const { client, calls } = setup(() => [403, ACCESS_DENIED]);
    await expect(client.fetchProduct("1")).rejects.toThrow(BlockedError);
    await expect(client.fetchProduct("2")).rejects.toThrow(/冷却/);
    await expect(client.search("x")).rejects.toThrow(BlockedError);
    expect(calls).toHaveLength(1);
    expect(await client.blockedFor()).toBe(DEFAULTS.cooldown);
  });

  it("200 但返回拦截页 → 熔断", async () => {
    const { client, calls } = setup(() => [200, ACCESS_DENIED]);
    await expect(client.fetchProduct("1")).rejects.toThrow(BlockedError);
    await expect(client.fetchProduct("2")).rejects.toThrow(BlockedError);
    expect(calls).toHaveLength(1);
  });

  it("首页重试时首页是 Access Denied → 熔断", async () => {
    const { client } = setup((url) => {
      if (isHome(url)) return [200, ACCESS_DENIED];
      throw timeoutError();
    });
    await expect(client.fetchProduct("1")).rejects.toThrow(BlockedError);
    expect(await client.blockedFor()).toBe(DEFAULTS.cooldown);
  });

  it("冷却过了自动解除", async () => {
    let blocked = true;
    const { client, calls, clock } = setup(() => (blocked ? [403, ACCESS_DENIED] : [200, DETAIL]));
    await expect(client.fetchProduct("1")).rejects.toThrow(BlockedError);
    blocked = false;
    clock.t += DEFAULTS.cooldown;
    expect((await client.fetchProduct("724514")).product_id).toBe("724514");
    expect(calls).toHaveLength(2);
    expect(await client.blockedFor()).toBe(0);
  });

  it("熔断状态在 service worker 重启后还在", async () => {
    const first = setup(() => [403, ACCESS_DENIED]);
    await expect(first.client.fetchProduct("1")).rejects.toThrow(BlockedError);
    const second = setup(() => [200, DETAIL], { store: first.store, clock: first.clock });
    await expect(second.client.fetchProduct("1")).rejects.toThrow(BlockedError);
    expect(second.calls).toHaveLength(0);
  });

  it("一个调用失败不会卡住后面排队的调用", async () => {
    const { client } = setup((url, init, n) => (n === 1 ? [400, "bad"] : [200, DETAIL]));
    const [a, b] = await Promise.allSettled([client.fetchProduct("1"), client.fetchProduct("724514")]);
    expect(a.status).toBe("rejected");
    expect(b.status).toBe("fulfilled");
  });
});
