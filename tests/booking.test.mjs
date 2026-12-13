// Exercise the packaged Worker against Cloudflare's disposable D1 binding.
// Nothing here reads the hotel's database, payment keys or email settings.
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { getPlatformProxy } from 'wrangler';
import worker, { reconcileBookings, retryBookingEmails } from '../dist/server/index.js';

const origin = 'https://hotel.example';
const bookingYear = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format()) + 1;
const stay = { room: 'ac', checkIn: `${bookingYear}-02-26`, checkOut: `${bookingYear}-02-28` };
const guest = { ...stay, guestName: 'Test & Guest', email: 'Guest@example.org', guests: 3, expectedTotal: 3520 };
const orderId = 'order_fixture';
const capture = {
  order_id: orderId, id: 'pay_fixture', status: 'captured', captured: true,
  amount: 352000, currency: 'INR', amount_refunded: 0,
};

let DB, local;
before(async () => {
  local = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [] });
  DB = local.env.DB;
  const migrations = new URL('../drizzle/', import.meta.url);
  for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(file, migrations), 'utf8');
    await DB.batch(sql.split('--> statement-breakpoint').map(statement => DB.prepare(statement.trim())));
  }
  await DB.prepare("INSERT INTO room_capacity VALUES ('ac', 1)").run();
});

after(() => local?.dispose());

beforeEach(async () => {
  await DB.prepare('DELETE FROM bookings').run();
});

function fixture(t) {
  const env = {
    DB, PUBLIC_SITE_ORIGIN: origin, BOOKING_ENABLED: 'true',
    RAZORPAY_KEY_ID: 'rzp_live_fixture', RAZORPAY_KEY_SECRET: 'dummy', RAZORPAY_WEBHOOK_SECRET: 'dummy-hook',
    TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    RESEND_API_KEY: 'dummy', BOOKING_EMAIL_FROM: 'notify@example.org', BOOKING_NOTIFICATION_EMAIL: 'desk@example.org',
  };
  const key = randomUUID();
  const orders = [];
  const challenges = [];
  const emails = [];
  const payments = [];
  const lookups = [];
  const unexpected = [];
  const provider = {
    challenge: options => {
      challenges.push(options.body.get('response'));
      return Response.json({ success: true, hostname: 'hotel.example', action: 'booking' });
    },
    lookup: () => Response.json({ items: payments }),
    send: () => Response.json({ id: 'accepted' }),
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return provider.challenge(options);
    if (url === 'https://api.razorpay.com/v1/orders' && options.method === 'POST') {
      const order = { ...JSON.parse(options.body), id: orderId, status: 'created' };
      orders.push(order);
      return Response.json(order);
    }
    if (url === 'https://api.razorpay.com/v1/orders/' + orderId + '/payments') {
      lookups.push(url);
      return provider.lookup();
    }
    if (url === 'https://api.resend.com/emails') {
      const email = { ...JSON.parse(options.body), key: options.headers['Idempotency-Key'] };
      emails.push(email);
      return provider.send(email);
    }
    unexpected.push(url);
    throw new Error('Unexpected provider request');
  });
  t.after(() => assert.deepEqual(unexpected, []));
  async function request(path, body, headers) {
    const pending = [];
    const response = await worker.fetch(new Request(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10', ...headers },
    }), env, { waitUntil: task => pending.push(task) });
    await Promise.all(pending);
    return response;
  }
  const start = (details = guest, id = key, source = '203.0.113.10', challenge = 'turnstile-fixture') =>
    request('bookings', { ...details, challengeToken: challenge },
      { 'Idempotency-Key': id, 'CF-Connecting-IP': source });
  const quote = (dates = stay) => request('booking/availability?' + new URLSearchParams(dates));
  const status = reference => request('booking/status?reference=' + reference, undefined, { 'Idempotency-Key': key });
  function reportCapture() {
    const body = { event: 'order.paid', payload: { order: { entity: { id: orderId } } } };
    const signature = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(JSON.stringify(body)).digest('hex');
    return request('booking/webhook', body, { 'X-Razorpay-Signature': signature });
  }
  const config = async () => (await request('booking/config')).json();
  return { env, challenges, emails, lookups, payments, orders, provider, start, quote, status, reportCapture, config };
}

test('missing verification keys close new holds but leave payment recovery available', async t => {
  const { env, config, start, status, orders, payments, reportCapture } = fixture(t);
  assert.deepEqual(await config(), { enabled: true, turnstileSiteKey: env.TURNSTILE_SITE_KEY });
  const { reference } = await (await start()).json();
  for (const field of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY']) {
    const value = env[field];
    delete env[field];
    assert.deepEqual(await config(), { enabled: false });
    assert.equal((await start(guest, randomUUID())).status, 503);
    env[field] = value;
  }
  assert.equal(orders.length, 1);
  delete env.TURNSTILE_SECRET_KEY;
  payments.push(capture);
  assert.equal((await reportCapture()).status, 200);
  assert.equal((await (await status(reference)).json()).status, 'confirmed');
});

