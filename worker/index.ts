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
  BOOKING_NOTIFICATION_EMAIL?: string;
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
  room: RoomType;
  check_in: string;
  check_out: string;
  guest_name: string;
  email: string;
  amount_paise: number;
  status: BookingState;
  hold_until: number;
  link_id: string | null;
  checkout_url: string | null;
  email_sent_at: number | null;
}

interface PaymentLink {
  id: string;
  reference_id: string;
  short_url: string;
  amount: number;
  amount_paid: number;
  currency: string;
  expire_by: number;
  status: string;
  payments?: Array<{ status: string; amount: number; payment_id: string }>;
}

interface PaymentEvent {
  event: string;
  payload?: { payment_link?: { entity?: { id: string; reference_id: string } } };
}

type EmbeddedAsset = readonly [type: string, bytes: string, etag: string, inlineScripts: readonly string[]];
declare const embeddedAssets: Record<string, EmbeddedAsset | undefined>;

const rooms: Record<RoomType, Pick<Stay, 'name' | 'rate' | 'capacity'>> = {
  ac: { name: 'Deluxe Room (AC)', rate: 1700, capacity: 2 },
  'non-ac': { name: 'Deluxe Room (Non-AC)', rate: 1200, capacity: 6 },
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const linkId = /^plink_[a-z0-9]+$/i;
const paymentId = /^pay_[a-z0-9]+$/i;
const dayMs = 86400000;
const holdSeconds = 20 * 60;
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

function onlineEnabled(env: Env) {
  return Boolean(env.DB && env.BOOKING_ENABLED === 'true' &&
    /^rzp_live_[a-z0-9]+$/i.test(env.RAZORPAY_KEY_ID || '') &&
    env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET && publicSiteOrigin(env) && emailEnabled(env));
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

function inventory(env: Env, stay: Stay, query: string, trailing: unknown[] = [], units = 1) {
  return env.DB.prepare(openings + query).bind(
    stay.room, stay.checkIn, stay.checkOut, stay.capacity, units, ...trailing
  );
}

function getBooking(env: Env, reference: string) {
  return env.DB.prepare('SELECT * FROM bookings WHERE reference = ?').bind(reference).first<Booking>();
}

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
  if (!response.ok) throw new Error('Razorpay API request failed');
  return response.json<T>();
}

function safeCheckout(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      !url.port && ['rzp.io', 'rzp.link', 'razorpay.com', 'pay.razorpay.com'].includes(url.hostname);
  } catch {
    return false;
  }
}

async function refreshBooking(env: Env, booking: Booking): Promise<Booking> {
  if (!['pending', 'payment_review'].includes(booking.status)) return booking;
  const now = Math.floor(Date.now() / 1000);

  if (!booking.link_id) {
    if (booking.hold_until < now) {
      await env.DB.prepare(
        "UPDATE bookings SET status = 'expired' WHERE reference = ? AND status = 'pending' AND link_id IS NULL"
      ).bind(booking.reference).run();
      return (await getBooking(env, booking.reference)) ?? booking;
    }
    return booking;
  }

  const link = await provider<PaymentLink>(env, 'payment_links/' + booking.link_id);
  if (link.id !== booking.link_id || link.reference_id !== booking.reference) return booking;
  if (link.status === 'paid') {
    const paid = Array.isArray(link.payments) && link.payments.find(
      (payment) => payment.status === 'captured' && payment.amount === booking.amount_paise &&
        paymentId.test(payment.payment_id || '')
    );
    if (paid && link.amount === booking.amount_paise && link.amount_paid === booking.amount_paise && link.currency === 'INR') {
      await env.DB.prepare(
        "UPDATE bookings SET status = 'confirmed', payment_id = ? WHERE reference = ? AND status IN ('pending', 'payment_review')"
      ).bind(paid.payment_id, booking.reference).run();
    } else {
      await env.DB.prepare("UPDATE bookings SET status = 'payment_review' WHERE reference = ? AND status = 'pending'")
        .bind(booking.reference).run();
    }
  } else if (['expired', 'cancelled'].includes(link.status) && link.amount_paid === 0) {
    await env.DB.prepare("UPDATE bookings SET status = ? WHERE reference = ? AND status = 'pending'")
      .bind(link.status, booking.reference).run();
  }
  return (await getBooking(env, booking.reference)) ?? booking;
}

