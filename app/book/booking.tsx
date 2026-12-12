'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { currency, phone, phoneLink, rooms } from '../hotel';
import { Icon } from '../icons';
import { RoomFeatures } from '../room-features';
import { nextDay, parseDate, stayNights, todayInIndia } from '../dates';

type Room = keyof typeof rooms;
type Stay = { room: Room; checkIn: string; checkOut: string };
type Quote = { stay: Stay; nights: number; total: number };
type BookingOptions = {
  initialStay: Stay;
  online: boolean;
  autoCheck: boolean;
  adjusted: boolean;
};
type View =
  | { kind: 'starting' | 'loading' }
  | { kind: 'form'; options: BookingOptions }
  | { kind: 'status'; reference: string };

const displayDate = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const checkoutHosts = new Set(['rzp.io', 'rzp.link', 'razorpay.com', 'pay.razorpay.com']);

function isRoom(room: unknown): room is Room {
  return room === 'ac' || room === 'non-ac';
}

function bookingOptions(query: URLSearchParams, online: boolean): BookingOptions {
  const room = query.get('room');
  const arrival = query.get('checkIn');
  const departure = query.get('checkOut');
  const today = todayInIndia();
  const checkIn = arrival && arrival >= today && nextDay(arrival) ? arrival : today;
  const checkOut = arrival === checkIn && departure && stayNights(checkIn, departure) ? departure : nextDay(checkIn);
  const suppliedDates = arrival !== null || departure !== null;
  const adjusted = (room !== null && !isRoom(room)) ||
    (suppliedDates && (arrival !== checkIn || departure !== checkOut));
  return {
    initialStay: { room: isRoom(room) ? room : 'ac', checkIn, checkOut },
    online,
    autoCheck: online && suppliedDates && !adjusted,
    adjusted,
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

async function api(
  path: string,
  fallback: string,
  controller: AbortController,
  options?: RequestInit,
): Promise<Record<string, unknown>> {
  const timeout = window.setTimeout(() => controller.abort(), 16000);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal, cache: 'no-store' }).catch(() => {
      throw new Error(fallback);
    });
    const data: unknown = await response.json().catch(() => null);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(fallback);
    const result = data as Record<string, unknown>;
    if (!response.ok) throw new Error(typeof result.error === 'string' && result.error ? result.error : fallback);
    return result;
  } finally {
    window.clearTimeout(timeout);
  }
}

function reserveReference(reference: string) {
  const url = new URL(window.location.href);
  url.search = new URLSearchParams({ reference }).toString();
  window.history.replaceState(window.history.state, '', url);
}

type Availability =
  | { kind: 'idle' }
  | { kind: 'checking' | 'unavailable' | 'error'; message: string }
  | { kind: 'available'; quote: Quote; message: string };

