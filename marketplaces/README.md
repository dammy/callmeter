# Marketplace channels (fiat)

CallMeter's x402 rail stays live, but agent-side x402 demand is small across the whole ecosystem. These packs sell the same receipt and invoice parsing where buyers already pay by card, and the marketplace pays us out. No Paystack or Flutterwave on CallMeter, so the 15 Sep fiat lock is untouched.

| Channel | Pack | What we keep | Payout |
|---|---|---|---|
| Apify Store | `apify/africa-receipt-invoice-parser` | 80% of pay-per-event revenue minus Apify platform usage of the runs | monthly, issued days 21-25 for the previous month; PayPal or Wise from $20, other methods from $100; KYC required |
| RapidAPI | `rapidapi/` | 75% (flat 25% fee) minus PayPal fees | PayPal only; a month's charges paid at the end of the following month |
| API.market / Zyla | `rapidapi/openapi.rapidapi.json` | varies | not yet checked |

Revenue truth is the marketplace payout report, not the CallMeter ledger: house-key credits are internal metering.

## How the money flows

Buyer pays the marketplace by card. The marketplace calls CallMeter with a **house key** (one per channel) that the kernel meters in credits. House credits are granted by the operator, never bought; the marketplace payout is the income.

## Owner checklist

### 0. Kernel (once, both channels)
1. Mint `house-apify` and `house-rapidapi` keys (`POST /v1/keys` with the admin token, `rpmLimit` 600, `burstLimit` 60).
2. Fund both with the operator script in `rapidapi/KERNEL_PATCH.md` ("Funding a house key"): production has no HTTP route that grants credits.
3. RapidAPI only, and for photos over ~730 KB on either channel: review and deploy `rapidapi/KERNEL_PATCH.diff`.

### 1. Apify Store
1. Apify Console > **Development > My Actors > Develop new** (any template), then its **Source** tab: Source type **Git repository**, Git URL `https://github.com/dammy/callmeter#main:marketplaces/apify/africa-receipt-invoice-parser` (after this branch is merged; `#revenue/marketplace-channels:marketplaces/apify/africa-receipt-invoice-parser` to try it first). The repo is public, so no deployment key is needed.
2. Actor **Settings**: name `africa-receipt-invoice-parser`. **Environment variables**: add `CALLMETER_API_KEY` = the `house-apify` key, tick **Secret**.
3. **Build**, then **Start** with `examples/input.example.json`; check one `ok: true` row.
4. **Publishing** tab: accept the Store publishing terms; billing and payout details (PayPal or Wise); **Monetization > Set up monetization > Pay per event**: primary event `receipt-parsed` $0.12, event `invoice-parsed` $0.18 (titles and descriptions in `.actor/pay_per_event.json`); keep `apify-actor-start` at default; **delete `apify-default-dataset-item`** (otherwise uncharged error rows are billed); leave "Users absorb platform costs" off.
5. Display information: icon `../../icon.png`, categories (AI, Developer tools, Business). Then **Publish on Store**. Listing checks can take up to 3 business days.
6. Insights > Payouts: verify identity (KYC) so the first month's payout is not rolled over.

### 2. RapidAPI
Follow `rapidapi/LISTING.md` (key model, gateway settings, plans). The proxy secret copied from RapidAPI goes to `fly secrets` as `RAPIDAPI_PROXY_SECRET`.
