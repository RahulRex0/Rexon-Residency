import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const bookingYear = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format()) + 1;
const stay = { room: 'ac', checkIn: `${bookingYear}-03-01`, checkOut: `${bookingYear}-03-03`, guests: 3 };
const formUrl = '/book?' + new URLSearchParams(stay);
const reference = 'ea4f8310-1f61-43b5-ae51-5ad49f6304bb';
const statusUrl = '/book?reference=' + reference;
const confirmed = { ...stay, reference, status: 'confirmed', total: 3520 };
const order = {
  reference, orderId: 'order_example', keyId: 'rzp_test_example', amount: 352000, currency: 'INR',
  holdUntil: Math.floor(Date.now() / 1000) + 1200,
};
const payment = { razorpay_order_id: order.orderId, razorpay_payment_id: 'pay_example', razorpay_signature: 'fixture' };
const turnstileSiteKey = '1x00000000000000000000AA';
const pay = page => page.getByRole('button', { name: /Pay .* with Razorpay/ });
const recheck = page => page.getByRole('button', { name: 'Check availability' });

test.beforeEach(async ({ page }) => {
  // Never contact the payment provider, even if the guest clicks Pay before the stub is installed.
  await page.route('https://checkout.razorpay.com/**', route => route.abort());
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.turnstile = {
      render(element, options) { this.options = options; queueMicrotask(() => options.callback('turnstile-fixture')); return 'fixture'; },
      reset() { queueMicrotask(() => this.options.callback('turnstile-fixture')); },
      remove() {}
    };`,
  }));
  await page.route('**/api/booking/config', route =>
    route.fulfill({ json: { enabled: true, turnstileSiteKey } }));
  await page.route('**/api/booking/availability?*', route =>
    route.fulfill({ json: { available: true, nights: 2, total: 3520 } }));
});

async function readyToPay(page, outcome = 'dismiss') {
  await page.goto(formUrl);
  await page.getByLabel('Full name').fill('Test Guest');
  await page.getByLabel('Email address').fill('Guest@example.org');
  await page.evaluate(({ outcome, payment }) => {
    window.Razorpay = class {
      constructor(options) { this.options = options; }
      on(event, handler) { if (event === 'payment.failed') this.failed = handler; }
      open() {
        window.checkout = this.options;
        if (outcome === 'dismiss') this.options.modal.ondismiss();
        if (outcome === 'fail') this.failed();
        if (outcome === 'paid') this.options.handler(payment);
      }
    };
  }, { outcome, payment });
}

test('booking service outage leaves an editable phone estimate', async ({ page }) => {
  await page.route('**/api/booking/config', route => route.abort());
  await page.goto(formUrl);
  await expect(page.locator('.booking-estimate')).toContainText('₹3,520');
  await expect(page.getByRole('heading', { level: 1, name: 'Book your stay', exact: true })).toBeVisible();
  await page.getByLabel('Room type').selectOption('non-ac');
  await expect(page.locator('.booking-estimate')).toContainText('₹2,520');
  await expect(page.getByRole('region', { name: 'Phone reservation' }).getByRole('link')).toHaveAttribute('href', /^tel:/);
  await expect(pay(page)).toHaveCount(0);
});

test('clearing a stay date cannot restore the old quote on reload', async ({ page }) => {
  await page.goto(formUrl);
  await expect(pay(page)).toBeVisible();
  await page.getByLabel('Check-out').fill('');
  await expect(recheck(page)).toBeVisible();
  await page.reload();
  await expect(recheck(page)).toBeEnabled();
  await expect(pay(page)).toHaveCount(0);
});

test('duplicate guest counts require an explicit choice before a quote', async ({ page }) => {
  await page.goto(formUrl + '&guests=2');
  await expect(page.getByLabel('Guests', { exact: true })).toHaveValue('');
  await recheck(page).click();
  await expect(pay(page)).toHaveCount(0);
  await page.getByLabel('Guests', { exact: true }).selectOption('1');
  const quote = page.waitForRequest('**/api/booking/availability?*');
  await recheck(page).click();
  expect(new URL((await quote).url()).searchParams.getAll('guests')).toEqual(['1']);
  await expect(page.getByText(/Room available for 1 guest/)).toBeVisible();
});

test('a quote with a different stay length cannot open payment', async ({ page }) => {
  await page.route('**/api/booking/availability?*', route =>
    route.fulfill({ json: { available: true, nights: 1, total: 1760 } }));
  await page.goto(formUrl);
  await expect(page.getByText(/Availability could not be checked/)).toBeVisible();
  await expect(pay(page)).toHaveCount(0);
});

test('a failed verification script can be retried without changing the stay', async ({ page }) => {
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.abort(), { times: 1 });
  await page.goto(formUrl);
  await expect(page.getByText(/Verification could not load/)).toBeVisible();
  await recheck(page).click();
  await expect(page.getByLabel('Check-in')).toHaveValue(stay.checkIn);
  await expect(pay(page)).toBeEnabled();
  await expect(page.getByText(/Verification could not load/)).toHaveCount(0);
});

test('provider script failure occurs before a room is held', async ({ page }) => {
  const requests = [];
  await page.route('**/api/bookings', route => { requests.push(route.request()); return route.abort(); });
  await page.goto(formUrl);
  await page.getByLabel('Full name').fill('Test Guest');
  await page.getByLabel('Email address').fill('Guest@example.org');
  await pay(page).click();
  await expect(page.getByText(/Razorpay could not load/)).toBeVisible();
  expect(requests).toHaveLength(0);
});

for (const [reason, conflict] of [
  ['the rate changes', 'The rate has changed. Check availability again.'],
  ['the room sells out', 'That room is unavailable for one or more of your dates.'],
]) {
  test('checkout discards a stale quote when ' + reason, async ({ page }) => {
    await page.route('**/api/bookings', route => route.fulfill({ status: 409, json: { error: conflict } }));
    await readyToPay(page);
    await pay(page).click();
    await expect(page.getByText(conflict)).toBeVisible();
    await expect(recheck(page)).toBeEnabled();
    await expect(pay(page)).toHaveCount(0);
    await page.route('**/api/booking/availability?*', route =>
      route.fulfill({ json: { available: true, nights: 2, total: 3800 } }));
    await recheck(page).click();
    await expect(pay(page)).toHaveText('Pay ₹3,800 with Razorpay');
    await expect(page.locator('.booking-summary')).toContainText('₹1,900');
    await expect(page.getByLabel('Email address')).toHaveValue('Guest@example.org');
  });
}

for (const [outcome, reason] of [['dismiss', 'dismissal'], ['fail', 'payment failure']]) {
  test('checkout reuses the same hold after ' + reason, async ({ page }) => {
    const keys = [];
    await page.route('**/api/bookings', route => {
      keys.push(route.request().headers()['idempotency-key']);
      return route.fulfill({ status: 201, json: order });
    });
    await readyToPay(page, outcome);
    await pay(page).click();
    await expect(page.getByRole('link', { name: 'Check booking status' })).toHaveAttribute('href', statusUrl);
    await expect(page).toHaveURL(formUrl);
    await pay(page).click();
    await expect.poll(() => keys.length).toBe(2);
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
  });
}

test('a lost response reuses the original checkout key after editing and restoring guest details', async ({ page }) => {
  const keys = [];
  await page.route('**/api/bookings', route => {
    keys.push(route.request().headers()['idempotency-key']);
    return keys.length === 1 ? route.abort() : route.fulfill({ status: 201, json: order });
  });
  await readyToPay(page);
  await pay(page).click();
  await expect(page.getByText(/Checkout could not be opened/)).toBeVisible();
  await page.getByLabel('Full name').fill('Another Guest');
  await page.getByLabel('Full name').fill('Test Guest');
  await pay(page).click();
  await expect(page.getByText(/Checkout closed/)).toBeVisible();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
});

test('a mismatched order amount never reaches Razorpay', async ({ page }) => {
  await page.route('**/api/bookings', route => route.fulfill({ status: 201, json: { ...order, amount: 3520 } }));
  await readyToPay(page);
  await pay(page).click();
  await expect(page.getByText(/Checkout could not be opened/)).toBeVisible();
  expect(await page.evaluate(() => window.checkout)).toBeUndefined();
});

test('reloading during a payment handoff checks status without opening another checkout', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/bookings', route => {
    attempts++;
    return route.fulfill({ status: 201, json: order });
  });
  await page.route('**/api/booking/status?*', route => route.fulfill({ json: { ...confirmed, status: 'pending' } }));
  await readyToPay(page, 'waiting');
  await pay(page).click();
  await expect(page).toHaveURL(statusUrl);
  expect(await page.evaluate(() => window.checkout)).toMatchObject({
    order_id: order.orderId, amount: order.amount, currency: 'INR', retry: { enabled: false },
    prefill: { name: 'Test Guest', email: 'guest@example.org' },
    description: expect.stringContaining('3 guests'),
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Payment pending' })).toBeVisible();
  await expect(pay(page)).toHaveCount(0);
  expect(attempts).toBe(1);
});

for (const [code, status] of [['checkout_expired', 409], ['checkout_rejected', 503]]) {
  test(code + ' requires a new quote and a new checkout key', async ({ page }) => {
    const keys = [];
    await page.route('**/api/bookings', route => {
      keys.push(route.request().headers()['idempotency-key']);
      return keys.length === 1
        ? route.fulfill({ status, json: { code, reference } })
        : route.fulfill({ status: 201, json: order });
    });
    await readyToPay(page);
    await pay(page).click();
    await recheck(page).click();
    await pay(page).click();
    await expect(page.getByText(/Checkout closed/)).toBeVisible();
    expect(new Set(keys).size).toBe(2);
  });
}

test('a lost verification response still reaches the one-time confirmation via status', async ({ page }) => {
  let booking, verification, statusKey;
  await page.route('**/api/bookings', route => {
    booking = route.request();
    return route.fulfill({ status: 201, json: order });
  });
  await page.route('**/api/booking/verify', route => {
    verification = route.request().postDataJSON();
    return route.abort();
  });
  await page.route('**/api/booking/status?*', route => {
    statusKey = route.request().headers()['idempotency-key'];
    return route.fulfill({ json: { ...confirmed, showConfirmation: true } });
  });
  await page.route('**/booking-confirmed', async route => {
    const html = await readFile('out/booking-confirmed.html', 'utf8');
    const meta = '<meta name="rexon-confirmation" content="' + encodeURIComponent(JSON.stringify(confirmed)) + '">';
    await route.fulfill({ contentType: 'text/html', body: html.replace('</head>', meta + '</head>') });
  });
  await readyToPay(page, 'paid');
  await pay(page).click();
  await expect(page).toHaveURL('/booking-confirmed');
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  await expect(page.getByText('3 guests')).toBeVisible();
  await expect(page.getByText('₹3,520')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View booking status' })).toHaveAttribute('href', statusUrl);
  expect(booking.postDataJSON()).toEqual({ ...stay, expectedTotal: 3520, guestName: 'Test Guest',
    email: 'guest@example.org', challengeToken: 'turnstile-fixture' });
  expect(verification).toEqual({ reference, ...payment });
  expect(statusKey).toBeTruthy();
  expect(statusKey).toBe(booking.headers()['idempotency-key']);
});

test('confirmed email link stays on the status view without an active checkout', async ({ page }) => {
  await page.route('**/api/booking/status?*', route =>
    route.fulfill({ json: { ...confirmed, guests: null, showConfirmation: true } }));
  await page.goto(statusUrl);
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  await expect(page.getByText('Occupancy')).toHaveCount(0);
  await expect(page).toHaveURL(statusUrl);
});

test('expired status preserves room, dates and occupancy when rechecking availability', async ({ page }) => {
  await page.route('**/api/booking/status?*', route => route.fulfill({ json: { ...confirmed, status: 'expired' } }));
  await page.goto(statusUrl);
  await page.getByRole('link', { name: 'Check availability again' }).click();
  await expect(page.getByLabel('Guests', { exact: true })).toHaveValue('3');
  await expect(page.getByLabel('Check-in')).toHaveValue(stay.checkIn);
  await expect(page.getByLabel('Check-out')).toHaveValue(stay.checkOut);
  await expect(pay(page)).toBeVisible();
});

test('payment review can be rechecked without a second checkout', async ({ page }) => {
  await page.route('**/api/booking/status?*', route => route.fulfill({ json: confirmed }));
  await page.route('**/api/booking/status?*', route =>
    route.fulfill({ json: { ...confirmed, status: 'payment_review' } }), { times: 1 });
  await page.goto(statusUrl);
  await expect(page.getByRole('heading', { name: 'Payment under review' })).toBeVisible();
  await expect(pay(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Check status again' }).click();
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
});

for (const [reason, details] of [
  ['a different reference', { reference: '9ac5bff1-8455-4b81-8c71-ff79298a98c8' }],
  ['an impossible stay duration', { checkOut: '2100-04-01' }],
]) {
  test('status never confirms a response with ' + reason, async ({ page }) => {
    await page.route('**/api/booking/status?*', route => route.fulfill({ json: { ...confirmed, ...details } }));
    await page.goto(statusUrl);
    await expect(page.getByRole('heading', { name: 'Booking status unavailable' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check status again' })).toBeEnabled();
  });
}

test('upper-case booking links look up the original lower-case reference', async ({ page }) => {
  await page.route('**/api/booking/status?reference=' + reference, route => route.fulfill({ json: confirmed }));
  await page.goto('/book?reference=' + reference.toUpperCase());
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
  await expect(page).toHaveURL(statusUrl);
});

test('invalid UUID versions show an invalid link instead of suggesting retries', async ({ page }) => {
  await page.goto('/book?reference=00000000-0000-0000-0000-000000000000');
  await expect(page.getByRole('heading', { name: 'Invalid booking link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check status again' })).toHaveCount(0);
});

test('an existing payment directs the guest to status without reopening checkout', async ({ page }) => {
  await page.route('**/api/bookings', route =>
    route.fulfill({ status: 409, json: { code: 'check_booking', reference } }));
  await page.route('**/api/booking/status?*', route => route.fulfill({ json: confirmed }));
  await readyToPay(page);
  await pay(page).click();
  await expect(page).toHaveURL(statusUrl);
  await expect(page.getByRole('heading', { name: 'Booking confirmed' })).toBeVisible();
});
