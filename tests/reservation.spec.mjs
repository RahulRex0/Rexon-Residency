import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createHotel } from '../heroku/hotel.mjs';
import { temporaryPostgres } from './postgres.mjs';

test.use({ ignoreHTTPSErrors: true, httpCredentials: { username: 'staff', password: 'test-only' } });

// Exercise the real Secure confirmation cookie over HTTPS on loopback.
function localServer() {
  const dir = mkdtempSync(join(tmpdir(), 'rexon-https-'));
  try {
    const key = join(dir, 'local.key');
    const cert = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', key, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    return createServer({ cert, key: readFileSync(key) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a paid stay appears on the receipt, on refresh and in the staff dashboard', async ({ page }) => {
  const server = localServer();
  const { pool, close } = await temporaryPostgres();
  const settings = {
    REXON_BOOKING_ENABLED: 'true', REXON_RAZORPAY_KEY_ID: 'rzp_live_fixture',
    REXON_RAZORPAY_KEY_SECRET: 'dummy', REXON_RAZORPAY_WEBHOOK_SECRET: 'dummy-hook',
    REXON_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    REXON_TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    REXON_GMAIL_APP_PASSWORD: '', REXON_RESEND_API_KEY: 'dummy',
    REXON_BOOKING_EMAIL_FROM: 'hotel@example.org', REXON_BOOKING_NOTIFICATION_EMAIL: 'desk@example.org',
    REXON_ADMIN_USERNAME: 'staff', REXON_ADMIN_PASSWORD: 'test-only',
  };
  const original = process.env;
  const originalFetch = globalThis.fetch;
  const messages = [];
  const unexpected = [];
  const payment = { id: 'pay_browser', order_id: 'order_browser', amount: 252000, currency: 'INR',
    status: 'captured', captured: true, amount_refunded: 0 };
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'https://127.0.0.1:' + server.address().port;
    process.env = { ...original, ...settings };
    globalThis.fetch = async (url, options) => {
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        return Response.json({ success: true, hostname: '127.0.0.1', action: 'booking' });
      }
      if (url === 'https://api.razorpay.com/v1/orders?count=1') return Response.json({ items: [] });
      if (url === 'https://api.razorpay.com/v1/orders' && options.method === 'POST') {
        return Response.json({ ...JSON.parse(options.body), id: payment.order_id, status: 'created' });
      }
      if (url === 'https://api.razorpay.com/v1/orders/order_browser/payments') return Response.json({ items: [payment] });
      if (url === 'https://api.resend.com/emails') {
        messages.push(JSON.parse(options.body));
        return Response.json({ id: 'accepted' });
      }
      unexpected.push(url);
      throw new Error('Unexpected network request');
    };
    server.on('request', await createHotel(pool, origin));
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.fulfill({
      contentType: 'application/javascript',
      body: `window.turnstile = {
        render(element, options) { this.options = options; queueMicrotask(() => options.callback('turnstile-fixture')); return 'fixture'; },
        reset() { queueMicrotask(() => this.options.callback('turnstile-fixture')); },
        remove() {}
      };`,
    }));
    const signature = createHmac('sha256', settings.REXON_RAZORPAY_KEY_SECRET)
      .update(payment.order_id + '|' + payment.id).digest('hex');
    await page.route('https://checkout.razorpay.com/v1/checkout.js', route => route.fulfill({
      contentType: 'application/javascript',
      body: `window.Razorpay = class {
        constructor(options) { this.options = options; }
        on() {}
        open() { this.options.handler({ razorpay_payment_id: 'pay_browser',
          razorpay_order_id: this.options.order_id, razorpay_signature: '${signature}' }); }
      };`,
    }));
    const bookingYear = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format()) + 1;
    await page.goto(origin + `/book?room=non-ac&checkIn=${bookingYear}-08-01&checkOut=${bookingYear}-08-03&guests=3`);
    await page.getByLabel('Full name').fill('Browser Guest');
    await page.getByLabel('Email address').fill('guest@example.org');
    const verification = page.waitForResponse('**/api/booking/verify');
    await page.getByRole('button', { name: 'Pay ₹2,520 with Razorpay' }).click();
    const verified = await verification;
    expect(verified.status()).toBe(200);
    const { rows } = await pool.query('SELECT reference, status, payment_id FROM rexon.bookings');
    expect(rows).toEqual([{ reference: expect.any(String), status: 'confirmed', payment_id: payment.id }]);
    const [{ reference }] = rows;
    await expect(page).toHaveURL(origin + '/booking-confirmed');
    await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
    await expect(page.getByText(reference)).toBeVisible();
    await expect(page.getByText('3 guests')).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(origin + '/book?reference=' + reference);
    await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
    await page.goto(origin + '/admin');
    const row = page.getByRole('row').filter({ hasText: reference });
    await expect(row).toContainText('Browser Guest');
    await expect(row).toContainText('Confirmed');
    await expect(row).toContainText('₹2,520');
    await expect.poll(() => messages.map(message => message.to[0]).sort())
      .toEqual(['desk@example.org', 'guest@example.org']);
    expect(unexpected).toEqual([]);
  } finally {
    process.env = original;
    globalThis.fetch = originalFetch;
    await new Promise(resolve => server.close(resolve));
    await close();
  }
});
