// Woolworths 页面上下文（MAIN world）：旁听页面自己请求的商品详情接口，不发任何请求（X0）。
// 响应原样（解析成对象后）交给 content script，解析在 service worker 里做。
(() => {
  const CHANNEL = "price-cart";
  const RE = /\/apis\/ui\/product\/detail\/(\d+)/;
  let last = null;

  const emit = (text) => {
    let data;
    try {
      data = typeof text === "string" ? JSON.parse(text) : text;
    } catch (e) {
      return; // 不是 JSON（可能被拦），忽略
    }
    if (!data || typeof data !== "object") return;
    last = data;
    window.postMessage({ channel: CHANNEL, store: "woolworths", path: location.pathname, kind: "product", raw: data }, location.origin);
  };

  const of = window.fetch;
  window.fetch = async function (...args) {
    const res = await of.apply(this, args);
    try {
      const u = String((args[0] && args[0].url) || args[0]);
      if (RE.test(u) && res.ok) res.clone().text().then(emit, () => {});
    } catch (e) { /* 不影响页面 */ }
    return res;
  };

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (RE.test(String(url))) {
      this.addEventListener("load", () => {
        try {
          if (this.status !== 200) return;
          emit(this.responseType === "" || this.responseType === "text" ? this.responseText : this.response);
        } catch (e) { /* 不影响页面 */ }
      });
    }
    return open.apply(this, arguments);
  };

  // content script 比这里晚加载（document_idle），来要时把最后一次看到的再发一遍
  window.addEventListener("message", (ev) => {
    if (ev.source === window && ev.data && ev.data.channel === CHANNEL && ev.data.kind === "hello" && last) emit(last);
  });
})();
