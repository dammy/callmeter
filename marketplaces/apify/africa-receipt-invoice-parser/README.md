# Africa Receipt & Invoice Parser (NGN, KES, GHS, ZAR)

Turn receipts and tax invoices from **Nigeria, Kenya, Ghana and South Africa** into clean, structured JSON: merchant or seller, tax ID, date, currency, subtotal, VAT and line items.

It is tuned for documents most generic parsers trip on: naira totals with kobo, `₦` and `NGN` side by side, POS (Verve) slips, OPay, PalmPay and Paystack confirmations, M-Pesa and mobile-money receipts, bank-transfer slips, and tax invoices that print a TIN or KRA PIN and a VAT line.

**It never guesses money.** If a total cannot be read, it is returned as `null` and the document is marked `ok: false`. **You are only charged for documents that come back parsed.**

## What you get for each document

| Field | Example | Notes |
|---|---|---|
| `merchantName` | `MAMA CHIKA PROVISIONS` | Merchant or seller as printed |
| `merchantTaxId` | `01234567-0001` | TIN, KRA PIN or VAT number, if printed |
| `documentNumber` | `MC-2026-0912` | Receipt or invoice number, if printed |
| `issuedAt` | `2026-09-12` | `YYYY-MM-DD`; ambiguous `12/08/2026` dates are read day-first |
| `currency` | `NGN` | ISO code; `currencySource` says whether it came from the document or your hint |
| `subtotal`, `vatRate`, `vatAmount`, `total` | `57500`, `7.5`, `4312.5`, `61812.5` | Major units (naira, not kobo) |
| `lineItemCount` + `document.line_items` | `2` | Description and amount per line |
| `warnings` | `[]` | For example a VAT amount that does not match the printed rate |
| `confidence` | `0.95` | Overall extraction confidence, 0 to 1 |
| `document` | `{ … }` | The full structured result (payment method, buyer, amount paid, balance due, locale hints) |

Example row:

```json
{
  "source": "text[0]",
  "ok": true,
  "billedEvent": "receipt-parsed",
  "merchantName": "MAMA CHIKA PROVISIONS",
  "merchantTaxId": "01234567-0001",
  "issuedAt": "2026-09-12",
  "country": "NG",
  "currency": "NGN",
  "subtotal": 57500,
  "vatRate": 7.5,
  "vatAmount": 4312.5,
  "total": 61812.5,
  "lineItemCount": 2,
  "warnings": [],
  "document": {
    "doc_type": "receipt",
    "line_items": [
      { "description": "Rice 50kg", "amount": 48000 },
      { "description": "Palm oil 5L", "amount": 9500 }
    ],
    "payment": { "method": "pos" }
  }
}
```

## Pricing

Pay per document, no subscription:

| Event | Price |
|---|---|
| Receipt parsed | **$0.12** |
| Invoice parsed | **$0.18** |

Not charged: documents that fail to download, unsupported or oversized files, documents where no total or priced line item could be read, and anything the service rejects. They still appear in the dataset with `ok: false` and an `errorCode`, so you can see what happened. Apify's small standard run-start event applies to each run.

Set **Maximum cost per run** in the run options and the Actor stops before starting a document it could not charge for.

## Input

Choose **Receipt** or **Tax invoice** for the run, then give documents in any mix of:

| Field | What it takes |
|---|---|
| `fileUrls` | Public links to JPEG, PNG, WEBP or PDF files |
| `uploadedFiles` | Files uploaded in the input form |
| `base64Files` | For API callers: `[{"data": "<base64>", "filename": "slip.jpg"}]` |
| `texts` | OCR output or copied text, one document per item (fastest if you already have the text) |
| `countryHint`, `currencyHint` | Optional. Only fill the country or currency column when the document shows none; they never override what is printed |

**File size:** up to about **730 KB per file** today. Phone photos are often larger: resize to 1200 to 1600 px on the long side (that keeps receipts readable) or send the text. HEIC photos must be converted to JPEG first.

Example input:

```json
{
  "documentType": "receipt",
  "fileUrls": ["https://example.com/receipts/pos-slip.jpg"],
  "texts": ["MAMA CHIKA PROVISIONS\nRice 50kg ₦48,000\nPalm oil 5L ₦9,500\nSubtotal ₦57,500\nVAT 7.5% ₦4,312.50\nTotal ₦61,812.50"],
  "countryHint": "NG"
}
```

## Call it from code

```bash
curl -X POST "https://api.apify.com/v2/acts/<username>~africa-receipt-invoice-parser/run-sync-get-dataset-items?token=$APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"documentType":"invoice","texts":["TAX INVOICE\nTIN: 01012345-0001\nSubtotal ₦2,380,000\nVAT 7.5% ₦178,500\nTotal NGN 2,558,500"]}'
```

## Typical uses

- Expense and reimbursement tools for teams in Nigeria, Kenya, Ghana and South Africa
- Accountants capturing client receipts and supplier invoices before VAT returns
- Merchants and marketplaces checking bank-transfer and mobile-money receipts before releasing goods
- Teams preparing for e-invoicing who need supplier invoices as data first

### A note on Nigerian VAT and e-invoicing

Nigeria's standard VAT rate is 7.5%, and the Nigeria Revenue Service (NRS) is rolling out mandatory e-invoicing in phases by turnover band (large taxpayers first, then medium and smaller businesses through 2027). This Actor **reads** existing receipts and invoices into data. It is not an accredited e-invoicing system, it does not validate a TIN against any register, and it does not submit anything to NRS or any other tax authority. Always check figures that feed a tax return.

## Accuracy and limits

- Clear photos and PDFs work best; crumpled or very dark thermal slips may come back `ok: false`.
- One run parses one document type. Run twice to mix receipts and invoices.
- Tuned for English-language documents.
- Amounts are returned as printed. The Actor does not convert currencies.

## Privacy

Documents are sent over HTTPS to the CallMeter document-extraction API (api.callmeter.dev), which does the parsing. CallMeter keeps the parsed result with its request record so a retried request returns the same answer. Results are written to your run's dataset. Do not send documents you are not allowed to share with a processing service.

## Support

Open an issue on this Actor's **Issues** tab with the row's `requestId` and `errorCode`.

The same parser is also available to AI agents over MCP at `https://api.callmeter.dev/mcp`.
