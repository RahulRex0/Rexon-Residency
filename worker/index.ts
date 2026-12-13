type RoomType = 'ac' | 'non-ac';
type BookingState = 'pending' | 'confirmed' | 'expired' | 'cancelled' | 'payment_review';

interface Env {
  DB: D1Database;
  timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  PUBLIC_SITE_ORIGIN?: string;
  BOOKING_ENABLED?: string;
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  BOOKING_NOTIFICATION_EMAIL?: string;
  sendBookingEmail?: (message: {
    to: string; subject: string; text: string; html: string; idempotencyKey: string;
  }) => Promise<void>;
  BOOKING_EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
}

interface Stay {
  room: RoomType;
  checkIn: string;
  checkOut: string;
  nights: number;
  total: number;
  name: string;
  rate: number;
  capacity: number;
}

interface Booking {
  reference: string;
  idempotency_key: string;
  client_key: string | null;
  confirmation_token: string | null;
  confirmation_issued_at: number | null;
  confirmation_shown_at: number | null;
  room: RoomType;
  check_in: string;
  check_out: string;
  guests: number | null;
  guest_name: string;
  email: string;
  amount_paise: number;
  status: BookingState;
  hold_until: number;
  order_id: string | null;
  order_started_at: number | null;
  payment_id: string | null;
  capture_reported_at: number | null;
  payment_check_at: number | null;
  // Last unpaid lookup: authorized (1), no authorization (0), or unknown (null).
  awaiting_capture: 0 | 1 | null;
  email_sent_at: number | null;
  guest_email_sent_at: number | null;
  review_email_sent_at: number | null;
}

interface RazorpayOrder {
  id: string;
  receipt: string;
  amount: number;
  currency: string;
  status: string;
}

interface Payment {
  id: string;
  order_id: string;
  status: string;
  captured: boolean;
  amount: number;
  amount_refunded: number;
  currency: string;
}

interface PaymentEvent {
  event: string;
  payload?: {
    payment?: { entity?: { id: string; order_id: string } };
    order?: { entity?: { id: string } };
  };
}

interface TurnstileResult {
  success?: boolean;
  hostname?: string;
  action?: string;
}

type EmbeddedAsset = readonly [type: string, bytes: string, etag: string, inlineScripts: readonly string[]];
declare const embeddedAssets: Record<string, EmbeddedAsset | undefined>;

