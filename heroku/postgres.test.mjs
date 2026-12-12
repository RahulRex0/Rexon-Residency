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
import worker from '../dist/server/index.js';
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
  const ctx = { waitUntil: promise => promise.catch(error => assert.fail(error)) };
  async function request(path, method = 'GET', body, headers = {}) {
    return worker.fetch(new Request(origin + '/api/' + path, {
      method, body: JSON.stringify(body),
      headers: { origin, authorization, 'Content-Type': 'application/json', ...headers },
    }), env, ctx);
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
      RAZORPAY_KEY_SECRET: 'mock', RAZORPAY_WEBHOOK_SECRET: 'mock', RESEND_API_KEY: 'mock',
      BOOKING_EMAIL_FROM: 'sender@rexon.example', BOOKING_NOTIFICATION_EMAIL: 'staff@rexon.example',
    });
    const availability = async dates =>
      (await request('booking/availability?' + new URLSearchParams(dates))).json();
    assert.deepEqual(await availability(stay), { available: false, nights: 2, total: 3400 });
    assert.equal((await availability({ ...stay, room: 'non-ac' })).available, true);
    assert.equal((await availability({ ...stay, checkIn: stay.checkOut, checkOut: '2098-03-14' })).available, true);
    assert.equal((await request('admin/blocks/' + block.id, 'DELETE')).status, 200);
    assert.equal((await request('admin/blocks/' + block.id, 'DELETE')).status, 404);
    assert.equal((await availability(stay)).available, true);
  });

  await t.test('checkout, retry, signed payment and notification with mock providers', async () => {
    let link, sent = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url === 'https://api.razorpay.com/v1/payment_links') {
        const payload = JSON.parse(options.body);
        assert.equal(typeof payload.expire_by, 'number');
        link = { ...payload, id: 'plink_test', amount_paid: 0, short_url: 'https://rzp.io/test', status: 'created' };
        return Response.json(link);
      }
      if (url === 'https://api.razorpay.com/v1/payment_links/plink_test') return Response.json(link);
      if (url === 'https://api.resend.com/emails') {
        sent++;
        return Response.json({ id: 'test' });
      }
      assert.fail('Unexpected network request');
    });
    const guest = { ...stay, guestName: 'Test Guest', email: 'test@rexon.example' };
    const key = { 'Idempotency-Key': randomUUID() };
    const checkout = await request('bookings', 'POST', guest, key);
    assert.equal(checkout.status, 201);
    const { reference } = await checkout.json();
    assert.equal((await (await request('bookings', 'POST', guest, key)).json()).reference, reference);
    assert.equal((await request('bookings', 'POST', guest)).status, 409);
    Object.assign(link, { status: 'paid', amount_paid: 340000,
      payments: [{ status: 'captured', payment_id: 'pay_test', amount: 340000 }] });
    const event = { event: 'payment_link.paid', payload: { payment_link: { entity: link } } };
    const signature = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(JSON.stringify(event)).digest('hex');
    assert.equal((await request('booking/webhook', 'POST', event)).status, 403);
    for (let i = 0; i < 2; i++) {
      assert.equal((await request('booking/webhook', 'POST', event, { 'X-Razorpay-Signature': signature })).status, 200);
    }
    assert.equal(sent, 1);
    const summary = { reference, ...stay, status: 'confirmed', total: 3400 };
    assert.deepEqual(await (await request('booking/status?reference=' + reference)).json(), summary);
    assert.deepEqual((await overview()).bookings, [{ ...guest, ...summary }]);
  });
});
