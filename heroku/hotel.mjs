import { timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import worker from '../dist/server/index.js';
import { createDatabase, migrate } from './postgres.mjs';

// Pass only the hotel's settings to the Worker on the shared dyno.
const settings = [
  'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'BOOKING_ENABLED',
  'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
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

export async function createHotel(pool, origin) {
  const base = new URL(origin).origin;
  await migrate(pool);
  const env = { DB: createDatabase(pool), PUBLIC_SITE_ORIGIN: base, timingSafeEqual };
  for (const key of settings) env[key] = process.env['REXON_' + key];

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
