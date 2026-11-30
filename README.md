# Price Cart

A Chrome extension for Australian grocery shoppers: while you browse **Coles** or **Woolworths**, it shows the price of the same product (matched by barcode) at the other store, keeps a price list with target prices, and alerts you when something drops to your target.

> Independent project — not affiliated with, endorsed by, or connected to Coles or Woolworths. The extension's interface is in Chinese (界面为中文).

## What it does

- **Price overlay on product pages.** On a Coles product page it looks up the same barcode at Woolworths and shows both prices (multi-buy deals are compared per unit). On a Woolworths product page it shows the Coles price you last saw for that item.
- **Price list.** Add a product with a target price from the overlay; manage everything from the toolbar popup (edit targets, pause, delete). Every price shows when it was seen; old prices are flagged.
- **Daily check + alerts.** Once a day (12:00 local time, or when Chrome next starts) it checks Woolworths prices for your list and shows a system notification when an item reaches its target. Optional email alerts through your own [Resend](https://resend.com) account.
- **Export / import** your list as a JSON file.

## How it treats the two websites

| | Coles | Woolworths |
|---|---|---|
| Background requests | **None.** Prices are read only from product pages you open yourself. | Product search by barcode and product detail, using the endpoints the Woolworths site itself uses, from your browser, ≥4 s apart; pauses for an hour if blocked. |
| When prices update | When you open the product page | Daily check, or when you view the same product at Coles |

The extension never bypasses bot protection, never opens hidden tabs, and only reads product data from pages you visit. See [PRIVACY.md](PRIVACY.md) — in short, everything stays in your browser and the developer receives nothing.

## Install

- **Chrome Web Store:** link coming soon.
- **From source:** download this repository, open `chrome://extensions`, turn on *Developer mode*, click *Load unpacked*, and choose the `app/` folder (not the repository root).

The first time, open woolworths.com.au once in the same browser — the Woolworths lookups use the cookies your browser already has.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Keep your list, price history and settings in your browser |
| `alarms` | Run the daily price check |
| `notifications` | Show price alerts |
| Host: `www.woolworths.com.au` | Look up the same product and check prices at Woolworths |
| Content scripts on `www.coles.com.au`, `www.woolworths.com.au` | Read the product data already on the page you are viewing and show the overlay |
| Optional host: `api.resend.com` | Only if you turn on email alerts (asked at that moment, removed when you turn them off) |

## Development

```bash
npm install
npm test            # vitest, no network
npm run pack        # → dist/price-cart-<version>.zip for the Chrome Web Store
```

- `app/` — the extension itself (Manifest V3, plain ES modules, no build step). Business logic lives in `app/lib/` and is unit-tested; `app/sw.js` only wires it to `chrome.*` APIs.
- `test/fixtures/` — trimmed test data: only the product fields the parsers need, generated from pages saved in October 2026 by `scripts/trim-fixtures.mjs` (the original full pages are not published).
- `dev/popup-preview.html` — preview the popup in a normal browser with in-memory storage (`python -m http.server` from the repo root, then open `/dev/popup-preview.html`).

## License

[MIT](LICENSE)