test('India midnight rolls the earliest allowed night over even on leap day', async t => {
  const { quote } = fixture(t);
  const now = t.mock.method(Date, 'now', () => Date.parse('2096-02-28T18:29:59.999Z'));
  const leapStay = { room: 'ac', checkIn: '2096-02-28', checkOut: '2096-03-01' };
  assert.deepEqual(await (await quote(leapStay)).json(), { available: true, nights: 2, total: 3520 });
  now.mock.mockImplementation(() => Date.parse('2096-02-28T18:30:00Z'));
  assert.equal((await quote(leapStay)).status, 400);
  assert.deepEqual(await (await quote({ ...leapStay, checkIn: '2096-02-29' })).json(),
    { available: true, nights: 1, total: 1760 });
});

test('non-AC annual rate covers 365 nights with no rounding or extra checkout day', async t => {
  const { quote } = fixture(t);
  t.mock.method(Date, 'now', () => Date.parse('2095-12-31T18:29:59Z'));
  const year = { room: 'non-ac', checkIn: '2096-01-01', checkOut: '2096-12-31' };
  assert.deepEqual(await (await quote(year)).json(), { available: true, nights: 365, total: 459900 });
  assert.equal((await quote({ ...year, checkOut: '2097-01-01' })).status, 400);
});

test('malformed stays and invalid guest details do not hold the last room', async t => {
  const { start, orders, quote } = fixture(t);
  for (const change of [
    { room: 'suite' }, { checkIn: `${bookingYear}-02-30` }, { checkIn: stay.checkOut },
    { checkOut: `${bookingYear}-2-29` },
    { guestName: '   ' }, { guestName: 'x'.repeat(101) }, { email: 'bad..name@example.org' },
    { email: 'x'.repeat(65) + '@example.org' }, { email: 'a@example' },
  ]) assert.equal((await start({ ...guest, ...change })).status, 400, JSON.stringify(change));
  assert.equal((await start({ ...guest, expectedTotal: 3519 })).status, 409);
  assert.equal((await start({ ...guest, guestName: 'a'.repeat(4096) })).status, 413);
  assert.equal(orders.length, 0);
  assert.equal((await (await quote()).json()).available, true);
});

test('concurrent guests competing for the last room get just one order', async t => {
  const { start, orders } = fixture(t);
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    start({ ...guest, email: `guest${index + 1}@example.org` }, randomUUID(), `203.0.113.${index + 1}`)));
  assert.deepEqual(results.map(res => res.status).sort(), [201, 409, 409, 409, 409, 409]);
  assert.equal(orders.length, 1);
});

test('rotated checkout identities cannot allocate another overlapping unpaid hold', async t => {
  const { start, orders } = fixture(t);
  assert.equal((await start()).status, 201);
  const rotated = await start({ ...guest, guestName: 'Another Guest', email: 'another@example.org' }, randomUUID());
  assert.equal(rotated.status, 429);
  assert.equal(orders.length, 1);
  const stored = await DB.prepare('SELECT client_key FROM bookings').first();
  assert.match(stored.client_key, /^[0-9a-f]{64}$/);
  assert.notEqual(stored.client_key, '203.0.113.10');
  assert.equal((await DB.prepare('SELECT COUNT(*) AS total FROM bookings').first()).total, 1);
});

test('new holds require an edge address, a client key and a bounded arrival', async t => {
  const { start, orders } = fixture(t);
  assert.equal((await start(guest, '')).status, 400);
  assert.equal((await start(guest, randomUUID(), '')).status, 503);
  const now = t.mock.method(Date, 'now', () => Date.parse('2096-01-01T00:00:00Z'));
  const distant = { ...guest, checkIn: '2099-01-02', checkOut: '2099-01-04' };
  assert.equal((await start(distant, randomUUID())).status, 400);
  assert.equal(orders.length, 0);
});

test('a rejected bot challenge cannot create a hold or Razorpay order', async t => {
  const { start, orders, provider } = fixture(t);
  assert.equal((await start(guest, randomUUID(), '203.0.113.10', '')).status, 403);
  for (const result of [
    { success: false, hostname: 'hotel.example', action: 'booking' },
    { success: true, hostname: 'attacker.example', action: 'booking' },
    { success: true, hostname: 'hotel.example', action: 'other' },
  ]) {
    provider.challenge = () => Response.json(result);
    assert.equal((await start(guest, randomUUID())).status, 403);
  }
  assert.equal(orders.length, 0);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS total FROM bookings').first()).total, 0);
});

