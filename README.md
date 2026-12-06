# Campus Transport Fee Payment System (FAST-NUCES Karachi)

Students pay the point-bus transport fee online. The transport office manages routes, stops, fees, due dates, late-fee rules, verification, refunds and reports. Bus staff check digital passes on the bus. **All payments go through a mock gateway ("PayFake sandbox"). No real money is involved.**

The system is plain HTML, CSS and JavaScript. It needs no server, no build step and no installation.

---

## 1. Run it

### Option A: open the file (easiest)
1. Download or clone this folder.
2. Double-click **`index.html`**. It opens in Chrome, Edge or Firefox.
3. Demo data (30 students, 5 routes, 6 buses, past payments) loads automatically on the first visit.

### Option B: serve it locally (closer to real hosting)
```bash
# any static server works, for example:
npx serve .            # or:  python -m http.server 8080
```
Then open the address it prints, for example `http://localhost:8080`.

### Option C: free hosting
Upload the folder as-is to **GitHub Pages**, Netlify or Vercel. There is nothing to build.
On GitHub Pages: *Settings → Pages → Deploy from branch → main / root*.

> Data is stored in the browser's `localStorage`. Each browser has its own copy of the data. To start over, click **Reset demo data** on the yellow simulation bar.

## 2. Demo accounts

| Role | Login | Password | State |
|---|---|---|---|
| Student | `24K-0001` | `Student@123` | Fee paid, has an active pass |
| Student | `24K-0002` | `Student@123` | Paid, then changed to a dearer route (old pass revoked) |
| Student | `24K-0007` | `Student@123` | Moved to a cheaper route (refund request pending) |
| Student | `24K-0016` | `Student@123` | Route chosen, fee unpaid |
| Student | `24K-0025` | `Student@123` | Registered, no route yet |
| Transport office | `admin` | `Admin@123` | |
| Bus staff | `staff01` | `Staff@123` | Bus B-01 (R1) |
| Bus staff | `staff03` | `Staff@123` | Bus B-04 (R3) |

New students can also sign up with any roll number in the format `24K-1234`.

> **Tip for the demo:** open the student and the office in two browser tabs. Changes show up in the other tab within about 2 seconds.

## 3. Features (Section 2 of the brief)

| Student | Transport office | Bus staff |
|---|---|---|
| Sign up / log in with roll number | Add or edit routes, stops, fees, buses | Check if a pass is valid for this bus and route |
| Choose route and pickup stop | Set semester dates, due date and late-fee rule (flat, per-day with cap, %; grace days) | Report a student riding without a valid pass |
| See fee, due date and late fee | Verify payments against the gateway's records; refunds | History of checks and reports |
| Pay online by card, mobile wallet or Raast QR (simulated) | Route-wise list of paid and unpaid students (CSV, print) | |
| E-receipt (printable) and digital bus pass | Semester report: collection by route, method and day; defaulters (CSV, print) | |
| Payment history and sandbox wallet statement | Rider reports, refund requests, audit log | |
| Change route mid-semester | | |

**Simulation bar** (yellow strip at the top): moves the system clock (+1 h, +1 day, +7 days, *After due date*, *After semester end*) so late fees and expired passes can be shown live. It also links to the automated tests and the load test.

## 4. The two hard constraints

### A. Never charge twice and never mark paid without money
Code: [`js/core/services-payments.js`](js/core/services-payments.js) and [`js/core/gateway.js`](js/core/gateway.js).

1. Before the gateway is called, a payment row is saved as `processing` with a unique **idempotency key** (`<invoiceId>-A<attempt>`), and the invoice is **locked** to that payment.
2. While a payment for the invoice is processing, awaiting confirmation or paid, any further "Pay" request returns **the same payment**. This covers a double click, a second tab or a retry. No second gateway call is made.
3. The gateway also deduplicates on the idempotency key, so even a repeated request cannot debit twice.
4. If the gateway **times out**, the payment becomes `pending_confirmation`. The student is *not* marked paid and gets *no* pass. The outcome arrives later through a **signed webhook** (HMAC-SHA256) or through **reconciliation** (a query by idempotency key every 15 s):
   * `captured`: paid, with receipt and pass
   * `reversed` or `declined`: failed, and the money is back in the student's wallet
   * `not_found` after 60 s: failed (the bank never got the request)
5. A payment is marked paid only when the gateway reports `captured` **for the exact invoice amount**. Webhooks with a bad signature are rejected.
6. Safety net: if money is ever captured for a fee that is already settled, that payment is marked `duplicate` and **refunded automatically**.

To try it: on the payment page, choose *Sandbox: Money deducted, then timeout* (or use card `4000 0000 0000 0119`). You can also press **Test: simulate double-click on Pay**.

### B. Route change mid-semester
Code: [`js/core/services-passes.js`](js/core/services-passes.js) (`TF.services.changes`).

