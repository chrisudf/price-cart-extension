// 邮件提醒（个人用）：用户自己的 Resend key，到价时和系统通知一起发。同 app/notify.py 的 ResendSender。
//
// - 只在用户在设置页里打开时才用；访问 api.resend.com 的权限是可选权限，打开时才申请。
// - key 存在本机 chrome.storage.local（和网页版的 .env 一样是明文），只发给 api.resend.com，页面上只显示末 4 位。
// - 公开上架的版本不带这个（不能把 key 写进插件；替所有人代发要服务器）。

import { fmt } from "./money.js";

export const RESEND_URL = "https://api.resend.com/emails";
export const RESEND_ORIGIN = "https://api.resend.com/*";
export const SANDBOX_FROM = "onboarding@resend.dev";
export const SETTINGS_KEY = "settings:email";
const STORE_NAMES = { coles: "Coles", woolworths: "Woolworths" };

export class EmailError extends Error {
  constructor(message) {
    super(message);
    this.name = "EmailError";
  }
}

const ADDR_RE = /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/;
/** "a@b.com" 或 "比价 <a@b.com>" → 里面的地址；不像邮箱返回 null。 */
export function addressOf(text) {
  const s = String(text || "").trim();
  const m = /^[^<>]*<([^<>]+)>$/.exec(s);
  const addr = (m ? m[1] : s).trim();
  return ADDR_RE.test(addr) ? addr : null;
}

/**
 * 设置页提交的内容 → 要存的设置（或错误）。api_key 留空表示沿用已存的。
 * @returns {{ok: true, settings: object, warnings: string[]} | {ok: false, error: string}}
 */
export function validateEmailSettings(input, saved = null) {
  const enabled = !!input.enabled;
  const apiKey = String(input.api_key || "").trim() || (saved && saved.api_key) || "";
  const from = String(input.from || "").trim() || SANDBOX_FROM;
  const to = String(input.to || "").split(/[,，;\s]+/).map((s) => s.trim()).filter(Boolean);
  if (enabled) {
    if (!apiKey) return { ok: false, error: "请填 Resend 的 API key" };
    if (!/^re_[A-Za-z0-9_]{8,}$/.test(apiKey)) return { ok: false, error: "API key 应该是 re_ 开头的一串字母数字" };
    if (!to.length) return { ok: false, error: "请填收件邮箱" };
  }
  if (!addressOf(from)) return { ok: false, error: `发件地址看不懂：${from}` };
  const bad = to.find((a) => !addressOf(a));
  if (bad) return { ok: false, error: `收件邮箱看不懂：${bad}` };
  if (to.length > 5) return { ok: false, error: "收件人最多 5 个" };
  const warnings = [];
  if (addressOf(from) === SANDBOX_FROM) {
    warnings.push(`用 ${SANDBOX_FROM} 发件时，Resend 只允许发给注册 Resend 的那个邮箱；要发给别人，先在 Resend 验证自己的域名再改发件地址`);
  }
  return { ok: true, settings: { enabled, api_key: apiKey, from, to }, warnings };
}

/** 给设置页看的：不带 key，只给末 4 位。 */
export function publicSettings(s) {
  if (!s) return { enabled: false, from: SANDBOX_FROM, to: [], has_key: false, key_hint: null };
  return { enabled: !!s.enabled, from: s.from, to: s.to, has_key: !!s.api_key,
    key_hint: s.api_key ? `re_…${s.api_key.slice(-4)}` : null };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** 到价邮件：标题、纯文本和 HTML 都从同一份 hits 生成（hits 见 check.js，已按价格排好）。 */
export function alertEmail(hits, notification) {
  const rows = hits.map((h) => {
    const each = h.qty ? `买满 ${h.qty} 件每件 ${fmt(h.price)}` : fmt(h.price);
    const lower = h.kind === "lower" ? "（又降了）" : "";
    return { title: h.item.title, store: STORE_NAMES[h.listing.store], url: h.listing.url, each, target: fmt(h.item.target_cents), lower };
  });
  const html = `<div style="font:15px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;color:#1d1d1f">
<p style="margin:0 0 12px">${esc(notification.title)}</p>
<table style="border-collapse:collapse">${rows.map((r) => `
<tr><td style="padding:6px 12px 6px 0;border-bottom:1px solid #e3e3e8"><b>${esc(r.title)}</b><br>
<a href="${esc(r.url)}" style="color:#0a7d3e">${esc(r.store)}</a> ${esc(r.each)}${esc(r.lower)}</td>
<td style="padding:6px 0;border-bottom:1px solid #e3e3e8;color:#6b6b70;white-space:nowrap">目标 ${esc(r.target)}</td></tr>`).join("")}
</table>
<p style="margin:16px 0 0;color:#6b6b70;font-size:12px">price-cart 浏览器插件发的。Coles 的价格是你最近一次在 Coles 页面上看到的。</p>
</div>`;
  const links = rows.map((r) => `${r.title}：${r.store} ${r.each}${r.lower}（目标 ${r.target}）\n${r.url}`).join("\n\n");
  return { subject: notification.title, text: `${links}\n\n—— price-cart 浏览器插件`, html };
}

/** 纯文本邮件（健康提醒、测试邮件）。 */
export function plainEmail(subject, text) {
  return { subject, text, html: `<div style="font:15px/1.5 system-ui,sans-serif;white-space:pre-wrap">${esc(text)}</div>` };
}

/**
 * Resend 发信器。fetch 注入（测试用假的）。
 * send(settings, {subject, text, html}, idempotencyKey) → Resend 的邮件 id；失败抛 EmailError（中文原因）。
 */
export function createResendSender({ fetch, timeoutMs = 20000 }) {
  return {
    async send(settings, email, idempotencyKey) {
      const headers = { Authorization: `Bearer ${settings.api_key}`, "Content-Type": "application/json" };
      if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
      let res;
      try {
        res = await fetch(RESEND_URL, {
          method: "POST", headers, signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({ from: settings.from, to: settings.to, subject: email.subject, text: email.text, html: email.html }),
        });
      } catch (e) {
        throw new EmailError(e && e.name === "TimeoutError" ? "连 Resend 超时" : `连不上 Resend：${(e && e.message) || e}`);
      }
      let body = {};
      try { body = await res.json(); } catch { /* 不是 JSON */ }
      if (res.ok) return body.id || "";
      const msg = body.message || body.error || "";
      if (res.status === 401 || (res.status === 403 && /api key/i.test(msg))) throw new EmailError("Resend 不认这个 API key");
      if (res.status === 403 && /own email|testing emails|verify a domain/i.test(msg)) {
        throw new EmailError(`Resend 拒绝了：用 ${SANDBOX_FROM} 发件时只能发给注册 Resend 的那个邮箱（${msg}）`);
      }
      throw new EmailError(`Resend 返回 HTTP ${res.status}${msg ? `：${msg}` : ""}`);
    },
  };
}
