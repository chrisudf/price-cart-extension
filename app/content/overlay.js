// 隔离世界：收页面上下文脚本发来的商品数据 → 交给 service worker → 画浮层（Shadow DOM，X0 S3）。
// 浮层里的文字一律用 textContent，不拼 HTML。
(() => {
  const CHANNEL = "price-cart";
  const STORE = location.hostname.endsWith("coles.com.au") ? "coles" : "woolworths";
  const PRODUCT_RE = STORE === "coles" ? /^\/product\/(?:.+-)?(\d+)\/?$/i : /^\/shop\/productdetails\/(\d+)/i;
  const MISSING_AFTER_MS = 5000;

  const state = { view: null, error: null, busy: false, collapsed: false, note: null, pathId: null, lastSent: null };
  let host = null;
  let root = null;
  let missingTimer = null;

  // —— 小工具 ——
  const fmt = (c) => (c === null || c === undefined ? "—" : `$${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`);
  const parseMoney = (text) => {
    const m = /^\s*\$?\s*(\d+)(?:\.(\d{1,2}))?\s*$/.exec(text || "");
    if (!m) return null;
    const cents = Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0"));
    return cents > 0 ? cents : null;
  };
  const ago = (isoText) => {
    if (!isoText) return "";
    const min = Math.max(0, Math.round((Date.now() - Date.parse(isoText)) / 60000));
    if (min < 1) return "刚刚";
    if (min < 60) return `${min} 分钟前`;
    if (min < 48 * 60) return `${Math.round(min / 60)} 小时前`;
    return `${Math.round(min / 1440)} 天前`;
  };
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
  const send = (msg) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) resolve({ ok: false, error: "插件刚更新过，请刷新页面" });
        else resolve(res || { ok: false, error: "没有回应" });
      });
    } catch (e) {
      resolve({ ok: false, error: "插件刚更新过，请刷新页面" });
    }
  });
  const pathProductId = () => {
    const m = PRODUCT_RE.exec(location.pathname);
    return m ? m[1] : null;
  };

  // —— 浮层 ——
  const CSS = `
    :host { all: initial; }
    .box { --bg:#ffffff; --fg:#1d1d1f; --muted:#6b6b70; --line:#e3e3e8; --accent:#0a7d3e; --warn:#b3261e; --chip:#f2f2f5;
      font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg);
      border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,.18);
      width: 300px; max-width: calc(100vw - 32px); padding: 10px 12px; box-sizing: border-box; }
    @media (prefers-color-scheme: dark) {
      .box { --bg:#1f1f22; --fg:#f2f2f5; --muted:#a1a1a8; --line:#38383d; --accent:#4cc38a; --warn:#ff8a80; --chip:#2c2c30; }
    }
    .head { display:flex; align-items:center; justify-content:space-between; margin-bottom:6px; }
    .brand { font-weight:600; font-size:12px; letter-spacing:.02em; color: var(--muted); }
    button { font: inherit; cursor: pointer; border-radius: 6px; border: 1px solid var(--line); background: var(--chip); color: var(--fg); padding: 3px 9px; }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.link { border: none; background: none; color: var(--muted); padding: 0 2px; }
    button:disabled { opacity: .6; cursor: default; }
    .row { display:flex; align-items:baseline; justify-content:space-between; gap:8px; padding:4px 0; }
    .row + .row { border-top: 1px dashed var(--line); }
    .store { font-weight:600; }
    .price { font-size:16px; font-weight:700; font-variant-numeric: tabular-nums; }
    .win .price { color: var(--accent); }
    .sub { color: var(--muted); font-size:12px; }
    .stale { color: var(--warn); }
    .verdict { margin:6px 0 2px; font-weight:600; }
    .note { color: var(--muted); font-size:12px; margin-top:4px; }
    .err { color: var(--warn); font-size:12px; margin-top:4px; }
    .form { display:flex; gap:6px; align-items:center; margin-top:8px; flex-wrap: wrap; }
    input { font: inherit; width: 76px; padding: 3px 6px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
    a { color: inherit; }
    .pill { all: unset; cursor: pointer; font: 600 12px/1 system-ui, sans-serif; background: #1d1d1f; color: #fff; padding: 8px 12px; border-radius: 999px; box-shadow: 0 4px 16px rgba(0,0,0,.25); }
  `;

  function mount() {
    host = document.createElement("div");
    host.id = "price-cart-overlay";
    host.style.cssText = "all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647";
    root = host.attachShadow({ mode: "closed" });
    document.documentElement.appendChild(host);
  }

  // 页面重绘把浮层删了就重挂
  new MutationObserver(() => {
    if (host && !host.isConnected && state.pathId) {
      document.documentElement.appendChild(host);
    }
  }).observe(document.documentElement, { childList: true });

  function sideRow(s, isHere, win) {
    const bits = [];
    if (s.status !== "ok") bits.push("查价失败");
    else if (!s.available) bits.push("缺货");
    // 有多件优惠且折合更便宜：大字是折合价（参与比较的就是它），小字写单件价
    if (s.multibuy_qty) bits.push(`买满 ${s.multibuy_qty} 件时每件价 · 单买 ${fmt(s.price_cents)}`);
    else if (s.promo_text) bits.push(s.promo_text);
    if (s.was_cents) bits.push(`原价 ${fmt(s.was_cents)}`);
    if (s.unit_price_text) {
      // 店家写的单价明显不对时，显示插件按规格算的，并说明
      bits.push(s.unit_price_corrected ? `${s.unit_price_text}（按规格折算；网站写的 ${s.unit_price_original} 有误）` : s.unit_price_text);
    }
    const when = isHere ? "本页" : ago(s.seen_at);
    return el("div", { class: `row${win ? " win" : ""}` },
      el("div", {},
        el("div", { class: "store" }, isHere ? s.store_name : el("a", { href: s.url, target: "_blank", rel: "noopener" }, s.store_name)),
        el("div", { class: "sub" }, bits.join(" · ") || " ")),
      el("div", { style: "text-align:right" },
        el("div", { class: "price" }, fmt(s.multibuy_qty ? s.effective_cents : s.price_cents)),
        el("div", { class: `sub${s.stale ? " stale" : ""}` }, when)));
  }

  function verdict(v) {
    if (!v.other || !v.cheaper) return null;
    if (v.cheaper === "same") return "两家一样价";
    const winner = v.cheaper === v.here.store ? v.here : v.other;
    const loser = winner === v.here ? v.other : v.here;
    return `${winner.store_name} 每件便宜 ${fmt(loser.effective_cents - winner.effective_cents)}`;
  }

  function itemForm(v) {
    const input = el("input", { type: "text", inputmode: "decimal", "aria-label": "目标价",
      value: v.item ? (v.item.target_cents / 100).toFixed(2) : v.suggested_target_cents ? (v.suggested_target_cents / 100).toFixed(2) : "" });
    const submit = async () => {
      const cents = parseMoney(input.value);
      if (cents === null) { state.note = "目标价要填金额，比如 4.50"; return render(); }
      state.busy = true; state.note = null; render();
      const res = v.item
        ? await send({ type: "setTarget", item_id: v.item.id, target_cents: cents })
        : await send({ type: "addItem", store: v.here.store, product_id: v.here.product_id, target_cents: cents });
      state.busy = false;
      if (!res.ok) { state.note = res.error; return render(); }
      state.note = v.item ? "目标价已保存" : res.paired ? "已加入清单（两家都记上了）" : "已加入清单";
      refresh();
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    const remove = async () => {
      state.busy = true; render();
      const res = await send({ type: "removeItem", item_id: v.item.id });
      state.busy = false;
      state.note = res.ok ? "已移出清单" : res.error;
      refresh();
    };
    return el("div", { class: "form" },
      el("span", { class: "sub" }, v.item ? "已在清单 · 目标价" : "目标价"),
      input,
      el("button", { class: "primary", onclick: submit, disabled: state.busy }, v.item ? "保存" : "加入清单"),
      v.item ? el("button", { class: "link", onclick: remove, disabled: state.busy, title: "移出清单" }, "移出") : null);
  }

  function render() {
    if (!state.pathId) { if (host) host.style.display = "none"; return; }
    if (!host) mount();
    host.style.display = "";
    const toggle = () => { state.collapsed = !state.collapsed; chrome.storage.local.set({ "ui:collapsed": state.collapsed }); render(); };
    const v = state.view;
    if (state.collapsed) {
      const price = v && v.ok ? fmt((v.cheaper && v.cheaper !== "same" && v.other && v.cheaper === v.other.store ? v.other : v.here).effective_cents) : "";
      root.replaceChildren(el("style", {}, CSS), el("button", { class: "pill", onclick: toggle, title: "展开 price-cart" }, `price-cart ${price}`.trim()));
      return;
    }
    const body = [];
    if (state.error) body.push(el("div", { class: "err" }, state.error));
    else if (!v) body.push(el("div", { class: "note" }, "读取价格…"));
    else if (!v.ok) body.push(el("div", { class: "err" }, v.error));
    else {
      const winStore = v.cheaper && v.cheaper !== "same" ? v.cheaper : null;
      body.push(sideRow(v.here, true, winStore === v.here.store));
      if (v.other) body.push(sideRow(v.other, false, winStore === v.other.store));
      const verdictText = verdict(v);
      if (verdictText) body.push(el("div", { class: "verdict" }, verdictText));
      if (v.auto_paired) body.push(el("div", { class: "note" }, "按条形码归到了清单里的同一条目"));
      if (v.other_note) body.push(el("div", { class: "note" }, v.other_note));
      if (v.coles_search_url) body.push(el("div", { class: "note" }, el("a", { href: v.coles_search_url, target: "_blank", rel: "noopener" }, "去 Coles 搜这件 ↗")));
      body.push(itemForm(v));
    }
    if (state.note) body.push(el("div", { class: "note" }, state.note));
    root.replaceChildren(el("style", {}, CSS), el("div", { class: "box", role: "region", "aria-label": "price-cart 比价" },
      el("div", { class: "head" }, el("span", { class: "brand" }, "price-cart"),
        el("button", { class: "link", onclick: toggle, title: "收起", "aria-label": "收起" }, "—")),
      ...body));
  }

  // —— 数据流 ——
  async function handleProduct(raw, id) {
    state.lastSent = { raw, id };
    const view = await send({ type: "pageProduct", store: STORE, raw });
    if (!state.lastSent || state.lastSent.id !== id) return; // 已经跳到别的商品了
    state.view = view;
    state.error = null;
    render();
  }

  function refresh() {
    if (state.lastSent) handleProduct(state.lastSent.raw, state.lastSent.id);
    else render();
  }

  function onPath() {
    const id = pathProductId();
    if (id === state.pathId) return;
    state.pathId = id;
    state.view = null;
    state.error = null;
    state.note = null;
    state.lastSent = null;
    clearTimeout(missingTimer);
    if (id) {
      missingTimer = setTimeout(() => {
        if (state.pathId === id && !state.view) { state.error = "读不到这页的价格，刷新一下页面试试"; render(); }
      }, MISSING_AFTER_MS);
    }
    render();
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.channel !== CHANNEL || d.store !== STORE) return;
    onPath();
    if (d.kind === "product") {
      const rawId = String(STORE === "coles" ? d.raw && d.raw.id : d.raw && d.raw.Product && d.raw.Product.Stockcode);
      // Woolworths 页面也会请求别的商品的详情（比如推荐位）：只认地址栏里这件
      if (!state.pathId || rawId !== state.pathId) return;
      if (state.lastSent && state.lastSent.id === rawId && state.view) return; // 同一件重复上报
      handleProduct(d.raw, rawId);
    } else if (d.kind === "missing" && state.pathId) {
      state.error = "读不到这页的价格，刷新一下页面试试";
      render();
    }
  });

  // 地址变了（站内跳转）：Coles 有 router 事件，Woolworths 靠轮询
  setInterval(onPath, 700);

  chrome.storage.local.get("ui:collapsed").then((v) => {
    state.collapsed = !!v["ui:collapsed"];
    onPath();
    window.postMessage({ channel: CHANNEL, kind: "hello" }, location.origin);
  });
})();
