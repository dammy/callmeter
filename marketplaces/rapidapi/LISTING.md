# RapidAPI listing pack — Africa Receipt & Invoice Parser API

**Status:** ready to paste. Needs a RapidAPI provider account (owner action) and a CallMeter house key (Bridge/MAYKR).

## Basics
- **Name:** Africa Receipt & Invoice Parser
- **Category:** Data → OCR / Finance
- **Short description (≤ 100 chars):** Receipts, POS slips, mobile-money and tax invoices from NG, KE, GH, ZA to JSON.
- **Base URL:** `https://api.callmeter.dev`
- **Backend auth:** in *Gateway → Transformations*, add request header `X-Api-Key: <house key>` and `X-BizKernel-Acquisition: rapidapi`. Never show the key to users.
- **Spec:** import `openapi.rapidapi.json` from this folder.

## Long description
Parse receipts and tax invoices from Nigeria, Kenya, Ghana and South Africa into structured JSON in one call. Built for local formats: naira totals with kobo, M-Pesa and OPay confirmations, bank-transfer slips, FIRS/NRS-style tax invoices with TIN and VAT. Fail-closed: unreadable documents return an error rather than a guessed total.

## Plans
| Plan | Price / month | Quota | Overage | Rate limit |
|---|---:|---:|---:|---|
| Basic | $0 | 25 docs | hard limit | 2 req/s |
| Pro | $19 | 500 docs | $0.05 / doc | 5 req/s |
| Ultra | $79 | 3,000 docs | $0.04 / doc | 10 req/s |
| Mega | $249 | 12,000 docs | $0.03 / doc | 20 req/s |

Invoices count as 1.5 docs (set as a second quota object in RapidAPI).

## Endpoints
| Name | Method | Path |
|---|---|---|
| Parse receipt | POST | `/v1/docintel/extract/receipt` |
| Parse invoice | POST | `/v1/docintel/extract/invoice` |

Same listing pack works for API.market and Zyla API Hub (both import OpenAPI).
