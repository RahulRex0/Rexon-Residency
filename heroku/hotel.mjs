import { timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import worker, { reconcileBookings, retryBookingEmails } from '../dist/server/index.js';
import { createGmailSender } from './gmail.mjs';
import { createDatabase, migrate } from './postgres.mjs';

// Pass only the hotel's settings to the Worker on the shared dyno.
const settings = [
  'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'BOOKING_ENABLED',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
  'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY',
  'RESEND_API_KEY', 'BOOKING_EMAIL_FROM', 'BOOKING_NOTIFICATION_EMAIL',
];

const context = {
  waitUntil(task) {
    void Promise.resolve(task).catch(() => console.error('Hotel background task failed.'));
  },
};

// Keep the signed webhook bytes intact. Cap both fixed and chunked uploads.
async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return size ? Buffer.concat(chunks, size) : undefined;
}

function reject(req, res, status) {
  if (!req.complete) {
    res.shouldKeepAlive = false;
    req.resume();
  }
  res.writeHead(status, { 'Cache-Control': 'no-store' });
  res.end();
}

function clientAddress(req) {
  const forwarded = Array.isArray(req.headers['x-forwarded-for'])
    ? req.headers['x-forwarded-for'].at(-1)
    : req.headers['x-forwarded-for'];
  // Heroku appends the network peer as the final X-Forwarded-For element.
  // Never trust that client-controlled header outside a Heroku dyno.
  if (process.env.DYNO) return forwarded?.split(',').at(-1)?.trim();
  return req.socket.remoteAddress;
}

export async function createHotel(pool, origin) {
  const base = new URL(origin).origin;
  await migrate(pool);
  const env = { DB: createDatabase(pool), PUBLIC_SITE_ORIGIN: base, timingSafeEqual };
  for (const key of settings) env[key] = process.env['REXON_' + key];
  if (process.env.REXON_GMAIL_APP_PASSWORD) {
    try {
      env.sendBookingEmail = createGmailSender(env.BOOKING_NOTIFICATION_EMAIL, process.env.REXON_GMAIL_APP_PASSWORD);
    } catch {
      env.BOOKING_ENABLED = 'false';
      console.error('Check the hotel Gmail settings. New online reservations are paused.');
    }
  }

  // Authenticate from the actual dyno before offering payment. Never delay Study AI's boot.
  if (env.BOOKING_ENABLED === 'true' && env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) {
    env.BOOKING_ENABLED = 'false';
    const check = async () => {
      try {
        if (env.sendBookingEmail) await env.sendBookingEmail.verify();
        const response = await fetch('https://api.razorpay.com/v1/orders?count=1', {
          headers: { Authorization: 'Basic ' + btoa(env.RAZORPAY_KEY_ID + ':' + env.RAZORPAY_KEY_SECRET) },
          redirect: 'error', signal: AbortSignal.timeout(8000),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error();
        env.BOOKING_ENABLED = 'true';
      } catch {
        console.error('Razorpay or email authentication unavailable. Phone booking remains active.');
        setTimeout(check, 300_000).unref();
      }
    };
    void check();
  }

  // One periodic pass per dyno, with all retry and payment state kept in Postgres.
  if (env.RAZORPAY_KEY_ID || env.sendBookingEmail || env.RESEND_API_KEY) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await reconcileBookings(env);
        await retryBookingEmails(env);
      } catch {
        console.error('Hotel reservation reconciliation will retry.');
      } finally {
        running = false;
      }
    };
    setInterval(tick, 60_000).unref();
  }

  return async function hotel(req, res) {
    try {
      if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
        return reject(req, res, 400);
      }
      const { method } = req;
      if (!['GET', 'HEAD', 'PUT', 'POST', 'DELETE'].includes(method)) return reject(req, res, 405);
      const url = new URL(base + req.url);
      const limit = url.pathname === '/api/booking/webhook' ? 256_000 : 16_384;
      const body = await readBody(req, limit);
      if (body === null) return reject(req, res, 413);
      if (body && (method === 'GET' || method === 'HEAD')) return reject(req, res, 400);
      const headers = new Headers();
      for (const name of ['authorization', 'origin', 'content-type', 'idempotency-key', 'if-none-match', 'x-razorpay-signature']) {
        if (req.headers[name]) headers.set(name, req.headers[name]);
      }
      if (url.pathname === '/api/bookings') {
        const address = clientAddress(req);
        if (address) headers.set('CF-Connecting-IP', address);
      }
      if (url.pathname === '/booking-confirmed' && req.headers.cookie) {
        headers.set('cookie', req.headers.cookie);
      }
      const response = await worker.fetch(new Request(url, { method, headers, body }), env, context);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body && method !== 'HEAD') await pipeline(response.body, res);
      else res.end();
    } catch {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else reject(req, res, req.complete ? 500 : 400);
    }
  };
}
