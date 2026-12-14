# Asha Jewellers RFID — Mobile app API

REST API for the handheld (mobile) app used by shop workers. With it, a worker can:

1. Sign in with a worker account (created on the website: **Workers & Devices**).
2. Scan a tag and see the product's details, including whether it is in stock or sold.
3. Do a stock check: scan everything on the shelves, then send the list of EPCs. The server works out
   what was **found**, **missing** or **sold** (unregistered tags are ignored), and saves it as a report.

The shop sees the reports on the website, under **Reports & Backup → Stock check reports**, and can
download each one as an Excel file.

## Basics

| | |
|---|---|
| Base URL | `http://169.58.105.116:5095/api/mobile` (live server). The website shows the address under **Workers & Devices → Mobile app connection**. |
| Format | JSON in and out. Send `Content-Type: application/json`. |
| Auth | `Authorization: Bearer <token>` on every call except `/login`. Tokens last 30 days. |
| Network | Plain HTTP. On Android 9+, allow cleartext traffic for this host with a network security config. |

EPCs are hex strings. Upper or lower case and spaces or dashes are all accepted; the server returns
them in upper case.

**Errors** are always `{ "error": "message for the user" }`, with these status codes:

| Status | Meaning |
|---|---|
| 400 | Bad input |
| 401 | Not signed in, or the session expired. Show the login screen. |
| 403 | The account is disabled |
| 404 | Not found |
| 413 | Too much data in one request |
| 500 | Server error |

## Sign in / out

### `POST /login`
```json
{ "username": "ravi", "password": "secret12", "device_id": "Handheld-01" }
```
`device_id` is optional. Reports sent with this token record it.

→ `200`
```json
{ "token": "64 hex characters", "expires_at": "2027-01-12T10:00:00.000Z",
  "user": { "id": 3, "username": "ravi", "full_name": "Ravi Kumar", "role": "WORKER", "active": true } }
```
A wrong username or password returns `401`. A disabled account returns `403`.

### `GET /me`
Returns the signed-in user, in the same shape as `user` above.

### `POST /logout`
Ends this token. Resetting a worker's password or disabling them on the website also ends all of their tokens.

## Product lookup

### `GET /items/{epc}`
One tag. → `200`
```json
{ "id": 12, "epc": "E200001D880601720970C2AB", "item_code": "AJ-12345678", "category": "Ring",
  "purity": "22K", "weight_g": 4.25, "pcs": 1, "making_percent": 12, "making_fixed": 0, "remarks": "",
  "status": "IN_STOCK", "in_stock": true, "sale": null }
```
For a sold item, `status` is `"SOLD"`, `in_stock` is `false`, and
`"sale": { "bill_number": "AJ-1234", "sale_date": "2026-12-13", "weight_g": 4.25 }`.
Customer details are never sent to the app.
An unregistered EPC returns `404`.

### `POST /items/lookup`
Many tags at once, for a live scanning list. Up to 5000 per call.
```json
{ "epcs": ["E200...C2AB", "E200...0001"] }
```
→ `200`: a list in the same order, with one entry per distinct EPC.
```json
[ { "epc": "E200...C2AB", "found": true,  "item": { ...same as GET /items/{epc}... } },
  { "epc": "E200...0001", "found": false, "item": null } ]
```
`found: false` means the tag is not registered (not shop stock). The app ignores such tags: it does not count or
list them during a stock check.

### `GET /stock`
Every item currently in stock, so the app can compare on the phone (for example when offline).
```json
{ "count": 152, "generated_at": "2026-12-13T10:00:00.000Z", "items": [ { ...item... } ] }
```

## Stock check reports

### `POST /reports`
Send this when the worker finishes a stock check.
```json
{ "scanned_epcs": ["E200...C2AB", "E200...0001"],
  "scanned_at": "2026-12-13T10:15:00",
  "duration_seconds": 95,
  "notes": "Counter 1 and safe",
  "device_id": "Handheld-01" }
```

| Field | Required | Notes |
|---|---|---|
| `scanned_epcs` | yes | Up to 20000. Duplicates are ignored. |
| `scanned_at` | no | When the scan was done, in phone local time. Send it when uploading later. Defaults to now. |
| `duration_seconds` | no | |
| `notes` | no | Up to 500 characters |
| `device_id` | no | Defaults to the one given at login |

The server compares the list with all stock **in the database at that moment**. Tags that are not registered are
ignored: they are not counted in `scanned_count` and not saved. → `201`
```json
{ "id": 7, "source": "MOBILE", "user_id": 3, "performed_by": "Ravi Kumar", "device_id": "Handheld-01",
  "scanned_at": "2026-12-13 10:15:00", "duration_seconds": 95, "notes": "Counter 1 and safe",
  "expected_count": 152, "scanned_count": 149, "found_count": 148, "missing_count": 4,
  "sold_count": 1, "unknown_count": 0,
  "items": [ { "epc": "...", "result": "MISSING", "item_id": 12, "item_code": "AJ-12345678",
               "category": "Ring", "purity": "22K", "weight_g": 4.25, "pcs": 1 }, ... ] }
```

| `result` | Meaning |
|---|---|
| `FOUND` | In stock and scanned |
| `MISSING` | In stock but not scanned. Look for it. |
| `SOLD` | The tag of a sold item was scanned. It should not be on the shelf. |

`items` lists `MISSING` first, then `FOUND` and `SOLD`. `unknown_count` is always 0 for reports from the app.

### `GET /reports?from=2026-12-01&to=2026-12-31&limit=100`
The signed-in worker's own reports, newest first, without `items`.

### `GET /reports/{id}`
One report with its `items`. Workers can only open their own reports; admins can open any.

## Example (curl)
```bash
TOKEN=$(curl -s -X POST http://169.58.105.116:5095/api/mobile/login \
  -H "Content-Type: application/json" -d '{"username":"ravi","password":"secret12"}' | jq -r .token)
curl -s http://169.58.105.116:5095/api/mobile/items/E200001D880601720970C2AB -H "Authorization: Bearer $TOKEN"
curl -s -X POST http://169.58.105.116:5095/api/mobile/reports -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"scanned_epcs":["E200001D880601720970C2AB"]}'
```

## Not part of this API
The website's own endpoints (`/api/items`, `/api/sales`, `/api/users` and others) need an admin
website session (cookie). The mobile app should use only `/api/mobile`.
