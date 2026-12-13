import assert from 'node:assert/strict';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import test from 'node:test';
import worker, { reconcileBookings, retryBookingEmails } from '../dist/server/index.js';
import { createDatabase, migrate } from './postgres.mjs';
import { temporaryPostgres } from '../tests/postgres.mjs';

test('Rexon Worker with an isolated PostgreSQL database', async t => {
  const { pool, close } = await temporaryPostgres();
  t.after(close);
  await pool.query('CREATE TABLE public.room_capacity (other_app_only text)');
  await migrate(pool);
  const DB = createDatabase(pool);
  const origin = 'https://rexon.example';
  const env = { DB, timingSafeEqual, ADMIN_USERNAME: 'staff', ADMIN_PASSWORD: 'test-only' };
  const authorization = 'Basic ' + btoa(env.ADMIN_USERNAME + ':' + env.ADMIN_PASSWORD);
  async function dispatch(req) {
    const tasks = [];
    const ctx = { waitUntil: promise => tasks.push(promise) };
    const response = await worker.fetch(req, env, ctx);
    while (tasks.length) await Promise.all(tasks.splice(0));
    return response;
  }
  let bookingSource = 0;
  function request(path, method = 'GET', body, headers = {}) {
    const bookingHeaders = path === 'bookings' && method === 'POST'
      ? { 'Idempotency-Key': randomUUID(), 'CF-Connecting-IP': `2001:db8::${++bookingSource}` }
      : {};
    const requestBody = path === 'bookings' && method === 'POST' && body
      ? { challengeToken: 'turnstile-fixture', ...body }
      : body;
    return dispatch(new Request(origin + '/api/' + path, {
      method, body: JSON.stringify(requestBody),
      headers: { origin, authorization, 'Content-Type': 'application/json', ...bookingHeaders, ...headers },
    }));
  }
  const guestGet = (path, headers) => dispatch(new Request(origin + path, { headers }));
  const bookingStatus = (reference, headers) => guestGet('/api/booking/status?reference=' + reference, headers);
  async function assertStatusOnly(reference, headers, status) {
    const response = await bookingStatus(reference, headers);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.status, status);
    assert.notEqual(result.showConfirmation, true);
    assert.equal(response.headers.get('set-cookie'), null);
  }
  const overview = async () => (await request('admin/availability')).json();
  const availability = async dates =>
    (await request('booking/availability?' + new URLSearchParams(dates))).json();
  const bookingYear = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format()) + 1;
  const laterBookingYear = bookingYear + 1;
  const stay = { room: 'ac', checkIn: `${bookingYear}-03-11`, checkOut: `${bookingYear}-03-13` };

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
      TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      BOOKING_NOTIFICATION_EMAIL: 'staff@rexon.example',
      sendBookingEmail: async () => assert.fail('No booking was confirmed'),
    });
    assert.deepEqual(await availability(stay), { available: false, nights: 2, total: 3520 });
    assert.deepEqual(await availability({ ...stay, room: 'non-ac' }), { available: true, nights: 2, total: 2520 });
    assert.equal((await availability({ ...stay, checkIn: stay.checkOut, checkOut: `${bookingYear}-03-14` })).available, true);
    assert.equal((await request('admin/blocks/' + block.id, 'DELETE')).status, 200);
    assert.equal((await request('admin/blocks/' + block.id, 'DELETE')).status, 404);
    assert.equal((await availability(stay)).available, true);
  });

  const guest = { ...stay, guests: 2, guestName: 'Test Guest', email: 'test@rexon.example', expectedTotal: 3520 };
  const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
  const readBooking = async reference =>
    (await pool.query('SELECT * FROM rexon.bookings WHERE reference = $1', [reference])).rows[0];

  function mockCheckout(testCase, suffix, paymentFields = {}) {
    const orders = [];
    const lookups = [];
    const messages = [];
    const unexpected = [];
    const orderId = 'order_test' + suffix;
    const payment = {
      id: 'pay_test' + suffix, order_id: orderId, status: 'captured', captured: true,
      amount: 352000, amount_refunded: 0, currency: 'INR', ...paymentFields,
    };
    // A payment may be in the signed webhook before it appears in the order lookup.
    const payments = [payment];
    testCase.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        return Response.json({ success: true, hostname: 'rexon.example', action: 'booking' });
      }
      if (url === 'https://api.razorpay.com/v1/orders' && options.method === 'POST') {
        const order = { ...JSON.parse(options.body), id: orderId, status: 'created' };
        orders.push(order);
        return Response.json(order);
      }
      if (url === 'https://api.razorpay.com/v1/orders/' + orderId + '/payments') {
        lookups.push(url);
        return Response.json({ items: payments });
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
    return { orders, lookups, orderId, payment, payments, messages, verify, webhook };
  }

  await t.test('invalid room counts leave both capacities unchanged', async () => {
    const { rooms } = await overview();
    for (const value of [-1, 1.5, '2', null, false, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      const result = await request('admin/capacity', 'PUT', { ac: 0, 'non-ac': value });
      assert.equal(result.status, 400);
      assert.deepEqual((await overview()).rooms, rooms);
    }
  });

  await t.test('invalid dates, quantities and notes cannot reserve inventory', async () => {
    for (const change of [
      { checkIn: `${bookingYear}-02-30` }, { checkOut: stay.checkIn }, { checkOut: `${laterBookingYear + 1}-03-12` },
      { rooms: 0 }, { rooms: 1.5 }, { rooms: '1' }, { note: 'a'.repeat(181) },
    ]) {
      const result = await request('admin/blocks', 'POST', { ...stay, rooms: 1, ...change });
      assert.equal(result.status, 400, JSON.stringify(change));
    }
    assert.deepEqual((await overview()).blocks, []);
  });

  await t.test('a malformed block path cannot remove a room block', async testCase => {
    const { block } = await (await request('admin/blocks', 'POST', { ...stay, rooms: 1 })).json();
    testCase.after(() => pool.query('DELETE FROM rexon.room_blocks WHERE id = $1', [block.id]));
    const result = await request('admin/blocks/extra/' + block.id, 'DELETE');
    assert.equal(result.status, 404);
    assert.deepEqual((await overview()).blocks, [block]);
    assert.equal((await availability(stay)).available, false);
  });

  await t.test('inventory is checked on each night, including a full night inside a longer stay', async testCase => {
    const dates = { room: 'non-ac', checkIn: `${bookingYear}-04-01`, checkOut: `${bookingYear}-04-05` };
    const add = change => request('admin/blocks', 'POST', { ...dates, rooms: 2, ...change });
    testCase.after(() => pool.query('DELETE FROM rexon.room_blocks WHERE room = $1', [dates.room]));
    assert.equal((await add({ checkOut: `${bookingYear}-04-03` })).status, 201);
    assert.equal((await add({ checkIn: `${bookingYear}-04-03` })).status, 201);
    // These adjoining two-room blocks never occupy more than two of three rooms.
    assert.equal((await availability(dates)).available, true);
    assert.equal((await add({ rooms: 1, checkIn: `${bookingYear}-04-02`, checkOut: `${bookingYear}-04-03` })).status, 201);
    assert.equal((await availability(dates)).available, false);
    assert.equal((await add({ rooms: 1 })).status, 409);
    assert.equal((await availability({ ...dates, checkIn: `${bookingYear}-04-03` })).available, true);
  });

  await t.test('older review records do not prevent staff refresh from releasing expired holds', async testCase => {
    const reference = randomUUID();
    testCase.after(() => pool.query('DELETE FROM rexon.bookings WHERE guest_name = $1', ['Review fixture']));
    await pool.query(`
      INSERT INTO rexon.bookings (reference, idempotency_key, room, check_in, check_out, guest_name,
        email, amount_paise, status, hold_until, created_at, review_email_sent_at)
      SELECT CASE WHEN n = 13 THEN $1 ELSE gen_random_uuid()::text END, gen_random_uuid()::text,
        'ac', '${bookingYear}-04-01', '${bookingYear}-04-02', 'Review fixture', 'test@rexon.example', 176000,
        CASE WHEN n = 13 THEN 'pending' ELSE 'payment_review' END, 1, n, 1
      FROM generate_series(1, 13) AS n
    `, [reference]);
    const { bookings } = await overview();
    assert.equal((await readBooking(reference)).status, 'expired');
    assert.equal(bookings.length, 12);
    assert.ok(bookings.every(booking => booking.status === 'payment_review'));
  });

  await t.test('staff can page past 200 stays with tied dates even if an earlier hold expires', async testCase => {
    testCase.after(() => pool.query('DELETE FROM rexon.bookings WHERE guest_name = $1', ['Upcoming fixture']));
    const { rows } = await pool.query(`
      INSERT INTO rexon.bookings (reference, idempotency_key, room, check_in, check_out, guest_name,
        email, amount_paise, status, hold_until, created_at, email_sent_at, guest_email_sent_at)
      SELECT gen_random_uuid()::text, gen_random_uuid()::text, 'non-ac', (DATE '${bookingYear}-01-01' + n / 3)::text,
        (DATE '${bookingYear}-01-02' + n / 3)::text, 'Upcoming fixture', 'test@rexon.example',
        126000, CASE WHEN n = 0 THEN 'pending' ELSE 'confirmed' END, 4102444800, 1, 1, 1
      FROM generate_series(0, 200) AS n
      RETURNING reference
    `);
    const first = await overview();
    assert.equal(first.bookings.length, 200);
    assert.ok(first.nextCursor);
    await pool.query("UPDATE rexon.bookings SET status = 'expired' WHERE status = 'pending' AND guest_name = 'Upcoming fixture'");
    const after = first.bookings.at(-1);
    // A rejected checkout can delete the hold that ended the previous page.
    await pool.query('DELETE FROM rexon.bookings WHERE reference = $1', [after.reference]);
    const next = await (await request('admin/bookings?after=' + encodeURIComponent(first.nextCursor))).json();
    assert.equal(next.nextCursor, null);
    assert.equal(next.bookings.length, 1);
    assert.equal(next.bookings[0].checkIn, after.checkIn);
    assert.deepEqual(new Set([...first.bookings, ...next.bookings].map(b => b.reference)), new Set(rows.map(r => r.reference)));
    assert.equal((await request('admin/bookings?after=invalid')).status, 400);
    assert.equal((await overview()).nextCursor, null);
  });

  function assertReviewAlert(messages, reference, payment, dates) {
    assert.equal(messages.length, 1);
    const [alert] = messages;
    assert.equal(alert.to, env.BOOKING_NOTIFICATION_EMAIL);
    assert.equal(alert.idempotencyKey, 'rexon-review/' + reference);
    assert.match(alert.subject, /review/i);
    for (const part of [alert.text, alert.html]) {
      for (const value of [guest.email, reference, payment.id, dates.checkIn, dates.checkOut, origin + '/admin']) {
        assert.ok(part.includes(value));
      }
      assert.match(part, /Expected booking price/i);
      assert.match(part, /₹3,520/);
      assert.doesNotMatch(part, /Amount paid|Your stay is confirmed/i);
    }
  }

  await t.test('one to three guests share a room rate and invalid counts cannot create a hold', async testCase => {
    const { orders } = mockCheckout(testCase, 'Occupancy');
    const dates = { ...stay, room: 'non-ac', checkOut: `${bookingYear}-03-12` };
    for (const guests of [1, 2, 3]) {
      assert.deepEqual(await availability({ ...dates, guests }), { available: true, nights: 1, total: 1260 });
    }
    const path = 'booking/availability?' + new URLSearchParams(dates) + '&guests=';
    for (const count of ['', '0', '4', '1.5', '02', 'two', '2&guests=1']) {
      assert.equal((await request(path + count)).status, 400);
    }
    for (const guests of [0, 4, 1.5, '2', null, true, [2]]) {
      assert.equal((await request('bookings', 'POST', { ...guest, guests })).status, 400);
    }
    assert.equal(orders.length, 0);
    assert.deepEqual((await overview()).bookings, []);
  });

  await t.test('unreachable older orders do not starve a newer captured payment on the timer', async testCase => {
    const booking = { ...guest, checkIn: `${laterBookingYear}-04-01`, checkOut: `${laterBookingYear}-04-03` };
    const calls = [];
    const messages = [];
    const target = 'order_queue13';
    testCase.after(() => pool.query('DELETE FROM rexon.bookings WHERE guest_name = $1', ['Queue fixture']));
    await pool.query(`
      INSERT INTO rexon.bookings (reference, idempotency_key, room, check_in, check_out, guest_name,
        email, amount_paise, status, hold_until, created_at, order_id)
      SELECT gen_random_uuid()::text, gen_random_uuid()::text, 'ac', $1, $2, 'Queue fixture',
        $3, 352000, 'pending', 4102444800, n, 'order_queue' || n
      FROM generate_series(1, 13) AS n
    `, [booking.checkIn, booking.checkOut, booking.email]);
    testCase.mock.method(globalThis, 'fetch', async url => {
      calls.push(url);
      if (url !== 'https://api.razorpay.com/v1/orders/' + target + '/payments') return new Response(null, { status: 503 });
      return Response.json({ items: [{ id: 'pay_queue13', order_id: target, currency: 'INR',
        status: 'captured', captured: true, amount: 352000, amount_refunded: 0 }] });
    });
    testCase.mock.method(env, 'sendBookingEmail', async mail => { messages.push(mail); });
    testCase.mock.method(console, 'error', () => {});
    await reconcileBookings(env);
    assert.equal(calls.length, 12);
    assert.equal(messages.length, 0);
    await reconcileBookings(env);
    assert.equal(calls.length, 13);
    assert.deepEqual(messages.map(mail => mail.to).sort(), [guest.email, env.BOOKING_NOTIFICATION_EMAIL].sort());
    const { rows } = await pool.query("SELECT status FROM rexon.bookings WHERE order_id = $1", [target]);
    assert.equal(rows[0].status, 'confirmed');
  });

  await t.test('public status atomically shares its cooldown through PostgreSQL', async testCase => {
    const { lookups, payment, payments } = mockCheckout(testCase, 'StatusCooldown');
    payments.length = 0;
    const dates = { ...guest, checkIn: `${bookingYear}-02-11`, checkOut: `${bookingYear}-02-13` };
    const response = await request('bookings', 'POST', dates, { 'Idempotency-Key': randomUUID() });
    assert.equal(response.status, 201);
    const { reference } = await response.json();
    const statuses = await Promise.all(Array.from({ length: 6 }, async () =>
      (await bookingStatus(reference)).json()));
    assert.deepEqual(statuses.map(status => status.status), Array(6).fill('pending'));
    assert.equal(lookups.length, 1);
    payments.push(payment);
    assert.equal((await (await bookingStatus(reference)).json()).status, 'pending');
    assert.equal(lookups.length, 1);
    await pool.query('UPDATE rexon.bookings SET payment_check_at = 0 WHERE reference = $1', [reference]);
    assert.equal((await (await bookingStatus(reference)).json()).status, 'confirmed');
    assert.equal(lookups.length, 2);
  });

  await t.test('one order per hold, verified capture and separate guest and hotel confirmations', async testCase => {
    const { orders, orderId, payment, payments, verify, webhook, messages } = mockCheckout(testCase, 'Checkout');
    payments.length = 0; // The first retry is before the guest pays.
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
    assert.equal((await request('bookings', 'POST', { ...guest, guests: 3 }, key)).status, 409);
    assert.equal((await request('bookings', 'POST', guest, { 'Idempotency-Key': randomUUID() })).status, 429);
    assert.equal(orders.length, 1);

    payments.push({ ...payment, status: 'authorized', captured: false });
    const whileAuthorized = await request('bookings', 'POST', guest, key);
    assert.equal(whileAuthorized.status, 409);
    assert.equal((await whileAuthorized.json()).code, 'check_booking');
    payments[0] = payment;
    assert.equal((await verify(reference, '0'.repeat(64))).status, 403);
    assert.equal((await webhook('payment.captured', false)).status, 403);
    assert.equal((await readBooking(reference)).status, 'pending');
    assert.equal(messages.length, 0);
    assert.equal((await verify(reference)).status, 200);
    assert.equal((await readBooking(reference)).payment_id, payment.id);
    const retryAfterPayment = await request('bookings', 'POST', guest, key);
    assert.equal(retryAfterPayment.status, 409);
    assert.equal((await retryAfterPayment.json()).code, 'check_booking');
    assert.equal(orders.length, 1);
    const summary = { reference, ...stay, guests: 2, status: 'confirmed', total: 3520 };
    const status = await (await request('booking/status?reference=' + reference)).json();
    for (const [key, value] of Object.entries(summary)) assert.equal(status[key], value);
    const record = (await overview()).bookings.find(item => item.reference === reference);
    assert.ok(record, 'Expected this checkout in the staff overview');
    assert.equal(record.guests, 2);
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
      assert.match(message.text, /Number of guests: 2/);
      assert.match(message.html, /Number of guests<\/th>\s*<td[^>]*>2<\/td>/);
      assert.match(message.text, /Deluxe Room \(AC\)/);
      assert.match(message.text, /₹3,520/);
      assert.match(message.text, /taxes included/i);
      for (const value of [stay.checkIn, stay.checkOut, reference]) assert.ok(message.text.includes(value));
    }
  });

  await t.test('only the paying browser can see the confirmation page, once per captured booking', async testCase => {
    const { messages, payments, payment, verify, orderId } = mockCheckout(testCase, 'Confirmation');
    const dates = { room: 'ac', checkIn: `${laterBookingYear}-02-11`, checkOut: `${laterBookingYear}-02-13`, guests: 3 };
    const key = { 'Idempotency-Key': randomUUID() };
    const checkout = await request('bookings', 'POST', { ...guest, ...dates }, key);
    assert.equal(checkout.status, 201);
    const { reference } = await checkout.json();
    payments.length = 0;
    await assertStatusOnly(reference, key, 'pending');
    payments.push({ ...payment, id: 'pay_unsuccessful', status: 'failed', captured: false });
    await assertStatusOnly(reference, key, 'pending');
    assert.equal(messages.length, 0);
    payments.push(payment);
    assert.equal((await verify(reference)).status, 200);
    await assertStatusOnly(reference, undefined, 'confirmed'); // A guest following the email link.
    await assertStatusOnly(reference, { 'Idempotency-Key': randomUUID() }, 'confirmed');

    // A legacy record marked confirmed without both Razorpay IDs is ineligible.
    for (const [order, paid] of [[null, payment.id], [orderId, null]]) {
      await pool.query('UPDATE rexon.bookings SET order_id = $2, payment_id = $3 WHERE reference = $1',
        [reference, order, paid]);
      await assertStatusOnly(reference, key, 'confirmed');
    }
    await pool.query('UPDATE rexon.bookings SET order_id = $2, payment_id = $3 WHERE reference = $1',
      [reference, orderId, payment.id]);

    function assertRedirect(response, destination) {
      assert.equal(response.status, 303);
      assert.equal(new URL(response.headers.get('location'), origin).href, origin + destination);
      assert.match(response.headers.get('cache-control'), /no-store/i);
    }
    const path = '/booking-confirmed';
    for (const suffix of ['', '/', '?reference=' + reference, '.html', '.html/', '.html?reference=' + reference]) {
      assertRedirect(await guestGet(path + suffix), '/book');
    }
    const status = await bookingStatus(reference, key);
    assert.equal((await status.json()).showConfirmation, true);
    const setCookie = status.headers.get('set-cookie');
    for (const attribute of ['Path=' + path, 'HttpOnly', 'Secure', 'SameSite=Strict']) {
      assert.ok(setCookie.split(/;\s*/).includes(attribute), 'Expected cookie attribute ' + attribute);
    }
    const cookie = setCookie.split(';')[0];
    assertRedirect(await guestGet(path, { cookie: cookie + 'invalid' }), '/book');
    assertRedirect(await guestGet(path + '?reference=' + reference, { cookie }), '/book');
    // Status must still be confirmed at page load, even with a valid cookie.
    await pool.query("UPDATE rexon.bookings SET status = 'cancelled' WHERE reference = $1", [reference]);
    assertRedirect(await guestGet(path, { cookie }), '/book');
    await pool.query("UPDATE rexon.bookings SET status = 'confirmed', confirmation_issued_at = 0 WHERE reference = $1",
      [reference]);
    assertRedirect(await guestGet(path, { cookie }), '/book');
    const freshCookie = (await bookingStatus(reference, key)).headers.get('set-cookie').split(';')[0];
    assert.notEqual(freshCookie, cookie);
    assertRedirect(await guestGet(path, { cookie }), '/book');
    assert.equal((await readBooking(reference)).confirmation_shown_at, null);

    // Parallel navigations must not generate two purchase views.
    const load = () => guestGet(path, { cookie: freshCookie });
    const responses = await Promise.all([load(), load()]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 303]);
    const page = responses.find(r => r.status === 200);
    assert.match(page.headers.get('cache-control'), /private/i);
    assert.match(page.headers.get('cache-control'), /no-store/i);
    assert.match(page.headers.get('x-robots-tag'), /noindex/i);
    const html = await page.text();
    for (const privateValue of [guest.email, guest.guestName, orderId, payment.id, freshCookie.split('=')[1]]) {
      assert.equal(html.includes(privateValue), false);
    }
    const meta = html.match(/<meta name="rexon-confirmation" content="([^"]+)"/);
    assert.ok(meta, 'Expected server-rendered booking details');
    assert.deepEqual(JSON.parse(decodeURIComponent(meta[1])), { status: 'confirmed', reference, ...dates, total: 3520 });
    const fallback = '/book?reference=' + reference;
    assertRedirect(responses.find(r => r.status === 303), fallback);
    assertRedirect(await load(), fallback);
    assert.ok((await readBooking(reference)).confirmation_shown_at);
    await assertStatusOnly(reference, key, 'confirmed');
    assert.deepEqual(messages.map(m => m.to).sort(), [guest.email, env.BOOKING_NOTIFICATION_EMAIL].sort());
  });

  await t.test('webhooks confirm without a browser and Gmail retries only the failed message after 24h', async testCase => {
    const { webhook, messages } = mockCheckout(testCase, 'Webhook');
    const attempts = [];
    env.sendBookingEmail = async message => {
      attempts.push(message);
      if (message.to === guest.email && attempts.filter(m => m.to === guest.email).length === 1) {
        throw new Error('Simulated transport outage');
      }
      messages.push(message);
    };
    const nextStay = { ...guest, checkIn: `${bookingYear}-04-11`, checkOut: `${bookingYear}-04-13` };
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
    // Gmail can recover after the Resend idempotency window has closed.
    await pool.query(`
      UPDATE rexon.bookings SET guest_email_retry_at = 0,
        guest_email_first_attempt_at = guest_email_first_attempt_at - 86400 WHERE reference = $1
    `, [reference]);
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
    // A previous version of the booking form did not collect occupancy.
    const response = await request('bookings', 'POST', { ...guest, guests: undefined, room: 'non-ac', expectedTotal: 2520 });
    assert.equal(response.status, 201);
    const { reference } = await response.json();
    assert.equal(orders[0].amount, 252000);
    await reconcileBookings(env);
    await reconcileBookings(env);
    assert.equal((await readBooking(reference)).status, 'confirmed');
    assert.equal((await (await bookingStatus(reference)).json()).guests, null);
    assert.equal(messages.length, 2);
    for (const message of messages) {
      assert.doesNotMatch(message.text, /Number of guests/);
      assert.match(message.text, /Non-AC/);
      assert.match(message.text, /₹2,520/);
    }
  });

  await t.test('an expired checkout is identified on retry and a late capture alerts only staff', async testCase => {
    const { messages, orders, lookups, payment, webhook } = mockCheckout(testCase, 'Late', { status: 'failed', captured: false });
    const body = { ...guest, checkIn: `${bookingYear}-08-11`, checkOut: `${bookingYear}-08-13` };
    const key = { 'Idempotency-Key': randomUUID() };
    const response = await request('bookings', 'POST', body, key);
    assert.equal(response.status, 201);
    const { reference } = await response.json();
    await pool.query('UPDATE rexon.bookings SET hold_until = $2 WHERE reference = $1',
      [reference, Math.floor(Date.now() / 1000) - 60]);
    await reconcileBookings(env);
    assert.equal((await readBooking(reference)).status, 'expired');
    await assertStatusOnly(reference, key, 'expired');
    const retry = await request('bookings', 'POST', body, key);
    assert.equal(retry.status, 409);
    const expired = await retry.json();
    assert.equal(expired.code, 'checkout_expired');
    assert.equal(expired.reference, reference);
    assert.equal(orders.length, 1);
    assert.equal(messages.length, 0);
    payment.status = 'authorized';
    const retryWhileAuthorised = await request('bookings', 'POST', body, key);
    assert.equal(retryWhileAuthorised.status, 409);
    assert.equal((await retryWhileAuthorised.json()).code, 'check_booking');
    const checked = lookups.length;
    await assertStatusOnly(reference, undefined, 'payment_review');
    await assertStatusOnly(reference, key, 'payment_review');
    assert.equal(lookups.length, checked);
    assert.equal((await readBooking(reference)).status, 'expired');
    assert.equal((await availability(body)).available, true);
    assert.equal(messages.length, 0);
    Object.assign(payment, { status: 'captured', captured: true });
    assert.equal((await webhook('payment.captured')).status, 200);
    assert.equal((await webhook('order.paid')).status, 200);
    assert.equal((await readBooking(reference)).status, 'payment_review');
    await assertStatusOnly(reference, key, 'payment_review');
    assertReviewAlert(messages, reference, payment, body);
  });

  await t.test('a signed capture prevents release while the payments API lags', async testCase => {
    const { payments, payment, webhook, messages, orders } = mockCheckout(testCase, 'StillHeld');
    const body = { ...guest, checkIn: `${bookingYear}-12-10`, checkOut: `${bookingYear}-12-12` };
    const key = { 'Idempotency-Key': randomUUID() };
    const response = await request('bookings', 'POST', body, key);
    const { reference } = await response.json();
    payments.length = 0;
    assert.equal((await webhook('order.paid')).status, 503);
    await pool.query('UPDATE rexon.bookings SET hold_until = 0, payment_check_at = 0 WHERE reference = $1', [reference]);
    await reconcileBookings(env);
    assert.equal((await readBooking(reference)).status, 'pending');
    const retry = await request('bookings', 'POST', body, key);
    assert.equal((await retry.json()).code, 'check_booking');
    // The time-based quota has elapsed, but the signed capture still holds the last room.
    assert.equal((await request('bookings', 'POST', body)).status, 409);
    assert.equal((await availability(body)).available, false);
    assert.equal(messages.length, 0);
    payments.push(payment);
    assert.equal((await webhook('payment.captured')).status, 200);
    assert.equal((await readBooking(reference)).status, 'confirmed');
    assert.equal(orders.length, 1);
    assert.equal(messages.length, 2);
  });

  for (const [scenario, month, reported] of [
    ['a webhook that arrives before payment lookup catches up', '09', true],
    ['a lost webhook', '07', false],
  ]) {
    await t.test('timer catches a late capture after ' + scenario, async testCase => {
      const { messages, payment, payments, webhook } = mockCheckout(testCase, 'Delayed' + month);
      payments.length = 0;
      const body = { ...guest, checkIn: `${bookingYear}-${month}-11`, checkOut: `${bookingYear}-${month}-13` };
      const response = await request('bookings', 'POST', body);
      assert.equal(response.status, 201);
      const { reference } = await response.json();
      // Beyond the polling window, a signed capture must independently restart reconciliation.
      const expiredAt = reported ? 0 : Math.floor(Date.now() / 1000) - 60;
      await pool.query('UPDATE rexon.bookings SET hold_until = $2 WHERE reference = $1', [reference, expiredAt]);
      await reconcileBookings(env);
      assert.equal((await readBooking(reference)).status, 'expired');
      if (reported) {
        assert.equal((await webhook('payment.captured', false)).status, 403);
        assert.equal((await readBooking(reference)).capture_reported_at, null);
        assert.equal((await webhook('payment.captured')).status, 503);
        assert.ok((await readBooking(reference)).capture_reported_at);
      }
      assert.equal(messages.length, 0);
      payments.push(payment);
      await pool.query('UPDATE rexon.bookings SET payment_check_at = 0 WHERE reference = $1', [reference]);
      await reconcileBookings(env);
      const booking = await readBooking(reference);
      assert.equal(booking.status, 'payment_review');
      assert.equal(booking.payment_id, payment.id);
      assert.ok(booking.review_email_sent_at);
      assert.equal(booking.guest_email_sent_at, null);
      assert.equal(booking.email_sent_at, null);
      assert.equal((await webhook('payment.captured')).status, 200);
      assertReviewAlert(messages, reference, payment, body);
    });
  }

  for (const [scenario, month, fields] of [
    ['authorization without capture', '05', { status: 'authorized', captured: false }],
    ['capture for the wrong amount', '06', { amount: 351999 }],
  ]) {
    await t.test(scenario + ' cannot confirm a room', async testCase => {
      const { messages, verify, payment } = mockCheckout(testCase, month, fields);
      if (payment.captured) env.sendBookingEmail = async () => { throw new Error('Simulated transport outage'); };
      const body = { ...guest, checkIn: `${bookingYear}-${month}-11`, checkOut: `${bookingYear}-${month}-13` };
      const response = await request('bookings', 'POST', body, { 'Idempotency-Key': randomUUID() });
      assert.equal(response.status, 201);
      const { reference } = await response.json();
      assert.ok((await verify(reference)).status < 500);
      const booking = await readBooking(reference);
      assert.equal(messages.length, 0);
      if (!payment.captured) {
        assert.equal(booking.status, 'pending');
        return;
      }
      assert.equal(booking.status, 'payment_review');
      assert.ok(booking.review_email_retry_at);
      assert.equal(booking.review_email_sent_at, null);
      env.sendBookingEmail = async message => { messages.push(message); };
      await pool.query('UPDATE rexon.bookings SET review_email_retry_at = 0 WHERE reference = $1', [reference]);
      await Promise.all([retryBookingEmails(env), retryBookingEmails(env)]);
      assertReviewAlert(messages, reference, payment, body);
      assert.ok((await readBooking(reference)).review_email_sent_at);
    });
  }

  for (const rejected of [true, false]) {
    const scenario = rejected ? 'a rejected order immediately releases the last room' : 'an ambiguous order keeps its hold';
    await t.test(scenario + ' and a same-key retry recovers', async testCase => {
      const month = rejected ? '10' : '11';
      const dates = { room: 'ac', checkIn: `${bookingYear}-${month}-11`, checkOut: `${bookingYear}-${month}-13` };
      const body = { ...guest, ...dates };
      const key = { 'Idempotency-Key': randomUUID() };
      const receipts = [];
      const lookups = [];
      const orderId = 'order_retry' + month;
      testCase.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
          return Response.json({ success: true, hostname: 'rexon.example', action: 'booking' });
        }
        if (url === 'https://api.razorpay.com/v1/orders' && options.method === 'POST') {
          const input = JSON.parse(options.body);
          receipts.push(input.receipt);
          if (!rejected && receipts.length === 1) throw new Error('Simulated connection loss');
          if (receipts.length === (rejected ? 1 : 2)) {
            return Response.json({ error: { code: 'BAD_REQUEST_ERROR' } }, { status: 400 });
          }
          return Response.json({ ...input, id: orderId, status: 'created' });
        }
        lookups.push(url);
        return Response.json({ items: [] });
      });
      assert.equal((await availability(dates)).available, true);
      const failed = await request('bookings', 'POST', body, key);
      assert.equal(failed.status, 503);
      const result = await failed.json();
      if (rejected) assert.equal(result.code, 'checkout_rejected');
      else assert.notEqual(result.code, 'checkout_rejected');
      assert.equal((await availability(dates)).available, rejected);
      if (!rejected) {
        // A second request cannot race the first or release its uncertain hold,
        // even if Razorpay later rejects a duplicate receipt.
        const endClaim = () => pool.query(
          'UPDATE rexon.bookings SET order_started_at = 0 WHERE reference = $1', [receipts[0]]);
        assert.equal((await request('bookings', 'POST', body, key)).status, 503);
        assert.equal(receipts.length, 1);
        await endClaim();
        const duplicate = await request('bookings', 'POST', body, key);
        assert.equal(duplicate.status, 503);
        assert.notEqual((await duplicate.json()).code, 'checkout_rejected');
        assert.equal((await availability(dates)).available, false);
        await endClaim();
      }
      assert.deepEqual(lookups, Array(rejected ? 1 : 2).fill('https://api.razorpay.com/v1/orders?receipt=' + receipts[0]));
      const retry = await request('bookings', 'POST', body, key);
      assert.equal(retry.status, 201);
      const session = await retry.json();
      assert.equal(session.orderId, orderId);
      if (!rejected) assert.equal(session.reference, receipts[0]);
      assert.equal((await availability(dates)).available, false);
      assert.equal((await request('bookings', 'POST', body)).status, 429);
      assert.equal(receipts.length, rejected ? 2 : 3);
    });
  }
});
