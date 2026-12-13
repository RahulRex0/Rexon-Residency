# Rexon Residency

A hotel website and direct booking app for Rexon Residency in Kattappana, Kerala. It uses the Next.js App Router, React, TypeScript, and a Cloudflare Worker with D1.

- Guest pages cover rooms, a photo gallery, nearby attractions, and directions.
- Guests check availability and pay in Razorpay Standard Checkout on the booking page.
- Staff can change room counts, block dates, and view reservations at `/admin`.
- Verified payments trigger separate guest confirmations and hotel alerts through Gmail on Heroku or Resend on the Worker.

## Run locally

```sh
npm ci
npm run dev
```

For the site and booking APIs together, run `npm run preview`. This builds the app, applies the migrations in `drizzle/` to a local D1 database, and starts Wrangler. Copy `.env.example` to `.dev.vars` and set `ADMIN_USERNAME` and `ADMIN_PASSWORD` to sign in to the local staff dashboard. Use `.env.local` for the optional Next.js build setting `SITE_URL`.

`npm run typecheck` checks the Next.js and Worker source. `npm run build` exports the pages to `out/` and packages the Worker as `dist/server/index.js`. The property photos are in `public/assets/`, with sources listed in [photo credits](public/assets/photo-credits.txt).

## Run the tests

Use Node.js 22.12 or later, OpenSSL, and PostgreSQL with `initdb` and `pg_ctl` on your PATH. Run as a regular user so PostgreSQL can start its temporary cluster. From the repository root, install the app, the Heroku mail adapter and the Chromium test browser, then run the checks.

```sh
npm ci
npm ci --prefix heroku
npx playwright install --only-shell chromium
npm run typecheck
npm test
```

`npm test` builds the production pages and Worker, then runs the server and browser suites. After a build you can run either suite separately with `npm run test:server` or `npm run test:browser`. Rebuild after changing app or Worker code.

The tests use disposable local PostgreSQL and D1 databases. Razorpay, Gmail and Resend are simulated. The full browser checkout uses a temporary HTTPS server on loopback to exercise the Heroku handler, payment verification, receipt cookie and staff dashboard together. It requires no hotel credentials. Pull requests to `main` run these checks without deploying.

## Deployment configuration

Use a Cloudflare D1 database bound as `DB`. Set the database name and ID in your deployment configuration, then apply the SQL migrations in order. Serve the staff dashboard over HTTPS and configure `ADMIN_USERNAME` and `ADMIN_PASSWORD` as Worker secrets.

Checkout is off by default. For live booking, configure the following in the Worker environment:

| Variable | Purpose |
| --- | --- |
| `PUBLIC_SITE_ORIGIN` | Public HTTPS origin used for the payment return URL |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Activated Razorpay merchant API keys |
| `RAZORPAY_WEBHOOK_SECRET` | Signing secret for Razorpay’s `/api/booking/webhook` endpoint |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile widget and server-verification keys for new holds |
| `RESEND_API_KEY`, `BOOKING_EMAIL_FROM` | Email API key and verified sending address |
| `BOOKING_NOTIFICATION_EMAIL` | Inbox for paid booking notices |
| `BOOKING_ENABLED` | Set to `true` once the preceding values are ready |

Set payment capture to automatic. Subscribe the Razorpay webhook at `/api/booking/webhook` to `payment.captured` and `order.paid`. Use a separate random webhook secret. Add date blocks for existing reservations before opening online checkout.

Before deploying to Heroku, configure a Turnstile widget for `rexonresidency.company` and set `REXON_TURNSTILE_SITE_KEY` and `REXON_TURNSTILE_SECRET_KEY` in the shared app. If either key is missing, the site only offers phone reservations for new stays. Existing booking status and payment webhooks remain available.

The server holds one room for 20 minutes and calculates the INR amount in paise. Guests can check in up to 1,095 days ahead. New holds require a verified Turnstile challenge and a client idempotency key. The database checks overlapping stays by source and email, hourly volume by source, and overall active, hourly and daily limits when inserting the hold. The booking stores an HMAC of the source address. Cleanup removes abandoned holds in small batches after 30 days and preserves unresolved payments and legacy payment links.

A definitive rejection with an empty receipt lookup releases the unused hold. If the order request times out, the guest can retry using the same reference without allocating another hold or completing another challenge. Before reopening an existing order, the server checks for payments. An authorization or capture takes the guest to booking status. If the lookup fails, checkout stays closed until the payment can be checked. After an unpaid hold expires, the guest must check availability before starting a new payment.

