# Rexon Residency

[**rexonresidency.company**](https://rexonresidency.company/) · [Rooms](https://rexonresidency.company/#rooms) · [Photo gallery](https://rexonresidency.company/#gallery) · [Plan a stay](https://rexonresidency.company/book)

Rexon Residency is a hotel in Kattappana, Kerala. This repository contains the guest website, the booking API and the dashboard the front desk uses to manage room availability.

[![Rexon Residency homepage with the Idukki landscape illustration and stay planner](docs/screenshots/home.jpg)](https://rexonresidency.company/)

## Planning a stay

Guests can compare Deluxe AC and Non-AC rooms, browse photos and choose dates in the hotel's local time. One nightly rate covers up to three guests. In the example below, a two-night stay in a Non-AC room comes to **₹2,520** including taxes.

<p align="center">
  <a href="docs/screenshots/gallery.jpg"><img src="docs/screenshots/gallery.jpg" width="32%" alt="Mobile gallery showing guest rooms and the hotel entrance"></a>
  <a href="docs/screenshots/dates.jpg"><img src="docs/screenshots/dates.jpg" width="32%" alt="Mobile calendar with 1 and 3 August selected"></a>
  <a href="docs/screenshots/estimate.jpg"><img src="docs/screenshots/estimate.jpg" width="32%" alt="Two-night estimate for three guests with a button to call the hotel"></a>
</p>

When online checkout is off, guests can change their dates, see a new estimate and call the hotel to reserve. Staff use `/admin` to review reservations, set room counts and block dates for phone bookings or walk-ins.

## How online booking works

Two guests can see the last available room at the same time. Only one can hold it for those dates. The server checks every night again when it creates a **20-minute hold**, then opens Razorpay Checkout. A retry checks the original order for payment before offering another attempt.

If the guest closes the tab after paying, a Razorpay webhook or a background check on Heroku can still confirm the stay.

- **Confirmation** requires a captured payment matching the pending order and the full amount in INR. The guest and hotel receive separate emails, each with its own retry schedule.
- **Staff review** applies if the room was already released or the payment amount differs. Only the hotel gets an alert so staff can check availability and decide whether to assign a room or arrange a refund.

## Run locally

Use **Node.js 22.12 or newer** and npm. The local preview needs no hotel credentials.

```sh
git clone https://github.com/RahulRex0/Rexon-Residency.git
cd Rexon-Residency
npm ci
npm run preview
```

Open the URL Wrangler prints, usually [localhost:8787](http://localhost:8787/). The preview builds the site, applies the [migrations](drizzle/) to local D1 and serves the pages and API together. Choose dates and select **Check rates** to see an estimate.

For the staff dashboard, copy [`.env.example`](.env.example) to `.dev.vars`, set `ADMIN_USERNAME` and `ADMIN_PASSWORD` to local values, then restart the preview and open `/admin`. Leave `BOOKING_ENABLED=false` for local use.

For UI work alone, `npm run dev` starts Next.js with hot reload and leaves the booking API offline.

## Test a booking

Install OpenSSL and PostgreSQL with `initdb` and `pg_ctl` on your `PATH`. Run as a regular user from the repository root after `npm ci`.

```sh
npm ci --prefix heroku
npx playwright install --only-shell chromium
npm run typecheck
npm test
```

The [Playwright checkout test](tests/reservation.spec.mjs) takes the two-night stay above through payment, checks the receipt and verifies that the reservation appears in the staff dashboard. It also checks both email recipients. The suites use temporary D1 and PostgreSQL databases and simulate Turnstile, Razorpay, Gmail and Resend.

`npm test` builds the app and runs both suites. To rerun one suite against that build, use `npm run test:server` or `npm run test:browser`.

## Where to make changes

`npm run build` exports the Next.js pages to `out/`. The [build script](worker/build.mjs) bundles the React frontend and TypeScript booking API in `dist/server/index.js`. Wrangler serves this Worker locally with D1. The [Heroku adapter](heroku/hotel.mjs) runs the same code against PostgreSQL.

| Change | Start here |
| --- | --- |
| Rooms, contact details and pricing | [Hotel details](app/hotel.ts) and [server rates](worker/index.ts). Update both when a rate changes. |
| Stay planner and booking form | [Calendar](app/stay-search.tsx), [date rules](app/dates.ts) and [booking page](app/book/booking.tsx) |
| Room capacity, date blocks and reservations | [Staff dashboard](app/admin/availability.tsx) and [booking API](worker/index.ts) |
| Database schema | [D1 migrations](drizzle/) and [PostgreSQL schema](heroku/schema.sql) |

## Deployment

<details>
<summary><strong>Enable online reservations</strong></summary>

Set room capacity in `/admin` and block existing reservations before opening checkout. Serve the dashboard over HTTPS. Keep credentials in the deployment's secret store.

| Setting | Purpose |
| --- | --- |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Staff sign-in |
| `PUBLIC_SITE_ORIGIN` | Public HTTPS origin for the Worker. The Heroku host supplies it automatically. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Live Razorpay API credentials |
| `RAZORPAY_WEBHOOK_SECRET` | Separate secret for verifying payment events |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile verification for new holds |
| `BOOKING_NOTIFICATION_EMAIL` | Hotel inbox for confirmations and payment reviews |
| `RESEND_API_KEY`, `BOOKING_EMAIL_FROM` | Resend credentials and verified sender for the Worker |

Enable automatic capture in Razorpay. Subscribe `/api/booking/webhook` to `payment.captured` and `order.paid`. Set `BOOKING_ENABLED=true` last.

**Heroku** reads hotel settings with the `REXON_` prefix. For Gmail, set `REXON_BOOKING_NOTIFICATION_EMAIL` to the hotel Gmail address and `REXON_GMAIL_APP_PASSWORD` to its app password in place of the Resend settings. The switch is `REXON_BOOKING_ENABLED=true`. If the startup check for Gmail or Razorpay fails, phone reservations remain available.

**Cloudflare** needs a D1 database bound as `DB`. Replace the local database identifiers in [Wrangler's configuration](wrangler.jsonc) for deployment and apply the migrations in order. Set `SITE_URL` at build time for canonical links. The standalone Worker has no scheduled job for payment checks or email retries.

</details>

<details>
<summary><strong>Payment recovery and receipts</strong></summary>

The [Heroku adapter](heroku/hotel.mjs) checks for pending orders and emails due for retry every minute. It rechecks expired orders at longer intervals for three days. An unresolved payment can keep a room on hold past the checkout deadline. Email retries use increasing delays for up to seven days with Gmail or 23 hours with Resend.

After payment, the checkout tab can open `/booking-confirmed` once. A 15-minute cookie keeps the booking reference out of that URL. Refreshes during that window and links in confirmation emails open the booking status page. A reservation can succeed even if the guest never sees the receipt.

</details>

<details>
<summary><strong>How releases reach Heroku</strong></summary>

[Pull requests to main](.github/workflows/test.yml) run type checks and both test suites. On a push to `main`, the [release workflow](.github/workflows/deploy.yml) runs its own checks and updates `deploy/rexon.sha` in the [host repository](https://github.com/RahulRex0/AI-learning-with-your-own-subscription). The [pinned buildpack](bin/compile) fetches that revision and runs [the hotel build](heroku/compile).

Both apps share a Heroku dyno and database. Hotel tables live in the `rexon` schema. The workflow verifies the hotel's `X-Rexon-Revision` header and the host's health endpoint. To roll back the hotel, revert the change on this repository's `main` branch.

</details>

## Photography and artwork

The room and gallery photos show the property. The Idukki panorama and Kerala illustration are AI-generated. [Photo sources and artwork credits](public/assets/photo-credits.txt)