function BookingForm({ initialStay, online, autoCheck, adjusted }: BookingOptions) {
  const [stay, setStay] = useState(initialStay);
  const [availability, setAvailability] = useState<Availability>({ kind: 'idle' });
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');
  const checkInField = useRef<HTMLInputElement>(null);
  const checkOutField = useRef<HTMLInputElement>(null);
  const guestName = useRef<HTMLInputElement>(null);
  const guestEmail = useRef<HTMLInputElement>(null);
  const availabilityRequest = useRef<AbortController | null>(null);
  const checkoutRequest = useRef<AbortController | null>(null);
  const checkoutKey = useRef<{ body: string; key: string | undefined } | null>(null);
  const minimum = todayInIndia();
  const selected = rooms[stay.room];
  const nights = stay.checkIn >= minimum ? stayNights(stay.checkIn, stay.checkOut) : 0;
  const quote = availability.kind === 'available' ? availability.quote : null;
  const checking = availability.kind === 'checking';

  useEffect(() => {
    if (quote) guestName.current?.focus();
  }, [quote]);

  useEffect(() => {
    if (autoCheck) void checkAvailability(initialStay);
    return () => {
      availabilityRequest.current?.abort();
      checkoutRequest.current?.abort();
      availabilityRequest.current = null;
      checkoutRequest.current = null;
    };
  }, [autoCheck, initialStay]);

  function changeStay(nextStay: Stay) {
    availabilityRequest.current?.abort();
    availabilityRequest.current = null;
    checkInField.current?.setCustomValidity('');
    checkOutField.current?.setCustomValidity('');
    setStay(nextStay);
    setAvailability({ kind: 'idle' });
    setCheckoutError('');

    const url = new URL(window.location.href);
    url.searchParams.set('room', nextStay.room);
    // Only explicit, valid dates should trigger an availability check on reload.
    const datesChanged = nextStay.checkIn !== stay.checkIn || nextStay.checkOut !== stay.checkOut;
    if (datesChanged && nextStay.checkIn >= minimum && stayNights(nextStay.checkIn, nextStay.checkOut)) {
      url.searchParams.set('checkIn', nextStay.checkIn);
      url.searchParams.set('checkOut', nextStay.checkOut);
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }

  function validateDates(form: HTMLFormElement) {
    const badArrival = !parseDate(stay.checkIn) || stay.checkIn < todayInIndia();
    const badDeparture = !stayNights(stay.checkIn, stay.checkOut);
    checkInField.current?.setCustomValidity(badArrival ? 'Choose a check-in date on or after today.' : '');
    checkOutField.current?.setCustomValidity(badDeparture ? 'Choose a stay of 1 to 365 nights.' : '');
    return form.reportValidity();
  }

  async function checkAvailability(requestedStay: Stay) {
    const controller = new AbortController();
    availabilityRequest.current = controller;
    setAvailability({ kind: 'checking', message: 'Checking availability for your dates…' });

    const fallback = 'Availability could not be checked. Try again or call Rexon Residency.';
    try {
      const query = new URLSearchParams(requestedStay);
      const result = await api('/api/booking/availability?' + query, fallback, controller);
      if (availabilityRequest.current !== controller) return;
      if (result.available === false) {
        setAvailability({
          kind: 'unavailable',
          message: 'This room is unavailable for those dates. Try different dates or a different room.',
        });
        return;
      }
      if (result.available !== true || !positiveInteger(result.nights) || !positiveInteger(result.total)) {
        throw new Error(fallback);
      }
      setAvailability({
        kind: 'available',
        quote: { stay: requestedStay, nights: result.nights, total: result.total },
        message: 'Room available. Enter your details to continue.',
      });
    } catch (error) {
      if (availabilityRequest.current === controller) {
        setAvailability({ kind: 'error', message: errorMessage(error, fallback) });
      }
    } finally {
      if (availabilityRequest.current === controller) availabilityRequest.current = null;
    }
  }

  async function openCheckout(currentQuote: Quote) {
    const name = guestName.current?.value.trim();
    const email = guestEmail.current?.value.trim();
    if (!name) {
      guestName.current?.setCustomValidity('Enter your full name.');
      guestName.current?.reportValidity();
      return;
    }
    if (!email) return;

    const body = JSON.stringify({ ...currentQuote.stay, guestName: name, email });
    if (checkoutKey.current?.body !== body) {
      checkoutKey.current = { body, key: globalThis.crypto?.randomUUID?.() };
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (checkoutKey.current.key) headers['Idempotency-Key'] = checkoutKey.current.key;

    const controller = new AbortController();
    checkoutRequest.current = controller;
    setSubmitting(true);
    setCheckoutError('');
    const fallback = 'Checkout could not be opened. Try again or call Rexon Residency.';
    try {
      const result = await api('/api/bookings', fallback, controller, { method: 'POST', headers, body });
      if (checkoutRequest.current !== controller) return;
      if (typeof result.checkoutUrl !== 'string' || typeof result.reference !== 'string' || !uuid.test(result.reference)) {
        throw new Error(fallback);
      }
      let checkout: URL;
      try {
        checkout = new URL(result.checkoutUrl);
      } catch {
        throw new Error(fallback);
      }
      if (checkout.protocol !== 'https:' || checkout.username || checkout.password || checkout.port ||
          !checkoutHosts.has(checkout.hostname)) {
        throw new Error(fallback);
      }
      reserveReference(result.reference);
      window.location.assign(checkout.href);
    } catch (error) {
      if (checkoutRequest.current === controller) {
        setCheckoutError(errorMessage(error, fallback));
        setSubmitting(false);
      }
    } finally {
      if (checkoutRequest.current === controller) checkoutRequest.current = null;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || checkoutRequest.current || availabilityRequest.current || !validateDates(event.currentTarget)) return;
    if (quote?.stay === stay) {
      void openCheckout(quote);
    } else {
      void checkAvailability(stay);
    }
  }

  const stayFields = (
    <>
      <div className="booking-field">
        <label htmlFor="room">Room type</label>
        <select id="room" name="room" value={stay.room} required onChange={(event) => {
          const room = event.currentTarget.value;
          if (isRoom(room)) changeStay({ ...stay, room });
        }}>
          <option value="ac">{rooms.ac.label}</option>
          <option value="non-ac">{rooms['non-ac'].label}</option>
        </select>
        <RoomFeatures />
      </div>
      <div className="date-fields">
        <div className="booking-field">
          <label htmlFor="check-in">Check-in</label>
          <input ref={checkInField} id="check-in" name="checkIn" type="date" value={stay.checkIn} min={minimum}
            required aria-describedby="date-note"
            onChange={(event) => {
              const checkIn = event.currentTarget.value;
              const checkOut = checkIn && checkIn >= minimum && stay.checkOut <= checkIn
                ? nextDay(checkIn) : stay.checkOut;
              changeStay({ ...stay, checkIn, checkOut });
            }} />
        </div>
        <div className="booking-field">
          <label htmlFor="check-out">Check-out</label>
          <input ref={checkOutField} id="check-out" name="checkOut" type="date" value={stay.checkOut}
            min={nextDay(stay.checkIn) || nextDay(minimum)} required aria-describedby="date-note"
            onChange={(event) => changeStay({ ...stay, checkOut: event.currentTarget.value })} />
        </div>
      </div>
      <p className="booking-note" id="date-note">
        {adjusted && stay === initialStay
          ? 'We adjusted your selection. Please review the room and dates.'
          : !nights
            ? 'Choose 1 to 365 nights, starting today or later.'
            : 'Dates are in local time in India.'}
      </p>
    </>
  );

  if (!online) {
    return (
      <section className="booking-card booking-phone" aria-label="Phone reservation">
        <figure className="booking-photo">
          <img src={`/assets/${selected.image}.webp`} width={selected.width} height={selected.height} alt={selected.alt} />
          <figcaption>
            <h2>{selected.label}</h2>
            <p>{currency.format(selected.rate)} per night</p>
          </figcaption>
        </figure>
        <div className="booking-form">
          {stayFields}
          <div className="booking-estimate" aria-live="polite" aria-atomic="true">
            <span>
              Estimated total{nights > 0 && ` · ${nights} ${nights === 1 ? 'night' : 'nights'}`}
              <small className="tax-note">Taxes included</small>
            </span>
            <strong>{nights ? currency.format(nights * selected.rate) : '—'}</strong>
          </div>
          <p>Call us to check availability, confirm your rate and reserve your room.</p>
          <a className="button button-dark booking-call" href={phoneLink}>
            <Icon name="phone" size={18} />
            Call {phone}
          </a>
        </div>
      </section>
    );
  }

  return (
    <div className="booking-layout" id="online-booking">
      <form className="booking-card booking-form" onSubmit={submit}>
        <fieldset disabled={submitting}>
          <legend>Choose your room and dates</legend>
          {stayFields}
          {!quote && (
            <button className="button button-dark booking-submit" type="submit" disabled={checking}>
              {checking ? 'Checking…' : 'Check availability'}
            </button>
          )}
        </fieldset>

        <p className="booking-feedback" role="status" aria-atomic="true"
          data-error={availability.kind === 'error' ? '' : undefined}>
          {availability.kind !== 'idle' && availability.message}
        </p>

        <fieldset className="guest-fields" hidden={!quote} disabled={!quote || submitting}>
          <legend>Your details</legend>
          <div className="booking-field">
            <label htmlFor="guest-name">Full name</label>
            <input ref={guestName} id="guest-name" name="guestName" autoComplete="name" maxLength={120} required
              onInput={(event) => event.currentTarget.setCustomValidity('')} />
          </div>
          <div className="booking-field">
            <label htmlFor="guest-email">Email address</label>
            <input ref={guestEmail} id="guest-email" name="email" type="email" autoComplete="email" maxLength={254} required />
          </div>
          <p className="booking-note">Your room is confirmed after payment is verified.</p>
          <button className="button button-dark booking-submit" type="submit" disabled={submitting}>
            {submitting ? 'Opening checkout…' : 'Continue to payment'}
          </button>
          <p className="booking-feedback" role="status" aria-atomic="true" data-error={checkoutError ? '' : undefined}>
            {checkoutError}
          </p>
        </fieldset>
      </form>

      <aside className="booking-card booking-summary" aria-labelledby="summary-title">
        <div className="booking-room-photo">
          <img src={`/assets/${selected.image}.webp`} width={selected.width} height={selected.height} alt={selected.alt} />
        </div>
        <div className="booking-summary-body">
          <h2 id="summary-title">Your stay</h2>
          <p>{selected.label}</p>
          <dl className="booking-breakdown">
            <div><dt>Nightly rate<small className="tax-note">Taxes included</small></dt><dd>{currency.format(selected.rate)}</dd></div>
            {quote && (
              <>
                <div><dt>Nights</dt><dd>{quote.nights}</dd></div>
                <div className="booking-total"><dt>Total (INR)</dt><dd>{currency.format(quote.total)}</dd></div>
              </>
            )}
          </dl>
        </div>
      </aside>
    </div>
  );
}

const statuses = {
  confirmed: {
    title: 'Booking confirmed',
    description: 'Your payment was verified. Save this page and keep your booking reference for check-in.',
    retry: false,
  },
  pending: {
    title: 'Payment pending',
    description: 'Your room is confirmed after payment is verified. Check the status again in a moment.',
    retry: true,
  },
  expired: {
    title: 'Booking hold expired',
    description: 'The room hold for these dates has ended. Return to the rooms page or call for help.',
    retry: false,
  },
  cancelled: {
    title: 'Booking cancelled',
    description: 'Return to the rooms page to make a new reservation or call Rexon Residency for help.',
    retry: false,
  },
  payment_review: {
    title: 'Payment under review',
    description: 'Please wait for confirmation before making another payment. You can check the status here or call for help.',
    retry: true,
  },
};

type Status = keyof typeof statuses;
type BookingDetails = { status: Status; room: Room; checkIn: Date; checkOut: Date; total: number; reference: string };

function isStatus(status: unknown): status is Status {
  return typeof status === 'string' && Object.prototype.hasOwnProperty.call(statuses, status);
}

function StatusCard({ reference }: { reference: string }) {
  const validReference = uuid.test(reference);
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(validReference);
  const [booking, setBooking] = useState<BookingDetails | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!validReference) return;
    let active = true;
    const controller = new AbortController();
    const fallback = 'Booking status could not be checked. Try again or call for help.';

    async function load() {
      try {
        const query = new URLSearchParams({ reference });
        const result = await api('/api/booking/status?' + query, fallback, controller);
        const checkIn = parseDate(result.checkIn);
        const checkOut = parseDate(result.checkOut);
        if (!isStatus(result.status) || !isRoom(result.room) || !checkIn || !checkOut || checkOut <= checkIn ||
            !positiveInteger(result.total) || typeof result.reference !== 'string' ||
            result.reference.toLowerCase() !== reference.toLowerCase()) {
          throw new Error(fallback);
        }
        if (!active) return;
        setBooking({ status: result.status, room: result.room, checkIn, checkOut, total: result.total, reference: result.reference });
        setError('');
      } catch (error) {
        if (!active) return;
        setBooking(null);
        setError(errorMessage(error, fallback));
      } finally {
        if (active) setChecking(false);
      }
    }

    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt, reference, validReference]);

  const status = booking ? statuses[booking.status] : null;
  let title = 'Checking booking status';
  let description = 'Please wait while we look up the latest payment status.';
  if (!validReference) {
    title = 'Invalid booking link';
    description = 'Open your original booking status link or call Rexon Residency for help.';
  } else if (!checking && status) {
    title = status.title;
    description = status.description;
  } else if (!checking && error) {
    title = 'Booking status unavailable';
    description = error;
  }

  return (
    <section className="booking-card booking-message" aria-labelledby="status-title">
      <div className="booking-status-copy" role="status" aria-atomic="true">
        <h2 id="status-title">{title}</h2>
        <p>{description}</p>
      </div>
      {booking && (
        <dl className="booking-breakdown booking-status-details">
          <div><dt>Room</dt><dd>{rooms[booking.room].label}</dd></div>
          <div><dt>Check-in</dt><dd>{displayDate.format(booking.checkIn)}</dd></div>
          <div><dt>Check-out</dt><dd>{displayDate.format(booking.checkOut)}</dd></div>
          <div><dt>Total (INR)</dt><dd>{currency.format(booking.total)}</dd></div>
          <div><dt>Booking reference</dt><dd>{booking.reference}</dd></div>
        </dl>
      )}
      <div className="actions">
        {(error || status?.retry) && (
          <button className="button button-dark" type="button" disabled={checking} onClick={() => {
            setChecking(true);
            setAttempt((previous) => previous + 1);
          }}>
            Check status again
          </button>
        )}
        <a className="button button-outline" href="/#rooms">Back to rooms</a>
        <a className="button button-outline" href={phoneLink}>Call for help</a>
      </div>
    </section>
  );
}