The server verifies checkout and webhook signatures separately. Only a captured payment matching the stored order, currency and amount can confirm a reservation. The host checks pending orders every minute and continues checking expired orders at longer intervals for three days. A signed capture starts another round of checks if the payments API has yet to show the charge. Late captures for released rooms and payment discrepancies trigger a staff-only email. Verify the payment in Razorpay and check availability in the dashboard before assigning a room or arranging a refund.

On Heroku, set `REXON_BOOKING_NOTIFICATION_EMAIL` to the hotel Gmail address and `REXON_GMAIL_APP_PASSWORD` to a dedicated Google app password. Gmail replaces the two Resend settings. Enter the Razorpay keys and webhook secret with the `REXON_` prefix and use `REXON_BOOKING_ENABLED=true` to open checkout after setup. The server checks access to Gmail and Razorpay at startup. Phone reservations remain available if authentication fails. Failed emails retry independently with increasing delays for up to seven days on Gmail or 23 hours on Resend. SMTP acceptance does not guarantee delivery to the inbox.

## Guest website

Use `https://rexonresidency.company/booking-confirmed` for an exact-match purchase page rule. The checkout tab can open this page once after a verified capture. A 15-minute, path-scoped cookie allows the server to keep booking references out of the URL. Direct visitors go to `/book`. Refreshes during that window and links in confirmation emails use the regular booking status view. If the guest closes the tab or blocks browser storage, a successful reservation can still be recorded without a purchase page view. The page itself does not install a Google tag.

- The homepage planner passes `room`, `checkIn`, `checkOut`, and `guests` to `/book`. The calendar uses Indian local time. Stays can be 1–365 nights and public check-in can be up to three years ahead.
- Booking links accept `guests=1`, `guests=2`, or `guests=3`. The planner defaults to two guests. The rate covers one room for any of these counts. Existing reservations without a recorded count keep that field empty.
- When online booking is off or the service is unavailable, guests can edit their stay, see an estimated price, and call the hotel to confirm availability. When enabled, checkout requires a fresh quote from the Worker.
- Guest-facing rates and contact details live in `app/hotel.ts`. Keep them aligned with the Worker’s authoritative rates in `worker/index.ts`.
- All fonts and images are served locally. The opening landscape and destination illustration are AI-generated. The guest-room photos and gallery show the property.

## Shared Heroku deployment

This repository can also run alongside a Next.js host with a separate TypeScript API on one classic Heroku dyno. Use the official Node.js buildpack first and this repository as the second buildpack, pinned to a reviewed commit. The host checkout must have a production Next build, a server/index.ts API that listens on 127.0.0.1:3000, and runtime dependencies on next, pg and tsx. The build refuses to replace an existing Procfile or rexon directory.

The build creates a Procfile in the slug. The shared web server routes the host's configured APP_ORIGIN to Next and rexonresidency.company to the hotel. The www hostname redirects to the apex. Map each hostname to its own Heroku DNS target and enable automatic certificate management. Keep the existing host origin and database configuration.

- The hotel uses up to two connections to DATABASE_URL. Its tables live in the rexon schema. The two applications share the same database role, plan, memory and deployment lifecycle.
- Configure REXON_ADMIN_USERNAME and REXON_ADMIN_PASSWORD as private app settings for staff access. The hotel uses the REXON_ prefix on the payment and notification settings above and sets its own public origin. Checkout stays off until it is explicitly enabled and all required settings are present.

### Automatic releases

Both projects deploy from `main` and share one release. Heroku watches the [host repository](https://github.com/RahulRex0/AI-learning-with-your-own-subscription). Its `deploy/rexon.sha` file records the full hotel commit for that release. The pinned Heroku buildpack loads that commit and runs its `heroku/compile` script. Changes to the bootstrap itself (`bin/`) require updating the second buildpack in Heroku.

On a push to the hotel's `main` branch, [Deploy Rexon to Heroku](https://github.com/RahulRex0/Rexon-Residency/actions/workflows/deploy.yml) checks the code, updates only the revision file in the host, and waits for the live site's `X-Rexon-Revision` header and the host's health check. A normal host push rebuilds both with the recorded revision. To roll back the hotel, revert the change on the hotel's `main` branch.

The release job uses a dedicated write deploy key on the host. Keep its private half in the `STUDY_DEPLOY_KEY` secret of the hotel's `heroku-release` environment, restricted to the `main` branch. The key can write to the host repository, so review changes to deployment workflows carefully. No Heroku account token is required in GitHub. Both repositories must remain publicly readable for this setup.
