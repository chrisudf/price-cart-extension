// 邮件提醒：设置校验、邮件内容、Resend 发信器（假 fetch，不联网）。
import { describe, expect, it } from "vitest";
import {
  EmailError, RESEND_URL, SANDBOX_FROM, addressOf, alertEmail, createResendSender, plainEmail, publicSettings,
  validateEmailSettings,
} from "../app/lib/email.js";

const KEY = "re_test_1234567890abcd";

describe("设置校验", () => {
  it("打开时 key、收件人必填；发件人默认测试地址并提示只能发给自己", () => {
    expect(validateEmailSettings({ enabled: true, to: "a@b.com" }).error).toMatch(/API key/);
    expect(validateEmailSettings({ enabled: true, api_key: KEY }).error).toMatch(/收件/);
    const r = validateEmailSettings({ enabled: true, api_key: ` ${KEY} `, to: "me@example.com" });
    expect(r.ok).toBe(true);
    expect(r.settings).toEqual({ enabled: true, api_key: KEY, from: SANDBOX_FROM, to: ["me@example.com"] });
    expect(r.warnings[0]).toMatch(/只允许发给注册 Resend 的那个邮箱/);
  });

  it("key 留空就沿用已存的", () => {
    const saved = { enabled: true, api_key: KEY, from: SANDBOX_FROM, to: ["me@example.com"] };
    expect(validateEmailSettings({ enabled: true, api_key: "", to: "me@example.com" }, saved).settings.api_key).toBe(KEY);
  });

  it("key 格式、邮箱格式、收件人个数", () => {
    expect(validateEmailSettings({ enabled: true, api_key: "sk-123", to: "a@b.com" }).error).toMatch(/re_ 开头/);
    expect(validateEmailSettings({ enabled: true, api_key: KEY, to: "not-an-email" }).error).toMatch(/收件邮箱看不懂/);
    expect(validateEmailSettings({ enabled: true, api_key: KEY, to: "a@b.com", from: "nope" }).error).toMatch(/发件地址/);
    expect(validateEmailSettings({ enabled: true, api_key: KEY, to: "1@a.co,2@a.co,3@a.co,4@a.co,5@a.co,6@a.co" }).error).toMatch(/最多 5/);
  });

  it("多个收件人：逗号、中文逗号、空格都能分；自定义发件人带名字", () => {
    const r = validateEmailSettings({ enabled: true, api_key: KEY, to: "a@b.com， c@d.com e@f.com", from: "比价 <alerts@example.com>" });
    expect(r.settings.to).toEqual(["a@b.com", "c@d.com", "e@f.com"]);
    expect(r.warnings).toEqual([]);
  });

  it("关着的时候可以不填 key", () => {
    expect(validateEmailSettings({ enabled: false }).ok).toBe(true);
  });

  it("addressOf", () => {
    expect(addressOf("比价 <alerts@example.com>")).toBe("alerts@example.com");
    expect(addressOf("a@b")).toBeNull();
  });

  it("给页面看的设置不带 key，只给末 4 位", () => {
    const p = publicSettings({ enabled: true, api_key: KEY, from: SANDBOX_FROM, to: ["a@b.com"] });
    expect(p).toEqual({ enabled: true, from: SANDBOX_FROM, to: ["a@b.com"], has_key: true, key_hint: "re_…abcd" });
    expect(JSON.stringify(p)).not.toContain(KEY);
    expect(publicSettings(null)).toMatchObject({ enabled: false, has_key: false });
  });
});

describe("邮件内容", () => {
  const hits = [
    { item: { title: "A & <b>", target_cents: 500 }, listing: { store: "coles", url: "https://www.coles.com.au/product/a-1" }, kind: "first", price: 300, qty: null },
    { item: { title: "B", target_cents: 900 }, listing: { store: "woolworths", url: "https://www.woolworths.com.au/shop/productdetails/2" }, kind: "lower", price: 800, qty: 2 },
  ];

  it("标题同通知；纯文本带链接；HTML 转义", () => {
    const e = alertEmail(hits, { title: "price-cart：2 件到价" });
    expect(e.subject).toBe("price-cart：2 件到价");
    expect(e.text).toContain("A & <b>：Coles $3.00（目标 $5.00）\nhttps://www.coles.com.au/product/a-1");
    expect(e.text).toContain("B：Woolworths 买满 2 件每件 $8.00（又降了）（目标 $9.00）");
    expect(e.html).toContain("A &amp; &lt;b&gt;");
    expect(e.html).not.toContain("<b>A & <b>");
    expect(e.html).toContain('href="https://www.woolworths.com.au/shop/productdetails/2"');
  });

  it("纯文本邮件", () => {
    expect(plainEmail("t", "a<b")).toMatchObject({ subject: "t", text: "a<b", html: expect.stringContaining("a&lt;b") });
  });
});

describe("Resend 发信器", () => {
  const settings = { enabled: true, api_key: KEY, from: SANDBOX_FROM, to: ["me@example.com"] };
  const email = { subject: "s", text: "t", html: "<p>h</p>" };
  const fake = (status, body) => {
    const calls = [];
    const fetch = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); };
    return { calls, sender: createResendSender({ fetch }) };
  };

  it("POST 到 Resend，带 key 和幂等键，返回邮件 id", async () => {
    const { calls, sender } = fake(200, { id: "em_1" });
    expect(await sender.send(settings, email, "k1")).toBe("em_1");
    expect(calls[0].url).toBe(RESEND_URL);
    expect(calls[0].init.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, "Idempotency-Key": "k1" });
    expect(JSON.parse(calls[0].init.body)).toEqual({ from: SANDBOX_FROM, to: ["me@example.com"], subject: "s", text: "t", html: "<p>h</p>" });
  });

  it("key 不对", async () => {
    await expect(fake(401, { message: "API key is invalid" }).sender.send(settings, email)).rejects.toThrow(/不认这个 API key/);
  });

  it("测试发件地址发给别人：说清楚原因", async () => {
    const msg = "You can only send testing emails to your own email address (x@y.com).";
    await expect(fake(403, { message: msg }).sender.send(settings, email)).rejects.toThrow(/只能发给注册 Resend 的那个邮箱/);
  });

  it("其他错误、连不上", async () => {
    await expect(fake(422, { message: "Invalid `to` field" }).sender.send(settings, email)).rejects.toThrow(/HTTP 422：Invalid/);
    const sender = createResendSender({ fetch: async () => { throw new TypeError("Failed to fetch"); } });
    const err = await sender.send(settings, email).catch((e) => e);
    expect(err).toBeInstanceOf(EmailError);
    expect(err.message).toMatch(/连不上 Resend/);
  });
});
