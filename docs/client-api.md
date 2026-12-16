# Client API guide

For the developer of a POS or accounting system that issues invoices through EIRS. The full description of every request and reply is served by your EIRS server at `GET /v1/openapi.json` (OpenAPI 3.1); this guide shows how to use it. All data here is made up.

## 1. Get a key

A client admin makes keys under **Settings → API keys**. Each key:

- belongs to one branch: every invoice it issues is that branch's;
- is a **test** key (made in the test company) or a **live** key;
- may do only the actions ticked for it;
- can be limited to a list of IP addresses;
- is shown **once**, works for 90 days, and can be rotated with a 14-day overlap.

Send it on every request, over HTTPS only:

```
Authorization: Bearer eirs_test_…
```

Keep the key on your server or in the POS's protected storage, never in a web page or a repository. If it may have leaked, revoke it on the same screen; it stops at once.

## 2. Start in the test area

Create the test company once (**Settings → API keys → Create the test company**), then make a test key in it. Test invoices have their own `T-` numbers, their PDFs are stamped **TEST - NOT VALID**, and nothing from there goes to BIR.

Check the key:

```bash
curl -s https://eirs.example.test/v1/status -H "Authorization: Bearer $EIRS_KEY"
```

The reply says which environment the key is in, what it may do, when it expires, and whether the company is read-only.

## 3. Issue an invoice

`POST /v1/invoices` with `Content-Type: application/json`. Amounts and quantities are **strings**, never floating-point numbers.

<!-- example: sale -->
```json
{
  "posReference": "POS1-000123",
  "soldAt": "2026-12-16T14:30:00+08:00",
  "lines": [{ "productCode": "COF-1", "qty": "2" }],
  "expectedTotals": { "totalAmountDue": "224.00", "vatAmount": "24.00", "vatableSales": "200.00" }
}
```

- `posReference` is **your** number for the sale. It is what makes retrying safe.
- `productCode` must be an active product in EIRS. `GET /v1/products?code=COF-1` shows its price and tax type. Unknown codes are refused, never created.
- `unitPrice` and `lineDiscount` may be sent per line.
- `expectedTotals` are your totals. The server computes the invoice itself; if any figure differs by more than 0.01 it answers `422 TOTALS_MISMATCH` with both values and issues nothing.
- `soldAt` cannot be in the future, or more than 3 calendar days old (Philippine time). Older sales covered by a manual invoice are entered under **Replacements**.
- `customer` (`name`, `address`, `tin`) is optional for a walk-in sale.

For a Senior Citizen, PWD, national athlete or Solo Parent discount, add `discountClaims` naming the lines it covers:

```json
"discountClaims": [
  { "category": "SC", "idType": "OSCA ID", "idNumber": "0000-0000", "holderName": "Juan Sample", "lineNos": [1] }
]
```

`category` is `SC`, `PWD`, `NAC`, `SP`, `SC_BNPC` or `PWD_BNPC`; `SP` also needs `childName`; `diners` says how many shared a meal. These are sensitive personal details: send them only for a real claim and do not keep copies you do not need.

### Replies and retries

| Reply | Meaning | What to do |
|---|---|---|
| `201` | Issued | Store `serialNo` and `id`; print or fetch the PDF |
| `200` | This `posReference` was already issued with the same content | Same as `201` |
| `409 DUPLICATE_REFERENCE_CONFLICT` | The reference was used for a different sale | Fix your numbering; do not retry |
| `422` | Something in the request is wrong (`field` says what) | Fix it; do not retry as it is |
| `429 RATE_LIMITED` | Too many requests (300 a minute unless set otherwise) | Wait the `Retry-After` seconds |
| Timeout, connection lost, `500` | You cannot know whether it was issued | Send **the same request again**, or look it up: `GET /v1/invoices?posReference=POS1-000123` |

Never give a failed request a new `posReference`: that can issue the same sale twice.

Every error has the same shape; quote `requestId` when asking for support.

```json
{ "error": { "code": "UNKNOWN_PRODUCT", "message": "There is no active product with the code NOPE.", "field": "lines.0.productCode", "requestId": "…" } }
```

### The PDF

`GET /v1/invoices/{id}/pdf`. The first download is the original; later ones say **REPRINT**.

## 4. Cancel, or give a credit memo

An invoice not yet sent to BIR can be cancelled: `POST /v1/invoices/{id}/cancel`.

<!-- example: cancel -->
```json
{ "reason": "The customer left before paying" }
```

Once BIR has it, cancelling is refused (`409 CANCEL_NOT_ALLOWED`): issue a credit memo with `POST /v1/invoices/{id}/memos`, giving for each line a quantity returned or an amount off.

<!-- example: creditMemo -->
```json
{
  "posReference": "POS1-R-000045",
  "reasonCode": "RETURN",
  "reason": "One bag returned unopened",
  "lines": [{ "lineNo": 1, "qty": "1" }]
}
```

`reasonCode` is `RETURN`, `PRICE_ADJUSTMENT` or `ERROR`. A memo has its own `posReference` and is safe to retry the same way.

## 5. Webhooks

A client admin adds your address under **Settings → Webhooks** (HTTPS only; a server installed at the client's site may also be allowed to call that site's own network). EIRS then posts:

```json
{
  "id": "0193c5a0-0000-7000-8000-000000000000",
  "type": "invoice.cancelled",
  "createdAt": "2026-12-16T06:30:00.000Z",
  "data": { "invoiceId": "…", "serialNo": "INV-00000012", "posReference": "POS1-000123", "status": "cancelled" }
}
```

Events: `invoice.cancelled` now; `invoice.transmitted`, `invoice.transmission_failed`, `memo.transmitted` and `memo.transmission_failed` can be subscribed to and will be sent once BIR sending is part of your installation. **Test** on the screen sends `webhook.test`.

Headers: `eirs-event-id` and `eirs-signature: t=<unix seconds>,v1=<hex>`.

Check every message before trusting it: compute HMAC-SHA-256 with your webhook secret over `<t>.<raw body>`, compare in constant time, and refuse a `t` more than five minutes from your clock.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function genuine(secret, rawBody, header, now = Date.now()) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!match) return false;
  const [, t, sent] = match;
  if (Math.abs(now / 1000 - Number(t)) > 300) return false;
  const ours = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  return timingSafeEqual(ours, Buffer.from(sent, 'hex'));
}
```

Answer with any 2xx within 5 seconds, then do your work. Redirects are not followed. A failed delivery is tried again after 1, 5, 15 and 60 minutes and then hourly, for 24 hours. The same event can arrive twice: remember `eirs-event-id`.

## 6. Uploading a file instead

A system that cannot call the API can export its sales as CSV or XLSX and a person uploads it under **Upload sales**. The first row names the columns; rows with the same `pos_reference` are one invoice, one row for each item.

| Column | Needed | Content |
|---|---|---|
| `pos_reference` | yes | Your number for the sale |
| `product_code` | yes | As in EIRS |
| `qty` | yes | |
| `sale_date` (or `sold_at`) | no | `2026-12-16` or `2026-12-16 14:30`, Philippine time; the same 3-day limit applies |
| `unit_price`, `line_discount` | no | |
| `buyer_name`, `buyer_address`, `buyer_tin` | no | Once per invoice is enough |
| `expected_total` | no | Checked like the API's `totalAmountDue` |

Up to 5,000 rows a file. Discounts that need an ID (SC, PWD and the others) cannot be uploaded; enter those on screen or send them through the API. The result file lists every row with its invoice number or its problem, and uploading the same file again issues nothing twice.
