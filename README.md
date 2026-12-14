# Asha Jewellers RFID Inventory — Full-stack codebase

Frontend: HTML/CSS/JavaScript | Backend: Node.js + Express | Database: MySQL 8 | Reader Bridge: Java 17+ (vendor RFID SDKs)

```
backend/        Node.js server (website + API), port 3000
frontend/       the website (index.html, app.js, ext.js)
database/       schema.sql (fresh install), migrate_v2.sql / migrate_v3.sql (upgrades)
reader-bridge/  Asha Reader Bridge: lets the website use the UDR-105 USB desk reader
docs/           MOBILE_API.md (API for the mobile app)
```

## Setup
1. Install Node.js 20+ and MySQL 8. For the Reader Bridge, also install JDK 17 or newer.
2. Database:
   - **New database:** `mysql -u root -p < database/schema.sql`
   - **Upgrading:** run the migrations you haven't run yet, once each and in order:
     `database/migrate_v2.sql`, then `database/migrate_v3.sql`.
3. Copy `backend/.env.example` to `backend/.env` and enter your MySQL credentials.
4. In `backend/`, run `npm install`, then `npm start`.
5. Open http://localhost:3000.
6. Optional, for the USB reader and Free Tag: run `reader-bridge\run.bat`
   (see *Reader Bridge* below).

## Features
- **Dashboard, Add / Edit Stock, RFID Stock Audit, Sales, Price Calculator, Gold Rates, Reports & Backup.**
  These match the earlier V16 single-file software, but store everything in MySQL.
  RFID Stock Audit can also **Save as report**.
- **Free Tag.** Gives a sold item's RFID tag a new EPC so it can be put on a new item. Read the tag on the USB
  reader, generate a new EPC, then write. The server blocks freeing a tag that is still on an in-stock item, and
  blocks EPCs that are already in use. Freed tags are listed, and Add / Edit Stock suggests them.
- **Security Gate.** Tags are removed from items when they are sold, so the door reader sounds its own buzzer for
  every tag it reads. It also sends each tag to the website over HTTP. An item that is still **in stock** is an
  alert: a red banner and siren on every page of the website. A sold item whose tag was left on, and unknown tags,
  are logged. Alerts are acknowledged on the website, and the history can be downloaded as Excel.
- **Mobile app API** (`/api/mobile`). Workers sign in, look up products by EPC and send stock-check reports.
  The shop sees those reports under **Reports & Backup → Stock check reports**, with an Excel download for each.
  See [docs/MOBILE_API.md](docs/MOBILE_API.md).
- **Workers & Devices.** Worker accounts for the mobile app, the mobile connection address, and the Reader Bridge status.

Price = gold value (24K rate × purity factor ÷ 10 × weight) + making (% of gold value + fixed ₹)
+ HUID (PC × rate) + additional charge, then GST on that subtotal. Each amount is rounded to paise.

## RFID readers

| Reader | Job | How it connects |
|---|---|---|
| UDR-105 desk reader (USB) | Adding stock, sales, price lookup, **Free Tag** (writing EPCs) | Reader Bridge (USB-HID SDK). While a tag field is open, a tag placed on the reader is read automatically; its status is on **Workers & Devices**. A reader set to keyboard (HID wedge) mode still works for typing EPCs into fields, but cannot write tags. |
| Door reader (network) | Security gate | Works on its own: buzzes on every tag and POSTs the tags to the website (HTTP auto mode). No PC or bridge needed. |
| Handheld (mobile app) | Product lookup, stock checks | `/api/mobile` over the shop Wi-Fi |

### Door reader (security gate)
1. On the website, open **Security Gate → Doors & reader setup**, add a door (e.g. "Main door") and copy its
   **HTTP upload address**, `http://<server>/api/gate/<door key>/upload`.
2. In the reader's configuration tool (RFID Reader Manager), set:
   - work mode **Auto / active**, upload over **HTTP POST** with JSON, to that address;
   - the **buzzer** (and light, if wired) to sound whenever a tag is read;
   - an IP address, gateway and DNS on a network that can reach the server.
