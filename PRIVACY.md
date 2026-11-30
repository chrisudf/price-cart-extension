# Privacy Policy — Price Cart

_Last updated: 30 November 2026_

Price Cart is a browser extension that shows the price of the same product (same barcode) at Coles and Woolworths while you browse their websites, and alerts you when an item reaches your target price. It is an independent project and is not affiliated with, endorsed by, or connected to Coles or Woolworths.

**Short version: everything stays in your browser. The developer receives no data at all.**

## What the extension stores

Stored only in your browser (`chrome.storage.local`) on your own computer:

- Your price list: product names, product links, barcodes, the target prices you set, and the price history the extension has seen.
- Your settings, including — only if you turn on email alerts — your own Resend API key and the email addresses you entered.

Nothing is stored on any server run by the developer. Uninstalling the extension deletes all of it.

## What the extension reads

- **On coles.com.au and woolworths.com.au product pages that you open**, it reads the product data the page has already loaded (product ID, name, brand, size, barcode, price, promotion, availability, image link). It does not read anything else on those pages, and does not run on any other website.
- It does not read your browsing history, your account details, your trolley, or any form you fill in.

## Network requests the extension makes

- **Woolworths** (`www.woolworths.com.au`): to show the Woolworths price while you look at a Coles product, and once a day to check the Woolworths prices on your list, the extension calls the same product search / product detail endpoints the Woolworths website itself uses, from your browser, at a low rate (at least 4 seconds apart; it stops for an hour if it is blocked).
- **Coles**: the extension never sends requests to Coles. Coles prices are only read from pages you open yourself.
- **Resend** (`api.resend.com`) — only if you turn on email alerts: when an item reaches its target price, the alert (product names, prices and links) is sent through your own Resend account to the email addresses you entered. Access to `api.resend.com` is an optional permission that is only requested when you turn email alerts on, and is removed when you turn them off.

There are no analytics, no tracking, no advertising, and no affiliate links. Your data is never sold or shared.

## Export files

"Export list" saves your list (items, target prices, price history) to a JSON file on your computer. The export never includes your email settings or API key. What you do with that file is up to you.

## Changes and contact

If this policy changes, the new version will be published at this address with a new date. Questions: please open an issue at https://github.com/chrisudf/price-cart-extension/issues.

---

## 隐私政策（中文）

Price Cart 是一个浏览器插件：你逛 Coles / Woolworths 网站时，显示另一家同款（同条形码）的价格，并在到达你设的目标价时提醒你。本项目独立开发，与 Coles、Woolworths 无关。

**简单说：所有数据都只在你的浏览器里，开发者收不到任何数据。**

- **存什么**：你的清单（商品名、链接、条形码、目标价、看到过的价格）和设置，都只存在你电脑上的浏览器里（`chrome.storage.local`）。只有你打开邮件提醒时，才会存你自己的 Resend API key 和收件邮箱。卸载插件即全部删除。
- **读什么**：只在你打开的 Coles / Woolworths 商品页上，读页面已经加载的商品数据（ID、名称、品牌、规格、条形码、价格、促销、有货、图片链接）。不读其他内容，不在其他网站运行，不读浏览记录、账号、购物车。
- **发什么请求**：Woolworths——查同款和每天查一次清单里的价格，用 Woolworths 网站自己用的接口，从你的浏览器低频发出（间隔至少 4 秒，被拦就停一小时）；Coles——插件从不请求，价格只来自你自己打开的页面；Resend——只在你打开邮件提醒时，把到价提醒（商品名、价格、链接）通过你自己的 Resend 账号发到你填的邮箱，这个权限是可选的，打开时才申请、关掉时收回。
- 没有统计、没有追踪、没有广告、没有返佣链接，数据不出售、不分享。
- 导出的文件只包含清单，不包含邮件设置和 key。
- 有问题请到 https://github.com/chrisudf/price-cart-extension/issues 提。
