# Rexon Residency

A hotel website and direct booking app for Rexon Residency in Kattappana, Kerala. It uses the Next.js App Router, React, TypeScript, and a Cloudflare Worker with D1.

- Guest pages cover rooms, a photo gallery, nearby attractions, and directions.
- The booking flow checks inventory by date and uses Razorpay-hosted checkout.
- Staff can change room counts, block dates, and view reservations at `/admin`.
- Confirmed payments can trigger a booking notification through Resend.

## Run locally

```sh
npm ci
npm run dev
```

For the site and booking APIs together, run `npm run preview`. This builds the app, applies the migrations in `drizzle/` to a local D1 database, and starts Wrangler. Copy `.env.example` to `.dev.vars` and set `ADMIN_USERNAME` and `ADMIN_PASSWORD` to sign in to the local staff dashboard. Use `.env.local` for the optional Next.js build setting `SITE_URL`.

`npm run typecheck` checks the Next.js and Worker source. `npm run build` exports the pages to `out/` and packages the Worker as `dist/server/index.js`. The property photos are in `public/assets/`, with sources listed in [photo credits](public/assets/photo-credits.txt).

## Deployment configuration

Use a Cloudflare D1 database bound as `DB`. Set the database name and ID in your deployment configuration, then apply the SQL migrations in order. Serve the staff dashboard over HTTPS and configure `ADMIN_USERNAME` and `ADMIN_PASSWORD` as Worker secrets.

Checkout is off by default. For live booking, configure the following in the Worker environment:

| Variable | Purpose |
| --- | --- |
| `PUBLIC_SITE_ORIGIN` | Public HTTPS origin used for the payment return URL |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Activated Razorpay merchant API keys |
| `RAZORPAY_WEBHOOK_SECRET` | Signing secret for Razorpay’s `/api/booking/webhook` endpoint |
| `RESEND_API_KEY`, `BOOKING_EMAIL_FROM` | Email API key and verified sending address |
| `BOOKING_NOTIFICATION_EMAIL` | Inbox for paid booking notices |
| `BOOKING_ENABLED` | Set to `true` once the preceding values are ready |

Subscribe the Razorpay webhook to `payment_link.paid`, `payment_link.expired`, and `payment_link.cancelled`. Add date blocks for existing reservations before opening online checkout.

## Guest website

- The homepage planner passes `room`, `checkIn`, and `checkOut` to `/book`. The calendar uses Indian local time. Stays can be 1–365 nights.
- When online booking is off or the service is unavailable, guests can edit their stay, see an estimated price, and call the hotel to confirm availability. When enabled, checkout requires a fresh quote from the Worker.
- Guest-facing rates and contact details live in `app/hotel.ts`. Keep them aligned with the Worker’s authoritative rates in `worker/index.ts`.
- All fonts and images are served locally. The opening landscape and destination illustration are AI-generated. The guest-room photos and gallery show the property.