3. Pass a tagged item through the door. The buzzer sounds, and the door's *Last upload received* shows what the
   reader sent. The server finds EPCs under the keys `epc`, `epcs`, `epcId`, `tagId` and similar, anywhere in JSON
   or plain text. If it reports 0 tags, change the reader's tag JSON format.

The website then logs each tag: **ALERT — NOT SOLD** (still in stock: banner and siren on the website),
**SOLD — TAG NOT REMOVED** (the buzzer was a false alarm), or **UNKNOWN TAG** (not in the stock list). Unknown
tags are not logged or shown unless the admin ticks **Show unknown tags** on the Security Gate tab. The reader's buzzer works even when
the website or internet is down; only the log and website alarm need the server. *Simulate tag* on each door
sends a test tag without the reader. *New address* changes the door key if the old address has leaked.

### Reader Bridge
`reader-bridge/` is a small Java service on the shop PC, listening on `http://127.0.0.1:8765`. It is needed because
a browser cannot reach the reader's USB-HID SDK. The door reader does not use it. It reuses the reader code of the Virtualsphere
Inventory desktop app and the UDR-105 app.
- To build, run `reader-bridge\build.bat`. To start it, run `reader-bridge\run.bat` and keep its window open.
  Close the UDR-105 app first, because only one program can use the USB reader at a time.
- Settings are in `reader-bridge/bridge.properties`:
  - If the website is opened by a LAN address, add that address to `bridge.allowedOrigins`.
  - `usb.power` defaults to 5 dBm, so the reader only picks up the tag held on it.
- **Automatic reading.** While Add / Edit Stock, Sales, Price Calculator, RFID Stock Audit (after *Start new audit*)
  or Free Tag is open, the website asks the bridge for the tags on the reader about three times a second. A tag
  newly placed on the reader goes into that page's tag field (and is looked up where the page does that). A tag
  left on the reader is taken once; remove it and place it again to read it again. Fields that take one tag warn
  when more than one tag is on the reader; the audit takes them all.
- Free Tag writes the new EPC only to the tag that currently has the old EPC (an EPC filter), then reads the tag
  back to verify it.

## Moving data from V16
In V16, open Reports & Backup → Export Excel-compatible CSV, then import that file here under Reports & Backup →
Import. Items whose EPC already exists are overwritten. V16's CSV has no sale amount or customer mobile number, so
imported sales show "not recorded" for the total. Keep the old file and its browser data until the import has been
checked.

## Backups
The CSV and Excel exports are a convenience. For a complete backup, use
`mysqldump -u root -p asha_jewellers_rfid > backup.sql`.

## Security notes
- **The website needs a sign-in.** On first start the server creates the admin account **admin / admin123**.
  Change that password under Workers & Devices → Reset password. Only **Admin** accounts can sign in to the website.
  Worker accounts are for the mobile app. The session is an HttpOnly cookie that lasts 30 days, or until Sign out.
  After 10 wrong passwords from one IP address, sign-in is blocked for 15 minutes.
- Every `/api/*` route needs that sign-in, apart from `/api/mobile` (its own tokens) and the door reader's uploads,
  `/api/gate/<door key>/upload`.
- `/api/mobile` uses worker accounts. Passwords are hashed with scrypt, and tokens are stored only as SHA-256
  hashes. Use HTTPS (for example a reverse proxy) if the app is used outside the shop Wi-Fi.
- Each door has a random key in its upload address; only the reader needs it. Use *New address* to change it.
- `npm audit` reports advisories in libraries that `exceljs` uses for *reading* spreadsheets. This server only
  *writes* Excel files.

## VS-72 hardware note
The VS-72 handheld's EPCs are read inside the Android app `UHFReaderDemo_260509`. Bluetooth pairing with Windows
does not send those reads to the PC. The handheld is supported through the mobile API (`docs/MOBILE_API.md`)
once a mobile app calls it, or as a keyboard (HID wedge) reader typing into the website.