async function releaseFinishedHolds(env: Env, stay: Stay) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM bookings WHERE room = ? AND status = 'pending'
      AND check_in < ? AND check_out > ? AND hold_until < ?
    ORDER BY hold_until LIMIT 12
  `).bind(stay.room, stay.checkOut, stay.checkIn, Math.floor(Date.now() / 1000)).all<Booking>();
  // Keep a room held if its payment status could not be checked.
  await Promise.allSettled(results.map((booking) => refreshBooking(env, booking)));
}

async function createOrRecoverLink(env: Env, booking: Booking, stay: Stay) {
  if (booking.checkout_url) return booking.checkout_url;
  const siteOrigin = publicSiteOrigin(env);
  if (!siteOrigin) return null;
  let link: PaymentLink | undefined;
  try {
    link = await provider<PaymentLink>(env, 'payment_links', {
      amount: booking.amount_paise,
      currency: 'INR',
      accept_partial: false,
      description: 'Rexon Residency · ' + stay.name + ' · ' + stay.checkIn + ' to ' + stay.checkOut,
      reference_id: booking.reference,
      customer: { name: booking.guest_name, email: booking.email },
      notify: { sms: false, email: false },
      expire_by: booking.hold_until,
      callback_url: siteOrigin + '/book.html?reference=' + booking.reference,
      callback_method: 'get',
    });
  } catch {
    const matches = await provider<{ payment_links?: PaymentLink[] }>(env, 'payment_links?reference_id=' + booking.reference);
    link = matches.payment_links?.find((candidate) => candidate.reference_id === booking.reference);
  }
  if (!link || link.reference_id !== booking.reference || !linkId.test(link.id) ||
      link.amount !== booking.amount_paise || link.currency !== 'INR' || !safeCheckout(link.short_url) ||
      !Number.isInteger(link.expire_by) || link.expire_by < Math.floor(Date.now() / 1000)) {
    return null;
  }
  const saved = await env.DB.prepare(`
    UPDATE bookings SET link_id = ?, checkout_url = ?, hold_until = ?
    WHERE reference = ? AND status = 'pending' AND (link_id IS NULL OR link_id = ?)
  `).bind(link.id, link.short_url, link.expire_by, booking.reference, link.id).run();
  return saved.meta.changes ? link.short_url : null;
}

async function createBooking(request: Request, url: URL, env: Env) {
  if (request.headers.get('Origin') !== url.origin ||
      request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
    return error('Open the booking form on the Rexon Residency website.', 403);
  }

  const idempotency = request.headers.get('Idempotency-Key') || crypto.randomUUID();
  if (!uuid.test(idempotency)) return error('Refresh the booking form and try again.', 400);
  let input: Record<string, unknown> | null;
  try {
    const body = await request.text();
    if (body.length > 4096) return error('The booking form is too large.', 413);
    input = jsonRecord(JSON.parse(body));
  } catch {
    return error('Enter valid booking details.', 400);
  }

  const stay = input && parseStay(input);
  const guestName = typeof input?.guestName === 'string' ? input.guestName.trim() : '';
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!stay) return error('Choose valid check-in and check-out dates for this room.', 400);
  if (!guestName || guestName.length > 100 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return error('Enter your name and a valid email address.', 400);
  }

  await releaseFinishedHolds(env, stay);
  const now = Math.floor(Date.now() / 1000);
  const lookup = () => env.DB.prepare('SELECT * FROM bookings WHERE idempotency_key = ?').bind(idempotency).first<Booking>();
  let booking = await lookup();
  if (!booking) {
    await inventory(env, stay, `
      INSERT INTO bookings (reference, idempotency_key, room, check_in, check_out, guest_name, email, amount_paise,
        status, hold_until, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ? FROM slots WHERE available
      ON CONFLICT(idempotency_key) DO NOTHING
    `, [crypto.randomUUID(), idempotency, stay.room, stay.checkIn, stay.checkOut, guestName, email,
      stay.total * 100, now + holdSeconds, now]).run();
    booking = await lookup();
  }

  if (!booking) return error('That room is unavailable for one or more of your dates.', 409);
  if (booking.room !== stay.room || booking.check_in !== stay.checkIn || booking.check_out !== stay.checkOut ||
      booking.guest_name !== guestName || booking.email !== email) return error('Refresh the form and try again.', 409);
  if (booking.status !== 'pending' || booking.hold_until <= now) {
    return error('This checkout session has ended. Check your booking status or choose new dates.', 409);
  }

  const checkoutUrl = await createOrRecoverLink(env, booking, stay);
  return checkoutUrl
    ? json({ checkoutUrl, reference: booking.reference }, 201)
    : error('Checkout is temporarily unavailable. Please retry or call Rexon Residency.', 503);
}

function emailEnabled(env: Env) {
  return Boolean(env.RESEND_API_KEY && env.BOOKING_EMAIL_FROM && env.BOOKING_NOTIFICATION_EMAIL);
}

async function notifyStaff(env: Env, booking: Booking) {
  if (!emailEnabled(env) || booking.status !== 'confirmed' || booking.email_sent_at) return;
  const now = Math.floor(Date.now() / 1000);
  const claim = await env.DB.prepare(`
    UPDATE bookings
    SET email_first_attempt_at = COALESCE(email_first_attempt_at, ?), email_retry_at = ?
    WHERE reference = ? AND status = 'confirmed' AND email_sent_at IS NULL
      AND COALESCE(email_retry_at, 0) <= ?
      AND COALESCE(email_first_attempt_at, ?) > ?
  `).bind(now, now + 120, booking.reference, now, now, now - 23 * 3600).run();
  if (!claim.meta.changes) return;

  const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(booking.amount_paise / 100);
  const message = [
    'A paid reservation has been confirmed at Rexon Residency.',
    '',
    'Room: ' + rooms[booking.room].name,
    'Check-in: ' + booking.check_in,
    'Check-out: ' + booking.check_out,
    'Guest: ' + booking.guest_name,
    'Guest email: ' + booking.email,
    'Amount paid: ' + amount,
    'Booking reference: ' + booking.reference,
  ].join('\n');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'rexon-booking/' + booking.reference,
    },
    body: JSON.stringify({
      from: env.BOOKING_EMAIL_FROM,
      to: [env.BOOKING_NOTIFICATION_EMAIL],
      subject: 'Paid booking · ' + rooms[booking.room].name,
      text: message,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Booking email was not accepted');
  await env.DB.prepare('UPDATE bookings SET email_sent_at = ? WHERE reference = ?')
    .bind(Math.floor(Date.now() / 1000), booking.reference).run();
}

async function bookingStatus(url: URL, env: Env, ctx: ExecutionContext) {
  const reference = url.searchParams.get('reference') || '';
  let booking = uuid.test(reference) ? await getBooking(env, reference) : null;
  if (!booking) return error('Booking reference not found.', 404);
  if (onlineEnabled(env) && booking.status !== 'confirmed') {
    try {
      booking = await refreshBooking(env, booking);
    } catch {
      // Keep the previous status while the payment provider is unavailable.
    }
  }
  if (booking.status === 'confirmed') ctx.waitUntil(notifyStaff(env, booking).catch(() => {}));
  return json({
    reference, status: booking.status, room: booking.room, checkIn: booking.check_in,
    checkOut: booking.check_out, total: booking.amount_paise / 100,
  });
}

async function webhook(request: Request, env: Env) {
  const signature = request.headers.get('X-Razorpay-Signature') || '';
  const pairs = /^[0-9a-f]{64}$/i.test(signature) ? signature.match(/../g) : null;
  if (!env.RAZORPAY_WEBHOOK_SECRET || !pairs) {
    return error('Invalid webhook signature.', 403);
  }

  const raw = await request.arrayBuffer();
  if (raw.byteLength > 256000) return error('Webhook payload is too large.', 413);
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(env.RAZORPAY_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']
  );
  const provided = Uint8Array.from(pairs, (pair) => parseInt(pair, 16));
  if (!await crypto.subtle.verify('HMAC', key, provided, raw)) return error('Invalid webhook signature.', 403);

  let event: PaymentEvent;
  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(raw));
    const record = jsonRecord(payload);
    if (!record || typeof record.event !== 'string') return error('Invalid webhook payload.', 400);
    event = record as unknown as PaymentEvent;
  } catch {
    return error('Invalid webhook payload.', 400);
  }
  const link = event.payload?.payment_link?.entity;
  if (['payment_link.paid', 'payment_link.expired', 'payment_link.cancelled'].includes(event.event) &&
      link && uuid.test(link.reference_id)) {
    const booking = await getBooking(env, link.reference_id);
    if (booking?.link_id && booking.link_id === link.id) {
      const updated = await refreshBooking(env, booking);
      if (event.event === 'payment_link.paid' && updated.status === 'pending') {
        return error('Payment status is still being reconciled.', 503);
      }
      await notifyStaff(env, updated);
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

async function adminOverview(env: Env, ctx: ExecutionContext) {
  const upcoming = env.DB.prepare(`
    SELECT reference, room, check_in AS checkIn, check_out AS checkOut, status, guest_name AS guestName, email,
      amount_paise / 100.0 AS total
    FROM bookings WHERE check_out >= ? AND status IN ('confirmed', 'payment_review', 'pending')
    ORDER BY check_in, created_at LIMIT 200
  `).bind(indiaToday());

  if (onlineEnabled(env)) {
    const pending = await env.DB.prepare(`
      SELECT * FROM bookings WHERE status IN ('pending', 'payment_review')
      ORDER BY created_at LIMIT 12
    `).all<Booking>();
    await Promise.allSettled(pending.results.map((booking) => refreshBooking(env, booking)));
  }
  if (emailEnabled(env)) {
    const retry = env.DB.prepare(`
      SELECT * FROM bookings WHERE status = 'confirmed' AND email_sent_at IS NULL
      AND COALESCE(email_retry_at, 0) <= ?
      AND (email_first_attempt_at IS NULL OR email_first_attempt_at > ?)
      ORDER BY created_at LIMIT 12
    `).bind(Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000) - 23 * 3600);
    ctx.waitUntil(retry.all<Booking>().then(({ results }) =>
      Promise.allSettled(results.map((booking) => notifyStaff(env, booking)))
    ).catch(() => {}));
  }
  const [limits, blocks, bookings] = await Promise.all([
    adminCapacity(env),
    env.DB.prepare(`
      SELECT id, room, check_in AS checkIn, check_out AS checkOut, units AS rooms, note
      FROM room_blocks WHERE check_out > ? ORDER BY check_in, room
    `).bind(indiaToday()).all(),
    upcoming.all(),
  ]);
  return json({ rooms: limits, blocks: blocks.results, bookings: bookings.results });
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
    if (onlineEnabled(env)) await releaseFinishedHolds(env, stay);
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
    const id = path.split('/').at(-1) ?? '';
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
  const scripts = ["script-src 'self'", ...inlineScripts].join(' ');
  const mapFrame = path === '/index.html' ? "; frame-src 'self' https://www.google.com/maps" : '';
  let cache = 'no-cache';
  if (staffPage) cache = 'private, no-store';
  else if (found && path.startsWith('/_next/static/')) cache = 'public, max-age=31536000, immutable';
  else if (found && path.startsWith('/assets/')) cache = 'public, max-age=86400';
  const headers = {
    'Content-Type': type,
    'Cache-Control': cache,
    'Content-Security-Policy': "default-src 'self'; " + scripts + mapFrame + "; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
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
      if (path === '/api/booking/config' && method === 'GET') return json({ enabled: onlineEnabled(env) });
      if (path === '/api/booking/status' && method === 'GET' && env.DB) return await bookingStatus(url, env, ctx);
      if (!onlineEnabled(env)) return error('Online booking is not open yet. Please call Rexon Residency.', 503);
      if (path === '/api/booking/availability' && method === 'GET') {
        const stay = parseStay(Object.fromEntries(url.searchParams));
        if (!stay) return error('Choose valid check-in and check-out dates for this room.', 400);
        await releaseFinishedHolds(env, stay);
        const row = await inventory(env, stay, 'SELECT available FROM slots').first<{ available: number }>();
        return json({ available: Boolean(row?.available), nights: stay.nights, total: stay.total });
      }
      if (path === '/api/bookings' && method === 'POST') return await createBooking(request, url, env);
      if (path === '/api/booking/webhook' && method === 'POST') return await webhook(request, env);
      return error('Page not found.', 404);
    } catch {
      return error('The booking service is temporarily unavailable. Please retry or call Rexon Residency.', 503);
    }
  },
} satisfies ExportedHandler<Env>;
