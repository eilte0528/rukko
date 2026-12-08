# Rukko

**Pause the debit. Keep the mandate.**

*Rukko* is Hindi for "wait". It plans date-bounded pauses for recurring payments and resumes them automatically, so nobody has to cancel and sign up again to skip a month.

![The Rukko demo: a gym mandate with its debits for a pause window](docs/screenshot.png)

**[Try the live sandbox](https://rukko-sandbox.vercel.app)** (no sign-up, no payments; it runs in your browser). Built with AI assistance.

## System design

Architecture, data model, state machine, failure handling and the production plan: [docs/system-design.md](docs/system-design.md).

## The product

![Owner dashboard with sample data](docs/dashboard.png)

Businesses that collect by auto-debit give each member a private link. The member picks the dates they are away; Rukko pauses the Razorpay subscription before the first skipped charge and resumes it afterwards.

- Owner accounts, members, pause rules and a dashboard
- Add, edit, search and remove members, or import them from a spreadsheet
- Share pause links on WhatsApp, book pauses for members and resume early
- See who is coming back next, and download pauses as CSV
- Signature-checked Razorpay webhooks and password change
- Without Razorpay connected, each pause and resume appears as a task to do by hand
- Never pauses a subscription that isn't `active`, and never resumes a pause the member made themselves

**Early version:** Razorpay **test keys only**, and not yet run against the real API. See the [pilot checklist](docs/pilot.md) and [interview guide](docs/interviews.md).

## Host it

See [deploy and phone install](docs/deploy.md).

## The problem

From Razorpay's list of unsolved problems: *"Why isn't subscription pause logic built into auto-debit infrastructure?"*

The picture is more nuanced than "no pause exists". UPI AutoPay mandates [can be paused from UPI apps](https://paytm.com/blog/bill-payments/upi-autopay/managing-your-upi-autopay-mandates-pause-resume-and-delete-with-ease/), and Razorpay documents [pausing a subscription](https://razorpay.com/docs/my/api/payments/subscriptions/pause-subscription). What a merchant still lacks is one date-based rule that works across rails. Rukko is a small model of that rule.

## How each rail is handled

| Rail | Method | What the merchant does | Default notice |
| --- | --- | --- | --- |
| UPI AutoPay | Native pause | Pause the mandate with start and end dates | 1 day |
| Card e-mandate | Hold | Send no pre-debit notice, raise no charge | 1 day |
| eNACH | Hold | Leave the debit out of the presentation file | 2 days |
| Bank standing instruction | Not possible | Only the payer can stop it | n/a |

The notice periods and the 90-day cap are this project's defaults. Confirm them with your payment aggregator and sponsor bank. Whether a pause needs the payer's action also varies: for example, a UPI subscription paused by the customer can only be resumed by the customer.

## Run it

Node 24 or newer. No dependencies.

```bash
npm start
```

Open <http://localhost:3000> and create a business account. Set `APP_SECRET` to keep saved Razorpay keys across restarts.

The public demo page is separate and static:

```bash
npm run demo
```

Run the tests:

```bash
npm test
```

## Install it as an app

The demo page is a progressive web app (`npm run demo`): it opens in its own window and works offline after the first visit. Installing needs `localhost` or an HTTPS address, such as GitHub Pages (repository **Settings → Pages → Deploy from a branch**).

| Device | How |
| --- | --- |
| Android (Chrome) | **Install app** in the page header, or menu → **Install app** |
| Windows, macOS, Linux (Chrome, Edge) | **Install app** in the page header, or the install icon in the address bar |
| iPhone, iPad (Safari) | **Share → Add to Home Screen** |

Desktop Firefox does not install web apps this way.

### Linux desktop app (the full product)

Needs Node.js 24+, `python-gobject`, GTK 4 and WebKitGTK 6. It adds Rukko to your app menu with the dashboard, guide and sandbox.

```bash
./desktop/install.sh
```

- Data is kept in `~/.local/share/rukko-data`, also after removal with `./desktop/install.sh --remove`.
- Pauses are applied and resumed **only while the app is open**.
- Member pause links work only on this computer. Real members need a hosted server.

## Use the engine

```js
import { planPause } from './src/engine.js';

const plan = planPause(
  { amount: 1499, day: 5, rail: 'upi' },
  { from: '2027-01-01', to: '2027-02-28' },
  '2026-12-08',
);

plan.saved;      // 2998
plan.resumesOn;  // '2027-03-01'
plan.nextCharge; // '2027-03-05'
```

A debit that falls inside the notice period is reported as `locked` and is not counted as saved. Invalid windows return `{ ok: false, code, message }`.

## Layout

```
server/               accounts, member links, scheduler, Razorpay
src/engine.js         pause rules, schedule and plain-language dates
test/engine.test.js   node:test suite
index.html, app.js    the demo
styles.css
manifest.webmanifest  app name and icons
sw.js                 offline cache
desktop/              Linux window and installer
```

## Limits

- Monthly plans only, test keys only.
- The demo page and the desktop app show sample data and move no money.

Not affiliated with Razorpay or NPCI. MIT licensed.