export default function Booking() {
  const [view, setView] = useState<View>({ kind: 'starting' });

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const reference = query.get('reference');
    if (reference !== null) {
      document.title = 'Booking status · Rexon Residency';
      if (uuid.test(reference)) reserveReference(reference);
      setView({ kind: 'status', reference });
      return;
    }

    let active = true;
    const controller = new AbortController();
    setView({ kind: 'loading' });

    async function openBooking() {
      try {
        const config = await api('/api/booking/config', 'Online booking is unavailable.', controller);
        if (active) setView({ kind: 'form', options: bookingOptions(query, config.enabled === true) });
      } catch {
        // Phone reservations remain available if the booking service cannot be reached.
        if (active) setView({ kind: 'form', options: bookingOptions(query, false) });
      }
    }

    function checkRestoredPage(event: PageTransitionEvent) {
      if (event.persisted && new URLSearchParams(window.location.search).has('reference')) {
        window.location.reload();
      }
    }

    void openBooking();
    window.addEventListener('pageshow', checkRestoredPage);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener('pageshow', checkRestoredPage);
    };
  }, []);

  return (
    <main id="main" className="booking-main content">
      <header className="booking-heading">
        <div>
          <p>Kattappana, Kerala</p>
          <h1>{view.kind === 'status' ? 'Your booking'
            : view.kind === 'form' && !view.options.online ? 'Reserve by phone' : 'Book your stay'}</h1>
        </div>
        {view.kind === 'form' && <a className="booking-return" href="/#rooms">Back to rooms</a>}
      </header>
      {view.kind === 'loading' && (
        <section className="booking-card booking-message" aria-label="Booking availability" role="status">
          <p>Checking online booking availability…</p>
        </section>
      )}
      {view.kind === 'form' && <BookingForm {...view.options} />}
      {view.kind === 'status' && <StatusCard reference={view.reference} />}
      <noscript>
        <section className="booking-card booking-message">
          <h2>Reserve by phone</h2>
          <p>Call Rexon Residency to check room availability and reserve your stay.</p>
          <div className="actions">
            <a className="button button-dark" href={phoneLink}>Call {phone}</a>
            <a className="button button-outline" href="/#rooms">Back to rooms</a>
          </div>
        </section>
      </noscript>
    </main>
  );
}
