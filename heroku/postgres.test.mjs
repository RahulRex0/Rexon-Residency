// Run after npm run build, with pg installed and initdb and pg_ctl on PATH.
// The tests never connect to DATABASE_URL. Each run creates a socket-only cluster.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import worker, { reconcileBookings, retryBookingEmails } from '../dist/server/index.js';
import { createDatabase, migrate } from './postgres.mjs';

const { Pool } = createRequire(import.meta.url)('pg');

test('Rexon Worker with an isolated PostgreSQL database', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rexon-pg-'));
  const data = join(dir, 'data');
  const user = 'rexon_test';
  let started = false;
  const pool = new Pool({ user, host: dir, port: 5432, database: 'postgres', max: 4, ssl: false });
  t.after(async () => {
    await pool.end();
    if (started) execFileSync('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });
  execFileSync('initdb', ['-D', data, '--no-locale', '-E', 'UTF8', '-U', user, '-A', 'trust']);
  execFileSync('pg_ctl', [
    '-D', data, '-l', join(dir, 'postgres.log'), '-w', 'start',
    '-o', `-p 5432 -k '${dir}' -c listen_addresses=''`,
  ]);
  started = true;
  await pool.query('CREATE TABLE public.room_capacity (other_app_only text)');
  await migrate(pool);
  const DB = createDatabase(pool);
  const origin = 'https://rexon.example';
  const env = { DB, timingSafeEqual, ADMIN_USERNAME: 'staff', ADMIN_PASSWORD: 'test-only' };
  const authorization = 'Basic ' + btoa(env.ADMIN_USERNAME + ':' + env.ADMIN_PASSWORD);
  async function request(path, method = 'GET', body, headers = {}) {
    const tasks = [];
    const ctx = { waitUntil: promise => tasks.push(promise) };
    const response = await worker.fetch(new Request(origin + '/api/' + path, {
      method, body: JSON.stringify(body),
      headers: { origin, authorization, 'Content-Type': 'application/json', ...headers },
    }), env, ctx);
    while (tasks.length) await Promise.all(tasks.splice(0));
    return response;
  }
  const overview = async () => (await request('admin/availability')).json();
  const stay = { room: 'ac', checkIn: '2098-03-11', checkOut: '2098-03-13' };

  await t.test('capacity updates are atomic and migrations preserve data and pool state', async () => {
    assert.deepEqual(await (await request('booking/config')).json(), { enabled: false });
    assert.equal((await request('admin/availability', 'GET', undefined, { authorization: '' })).status, 401);
    assert.deepEqual((await overview()).rooms, { ac: 2, 'non-ac': 6 });
    const limits = { ac: 1, 'non-ac': 3 };
    assert.equal((await request('admin/capacity', 'PUT', limits)).status, 200);
    await migrate(pool);
    await assert.rejects(DB.batch([
      DB.prepare('UPDATE room_capacity SET capacity = ? WHERE room = ?').bind(99, 'ac'),
      DB.prepare('UPDATE room_capacity SET capacity = ? WHERE room = ?').bind(-1, 'non-ac'),
    ]), { code: '23514' });
    assert.deepEqual((await overview()).rooms, limits);
    assert.deepEqual((await pool.query('SELECT other_app_only FROM room_capacity')).rows, []);
    assert.equal((await pool.query("SELECT to_regclass('public.bookings') AS missing")).rows[0].missing, null);
  });

  await t.test('parallel holds cannot overbook and adjoining stays do not overlap', async () => {
    const input = { ...stay, rooms: 1, note: 'Family? AS checkIn' };
    const attempts = await Promise.all(Array.from({ length: 8 }, () => request('admin/blocks', 'POST', input)));
    assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409, 409, 409, 409, 409, 409, 409]);
    const { block } = await attempts.find(r => r.status === 201).json();
    assert.deepEqual((await overview()).blocks, [{ ...input, id: block.id }]);
    Object.assign(env, {
      PUBLIC_SITE_ORIGIN: origin, BOOKING_ENABLED: 'true', RAZORPAY_KEY_ID: 'rzp_live_mock',
      RAZORPAY_KEY_SECRET: 'mock-order-secret', RAZORPAY_WEBHOOK_SECRET: 'mock-webhook-secret',
      BOOKING_NOTIFICATION_EMAIL: 'staff@rexon.example',
      sendBookingEmail: async () => assert.fail('No booking was confirmed'),
    });
    const availability = async dates =>
      (await request('booking/availability?' + new URLSearchParams(dates))).json();
    assert.deepEqual(await availability(stay), { available: false, nights: 2, total: 3520 });
    assert.deepEqual(await availability({ ...stay, room: 'non-ac' }), { available: true, nights: 2, total: 2520 });
    assert.equal((await availability({ ...stay, checkIn: stay.checkOut, checkOut: '2098-03-14' })).available, true);
    assert.equal((await request('admin/blocks/' + block.id, 'DELETE')).status, 200);
    assert.equal((await request('admin/blocks/' + block.id, 'DELETE')).status, 404);
    assert.equal((await availability(stay)).available, true);
  });

  const guest = { ...stay, guestName: 'Test Guest', email: 'test@rexon.example', expectedTotal: 3520 };
  const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
  const readBooking = async reference =>
    (await pool.query('SELECT * FROM rexon.bookings WHERE reference = $1', [reference])).rows[0];

  function mockCheckout(testCase, suffix, paymentFields = {}) {
    const orders = [];
    const messages = [];
    const unexpected = [];
    const orderId = 'order_test' + suffix;
    const payment = {
      id: 'pay_test' + suffix, order_id: orderId, status: 'captured', captured: true,
      amount: 352000, amount_refunded: 0, currency: 'INR', ...paymentFields,
    };
    testCase.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url === 'https://api.razorpay.com/v1/orders' && options.method === 'POST') {
        const order = { ...JSON.parse(options.body), id: orderId, status: 'created' };
        orders.push(order);
        return Response.json(order);
      }
      if (url === 'https://api.razorpay.com/v1/orders/' + orderId + '/payments') {
        return Response.json({ items: [payment] });
      }
      unexpected.push(url);
      throw new Error('Unexpected network request');
    });
    testCase.after(() => assert.deepEqual(unexpected, []));
    env.sendBookingEmail = async message => { messages.push(message); };
    const verify = (reference, signature = hmac(env.RAZORPAY_KEY_SECRET, orderId + '|' + payment.id)) =>
      request('booking/verify', 'POST', {
        reference, razorpay_order_id: orderId, razorpay_payment_id: payment.id, razorpay_signature: signature,
      });
    function webhook(event, valid = true) {
      const payload = { payment: { entity: payment } };
      if (event === 'order.paid') {
        payload.order = { entity: { ...orders[0], status: 'paid', amount_paid: payment.amount, amount_due: 0 } };
      }
      const body = { event, payload };
      const signature = valid ? hmac(env.RAZORPAY_WEBHOOK_SECRET, JSON.stringify(body)) : '0'.repeat(64);
      return request('booking/webhook', 'POST', body, { 'X-Razorpay-Signature': signature });
    }
    return { orders, orderId, payment, messages, verify, webhook };
  }

  await t.test('one order per hold, verified capture and separate guest and hotel confirmations', async testCase => {
    const { orders, orderId, payment, verify, webhook, messages } = mockCheckout(testCase, 'Checkout');
    assert.equal((await request('booking/config').then(r => r.json())).enabled, true);
    assert.equal((await request('bookings', 'POST', { ...guest, expectedTotal: 3400 })).status, 409);
    for (const email of ['one@rexon.example,two@rexon.example', 'one,two@rexon.example']) {
      assert.equal((await request('bookings', 'POST', { ...guest, email })).status, 400);
    }
    assert.equal(orders.length, 0);

    const key = { 'Idempotency-Key': randomUUID() };
    const checkout = await request('bookings', 'POST', guest, key);
    assert.equal(checkout.status, 201);
    const session = await checkout.json();
    const { reference } = session;
    assert.equal(session.orderId, orderId);
    assert.equal(session.keyId, env.RAZORPAY_KEY_ID);
    assert.equal(session.amount, 352000);
    assert.equal(session.currency, 'INR');
    assert.ok(Number.isSafeInteger(session.holdUntil));
    assert.equal(orders[0].receipt, reference);
    assert.equal(orders[0].amount, 352000);
    assert.equal(orders[0].currency, 'INR');
    assert.deepEqual(await (await request('bookings', 'POST', guest, key)).json(), session);
    assert.equal((await request('bookings', 'POST', guest, { 'Idempotency-Key': randomUUID() })).status, 409);
    assert.equal(orders.length, 1);

    assert.equal((await verify(reference, '0'.repeat(64))).status, 403);
    assert.equal((await webhook('payment.captured', false)).status, 403);
    assert.equal((await readBooking(reference)).status, 'pending');
    assert.equal(messages.length, 0);
    assert.equal((await verify(reference)).status, 200);
    assert.equal((await readBooking(reference)).payment_id, payment.id);
    const summary = { reference, ...stay, status: 'confirmed', total: 3520 };
    const status = await (await request('booking/status?reference=' + reference)).json();
    for (const [key, value] of Object.entries(summary)) assert.equal(status[key], value);
    const [record] = (await overview()).bookings;
    assert.equal(record.reference, reference);
    assert.equal(record.guestName, guest.guestName);
    assert.equal(record.email, guest.email);
    assert.equal(record.total, 3520);

    assert.equal(messages.length, 2);
    const confirmation = messages.find(item => item.to === guest.email);
    const alert = messages.find(item => item.to === env.BOOKING_NOTIFICATION_EMAIL);
    assert.equal(confirmation.idempotencyKey, 'rexon-guest/' + reference);
    assert.equal(alert.idempotencyKey, 'rexon-booking/' + reference);
    assert.ok(confirmation.text.includes(origin + '/book?reference=' + reference));
    assert.ok(alert.text.includes(guest.email));
    for (const message of messages) {
      assert.match(message.text, /Deluxe Room \(AC\)/);
      assert.match(message.text, /₹3,520/);
      assert.match(message.text, /taxes included/i);
      for (const value of [stay.checkIn, stay.checkOut, reference]) assert.ok(message.text.includes(value));
    }
  });

  await t.test('webhooks confirm without a browser and retry only the failed guest message', async testCase => {
    const { webhook, messages } = mockCheckout(testCase, 'Webhook');
    const attempts = [];
    env.sendBookingEmail = async message => {
      attempts.push(message);
      if (message.to === guest.email && attempts.filter(m => m.to === guest.email).length === 1) {
        throw new Error('Simulated transport outage');
      }
      messages.push(message);
    };
    const nextStay = { ...guest, checkIn: '2098-04-11', checkOut: '2098-04-13' };
    const response = await request('bookings', 'POST', nextStay, { 'Idempotency-Key': randomUUID() });
    assert.equal(response.status, 201);
    const { reference } = await response.json();
    const events = await Promise.all([webhook('payment.captured'), webhook('payment.captured'), webhook('order.paid')]);
    assert.deepEqual(events.map(event => event.status), [200, 200, 200]);
    const record = await readBooking(reference);
    assert.equal(record.status, 'confirmed');
    assert.ok(record.email_sent_at);
    assert.equal(record.guest_email_sent_at, null);
    assert.ok(record.guest_email_retry_at);
    assert.deepEqual(messages.map(m => m.to), [env.BOOKING_NOTIFICATION_EMAIL]);
    await retryBookingEmails(env);
    assert.equal(attempts.length, 2);
    // Move just the failed claim past its retry deadline without sleeping.
    await pool.query('UPDATE rexon.bookings SET guest_email_retry_at = 0 WHERE reference = $1', [reference]);
    await Promise.all([retryBookingEmails(env), retryBookingEmails(env)]);
    await webhook('order.paid');
    assert.equal(attempts.length, 3);
    assert.deepEqual(messages.map(m => m.to), [env.BOOKING_NOTIFICATION_EMAIL, guest.email]);
    assert.deepEqual(attempts.filter(m => m.to === guest.email).map(m => m.idempotencyKey),
      ['rexon-guest/' + reference, 'rexon-guest/' + reference]);
    assert.ok((await readBooking(reference)).guest_email_sent_at);
  });

  await t.test('a closed browser and lost webhook recover a paid Non-AC stay on the timer', async testCase => {
    const { orders, messages } = mockCheckout(testCase, 'Recovered', { amount: 252000 });
    const response = await request('bookings', 'POST', { ...guest, room: 'non-ac', expectedTotal: 2520 });
    assert.equal(response.status, 201);
    const { reference } = await response.json();
    assert.equal(orders[0].amount, 252000);
    await reconcileBookings(env);
    await reconcileBookings(env);
    assert.equal((await readBooking(reference)).status, 'confirmed');
    assert.equal(messages.length, 2);
    for (const message of messages) {
      assert.match(message.text, /Non-AC/);
      assert.match(message.text, /₹2,520/);
    }
  });

  await t.test('an abandoned checkout expires and a late payment needs manual review', async testCase => {
    const { messages, payment, webhook } = mockCheckout(testCase, 'Late', { status: 'failed', captured: false });
    const response = await request('bookings', 'POST', { ...guest, checkIn: '2098-08-11', checkOut: '2098-08-13' });
    const { reference } = await response.json();
    await pool.query('UPDATE rexon.bookings SET hold_until = 0 WHERE reference = $1', [reference]);
    await reconcileBookings(env);
    assert.equal((await readBooking(reference)).status, 'expired');
    Object.assign(payment, { status: 'captured', captured: true });
    assert.equal((await webhook('payment.captured')).status, 200);
    assert.equal((await readBooking(reference)).status, 'payment_review');
    assert.equal(messages.length, 0);
  });

  for (const [scenario, month, fields] of [
    ['authorization without capture', '05', { status: 'authorized', captured: false }],
    ['capture for the wrong amount', '06', { amount: 351999 }],
  ]) {
    await t.test(scenario + ' cannot confirm a room', async testCase => {
      const { messages, verify } = mockCheckout(testCase, month, fields);
      const body = { ...guest, checkIn: '2098-' + month + '-11', checkOut: '2098-' + month + '-13' };
      const response = await request('bookings', 'POST', body, { 'Idempotency-Key': randomUUID() });
      assert.equal(response.status, 201);
      const { reference } = await response.json();
      assert.ok((await verify(reference)).status < 500);
      const booking = await readBooking(reference);
      assert.notEqual(booking.status, 'confirmed');
      assert.equal(messages.length, 0);
    });
  }
});