```
remainingDays = days from today to semester end (inclusive)
credit  = round(fee paid for current route × remainingDays / totalDays)
charge  = round(new route fee            × remainingDays / totalDays)
difference = charge − credit
```
* **difference > 0:** the student pays the difference online (no late fee). When the payment is confirmed, the old pass is revoked and a new pass is issued. Until then the student keeps riding the old route, which they have paid for.
* **difference ≤ 0:** the switch happens immediately. A credit becomes a refund request that the office pays back through the gateway.
* The old pass is checked against the database on every scan, so it **stops working immediately** even though its code is genuine.

### Fee changes during payment (scenario 8): the fee-lock rule
When a student presses **Proceed to payment**, an invoice (quote) freezes the base fee and late fee for **15 minutes**. The payment charges exactly that amount. If the office changes the route fee in the meantime, the quote does not change. A payment already in progress keeps its quote until it is settled. After the quote expires, a new quote uses the current fee.

## 5. Security notes
* Passwords are stored as salted, iterated SHA-256 hashes. They are never stored or logged in plain text.
* Login failures return the same message for an unregistered roll number and a wrong password. After **5 failures in 15 minutes** that ID is locked for 15 minutes, whether or not it is registered.
* Pass codes are `TFP1.<payload>.<HMAC signature>`. Editing a pass breaks the signature. Revocation is checked in the database on every scan.
* Card numbers are never stored, only the last 4 digits. Office-only and staff-only functions check the user's role in the service layer, not only by hiding buttons in the UI.
* *Simulation limitation:* everything runs in the browser, so secrets are in localStorage. In production the services would run on a server with a real database. See the design document.

## 6. Tests

| What | How | Result |
|---|---|---|
| 24 automated test cases (all 9 scenarios of Section 4, plus extra cases, including backup/restore) | In the browser: **Automated tests** on the simulation bar, or `node tools/run-tests.js` | Expected vs actual for every case; export to CSV |
| Load test (scenario 9) | **Load test** on the simulation bar | p50, p95, p99, throughput, response-time histogram |
| End-to-end check of every screen and role, with screenshots | `node tools/e2e-screenshots.js` (needs Chrome or Edge installed) | Screenshots are saved to `docs/screenshots/` |

Node.js 18+ is needed only for the command-line tools, not to use the system.

## 7. Project structure
```
index.html                    entry page
css/app.css                   styles (includes print styles for receipts and reports)
js/core/                      business logic, no UI (also runs in Node)
  crypto.js                   SHA-256 / HMAC (works offline from file://)
  util.js                     money, dates, CSV, errors
  store.js                    transactional store on localStorage (rollback on error, multi-tab sync), clocks
  gateway.js                  mock payment gateway (separate "bank-side" ledger, webhooks, idempotency)
  services-auth.js            sign-up, login, rate limiting
  services-catalog.js         settings, routes, stops, buses, route selection, fee quotes and late fees
  services-payments.js        payments, reconciliation, webhooks, verification, refunds
  services-passes.js          passes, on-bus validation, violations, route changes
  services-reports.js         dashboard, route lists, collection report, defaulters
  app.js                      wiring, background tick, demo seed data
js/ui/                        screens (hash router, one file per role)
js/tests/test-suite.js        automated tests and load test
tools/run-tests.js            run the tests from the command line
tools/e2e-screenshots.js      browser end-to-end check and screenshots
tools/build-docs.js           builds the D1–D7 PDFs from docs/src
docs/                         D1–D7 PDFs, their HTML sources (docs/src) and screenshots
```

### Data model (collections)
`users`, `routes` (with `stops`), `buses`, `enrollments` (student ↔ route per semester), `invoices` (fee quotes), `payments`, `receipts`, `passes`, `routeChanges`, `refundRequests`, `refundRecords`, `violations`, `scans`, `feeHistory`, `loginAttempts` and `audit`. The gateway has its own `accounts`, `ledger`, `charges`, `scheduled`, `outbox` and `gwRefunds`.

## 8. Project documents (D1–D7)
The PDFs are in [`docs/`](docs/): project plan, SRS, design document, code & README, test report, deployment & user guide, and maintenance plan. They are generated from the HTML sources in `docs/src/`. The test report runs the real test suite while it is built, so its results are always current.

1. Put your name, roll number, course, repository link and live link in [`docs/src/meta.js`](docs/src/meta.js). Anything still in [square brackets] is highlighted in yellow.
2. Rebuild: `node tools/build-docs.js` (all) or `node tools/build-docs.js D5` (one). Chrome or Edge must be installed.

## 9. Backup and restore
The office can download the whole database (and the sandbox bank ledger) as a JSON file and restore it later: **Settings → Backup & restore**. A damaged file is refused without changing anything. See the maintenance plan (D7).

## 10. AI use note
This is an individual project. Parts of the code and the first drafts of the documents were written with the help of an AI assistant (Claude). I reviewed, ran and tested all of the code.