test('cleanup removes abandoned holds but keeps unresolved payments and legacy links', async t => {
  const { start } = fixture(t);
  const rows = [
    ['abandoned', null, null, null, null],
    ['unpaid', 'order_unpaid', 0, null, null],
    ['authorized', 'order_authorized', 1, null, null],
    ['unknown', 'order_unknown', null, null, null],
    ['reported', 'order_reported', 0, 1, null],
    ['legacy', null, null, null, 'link_legacy'],
  ];
  for (const [ref, order, awaiting, reported, link] of rows) {
    await DB.prepare(`
      INSERT INTO bookings (reference, idempotency_key, room, check_in, check_out, guest_name, email,
        amount_paise, status, hold_until, created_at, order_id, awaiting_capture, capture_reported_at, link_id)
      VALUES (?, ?, 'ac', ?, ?, 'Old Guest', 'old@example.org', 352000, 'expired', 1, 1, ?, ?, ?, ?)
    `).bind(ref, randomUUID(), stay.checkIn, stay.checkOut, order, awaiting, reported, link).run();
  }
  assert.equal((await start()).status, 201);
  const retained = await DB.prepare("SELECT reference FROM bookings WHERE status = 'expired' ORDER BY reference").all();
  assert.deepEqual(retained.results.map(row => row.reference), ['authorized', 'legacy', 'reported', 'unknown']);
});

test('retry after the deadline checks the original order before the timer runs', async t => {
  const { start, lookups, challenges, orders, emails } = fixture(t);
  const { reference } = await (await start()).json();
  await DB.prepare('UPDATE bookings SET hold_until = ?').bind(Math.floor(Date.now() / 1000) - 60).run();
  const retry = await start();
  assert.equal(retry.status, 409);
  const result = await retry.json();
  assert.equal(result.code, 'checkout_expired');
  assert.equal(result.reference, reference);
  assert.equal(lookups.length, 1);
  assert.equal(challenges.length, 1);
  assert.equal(orders.length, 1);
  assert.equal(emails.length, 0);
});

test('public status checks share a persistent payment lookup cooldown', async t => {
  const { start, status, payments, lookups } = fixture(t);
  const { reference } = await (await start()).json();
  const responses = await Promise.all(Array.from({ length: 6 }, () => status(reference)));
  assert.deepEqual(await Promise.all(responses.map(response => response.json())),
    Array(6).fill(null).map(() => ({
      reference, status: 'pending', room: 'ac', guests: 3,
      checkIn: stay.checkIn, checkOut: stay.checkOut, total: 3520,
    })));
  assert.equal(lookups.length, 1);
  payments.push(capture);
  assert.equal((await (await status(reference)).json()).status, 'pending');
  assert.equal(lookups.length, 1);
  await DB.prepare('UPDATE bookings SET payment_check_at = 0 WHERE reference = ?').bind(reference).run();
  assert.equal((await (await status(reference)).json()).status, 'confirmed');
  assert.equal(lookups.length, 2);
});

test('an expired order keeps its authorization until a fresh lookup shows failure', async t => {
  const { start, status, payments, lookups, emails, quote } = fixture(t);
  const { reference } = await (await start()).json();
  await DB.prepare('UPDATE bookings SET hold_until = ?').bind(Math.floor(Date.now() / 1000) - 60).run();
  assert.equal((await (await status(reference)).json()).status, 'expired');
  payments.push({ ...capture, status: 'authorized', captured: false });
  assert.equal((await (await start()).json()).code, 'check_booking');
  assert.equal((await (await status(reference)).json()).status, 'payment_review');
  assert.equal(lookups.length, 2);
  assert.equal((await (await quote()).json()).available, true);

  payments[0].status = 'failed';
  await DB.prepare('UPDATE bookings SET payment_check_at = 0').run();
  assert.equal((await (await status(reference)).json()).status, 'expired');
  assert.equal((await (await status(reference)).json()).status, 'expired');
  assert.equal(lookups.length, 3);
  assert.equal(emails.length, 0);
});

test('a failed lookup on an expired hold stays unavailable throughout the cooldown', async t => {
  const { start, status, provider, lookups } = fixture(t);
  const { reference } = await (await start()).json();
  await DB.prepare('UPDATE bookings SET hold_until = ?').bind(Math.floor(Date.now() / 1000) - 60).run();
  assert.equal((await (await status(reference)).json()).status, 'expired');
  await DB.prepare('UPDATE bookings SET payment_check_at = 0').run();
  provider.lookup = () => new Response(null, { status: 503 });
  assert.equal((await status(reference)).status, 503);
  assert.equal((await status(reference)).status, 503);
  assert.equal(lookups.length, 2);
});

