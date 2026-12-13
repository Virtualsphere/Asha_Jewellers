# Asha Jewellers RFID Inventory — Full-stack codebase

Frontend: HTML/CSS/JavaScript | Backend: Node.js + Express | Database: MySQL 8 | Reader Bridge: Java 17+ (vendor RFID SDKs)

```
backend/        Node.js server (website + API), port 3000
frontend/       the website (index.html, app.js, ext.js)
database/       schema.sql (fresh install), migrate_v2.sql / migrate_v3.sql (upgrades)
reader-bridge/  Asha Reader Bridge: lets the website use the USB desk reader and the door reader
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
6. Optional, for the USB reader, Free Tag and the door buzzer: run `reader-bridge\run.bat`
   (see *Reader Bridge* below).

## Features
- **Dashboard, Add / Edit Stock, RFID Stock Audit, Sales, Price Calculator, Gold Rates, Reports & Backup.**
  These match the earlier V16 single-file software, but store everything in MySQL.
  RFID Stock Audit can also **Save as report**.
- **Free Tag.** Gives a sold item's RFID tag a new EPC so it can be put on a new item. Read the tag on the USB
  reader, generate a new EPC, then write. The server blocks freeing a tag that is still on an in-stock item, and
  blocks EPCs that are already in use. Freed tags are listed, and Add / Edit Stock suggests them.
- **Security Gate.** A door reader reports the tags passing through. An item that is still **in stock** raises an
  alert: a red banner and siren on every page of the website, and, through the Reader Bridge, the reader's buzzer
  and light. Sold items and unknown tags are only logged. Alerts are acknowledged on the website, and the history
  can be downloaded as Excel.
- **Mobile app API** (`/api/mobile`). Workers sign in, look up products by EPC and send stock-check reports.
  The shop sees those reports under **Reports & Backup → Stock check reports**, with an Excel download for each.
  See [docs/MOBILE_API.md](docs/MOBILE_API.md).
- **Workers & Devices.** Worker accounts for the mobile app, the mobile connection address, and the Reader Bridge status.

Price = gold value (24K rate × purity factor ÷ 10 × weight) + making (% of gold value + fixed ₹)
+ HUID (PC × rate) + additional charge, then GST on that subtotal. Each amount is rounded to paise.

## RFID readers

| Reader | Job | How it connects |
|---|---|---|
| UDR-105 desk reader (USB) | Adding stock, sales, price lookup, **Free Tag** (writing EPCs) | Reader Bridge (USB-HID SDK). *Read (USB)* buttons on the website. A reader set to keyboard (HID wedge) mode still works for typing EPCs into fields, but cannot write tags. |
| Door reader (IP / COM) | Security gate | Reader Bridge, connected from the website's **Security Gate** tab (reader in its normal mode, not HTTP auto mode). |
| Handheld (mobile app) | Product lookup, stock checks | `/api/mobile` over the shop Wi-Fi |

### Door reader (security gate)
Works the same way as the Virtualsphere Inventory desktop app's Security Gate:
1. Keep the door reader in its normal (passive) mode. If it was set to Auto Mode, use *Revert to passive* in the
   RFID Reader Manager. A reader in auto mode cannot be connected to.
2. Start the Reader Bridge on the PC wired or networked to the reader.
3. On the website, open **Security Gate**. Choose the door, choose Network (IP address) or Serial (COM port; use
   *Detect COM ports*), the antenna ports and the read range, then click **Connect**.
4. Choose the alarm outputs (buzzer on output 5 and light on output 4 on standard gate boards) and click **Test alarm**.
5. Click **Start monitoring**. Every tag is checked with the server. An item still in stock pulses the reader's
   buzzer and light, and shows the red banner and siren on the website. Sold items and unknown tags are only logged.

The bridge saves these settings in `reader-bridge/gate-state.properties`. If monitoring was on when the bridge
stopped (for example a PC restart), it reconnects and resumes on its own, and it retries every 5 s if the reader
drops off the network or cable. Monitoring runs in the bridge, so the reader's buzzer still works when no browser is
open. The website's siren needs the page open.

### Reader Bridge
`reader-bridge/` is a small Java service on the shop PC, listening on `http://127.0.0.1:8765`. It is needed because
a browser cannot reach the vendor SDKs (USB-HID, COM, TCP). It reuses the reader code of the Virtualsphere
Inventory desktop app and the UDR-105 app.
- To build, run `reader-bridge\build.bat`. To start it, run `reader-bridge\run.bat` and keep its window open.
  Close the UDR-105 app first, because only one program can use the USB reader at a time.
- Settings are in `reader-bridge/bridge.properties`:
  - If the website is opened by a LAN address, add that address to `bridge.allowedOrigins`.
  - `usb.power` defaults to 5 dBm, so the reader only picks up the tag held on it.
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
- Every `/api/*` route needs that sign-in, apart from `/api/mobile` (its own tokens) and the door uploads from the
  Reader Bridge, `/api/gate/<door key>/upload`.
- `/api/mobile` uses worker accounts. Passwords are hashed with scrypt, and tokens are stored only as SHA-256
  hashes. Use HTTPS (for example a reverse proxy) if the app is used outside the shop Wi-Fi.
- Each door has a random key that the bridge uses to report tags. Only the website and the bridge use it.
- `npm audit` reports advisories in libraries that `exceljs` uses for *reading* spreadsheets. This server only
  *writes* Excel files.

## VS-72 hardware note
The VS-72 handheld's EPCs are read inside the Android app `UHFReaderDemo_260509`. Bluetooth pairing with Windows
does not send those reads to the PC. The handheld is supported through the mobile API (`docs/MOBILE_API.md`)
once a mobile app calls it, or as a keyboard (HID wedge) reader typing into the website.
