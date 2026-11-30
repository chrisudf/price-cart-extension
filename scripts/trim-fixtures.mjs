// 生成公开仓库用的精简测试数据。
//
// 原始测试数据是 2026-10 从两家网站存下来的整页 HTML / JSON（在私有仓库里，不公开：那是网站的内容）。
// 这里只留下解析器用到的字段（商品 ID、名称、品牌、规格、条形码、价格、促销、有货、图片路径），
// 页面结构、脚本、文案一律不带；拦截页换成只含识别标记的最小页面。
//
//   node scripts/trim-fixtures.mjs <原始 fixtures 目录> [输出目录，默认 test/fixtures]

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [src, out = "test/fixtures"] = process.argv.slice(2);
if (!src) {
  console.error("用法：node scripts/trim-fixtures.mjs <原始 fixtures 目录> [输出目录]");
  process.exit(1);
}

const NEXT_RE = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/;
const pick = (obj, keys) => (obj && typeof obj === "object"
  ? Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]])) : obj);

// —— Coles ——
function colesProduct(p) {
  if (!p || p._type && p._type !== "PRODUCT") return p && { _type: p._type };
  const pricing = p.pricing && {
    ...pick(p.pricing, ["now", "was", "comparable", "offerDescription", "priceDescription"]),
    multiBuyPromotion: p.pricing.multiBuyPromotion ? pick(p.pricing.multiBuyPromotion, ["minQuantity", "reward"]) : null,
  };
  return {
    ...pick(p, ["_type", "id", "name", "brand", "size", "gtin", "availability"]),
    imageUris: (p.imageUris || []).slice(0, 1).map((i) => ({ uri: i.uri })),
    pricing,
  };
}

function colesPage(html, kind) {
  const data = JSON.parse(NEXT_RE.exec(html)[1]);
  const props = data.props.pageProps;
  let pageProps;
  let links = "";
  if (kind === "pdp") {
    pageProps = { product: colesProduct(props.product) };
  } else {
    pageProps = { searchResults: { results: props.searchResults.results.map(colesProduct) } };
    const hrefs = [...new Set([...html.matchAll(/href="(\/product\/[^"]+)"/g)].map((m) => m[1]))];
    links = hrefs.map((h) => `<a href="${h}"></a>`).join("\n");
  }
  const next = JSON.stringify({ props: { pageProps }, page: kind === "pdp" ? "/product/[slug]" : "/search/products" });
  // 正常页面里也引用了 Imperva 的脚本（_Incapsula_Resource），解析器不能因此误判为被拦，所以保留这个标记
  return `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title><script src="/_Incapsula_Resource?fixture=1"></script></head><body>
${links}
<script id="__NEXT_DATA__" type="application/json">${next}</script>
</body></html>
`;
}

const BLOCKED = {
  "blocked_incapsula_iframe.html": `<html style="height:100%"><head><META NAME="ROBOTS" CONTENT="NOINDEX, NOFOLLOW"></head><body style="margin:0;height:100%"><iframe id="main-iframe" src="/_Incapsula_Resource?fixture=1" frameborder=0 width="100%" height="100%">Request unsuccessful. Incapsula incident ID: 0-0</iframe></body></html>\n`,
  "blocked_pardon_interruption.html": `<!DOCTYPE html><html><head><title>Pardon Our Interruption</title></head><body><h1>Pardon Our Interruption</h1><p>fixture</p></body></html>\n`,
};

// —— Woolworths ——
function wwProduct(p) {
  const centre = p.CentreTag && {
    TagContent: p.CentreTag.TagContent ?? null,
    MultibuyData: p.CentreTag.MultibuyData ? pick(p.CentreTag.MultibuyData, ["Quantity", "Price", "CupTag"]) : null,
  };
  return {
    ...pick(p, ["Stockcode", "Name", "Brand", "PackageSize", "UrlFriendlyName", "Barcode", "Price", "WasPrice",
      "CupString", "IsAvailable", "IsHalfPrice", "MediumImageFile"]),
    HeaderTag: p.HeaderTag ? pick(p.HeaderTag, ["Content"]) : null,
    CentreTag: centre ?? null,
  };
}

function wwJson(text, name) {
  const d = JSON.parse(text);
  if (name.startsWith("detail_")) {
    return d.Product ? { Product: wwProduct(d.Product) } : d; // 不存在的商品：原样（只有一行错误信息）
  }
  return {
    Products: (d.Products || []).map((g) => ({ Products: (g.Products || []).map(wwProduct) })),
    SearchResultsCount: d.SearchResultsCount,
  };
}

// —— 输出 ——
let n = 0;
const write = (dir, name, content) => {
  mkdirSync(join(out, dir), { recursive: true });
  writeFileSync(join(out, dir, name), content);
  n++;
};
for (const name of readdirSync(join(src, "coles"))) {
  if (BLOCKED[name]) write("coles", name, BLOCKED[name]);
  else write("coles", name, colesPage(readFileSync(join(src, "coles", name), "utf8"), name.startsWith("pdp_") ? "pdp" : "search"));
}
for (const name of readdirSync(join(src, "woolworths"))) {
  write("woolworths", name, JSON.stringify(wwJson(readFileSync(join(src, "woolworths", name), "utf8"), name), null, 1) + "\n");
}
for (const name of readdirSync(join(src, "export"))) {
  write("export", name, readFileSync(join(src, "export", name), "utf8"));
}
console.log(`写了 ${n} 个精简测试数据到 ${out}`);
