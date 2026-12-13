# Marketplace channels (fiat)

CallMeter's x402 rail stays live, but agent-side x402 demand is small across the whole ecosystem. These packs sell the same receipt and invoice parsing where buyers already pay by card, and the marketplace pays us out. No Paystack or Flutterwave on CallMeter, so the 15 Sep fiat lock is untouched.

| Channel | Pack | Revenue share | Payout |
|---|---|---|---|
| Apify Store | `apify/africa-receipt-invoice-parser` | 80% to us | monthly, PayPal or bank |
| RapidAPI | `rapidapi/` | 75% to us (25% fee) | monthly, PayPal |
| API.market / Zyla | `rapidapi/openapi.rapidapi.json` | 80% / varies | monthly |

## Wiring (Bridge / MAYKR)
1. Mint one house key per channel: `npm run cli -- keys:create --name house-apify` (and `house-rapidapi`). Credit it with `npm run cli -- topup --key-id … --amount 5000` (that calls `/v1/sandbox/topup`; if prod refuses it, credit the key through the admin path MAYKR uses). Set its daily ceiling above $50 if needed.
2. Every call sends `X-BizKernel-Acquisition: apify_store` or `rapidapi`, for attribution. The snapshot still books credit debits as untagged today, which is why the payout report is the revenue truth.
3. Apify: `apify push` from the actor folder, set secret `CALLMETER_API_KEY`, enable pay-per-event with `.actor/pay_per_event.json`.
4. RapidAPI: import the OpenAPI file, add the two backend headers, set the plans from `LISTING.md`.

Revenue truth is the marketplace payout report, not the CallMeter ledger.
