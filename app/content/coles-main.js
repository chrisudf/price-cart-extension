// Coles 页面上下文（MAIN world）：只读页面自己已有的数据，不发任何请求（X0 S2）。
// 首屏读 __NEXT_DATA__；站内跳转后 __NEXT_DATA__ 不更新，读 next.router 里的。
(() => {
  const CHANNEL = "price-cart";
  const post = (data) => window.postMessage({ channel: CHANNEL, store: "coles", path: location.pathname, ...data }, location.origin);
  const isProduct = () => location.pathname.startsWith("/product/");

  const fromRouter = () => {
    const r = window.next && window.next.router;
    const c = r && r.components && r.components[r.route];
    return (c && c.props && c.props.pageProps && c.props.pageProps.product) || null;
  };

  const report = (raw) => {
    if (!isProduct()) post({ kind: "not-product" });
    else if (raw) post({ kind: "product", raw });
    else post({ kind: "missing" });
  };

  if (isProduct()) {
    let raw = null;
    try {
      raw = JSON.parse(document.getElementById("__NEXT_DATA__").textContent).props.pageProps.product;
    } catch (e) { /* 读不到就报 missing */ }
    report(raw);
  }

  // content script 准备好以后会来要一次（防止它比这里晚加载、错过了第一条消息）
  window.addEventListener("message", (ev) => {
    if (ev.source === window && ev.data && ev.data.channel === CHANNEL && ev.data.kind === "hello") {
      report(fromRouter());
    }
  });

  let tries = 0;
  const hook = () => {
    const r = window.next && window.next.router;
    if (!r || !r.events) return false;
    r.events.on("routeChangeComplete", () => report(fromRouter()));
    return true;
  };
  if (!hook()) {
    const t = setInterval(() => { if (hook() || ++tries > 20) clearInterval(t); }, 500);
  }
})();
