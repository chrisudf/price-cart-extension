// 清单页（F3）：数据都经 service worker 读写（listView / updateItem / removeItem），这里只负责显示。
import { fmt } from "../lib/money.js";

const $list = document.getElementById("list");
const $summary = document.getElementById("summary");
const $flash = document.getElementById("flash");
const confirmingDelete = new Set();

const send = (msg) => new Promise((resolve) => {
  chrome.runtime.sendMessage(msg, (res) => {
    if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
    else resolve(res || { ok: false, error: "没有回应" });
  });
});

const el = (tag, attrs = {}, ...children) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
};

const ago = (iso) => {
  if (!iso) return "还没看到过价格";
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  if (min < 48 * 60) return `${Math.round(min / 60)} 小时前`;
  return `${Math.round(min / 1440)} 天前`;
};

const parseMoney = (text) => {
  const m = /^\s*\$?\s*(\d+)(?:\.(\d{1,2}))?\s*$/.exec(text || "");
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0"));
  return cents > 0 ? cents : null;
};

let flashTimer = null;
function flash(text) {
  $flash.textContent = text;
  $flash.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { $flash.hidden = true; }, 2500);
}

async function act(msg, done) {
  const res = await send(msg);
  if (!res.ok) flash(res.error || "没成功");
  else if (done) flash(done);
  await load();
}

function sideRow(s, row) {
  const win = row.cheaper && row.cheaper !== "same" && row.cheaper === s.store;
  const bits = [];
  if (s.status === "ok" && !s.available) bits.push("缺货");
  if (s.multibuy_qty) bits.push(`买满 ${s.multibuy_qty} 件时每件价 · 单买 ${fmt(s.price_cents)}`);
  else if (s.promo_text) bits.push(s.promo_text);
  return el("div", { class: `side${win ? " win" : ""}` },
    el("div", {},
      el("div", { class: "store" }, el("a", { href: s.url, target: "_blank", rel: "noopener" }, s.store_name)),
      bits.length ? el("div", { class: "sub" }, bits.join(" · ")) : null,
      s.needs_visit ? el("div", { class: "visit" }, el("a", { href: s.url, target: "_blank", rel: "noopener" }, "价格太旧，打开看一下 ↗")) : null),
    el("div", { class: "right" },
      el("div", { class: "price" }, fmt(s.multibuy_qty ? s.effective_cents : s.price_cents)),
      el("div", { class: `sub${s.stale ? " stale" : ""}` }, ago(s.seen_at))));
}

function card(row) {
  const target = el("input", { type: "text", inputmode: "decimal", value: (row.target_cents / 100).toFixed(2),
    "aria-label": `${row.title} 的目标价` });
  const saveTarget = () => {
    const cents = parseMoney(target.value);
    if (cents === null) return flash("目标价要填金额，比如 4.50");
    if (cents === row.target_cents) return;
    act({ type: "updateItem", item_id: row.id, patch: { target_cents: cents } }, "目标价已保存");
  };
  target.addEventListener("keydown", (e) => { if (e.key === "Enter") saveTarget(); });

  const multibuy = el("input", { type: "checkbox", checked: row.count_multibuy, "aria-label": "多件优惠也算到价",
    onchange: (e) => act({ type: "updateItem", item_id: row.id, patch: { count_multibuy: e.target.checked } }) });

  const deleting = confirmingDelete.has(row.id);
  const del = deleting
    ? [el("button", { class: "danger", onclick: () => { confirmingDelete.delete(row.id); act({ type: "removeItem", item_id: row.id }, "已删除"); } }, "确认删除"),
      el("button", { class: "link", onclick: () => { confirmingDelete.delete(row.id); render(lastView); } }, "取消")]
    : [el("button", { class: "link", onclick: () => { confirmingDelete.add(row.id); render(lastView); } }, "删除")];

  const badge = row.paused ? el("span", { class: "badge off" }, "已暂停")
    : row.hit ? el("span", { class: "badge" }, `到价 ${fmt(row.best_cents)}`) : null;

  return el("article", { class: `card${row.hit && !row.paused ? " hit" : ""}${row.paused ? " paused" : ""}` },
    el("div", { class: "top" }, el("p", { class: "title" }, row.title), badge),
    row.sides.map((s) => sideRow(s, row)),
    row.coles_search_url ? el("div", { class: "sub" }, el("a", { href: row.coles_search_url, target: "_blank", rel: "noopener" }, "还没有 Coles 同款，去 Coles 搜 ↗")) : null,
    el("div", { class: "controls" },
      el("label", {}, "目标价", target),
      el("button", { class: "primary", onclick: saveTarget }, "保存"),
      el("label", { title: "有多件优惠且折合更便宜时，按折合价判断到价" }, multibuy, "多件优惠也算"),
      el("button", { class: "link", onclick: () => act({ type: "updateItem", item_id: row.id, patch: { paused: !row.paused } }) },
        row.paused ? "恢复" : "暂停"),
      del));
}

let lastView = null;
function render(view) {
  lastView = view;
  $list.setAttribute("aria-busy", "false");
  if (!view || !view.ok) {
    $list.replaceChildren(el("div", { class: "empty" }, `读不到清单：${(view && view.error) || "未知错误"}`));
    return;
  }
  const { items, counts } = view;
  const parts = [`${counts.total} 件`];
  if (counts.hit) parts.push(`${counts.hit} 件到价`);
  if (counts.needs_visit) parts.push(`${counts.needs_visit} 件 Coles 价格太旧`);
  $summary.textContent = parts.join(" · ");
  if (!items.length) {
    $list.replaceChildren(el("div", { class: "empty" },
      "清单是空的。打开 Coles 或 Woolworths 的商品页，在右下角的 price-cart 浮层里填目标价、加入清单。"));
    return;
  }
  $list.replaceChildren(...items.map(card));
}

async function load() {
  render(await send({ type: "listView" }));
}

// —— 每日检查（F4）：上次 / 下次检查、立即检查 ——
const $checkline = document.getElementById("checkline");
const $checknow = document.getElementById("checknow");

const clockText = (ms) => {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === today.toDateString()) return `今天 ${hm}`;
  if (d.toDateString() === tomorrow.toDateString()) return `明天 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
};

function runText(run) {
  if (run.error) return "出错了";
  const bits = [`查了 ${run.checked} 件`];
  if (run.failed) bits.push(`${run.failed} 件没查成功${run.blocked ? "（被拦）" : ""}`);
  if (run.triggered) bits.push(`${run.triggered} 件到价${run.notified || run.emailed ? "" : "（通知没发出去）"}`);
  if (run.email_error) bits.push(`邮件没发出去：${run.email_error}`);
  return bits.join("，");
}

async function loadStatus() {
  const s = await send({ type: "status" });
  if (!s.ok) { $checkline.textContent = ""; return; }
  const parts = [];
  parts.push(s.last_run ? `上次 ${ago(s.last_run.finished_at || s.last_run.started_at)}：${runText(s.last_run)}` : "还没检查过");
  if (s.next_at) parts.push(`下次 ${clockText(s.next_at)}`);
  $checkline.textContent = parts.join(" · ");
  $checknow.disabled = s.running;
  $checknow.textContent = s.running ? "检查中…" : "立即检查";
}

$checknow.addEventListener("click", async () => {
  $checknow.disabled = true;
  $checknow.textContent = "检查中…";
  const res = await send({ type: "runCheck" });
  flash(res.ok ? `检查完了：${runText(res.run)}` : res.error);
  await Promise.all([load(), loadStatus()]);
});

document.getElementById("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

load();
loadStatus();