for (const previous of ['empty', 'failed', 'authorized', 'captured', 'unreachable']) {
  test('checkout retry with a previous payment lookup of ' + previous, async t => {
    const { start, challenges, orders, emails, payments, provider } = fixture(t);
    const session = await (await start()).json();
    assert.equal(session.orderId, orderId);
    if (previous === 'unreachable') provider.lookup = () => { throw new Error('Lost connection'); };
    else if (previous !== 'empty') payments.push({ ...capture, status: previous, captured: previous === 'captured' });
    const retry = await start();
    assert.equal(orders.length, 1);
    if (previous === 'empty' || previous === 'failed') {
      assert.equal(retry.status, 201);
      assert.deepEqual(await retry.json(), session);
    } else if (previous === 'unreachable') {
      assert.equal(retry.status, 503);
      assert.equal((await retry.json()).orderId, undefined);
    } else {
      assert.equal(retry.status, 409);
      const details = await retry.json();
      assert.equal(details.code, 'check_booking');
      assert.equal(details.reference, session.reference);
    }
    assert.deepEqual(challenges, ['turnstile-fixture']);
    assert.equal(emails.length, previous === 'captured' ? 2 : 0);
  });
}

for (const [scenario, changes] of [
  ['wrong currency', { currency: 'USD' }],
  ['partial refund', { amount_refunded: 100 }],
  ['full refund before verification', { status: 'refunded', amount_refunded: 352000 }],
]) {
  test(scenario + ' goes to staff review without a guest confirmation or a purchase page', async t => {
    const { start, emails, payments, status, reportCapture } = fixture(t);
    const { reference } = await (await start()).json();
    payments.push({ ...capture, ...changes });
    assert.equal((await reportCapture()).status, 200);
    const response = await status(reference);
    assert.equal((await response.json()).status, 'payment_review');
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.deepEqual(emails.map(mail => mail.to), [['desk@example.org']]);
    assert.match(emails[0].subject, /review/i);
  });
}

test('availability discovers a paid hold and queues both confirmations even without a timer', async t => {
  const { start, quote, emails, payments, reportCapture } = fixture(t);
  const { reference } = await (await start()).json();
  await DB.prepare('UPDATE bookings SET hold_until = 0').run();
  payments.push(capture);
  assert.equal((await (await quote()).json()).available, false);
  assert.equal(emails.length, 2);
  const guestMail = emails.find(mail => mail.to[0] === 'guest@example.org');
  assert.equal(guestMail.key, 'rexon-guest/' + reference);
  assert.equal(guestMail.reply_to, 'desk@example.org');
  assert.match(guestMail.html, /Test &amp; Guest/);
  assert.equal((await reportCapture()).status, 200);
  assert.equal(emails.length, 2);
});

test('a failed Resend staff alert retries independently, with its original key', async t => {
  const { start, payments, emails, provider, reportCapture, env } = fixture(t);
  await start();
  payments.push(capture);
  provider.send = email => new Response(null, { status: email.to[0] === 'desk@example.org' ? 503 : 200 });
  assert.equal((await reportCapture()).status, 200);
  await retryBookingEmails(env);
  assert.equal(emails.length, 2);
  await DB.prepare('UPDATE bookings SET email_retry_at = 0').run();
  provider.send = () => Response.json({ id: 'sent' });
  await Promise.all([retryBookingEmails(env), retryBookingEmails(env)]);
  assert.equal(emails.length, 3);
  assert.deepEqual(emails[2], emails.find(mail => mail.to[0] === 'desk@example.org'));
});

test('a malformed lookup never releases the room or suppresses a later valid capture', async t => {
  const { env, start, quote, emails, payments } = fixture(t);
  await start();
  await DB.prepare('UPDATE bookings SET hold_until = 0').run();
  payments.push({ ...capture, order_id: 'order_different' });
  assert.equal((await (await quote()).json()).available, false);
  assert.deepEqual(emails, []);
  payments.splice(0, 1, capture);
  await reconcileBookings(env);
  assert.equal(emails.length, 2);
});

for (const [scenario, fields] of [
  ['missing capture flag', { captured: undefined }],
  ['inconsistent capture flag', { captured: false }],
  ['unrecognized payment state', { captured: false, status: 'unknown' }],
]) {
  test(scenario + ' cannot reopen payment or free the room', async t => {
    const { start, payments, quote, emails } = fixture(t);
    await start();
    payments.push({ ...capture, ...fields });
    assert.equal((await start()).status, 503);
    await DB.prepare('UPDATE bookings SET hold_until = 0').run();
    assert.equal((await (await quote()).json()).available, false);
    assert.equal(emails.length, 0);
  });
}

test('a successful charge takes precedence over a refunded attempt on the same order', async t => {
  const { start, payments, status, emails } = fixture(t);
  const { reference } = await (await start()).json();
  payments.push({ ...capture, id: 'pay_previous', status: 'refunded', amount_refunded: 352000 }, capture);
  assert.equal((await (await status(reference)).json()).status, 'confirmed');
  assert.equal(emails.length, 2);
});