const rooms: Record<RoomType, Pick<Stay, 'name' | 'rate' | 'capacity'>> = {
  ac: { name: 'Deluxe Room (AC)', rate: 1760, capacity: 2 },
  'non-ac': { name: 'Deluxe Room (Non-AC)', rate: 1260, capacity: 6 },
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const orderId = /^order_[a-z0-9]+$/i;
const paymentId = /^pay_[a-z0-9]+$/i;
const dayMs = 86400000;
const holdSeconds = 20 * 60;
const maxBookingLeadDays = 1095;
const maxActiveUnpaidHolds = 24;
const maxClientHourlyUnpaidHolds = 3;
const maxHourlyUnpaidHolds = 48;
const maxDailyUnpaidHolds = 96;
const abandonedBookingRetentionSeconds = 30 * 86400;
const latePaymentWindow = 3 * 86400;
const paymentRefreshSeconds = 40;
const basicChallenge = 'Basic realm="Rexon Residency Staff", charset="UTF-8"';
const credentialEncoder = new TextEncoder();

const openings = `
  WITH requested(room, check_in, check_out, initial_capacity, units) AS (VALUES (?, ?, ?, ?, ?)),
  stay AS (
    SELECT r.*, COALESCE(c.capacity, r.initial_capacity) AS capacity
    FROM requested r LEFT JOIN room_capacity c ON c.room = r.room
  ),
  busy AS (
    SELECT b.check_in, b.check_out, 1 AS units
    FROM bookings b, stay s
    WHERE b.room = s.room AND b.check_in < s.check_out AND b.check_out > s.check_in
      AND b.status IN ('pending', 'confirmed', 'payment_review')
    UNION ALL
    SELECT b.check_in, b.check_out, b.units FROM room_blocks b, stay s
    WHERE b.room = s.room AND b.check_in < s.check_out AND b.check_out > s.check_in
  ),
  change_points AS (
    SELECT check_in AS day FROM stay
    UNION
    SELECT b.check_in FROM busy b, stay s WHERE b.check_in > s.check_in AND b.check_in < s.check_out
  ),
  slots AS (
    SELECT NOT EXISTS (
      SELECT 1 FROM change_points d, stay s
      WHERE COALESCE((SELECT SUM(b.units) FROM busy b WHERE b.check_in <= d.day AND b.check_out > d.day), 0)
            + s.units > s.capacity
    ) AS available
  )
`;

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function error(message: string, status: number) {
  return json({ error: message }, status);
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function publicSiteOrigin(env: Env): string | null {
  const value = env.PUBLIC_SITE_ORIGIN?.trim();
  if (!value || !/^https:\/\/[^/\\?#@\s\x00-\x1f\x7f]+\/?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.pathname === '/' ? url.origin : null;
  } catch {
    return null;
  }
}

function paymentsConfigured(env: Env) {
  return Boolean(env.DB && /^rzp_live_[a-z0-9]+$/i.test(env.RAZORPAY_KEY_ID || '') &&
    env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET && publicSiteOrigin(env));
}

function onlineEnabled(env: Env) {
  return env.BOOKING_ENABLED === 'true' && paymentsConfigured(env) && emailEnabled(env) &&
    Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
}

function calendarDay(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return NaN;
  return date.getTime() / dayMs;
}

function indiaToday() {
  return new Date(Date.now() + (330 * 60000)).toISOString().slice(0, 10);
}

function parseStay({ room, checkIn, checkOut }: Record<string, unknown>): Stay | null {
  if ((room !== 'ac' && room !== 'non-ac') || typeof checkIn !== 'string' || typeof checkOut !== 'string') {
    return null;
  }
  const nights = calendarDay(checkOut) - calendarDay(checkIn);
  if (checkIn < indiaToday() || !Number.isSafeInteger(nights) || nights <= 0 || nights > 365) return null;
  const product = rooms[room];
  return { room, checkIn, checkOut, nights, total: nights * product.rate, ...product };
}

function parsePublicStay(input: Record<string, unknown>): Stay | null {
  const stay = parseStay(input);
  if (!stay || calendarDay(stay.checkIn) - calendarDay(indiaToday()) > maxBookingLeadDays) return null;
  return stay;
}

function inventory(env: Env, stay: Stay, query: string, trailing: unknown[] = [], units = 1) {
  return env.DB.prepare(openings + query).bind(
    stay.room, stay.checkIn, stay.checkOut, stay.capacity, units, ...trailing
  );
}

function getBooking(env: Env, reference: string) {
  return env.DB.prepare('SELECT * FROM bookings WHERE reference = ?').bind(reference).first<Booking>();
}

function clientAddress(request: Request) {
  // Cloudflare sets this header at the edge. The Heroku adapter discards any
  // client-supplied copy and replaces it with the final proxy hop's address.
  const address = request.headers.get('CF-Connecting-IP');
  if (!address || address.length > 64 || address.trim() !== address ||
      !/^[0-9a-f:.]+$/i.test(address) || (!address.includes('.') && !address.includes(':'))) return null;
  return address.toLowerCase();
}

async function clientKey(address: string, env: Env) {
  const key = await crypto.subtle.importKey(
    'raw', credentialEncoder.encode(env.RAZORPAY_WEBHOOK_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const digest = await crypto.subtle.sign('HMAC', key, credentialEncoder.encode('booking-client\0' + address));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function turnstileValid(env: Env, token: unknown, address: string, idempotency: string) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const body = new FormData();
  body.set('secret', env.TURNSTILE_SECRET_KEY!);
  body.set('response', token);
  body.set('remoteip', address);
  body.set('idempotency_key', idempotency);
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Turnstile verification failed');
  const result = await response.json<TurnstileResult>();
  return result.success === true && result.action === 'booking' &&
    result.hostname === new URL(publicSiteOrigin(env)!).hostname;
}

async function unpaidHoldLimited(env: Env, stay: Stay, source: string, email: string, now: number) {
  const row = await env.DB.prepare(`
    SELECT
      EXISTS (SELECT 1 FROM bookings
        WHERE status = 'pending' AND hold_until > ? AND check_in < ? AND check_out > ? AND client_key = ?)
      OR EXISTS (SELECT 1 FROM bookings
        WHERE status = 'pending' AND hold_until > ? AND check_in < ? AND check_out > ? AND email = ?)
      OR (SELECT COUNT(*) FROM bookings WHERE status = 'pending' AND hold_until > ?) >= ?
      OR (SELECT COUNT(*) FROM bookings WHERE client_key = ? AND created_at > ?) >= ?
      OR (SELECT COUNT(*) FROM bookings WHERE created_at > ?) >= ?
      OR (SELECT COUNT(*) FROM bookings WHERE created_at > ?) >= ? AS limited
  `).bind(
    now, stay.checkOut, stay.checkIn, source,
    now, stay.checkOut, stay.checkIn, email,
    now, maxActiveUnpaidHolds,
    source, now - 3600, maxClientHourlyUnpaidHolds,
    now - 3600, maxHourlyUnpaidHolds,
    now - 86400, maxDailyUnpaidHolds,
  ).first<{ limited: number | boolean }>();
  return Boolean(row?.limited);
}

async function deleteAbandonedBookings(env: Env, now: number) {
  // An expired hold can still have an authorization or an inconclusive lookup.
  // Only retire orders known to be unpaid. Preserve older payment links.
  await env.DB.prepare(`
    DELETE FROM bookings WHERE reference IN (
      SELECT reference FROM bookings
      WHERE status = 'expired' AND hold_until < ? AND payment_id IS NULL AND capture_reported_at IS NULL
        AND link_id IS NULL AND (order_id IS NULL OR awaiting_capture = 0)
      ORDER BY hold_until LIMIT 24
    )
  `).bind(now - abandonedBookingRetentionSeconds).run();
}

class OrderRejected extends Error {}

async function provider<T>(env: Env, path: string, payload?: Record<string, unknown>) {
  const response = await fetch('https://api.razorpay.com/v1/' + path, {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: 'Basic ' + btoa(env.RAZORPAY_KEY_ID + ':' + env.RAZORPAY_KEY_SECRET),
      'Content-Type': 'application/json',
    },
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (path === 'orders' && payload && response.status === 400) {
    const failure = await response.json<{ error?: { code?: string } }>();
    if (failure?.error?.code === 'BAD_REQUEST_ERROR') throw new OrderRejected();
  }
  if (!response.ok) throw new Error('Razorpay API request failed');
  return response.json<T>();
}

async function hmacValid(secret: string, raw: ArrayBuffer | Uint8Array, signature: unknown) {
  if (!secret || typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey(
    'raw', credentialEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']
  );
  const given = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16));
  return crypto.subtle.verify('HMAC', key, given, raw);
}

async function refreshBooking(env: Env, booking: Booking, expectedPayment?: string): Promise<Booking> {
  if (booking.status === 'confirmed' || booking.status === 'cancelled') return booking;
  const now = Math.floor(Date.now() / 1000);
  if (booking.order_id) {
    const { items } = await provider<{ items: Payment[] }>(env, 'orders/' + booking.order_id + '/payments');
    if (!Array.isArray(items) || items.some(item => item.order_id !== booking.order_id)) {
      throw new Error('Unexpected Razorpay order response');
    }
    // A full refund can be visible by the time the original capture is
    // reconciled. Flag it for staff rather than leaving a signed report pending.
    const paid = items.find(item => item.status === 'captured' && item.captured === true)
      ?? items.find(item => item.status === 'refunded' && item.captured === true);
    if (!paid && items.some(item =>
      item.captured !== false || !['created', 'authorized', 'failed'].includes(item.status))) {
      throw new Error('Unclear payment status');
    }
    if (paid && (!expectedPayment || paid.id === expectedPayment)) {
      const exact = paid.status === 'captured' && paymentId.test(paid.id) && paid.currency === 'INR' &&
        paid.amount === booking.amount_paise && paid.amount_refunded === 0;
      // An already released hold may now be occupied. Never promise a second guest that room.
      await env.DB.prepare(`
        UPDATE bookings SET status = CASE WHEN status = 'pending' AND ? = 1
          THEN 'confirmed' ELSE 'payment_review' END, payment_id = ?, awaiting_capture = NULL
        WHERE reference = ? AND order_id = ? AND status IN ('pending','expired','payment_review')
      `).bind(exact ? 1 : 0, paid.id, booking.reference, booking.order_id).run();
    } else if (!paid && (booking.status === 'pending' || booking.status === 'expired')) {
      const authorized = items.some(item => item.status === 'authorized');
      const release = booking.hold_until <= now && !authorized && !expectedPayment;
      // Cache the result with its timestamp. An authorization on a released hold
      // changes what the guest sees, without reserving the room again.
      // A signed capture may arrive in flight, so check it in the same write.
      await env.DB.prepare(`
        UPDATE bookings SET payment_check_at = ?, awaiting_capture = ?,
          status = CASE WHEN ? = 1 AND capture_reported_at IS NULL THEN 'expired' ELSE status END
        WHERE reference = ? AND status IN ('pending', 'expired')
      `).bind(now, authorized ? 1 : 0, release ? 1 : 0, booking.reference).run();
    }
  } else if (booking.hold_until <= now) {
    await env.DB.prepare(
      "UPDATE bookings SET status = 'expired' WHERE reference = ? AND status = 'pending' AND order_id IS NULL AND link_id IS NULL"
    ).bind(booking.reference).run();
  }
  return (await getBooking(env, booking.reference)) ?? booking;
}

// Recover even if the guest closes the browser or a webhook is delayed.
export async function reconcileBookings(env: Env) {
  if (!paymentsConfigured(env)) return;
  const now = Math.floor(Date.now() / 1000);
  // A bank can complete a payment after the hold is released. Recheck those
  // orders on a slower schedule even if the webhook never reaches the server.
  const { results } = await env.DB.prepare(`
    SELECT * FROM bookings
    WHERE (status = 'pending' AND COALESCE(payment_check_at, 0) <= ?
           AND (order_id IS NOT NULL OR (link_id IS NULL AND hold_until <= ?)))
       OR (status = 'expired' AND order_id IS NOT NULL
           AND (hold_until >= ? OR capture_reported_at >= ?)
           AND COALESCE(payment_check_at, 0) <= CASE
             WHEN capture_reported_at IS NOT NULL OR hold_until >= ? THEN ?
             WHEN hold_until >= ? THEN ? ELSE ? END)
    ORDER BY CASE WHEN status = 'pending' OR capture_reported_at IS NOT NULL THEN 0 ELSE 1 END,
      COALESCE(payment_check_at, 0), created_at LIMIT 12
  `).bind(now - paymentRefreshSeconds, now, now - latePaymentWindow, now - latePaymentWindow,
    now - 600, now - paymentRefreshSeconds, now - 3600, now - 900, now - 3600).all<Booking>();
  for (const booking of results) {
    try {
      const updated = await refreshBooking(env, booking);
      await notifyBooking(env, updated);
    } catch {
      // Rotate failed lookups to the back of the batch. Otherwise the same
      // twelve unavailable orders can prevent any newer payments being seen.
      await env.DB.prepare(`
        UPDATE bookings SET payment_check_at = ?, awaiting_capture = NULLIF(awaiting_capture, 0)
        WHERE reference = ? AND status IN ('pending', 'expired')
          AND COALESCE(payment_check_at, 0) < ? AND COALESCE(capture_reported_at, 0) < ?
      `).bind(now, booking.reference, now, now).run();
      console.error('Could not reconcile a reservation with Razorpay');
    }
  }
}

async function releaseFinishedHolds(env: Env, stay: Stay, ctx: ExecutionContext) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM bookings WHERE room = ? AND status = 'pending'
      AND check_in < ? AND check_out > ? AND hold_until <= ?
    ORDER BY hold_until LIMIT 12
  `).bind(stay.room, stay.checkOut, stay.checkIn, Math.floor(Date.now() / 1000)).all<Booking>();
  // Keep a room held if its payment status could not be checked.
  await Promise.allSettled(results.map(async booking => {
    const updated = await refreshBooking(env, booking);
    ctx.waitUntil(notifyBooking(env, updated));
  }));
}

async function createOrRecoverOrder(env: Env, booking: Booking) {
  if (booking.order_id) return booking.order_id;
  // Only one request may provision a hold at a time. Both provider requests
  // have an eight second timeout, so a crashed request can be retried after 20s.
  const started = Math.floor(Date.now() / 1000);
  const claim = await env.DB.prepare(`
    UPDATE bookings SET order_started_at = ?
    WHERE reference = ? AND status = 'pending' AND hold_until > ?
      AND order_id IS NULL AND (order_started_at IS NULL OR order_started_at <= ?)
  `).bind(started, booking.reference, started, started - 20).run();
  if (!claim.meta.changes) return null;
  let order: RazorpayOrder | undefined;
  try {
    order = await provider<RazorpayOrder>(env, 'orders', {
      amount: booking.amount_paise, currency: 'INR', receipt: booking.reference, partial_payment: false,
    });
  } catch (cause) {
    // A network timeout can happen after creation. Recover by unique receipt.
    const matches = await provider<{ items: RazorpayOrder[] }>(env, 'orders?receipt=' + booking.reference);
    order = matches.items.find(candidate => candidate.receipt === booking.reference);
    if (cause instanceof OrderRejected && matches.items.length === 0 && booking.order_started_at == null) {
      // No order was issued. Do not release a hold after an uncertain attempt,
      // an unsuccessful lookup, or if another request has taken over the claim.
      const released = await env.DB.prepare(`
        DELETE FROM bookings WHERE reference = ? AND order_started_at = ? AND status = 'pending'
          AND order_id IS NULL AND link_id IS NULL AND payment_id IS NULL AND capture_reported_at IS NULL
      `).bind(booking.reference, started).run();
      if (released.meta.changes) throw cause;
    }
  }
  if (!order || !orderId.test(order.id) || order.receipt !== booking.reference ||
      order.amount !== booking.amount_paise || order.currency !== 'INR' || order.status !== 'created') return null;
  const saved = await env.DB.prepare(`
    UPDATE bookings SET order_id = ? WHERE reference = ? AND status = 'pending'
      AND hold_until > ? AND order_started_at = ? AND order_id IS NULL
  `).bind(order.id, booking.reference, Math.floor(Date.now() / 1000), started).run();
  return saved.meta.changes ? order.id : null;
}

async function createBooking(request: Request, url: URL, env: Env, ctx: ExecutionContext) {
  if (request.headers.get('Origin') !== url.origin ||
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
    return error('Open the booking form on the Rexon Residency website.', 403);
  }

  const idempotency = request.headers.get('Idempotency-Key');
  if (!idempotency || !uuid.test(idempotency)) return error('Refresh the booking form and try again.', 400);
  let input: Record<string, unknown> | null;
  try {
    const body = await request.text();
    if (body.length > 4096) return error('The booking form is too large.', 413);
    input = jsonRecord(JSON.parse(body));
  } catch {
    return error('Enter valid booking details.', 400);
  }

  const stay = input && parsePublicStay(input);
  const guests = input?.guests;
  const challengeToken = input?.challengeToken;
  const guestName = typeof input?.guestName === 'string' ? input.guestName.trim() : '';
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!stay) return error('Choose valid check-in and check-out dates for this room.', 400);
  // Older checkout tabs can still submit without an occupancy selection.
  if (guests !== undefined && guests !== 1 && guests !== 2 && guests !== 3) {
    return error('Choose 1 to 3 guests per room.', 400);
  }
  if (input?.expectedTotal !== stay.total) return error('The rate has changed. Check availability again.', 409);
  if (!guestName || guestName.length > 100 || /[\x00-\x1f\x7f]/.test(guestName) || email.length > 254 ||
      !/^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email) ||
      email.indexOf('@') > 64) {
    return error('Enter your name and a valid email address.', 400);
  }

  const now = Math.floor(Date.now() / 1000);
  const address = clientAddress(request);
  if (!address) return error('Checkout is temporarily unavailable. Please call Rexon Residency.', 503);
  const source = await clientKey(address, env);
  const lookup = () => env.DB.prepare('SELECT * FROM bookings WHERE idempotency_key = ?').bind(idempotency).first<Booking>();
  let booking = await lookup();
  if (!booking) {
    if (await unpaidHoldLimited(env, stay, source, email, now)) {
      return error('Please finish or wait for your current checkout before holding another room.', 429);
    }
    if (!await turnstileValid(env, challengeToken, address, idempotency)) {
      return error('Complete the verification before starting checkout.', 403);
    }
    await releaseFinishedHolds(env, stay, ctx);
    await inventory(env, stay, `
      INSERT INTO bookings (reference, idempotency_key, client_key, room, check_in, check_out, guests, guest_name, email,
        amount_paise, status, hold_until, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ? FROM slots WHERE available
        AND NOT EXISTS (SELECT 1 FROM bookings b, stay s
          WHERE b.status = 'pending' AND b.hold_until > ? AND b.check_in < s.check_out AND b.check_out > s.check_in
            AND b.client_key = ?)
        AND NOT EXISTS (SELECT 1 FROM bookings b, stay s
          WHERE b.status = 'pending' AND b.hold_until > ? AND b.check_in < s.check_out AND b.check_out > s.check_in
            AND b.email = ?)
        AND (SELECT COUNT(*) FROM bookings WHERE status = 'pending' AND hold_until > ?) < ?
        AND (SELECT COUNT(*) FROM bookings WHERE client_key = ? AND created_at > ?) < ?
        AND (SELECT COUNT(*) FROM bookings WHERE created_at > ?) < ?
        AND (SELECT COUNT(*) FROM bookings WHERE created_at > ?) < ?
      ON CONFLICT(idempotency_key) DO NOTHING
    `, [crypto.randomUUID(), idempotency, source, stay.room, stay.checkIn, stay.checkOut, guests ?? null, guestName, email,
      stay.total * 100, now + holdSeconds, now,
      now, source, now, email, now, maxActiveUnpaidHolds,
      source, now - 3600, maxClientHourlyUnpaidHolds,
      now - 3600, maxHourlyUnpaidHolds, now - 86400, maxDailyUnpaidHolds]).run();
    booking = await lookup();
    if (booking) ctx.waitUntil(deleteAbandonedBookings(env, now));
  }

  if (!booking) {
    return await unpaidHoldLimited(env, stay, source, email, now)
      ? error('Please finish or wait for your current checkout before holding another room.', 429)
      : error('That room is unavailable for one or more of your dates.', 409);
  }
  if (booking.room !== stay.room || booking.check_in !== stay.checkIn || booking.check_out !== stay.checkOut ||
      booking.guests !== (guests ?? null) || booking.guest_name !== guestName || booking.email !== email ||
      booking.amount_paise !== stay.total * 100) return error('Refresh the form and try again.', 409);
  // A returning guest can get here before the webhook or the next timer
  // tick. Reuse an unpaid order only after checking its payment attempts.
  if ((booking.status === 'expired' && booking.order_id) ||
      (booking.status === 'pending' && (booking.hold_until <= now ||
        (booking.order_id && booking.capture_reported_at == null)))) {
    booking = await refreshBooking(env, booking);
  }
  if (booking.status === 'expired' && booking.capture_reported_at == null && !booking.awaiting_capture) {
    return json({ error: 'The hold has expired. Check your payment status before trying again.',
      code: 'checkout_expired', reference: booking.reference }, 409);
  }
  if (booking.status !== 'pending' || booking.hold_until <= Math.floor(Date.now() / 1000) ||
      booking.capture_reported_at != null || booking.awaiting_capture) {
    ctx.waitUntil(notifyBooking(env, booking));
    return json({ error: 'Check this booking before making another payment.',
      code: 'check_booking', reference: booking.reference }, 409);
  }

  let id: string | null;
  try {
    id = await createOrRecoverOrder(env, booking);
  } catch (cause) {
    if (cause instanceof OrderRejected) {
      return json({ error: 'Checkout could not start. Please check availability again.', code: 'checkout_rejected' }, 503);
    }
    throw cause;
  }
  return id
    ? json({ reference: booking.reference, orderId: id, keyId: env.RAZORPAY_KEY_ID,
      currency: 'INR', amount: booking.amount_paise, holdUntil: booking.hold_until }, 201)
    : error('Checkout is temporarily unavailable. Please retry or call Rexon Residency.', 503);
}

function emailEnabled(env: Env) {
  return Boolean(env.BOOKING_NOTIFICATION_EMAIL &&
    (env.sendBookingEmail || (env.RESEND_API_KEY && env.BOOKING_EMAIL_FROM)));
}

type EmailColumn = 'email' | 'guest_email' | 'review_email';

function emailRetryCutoff(env: Env, now: number) {
  // Resend retains idempotency keys for 24 hours. Allow for clock skew.
  // Gmail keeps the same Message-ID across retries during longer outages.
  return now - (env.sendBookingEmail ? 7 * 86400 : 23 * 3600);
}

function emailDue(column: EmailColumn) {
  return `${column}_sent_at IS NULL AND COALESCE(${column}_retry_at, 0) <= ?
    AND (${column}_first_attempt_at IS NULL OR ${column}_first_attempt_at > ?)`;
}

function escapeEmailHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function bookingMessage(booking: Booking, column: EmailColumn, origin: string) {
  const guest = column === 'guest_email';
  const review = column === 'review_email';
  const room = rooms[booking.room].name;
  const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(booking.amount_paise / 100);
  const title = review ? 'Payment review required' : guest ? 'Your stay is confirmed' : 'New paid reservation';
  const subject = review ? title + ' · ' + room : guest ? 'Rexon Residency · Your stay is confirmed' : 'Paid booking · ' + room;
  const instruction = review ? 'Check this payment in Razorpay and verify room availability before contacting the guest.' : '';
  const details = [
    ['Room', room],
    ['Check-in', booking.check_in],
    ['Check-out', booking.check_out],
    ...(booking.guests == null ? [] : [['Number of guests', String(booking.guests)]]),
    ['Guest', booking.guest_name.replace(/[\r\n]+/g, ' ')],
    ...(guest ? [] : [['Guest email', booking.email]]),
    [review ? 'Expected booking price' : 'Amount paid', amount + ' (taxes included)'],
    ['Booking reference', booking.reference],
    ...(review ? [['Razorpay payment ID', booking.payment_id ?? 'Unavailable']] : []),
  ];
  const action = review ? 'Review in staff dashboard' : guest ? 'View your booking' : 'View staff dashboard';
  const link = origin + (guest ? '/book?reference=' + encodeURIComponent(booking.reference) : '/admin');
  const address = 'Near Errattayar Road, Kattappana, Idukki, Kerala 685508';
  const phone = '+91 85939 96047';
  const text = [
    'Rexon Residency', title, '',
    ...(instruction ? [instruction, ''] : []),
    ...details.map(([label, value]) => label + ': ' + value),
    '', action, link, '', address, phone,
  ].join('\n');
  const rows = details.map(([label, value]) => `
    <tr><th scope="row" style="padding:8px 12px 8px 0;text-align:left;vertical-align:top;color:#71131b">${label}</th>
    <td style="padding:8px 0;overflow-wrap:anywhere">${escapeEmailHtml(value)}</td></tr>`).join('');
  const html = `<div style="max-width:520px;margin:auto;font:16px/1.5 Arial,sans-serif;color:#31191b">
    <div style="padding:20px;background:#71131b;color:#fff;font:28px Georgia,serif">Rexon Residency</div>
    <div style="padding:20px;background:#fcf8f7">
      <h1 style="font:26px Georgia,serif;margin:0 0 12px;color:#71131b">${title}</h1>
      ${instruction ? '<p>' + instruction + '</p>' : ''}
      <table style="width:100%;table-layout:fixed;font-size:15px"><tbody>${rows}</tbody></table>
      <a href="${escapeEmailHtml(link)}" style="display:inline-block;margin-top:16px;padding:10px 18px;background:#a51722;color:white;text-decoration:none">${action}</a>
      <p style="font-size:14px;margin:22px 0 0">${address}<br><a href="tel:+918593996047">${phone}</a></p>
    </div></div>`;
  return { subject, text, html };
}

async function sendBookingEmail(env: Env, booking: Booking, column: EmailColumn, origin: string) {
  const guest = column === 'guest_email';
  const review = column === 'review_email';
  if (booking[`${column}_sent_at`] != null) return;
  const now = Math.floor(Date.now() / 1000);
  // A webhook, a returning guest and the retry timer may all arrive together.
  // Back off as the outage ages, even if the process exits during an attempt.
  const claim = await env.DB.prepare(`
    UPDATE bookings
    SET ${column}_first_attempt_at = COALESCE(${column}_first_attempt_at, ?),
        ${column}_retry_at = ? + CASE
          WHEN ${column}_first_attempt_at <= ? THEN 21600
          WHEN ${column}_first_attempt_at <= ? THEN 3600
          WHEN ${column}_first_attempt_at <= ? THEN 900
          ELSE 120 END
    WHERE reference = ? AND status = ? AND ${emailDue(column)}
  `).bind(now, now, now - 86400, now - 3600, now - 900, booking.reference,
    review ? 'payment_review' : 'confirmed', now, emailRetryCutoff(env, now)).run();
  if (!claim.meta.changes) return;

  const to = guest ? booking.email : env.BOOKING_NOTIFICATION_EMAIL;
  if (!to || /[\s,;<>\x00-\x1f\x7f]/.test(to)) throw new Error('Expected a single recipient address');
  const idempotencyKey = (review ? 'rexon-review/' : guest ? 'rexon-guest/' : 'rexon-booking/') + booking.reference;
  const message = bookingMessage(booking, column, origin);
  if (env.sendBookingEmail) {
    await env.sendBookingEmail({ to, idempotencyKey, ...message });
  } else {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from: env.BOOKING_EMAIL_FROM,
        to: [to],
        reply_to: guest ? env.BOOKING_NOTIFICATION_EMAIL : undefined,
        ...message,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Booking email was not accepted');
  }
  await env.DB.prepare(`UPDATE bookings SET ${column}_sent_at = ?, ${column}_retry_at = NULL WHERE reference = ?`)
    .bind(Math.floor(Date.now() / 1000), booking.reference).run();
}

async function notifyBooking(env: Env, booking: Booking) {
  const origin = publicSiteOrigin(env);
  if (!origin || !emailEnabled(env)) return;
  const columns: EmailColumn[] = booking.status === 'payment_review' ? ['review_email']
    : booking.status === 'confirmed' ? ['email', 'guest_email'] : [];
  await Promise.all(columns.map(async column => {
    try {
      await sendBookingEmail(env, booking, column, origin);
    } catch {
      // Email failures must not change payment status. The stored claim permits a retry.
      console.error(column === 'review_email' ? 'Payment review alert failed for staff'
        : 'Booking confirmation failed for ' + (column === 'email' ? 'staff' : 'guest'));
    }
  }));
}

export async function retryBookingEmails(env: Env) {
  if (!emailEnabled(env) || !publicSiteOrigin(env)) return;
  const now = Math.floor(Date.now() / 1000);
  const cutoff = emailRetryCutoff(env, now);
  const { results } = await env.DB.prepare(`
    SELECT * FROM bookings
    WHERE (status = 'confirmed' AND ((${emailDue('email')}) OR (${emailDue('guest_email')})))
      OR (status = 'payment_review' AND ${emailDue('review_email')})
    ORDER BY created_at LIMIT 12
  `).bind(now, cutoff, now, cutoff, now, cutoff).all<Booking>();
  for (const booking of results) await notifyBooking(env, booking);
}

const confirmationPath = '/booking-confirmed';
const confirmationCookie = '__Secure-rexon-confirmation';
const confirmationLifetime = 15 * 60;

function publicDetails(booking: Booking) {
  return {
    reference: booking.reference, status: booking.status, room: booking.room, guests: booking.guests,
    checkIn: booking.check_in, checkOut: booking.check_out, total: booking.amount_paise / 100,
  };
}

function paidBooking(booking: Booking) {
  // Only refreshBooking can confirm a captured, matching, unrefunded payment.
  return booking.status === 'confirmed' && orderId.test(booking.order_id ?? '') &&
    paymentId.test(booking.payment_id ?? '');
}

async function refreshPublicStatus(env: Env, booking: Booking) {
  // Expiring an orderless hold does not contact Razorpay and needs no cooldown.
  if (!booking.order_id) return refreshBooking(env, booking);
  const now = Math.floor(Date.now() / 1000);
  if (booking.payment_check_at != null &&
      booking.payment_check_at > now - paymentRefreshSeconds) return booking;
  // A lookup in progress or a provider outage cannot prove the order is unpaid.
  // Keep a known authorization until a successful lookup resolves it.
  const claim = await env.DB.prepare(`
    UPDATE bookings SET payment_check_at = ?, awaiting_capture = NULLIF(awaiting_capture, 0)
    WHERE reference = ? AND order_id = ? AND status IN ('pending', 'expired')
      AND COALESCE(payment_check_at, 0) <= ?
  `).bind(now, booking.reference, booking.order_id, now - paymentRefreshSeconds).run();
  if (!claim.meta.changes) return (await getBooking(env, booking.reference)) ?? booking;
  return refreshBooking(env, booking);
}

async function bookingStatus(request: Request, url: URL, env: Env, ctx: ExecutionContext) {
  const reference = url.searchParams.get('reference') || '';
  let booking = uuid.test(reference) ? await getBooking(env, reference) : null;
  if (!booking) return error('Booking reference not found.', 404);
  const recentlyExpired = booking.status === 'expired' && booking.order_id &&
    (booking.capture_reported_at != null || booking.hold_until >= Math.floor(Date.now() / 1000) - latePaymentWindow);
  if (paymentsConfigured(env) && (booking.status === 'pending' || recentlyExpired)) {
    const refreshed = await refreshPublicStatus(env, booking).catch(() => null);
    if (recentlyExpired && (!refreshed || (refreshed.status === 'expired' &&
        refreshed.capture_reported_at == null && refreshed.awaiting_capture == null))) {
      return error('We could not verify the last payment. Check again or call before paying again.', 503);
    }
    booking = refreshed ?? booking;
  }
  ctx.waitUntil(notifyBooking(env, booking));
  const status = booking.status === 'expired' && (booking.capture_reported_at != null || booking.awaiting_capture)
    ? 'payment_review' : booking.status;
  const details = { ...publicDetails(booking), status };
  const key = request.headers.get('Idempotency-Key');
  // Only the tab that opened checkout knows this key. Email links and ordinary
  // booking lookups keep the status view without generating a purchase visit.
  if (key && key === booking.idempotency_key && paidBooking(booking) && booking.confirmation_shown_at == null) {
    const now = Math.floor(Date.now() / 1000);
    const token = booking.confirmation_token && (booking.confirmation_issued_at ?? 0) > now - confirmationLifetime
      ? booking.confirmation_token : crypto.randomUUID();
    const issued = await env.DB.prepare(`
      UPDATE bookings SET confirmation_token = ?, confirmation_issued_at = ?
      WHERE reference = ? AND status = 'confirmed' AND confirmation_shown_at IS NULL
        AND (confirmation_token IS NULL OR confirmation_token = ? OR confirmation_issued_at <= ?)
    `).bind(token, now, reference, token, now - confirmationLifetime).run();
    if (issued.meta.changes) {
      const response = json({ ...details, showConfirmation: true });
      response.headers.set('Set-Cookie', confirmationCookie + '=' + token +
        '; Path=' + confirmationPath + '; Max-Age=' + confirmationLifetime + '; HttpOnly; Secure; SameSite=Strict');
      return response;
    }
  }
  return json(details);
}

async function confirmationPage(request: Request, url: URL, env: Env) {
  const headers = {
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
  };
  const redirect = (location = '/book') => new Response(null, { status: 303, headers: { ...headers, Location: location } });
  // Never send the public Next.js export for a direct visit or alternate URL.
  if (request.method !== 'GET' || url.pathname !== confirmationPath || url.search || !env.DB) return redirect();
  const cookie = request.headers.get('Cookie')?.split(';').map(value => value.trim())
    .find(value => value.startsWith(confirmationCookie + '='));
  const token = cookie?.slice(confirmationCookie.length + 1);
  if (!token || !uuid.test(token)) return redirect();
  const now = Math.floor(Date.now() / 1000);
  const booking = await env.DB.prepare(`
    SELECT * FROM bookings WHERE confirmation_token = ? AND confirmation_issued_at > ?
  `).bind(token, now - confirmationLifetime).first<Booking>();
  if (!booking || !paidBooking(booking)) return redirect();
  const statusUrl = '/book?reference=' + encodeURIComponent(booking.reference);
  if (booking.confirmation_shown_at != null) return redirect(statusUrl);

  const page = serveAsset(new Request(url.href), confirmationPath, false);
  const html = await page.text();
  if (!page.ok || !html.includes('</head>')) return redirect(statusUrl);
  // Claim once, even for simultaneous navigations. Never include names,
  // addresses, payment identifiers or the handoff token in this document.
  const claimed = await env.DB.prepare(`
    UPDATE bookings SET confirmation_shown_at = ?
    WHERE reference = ? AND confirmation_token = ? AND confirmation_shown_at IS NULL
      AND status = 'confirmed' AND order_id = ? AND payment_id = ?
  `).bind(now, booking.reference, token, booking.order_id, booking.payment_id).run();
  if (!claimed.meta.changes) return redirect(statusUrl);
  const data = encodeURIComponent(JSON.stringify(publicDetails(booking)));
  const document = html.replace('</head>', '<meta name="rexon-confirmation" content="' + data + '"></head>');
  const responseHeaders = new Headers(page.headers);
  responseHeaders.delete('ETag');
  for (const [name, value] of Object.entries(headers)) responseHeaders.set(name, value);
  return new Response(document, { headers: responseHeaders });
}

async function verifyCheckout(request: Request, env: Env, ctx: ExecutionContext) {
  if (request.headers.get('Origin') !== new URL(request.url).origin ||
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
    return error('Open checkout on Rexon Residency.', 403);
  }
  const body = await request.text();
  if (body.length > 2048) return error('Invalid checkout response.', 400);
  let input: Record<string, unknown> | null;
  try {
    input = jsonRecord(JSON.parse(body));
  } catch {
    return error('Invalid checkout response.', 400);
  }
  const ref = input?.reference;
  const payment = input?.razorpay_payment_id;
  if (typeof ref !== 'string' || !uuid.test(ref) || typeof payment !== 'string' || !paymentId.test(payment)) {
    return error('Invalid checkout response.', 400);
  }
  const booking = await getBooking(env, ref);
  if (!booking?.order_id || booking.order_id !== input?.razorpay_order_id ||
      !await hmacValid(env.RAZORPAY_KEY_SECRET!, credentialEncoder.encode(booking.order_id + '|' + payment),
        input.razorpay_signature)) {
    return error('Invalid payment signature.', 403);
  }
  const updated = await refreshBooking(env, booking, payment);
  ctx.waitUntil(notifyBooking(env, updated));
  return json({ status: updated.status, reference: ref });
}

async function webhook(request: Request, env: Env, ctx: ExecutionContext) {
  const raw = await request.arrayBuffer();
  if (raw.byteLength > 256000) return error('Webhook payload is too large.', 413);
  if (!await hmacValid(env.RAZORPAY_WEBHOOK_SECRET || '', raw, request.headers.get('X-Razorpay-Signature'))) {
    return error('Invalid webhook signature.', 403);
  }

  let event: PaymentEvent;
  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(raw));
    const record = jsonRecord(payload);
    if (!record || typeof record.event !== 'string') return error('Invalid webhook payload.', 400);
    event = record as unknown as PaymentEvent;
  } catch {
    return error('Invalid webhook payload.', 400);
  }
  if (event.event === 'payment.captured' || event.event === 'order.paid') {
    const payment = event.payload?.payment?.entity;
    const order = event.payload?.order?.entity?.id ?? payment?.order_id;
    if (!order || !orderId.test(order) || (payment?.order_id && payment.order_id !== order)) {
      return error('Invalid order in webhook.', 400);
    }
    const booking = await env.DB.prepare('SELECT * FROM bookings WHERE order_id = ?').bind(order).first<Booking>();
    if (booking) {
      // Persist the signed report before looking up the charge. Even if the
      // payments API lags or times out, the timer can recover this order.
      if (booking.status === 'pending' || booking.status === 'expired') {
        await env.DB.prepare(`
          UPDATE bookings SET capture_reported_at = ?, payment_check_at = NULL
          WHERE reference = ? AND status IN ('pending', 'expired')
        `).bind(Math.floor(Date.now() / 1000), booking.reference).run();
      }
      const updated = await refreshBooking(env, booking, payment?.id);
      if (updated.status === 'pending' || updated.status === 'expired') {
        return error('Payment reconciliation in progress.', 503);
      }
      ctx.waitUntil(notifyBooking(env, updated));
    }
  }
  return json({ received: true });
}

async function adminCapacity(env: Env) {
  const { results } = await env.DB.prepare('SELECT room, capacity FROM room_capacity')
    .all<{ room: RoomType; capacity: number }>();
  const limits = { ac: rooms.ac.capacity, 'non-ac': rooms['non-ac'].capacity };
  for (const row of results) limits[row.room] = row.capacity;
  return limits;
}

async function adminBookings(env: Env, after?: [string, number, string]) {
  // Keep all sort keys in the cursor. A rejected hold can disappear between
  // requests, and several stays may have been created in the same second.
  const { results } = await env.DB.prepare(`
    SELECT reference, room, check_in AS checkIn, check_out AS checkOut, status, guests, guest_name AS guestName, email,
      amount_paise / 100.0 AS total, created_at
    FROM bookings WHERE check_out >= ? AND status IN ('confirmed', 'payment_review', 'pending')
    ${after ? 'AND (check_in, created_at, reference) > (?, ?, ?)' : ''}
    ORDER BY check_in, created_at, reference LIMIT 201
  `).bind(indiaToday(), ...(after ?? [])).all<{ checkIn: string; created_at: number; reference: string }>();
  const last = results[199];
  return {
    bookings: results.slice(0, 200),
    nextCursor: results.length > 200 ? [last.checkIn, last.created_at, last.reference].join(',') : null,
  };
}

async function adminOverview(env: Env, ctx: ExecutionContext) {
  if (onlineEnabled(env)) {
    const pending = await env.DB.prepare(`
      SELECT * FROM bookings WHERE status = 'pending'
        AND (order_id IS NOT NULL OR (link_id IS NULL AND hold_until <= ?))
      ORDER BY COALESCE(payment_check_at, 0), created_at LIMIT 12
    `).bind(Math.floor(Date.now() / 1000)).all<Booking>();
    await Promise.allSettled(pending.results.map((booking) => refreshBooking(env, booking)));
  }
  ctx.waitUntil(retryBookingEmails(env));
  const [limits, blocks, bookings] = await Promise.all([
    adminCapacity(env),
    env.DB.prepare(`
      SELECT id, room, check_in AS checkIn, check_out AS checkOut, units AS rooms, note
      FROM room_blocks WHERE check_out > ? ORDER BY check_in, room
    `).bind(indiaToday()).all(),
    adminBookings(env),
  ]);
  return json({ rooms: limits, blocks: blocks.results, ...bookings });
}

function basicCredentials(header: string | null): Uint8Array<ArrayBuffer> | null {
  if (!header || header.length > 8192) return null;
  const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header)?.[1];
  if (!encoded) return null;
  try {
    return Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
  } catch {
    return null;
  }
}

async function staffAuthentication(request: Request, env: Env): Promise<Response | null> {
  const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = env;
  if (!username || !password || username.includes(':') ||
      /[\x00-\x1f\x7f]/.test(username + password)) {
    return error('Staff access is not configured.', 503);
  }
  const expected = credentialEncoder.encode(username + ':' + password);
  if (expected.byteLength > 4096) return error('Staff access is not configured.', 503);

  const provided = basicCredentials(request.headers.get('Authorization'));
  if (provided) {
    const [providedDigest, expectedDigest] = await Promise.all([
      crypto.subtle.digest('SHA-256', provided),
      crypto.subtle.digest('SHA-256', expected),
    ]);
    const matches = env.timingSafeEqual
      ? env.timingSafeEqual(providedDigest, expectedDigest)
      : crypto.subtle.timingSafeEqual(providedDigest, expectedDigest);
    if (matches) return null;
  }

  const response = error('Staff authentication is required.', 401);
  response.headers.set('WWW-Authenticate', basicChallenge);
  return response;
}

async function adminRequest(request: Request, url: URL, env: Env, ctx: ExecutionContext) {
  if (!env.DB) return error('The room inventory is temporarily unavailable.', 503);

  const path = url.pathname;
  const method = request.method;
  if (method === 'GET' && path === '/api/admin/availability') return adminOverview(env, ctx);
  if (method === 'GET' && path === '/api/admin/bookings') {
    const [day, created, reference, extra] = (url.searchParams.get('after') || '').split(',');
    if (!Number.isInteger(calendarDay(day)) || !/^\d+$/.test(created) || !Number.isSafeInteger(Number(created)) ||
        !uuid.test(reference) || extra !== undefined) return error('Invalid reservation cursor.', 400);
    return json(await adminBookings(env, [day, Number(created), reference]));
  }
  if (method !== 'GET' && request.headers.get('Origin') !== url.origin) {
    return error('Use the Rexon Residency staff page to make changes.', 403);
  }

  if (method === 'PUT' && path === '/api/admin/capacity') {
    const body = jsonRecord(await request.json().catch(() => null));
    const updates = [];
    for (const room of ['ac', 'non-ac'] as const) {
      const limit = body?.[room];
      if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
        return error('Enter a non-negative room count for both room types.', 400);
      }
      updates.push(env.DB.prepare(`
        INSERT INTO room_capacity (room, capacity) VALUES (?, ?)
        ON CONFLICT (room) DO UPDATE SET capacity = excluded.capacity
      `).bind(room, limit));
    }
    await env.DB.batch(updates);
    return json({ rooms: await adminCapacity(env) });
  }
  if (method === 'POST' && path === '/api/admin/blocks') {
    const body = jsonRecord(await request.json().catch(() => null));
    const stay = body && parseStay(body);
    const units = body?.rooms;
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!stay || typeof units !== 'number' || !Number.isSafeInteger(units) || units < 1 || note.length > 180) {
      return error('Enter valid future dates, the number of rooms and an optional short note.', 400);
    }
    if (onlineEnabled(env)) await releaseFinishedHolds(env, stay, ctx);
    const id = crypto.randomUUID();
    const saved = await inventory(env, stay, `
      INSERT INTO room_blocks (id, room, check_in, check_out, units, note)
      SELECT ?, ?, ?, ?, ?, ? FROM slots WHERE available
    `, [id, stay.room, stay.checkIn, stay.checkOut, units, note], units).run();
    return saved.meta.changes
      ? json({ block: { id, room: stay.room, checkIn: stay.checkIn, checkOut: stay.checkOut, rooms: units, note } }, 201)
      : error('There are too few available rooms for that block on one or more dates.', 409);
  }
  if (method === 'DELETE' && path.startsWith('/api/admin/blocks/')) {
    const id = path.slice('/api/admin/blocks/'.length);
    if (!uuid.test(id)) return error('Room block not found.', 404);
    const deleted = await env.DB.prepare('DELETE FROM room_blocks WHERE id = ?').bind(id).run();
    return deleted.meta.changes ? json({ removed: true }) : error('Room block not found.', 404);
  }
  return error('Page not found.', 404);
}

function serveAsset(request: Request, pathname: string, staffPage: boolean) {
  const path = pathname.replace(/\/$/, '') || '/index.html';
  const found = embeddedAssets[path] ?? embeddedAssets[path + '.html'];
  const asset = found ?? embeddedAssets['/404.html'];
  if (!asset) return new Response('Page not found', { status: 404 });
  const [type, encoded, signature, inlineScripts] = asset;
  const checkout = path === '/book' || path === '/book.html';
  const scripts = ["script-src 'self'", ...inlineScripts,
    ...(checkout ? ['https://checkout.razorpay.com', 'https://challenges.cloudflare.com'] : [])].join(' ');
  const paymentPolicy = checkout ? "; frame-src 'self' https://*.razorpay.com https://challenges.cloudflare.com; connect-src 'self' https://*.razorpay.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.razorpay.com https://*.razorpaycdn.com" : '';
  const mapFrame = path === '/index.html' ? "; frame-src 'self' https://www.google.com/maps" : '';
  let cache = 'no-cache';
  if (staffPage) cache = 'private, no-store';
  else if (found && path.startsWith('/_next/static/')) cache = 'public, max-age=31536000, immutable';
  else if (found && path.startsWith('/assets/')) cache = 'public, max-age=86400';
  const headers = {
    'Content-Type': type,
    'Cache-Control': cache,
    'Content-Security-Policy': "default-src 'self'; " + scripts + mapFrame + paymentPolicy + "; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ETag: '"' + signature + '"',
  };
  if (found && !staffPage && request.headers.get('If-None-Match') === headers.ETag) {
    return new Response(null, { status: 304, headers });
  }
  const body = request.method === 'HEAD' ? null : Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
  return new Response(body, { status: found ? 200 : 404, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    try {
      if (/^\/booking-confirmed(?:\.html)?\/?$/.test(path)) return await confirmationPage(request, url, env);
      const staffPage = /^\/admin(?:\.html)?\/?$/.test(path);
      const staffApi = path === '/api/admin' || path.startsWith('/api/admin/');
      if (staffPage || staffApi) {
        const denied = await staffAuthentication(request, env);
        if (denied) return denied;
        if (staffApi) return await adminRequest(request, url, env, ctx);
      }
      if (!path.startsWith('/api/')) {
        return ['GET', 'HEAD'].includes(method) ? serveAsset(request, path, staffPage) : error('Method not allowed.', 405);
      }
      if (path === '/api/booking/config' && method === 'GET') {
        const enabled = onlineEnabled(env);
        return json(enabled ? { enabled, turnstileSiteKey: env.TURNSTILE_SITE_KEY } : { enabled });
      }
      if (path === '/api/booking/status' && method === 'GET' && env.DB) return await bookingStatus(request, url, env, ctx);
      if (path === '/api/booking/webhook' && method === 'POST') return await webhook(request, env, ctx);
      if (path === '/api/booking/verify' && method === 'POST' && paymentsConfigured(env)) {
        return await verifyCheckout(request, env, ctx);
      }
      if (!onlineEnabled(env)) return error('Online booking is not open yet. Please call Rexon Residency.', 503);
      if (path === '/api/booking/availability' && method === 'GET') {
        const counts = url.searchParams.getAll('guests');
        if (counts.length > 1 || (counts.length === 1 && !/^[1-3]$/.test(counts[0]))) {
          return error('Choose 1 to 3 guests per room.', 400);
        }
        const stay = parsePublicStay(Object.fromEntries(url.searchParams));
        if (!stay) return error('Choose valid check-in and check-out dates for this room.', 400);
        await releaseFinishedHolds(env, stay, ctx);
        const row = await inventory(env, stay, 'SELECT available FROM slots').first<{ available: number }>();
        return json({ available: Boolean(row?.available), nights: stay.nights, total: stay.total });
      }
      if (path === '/api/bookings' && method === 'POST') return await createBooking(request, url, env, ctx);
      return error('Page not found.', 404);
    } catch {
      return error('The booking service is temporarily unavailable. Please retry or call Rexon Residency.', 503);
    }
  },
} satisfies ExportedHandler<Env>;
