# Chrome Web Store listing — Price Cart 1.0.0

Everything needed to fill in the Chrome Web Store developer dashboard. Upload `dist/price-cart-1.0.0.zip` (`npm run pack`).

## Store listing tab

- **Name** (from manifest): Price Cart – Supermarket Price Compare
- **Summary** (from manifest, 126/132 chars): Compare Coles and Woolworths prices on product pages, track target prices and get alerts. Not affiliated with either retailer.
- **Category:** Shopping
- **Language:** English
- **Visibility (Distribution tab):** Unlisted — only people with the link can install. Can be switched to Public later.
- **Screenshots (1280×800):** `store-assets/screenshot-1.png`, `-2.png`, `-3.png` (regenerate: start a static server in the repo root on port 8791, then the commands in "Regenerating screenshots" below)
- **Store icon:** `app/icons/icon128.png`
- **Homepage URL:** https://github.com/chrisudf/price-cart-extension
- **Support URL:** https://github.com/chrisudf/price-cart-extension/issues

### Description

```
Price Cart shows you the other supermarket's price while you shop online.

On a Coles product page, Price Cart looks up the same product (matched by barcode) at Woolworths and shows both prices side by side — multi-buy deals ("2 for $7") are compared per unit, and every price shows when it was seen. On a Woolworths product page, it shows the Coles price you last saw for that product.

• Add products to a price list with a target price, straight from the product page.
• Manage your list from the toolbar: edit targets, pause or remove items. Old prices are flagged so you know what to re-check.
• Once a day (at noon, or as soon as Chrome starts) Price Cart checks the Woolworths prices on your list and shows a notification when something reaches your target.
• Optional email alerts through your own Resend account (you provide your own API key).
• Export and import your list as a file.

How it treats the two websites
• Coles: Price Cart never sends requests to Coles. Coles prices come only from product pages you open yourself.
• Woolworths: it uses the same product search and product detail endpoints the Woolworths website uses, from your own browser, at a low rate.

Privacy: everything stays in your browser. There are no analytics, no tracking, no ads and no affiliate links, and the developer receives no data. Full policy: https://chrisudf.github.io/price-cart-extension/privacy.html

Price Cart is an independent project and is not affiliated with, endorsed by, or connected to Coles or Woolworths. The extension's interface is in Chinese.

Source code (MIT): https://github.com/chrisudf/price-cart-extension
```

## Privacy practices tab

- **Single purpose:** Compare prices of the same grocery product between Coles and Woolworths and alert the user when a product reaches the user's target price.
- **Permission justifications:**
  - `storage`: Stores the user's price list, target prices, price history and settings locally in the browser.
  - `alarms`: Runs the once-a-day price check of the Woolworths items on the user's list.
  - `notifications`: Shows a system notification when an item on the user's list reaches its target price.
  - Host permission `https://www.woolworths.com.au/*`: Looks up the same product at Woolworths by barcode and checks the Woolworths prices of items on the user's list, using the endpoints the Woolworths website itself uses.
  - Content scripts on `https://www.coles.com.au/*` and `https://www.woolworths.com.au/*`: Read the product data already loaded on the product page the user is viewing, and display the price comparison overlay. The scripts do nothing on non-product pages.
  - Optional host permission `https://api.resend.com/*`: Only requested if the user turns on email alerts; sends the user's own price alerts through the user's own Resend account. Removed when email alerts are turned off.
- **Remote code:** No, I am not using remote code. (All code ships in the package; no `eval`, no remotely hosted scripts.)
- **Data usage — what the extension collects:** None of the listed categories is collected by the developer. (Product data from pages the user opens and the user's list are stored only locally in the user's browser and never sent to the developer. If the user enables email alerts, the alert content is sent to Resend on the user's behalf with the user's own API key, to addresses the user entered.)
- **Certifications:** tick all three — not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used or transferred to determine creditworthiness or for lending.
- **Privacy policy URL:** https://chrisudf.github.io/price-cart-extension/privacy.html

## Compliance checklist (docs/EXTENSION_PLAN.md §7)

- [x] Name/icon don't start with or imitate Coles / Woolworths; no retailer logos or colours; "not affiliated" in summary, description, README, privacy policy
- [x] Single purpose stated
- [x] Privacy policy: data stays local, what is read, what requests are made, no collection / sale (PRIVACY.md → docs/privacy.html on GitHub Pages)
- [x] Price freshness: every price shows when it was seen; prices older than 7 days are flagged; no "lowest price anywhere" claims
- [x] No affiliate links
- [x] Every permission justified (above); `api.resend.com` is optional and only requested on use
- [x] MIT licence; README links the privacy policy
- [ ] Developer account (one-time US$5 registration) — **the owner does this**
- [ ] Submit for review — **ask the owner before submitting**

## Regenerating screenshots

```powershell
# in the repo root, with a static server running:  python -m http.server 8791 --bind 127.0.0.1
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
1..3 | % { & $chrome --headless=new --hide-scrollbars --force-device-scale-factor=1 --user-data-dir="$env:TEMP\pc-shots" --window-size=1280,800 --virtual-time-budget=6000 --screenshot="$PWD\store-assets\screenshot-$_.png" "http://127.0.0.1:8791/dev/store-shots.html?shot=$_" }
```
