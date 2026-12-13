# Africa Receipt & Invoice Parser

Turn receipts and tax invoices from Nigeria, Kenya, Ghana and South Africa into clean JSON.

- **Receipts:** till slips, POS printouts, mobile-money (M-Pesa, OPay, Moniepoint, PalmPay) and bank-transfer receipts.
- **Invoices:** tax invoices with seller, VAT, TIN / KRA PIN, line items and totals. VAT mismatches are flagged.
- **Currencies:** NGN, KES, GHS, ZAR, plus USD/EUR/GBP on mixed documents.
- **Fail-closed:** a blurred or partial document comes back `ok: false`. The actor never invents a total, and you are not charged for it.

## Pricing

Pay per document: **$0.12 per receipt**, **$0.18 per invoice**. Failed documents are free.

## Input

| Field | What it takes |
|---|---|
| `kind` | `receipt` or `invoice` |
| `fileUrls` | Public links to JPEG, PNG, WEBP or PDF files (max 10 MB each) |
| `texts` | OCR or copied text, one document per item |

## Output (one row per document)

```json
{ "source": "https://…/slip.jpg", "kind": "receipt", "ok": true,
  "merchant": "MAMA CHIKA PROVISIONS", "currency": "NGN", "total": 61812.5,
  "document": { "line_items": [ … ], "tax": { … }, "date": "2026-12-01" } }
```

## Typical uses

- Expense and reimbursement apps serving African teams
- Accounting firms bulk-capturing client receipts before VAT filing
- E-invoicing integrators normalising supplier invoices
- Merchants checking transfer receipts before releasing goods

Also available to AI agents over MCP and x402 at https://api.callmeter.dev/mcp.
