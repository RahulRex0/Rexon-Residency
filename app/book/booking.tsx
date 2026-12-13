'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { currency, phone, phoneLink, rooms } from '../hotel';
import { defaultGuests, guestCounts, guestLabel, parseGuestCount, type GuestCount } from '../guests';
import { Icon } from '../icons';
import { RoomFeatures } from '../room-features';
import { lastCheckIn, nextDay, parseDate, stayNights, todayInIndia } from '../dates';

type Room = keyof typeof rooms;
type Stay = { room: Room; guests: GuestCount | null; checkIn: string; checkOut: string };
type Quote = { stay: Stay; nights: number; total: number };
type BookingOptions = {
  initialStay: Stay;
  online: boolean;
  turnstileSiteKey: string | null;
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
const stayDates = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Payment = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};

type RazorpayCheckout = new (options: {
  key: string;
  order_id: string;
  amount: number;
  currency: 'INR';
  name: string;
  description: string;
  prefill: { name: string; email: string };
  theme: { color: string };
  timeout: number;
  retry: { enabled: boolean };
  modal: { ondismiss: () => void };
  handler: (payment: Payment) => void;
}) => {
  on(event: 'payment.failed', handler: () => void): void;
  open(): void;
};

type TurnstileApi = {
  render(container: HTMLElement, options: {
    sitekey: string;
    action: 'booking';
    appearance: 'interaction-only';
    callback(token: string): void;
    'expired-callback'(): void;
    'error-callback'(): void;
  }): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

type ProviderWindow = Window & { Razorpay?: RazorpayCheckout; turnstile?: TurnstileApi };
let turnstileLoader: Promise<TurnstileApi> | null = null;

// Load the payment provider only when the guest chooses to pay, before holding a room.
function loadRazorpay(): Promise<RazorpayCheckout> {
  const checkoutWindow = window as ProviderWindow;
  if (checkoutWindow.Razorpay) return Promise.resolve(checkoutWindow.Razorpay);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error('Razorpay could not load. Please try again or call us to book.'));
    }
    const timer = window.setTimeout(fail, 12000);
    script.onload = () => {
      window.clearTimeout(timer);
      if (checkoutWindow.Razorpay) resolve(checkoutWindow.Razorpay);
      else fail();
    };
    script.onerror = fail;
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    document.head.appendChild(script);
  });
}

function loadTurnstile(): Promise<TurnstileApi> {
  const providerWindow = window as ProviderWindow;
  if (providerWindow.turnstile) return Promise.resolve(providerWindow.turnstile);
  if (turnstileLoader) return turnstileLoader;
  turnstileLoader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    function fail() {
      script.remove();
      turnstileLoader = null;
      reject(new Error('Verification could not load. Please retry or call us to book.'));
    }
    script.onload = () => providerWindow.turnstile ? resolve(providerWindow.turnstile) : fail();
    script.onerror = fail;
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  });
  return turnstileLoader;
}

function isRoom(room: unknown): room is Room {
  return room === 'ac' || room === 'non-ac';
}

function bookingOptions(query: URLSearchParams, turnstileSiteKey: string | null): BookingOptions {
  const online = turnstileSiteKey !== null;
  const room = query.get('room');
  const counts = query.getAll('guests');
  const guests = counts.length === 0 ? defaultGuests : counts.length === 1 ? parseGuestCount(counts[0]) : null;
  const arrival = query.get('checkIn');
  const departure = query.get('checkOut');
  const today = todayInIndia();
  const lastArrival = lastCheckIn(today);
  const checkIn = arrival && arrival >= today && arrival <= lastArrival && nextDay(arrival) ? arrival : today;
  const checkOut = arrival === checkIn && departure && stayNights(checkIn, departure) ? departure : nextDay(checkIn);
  const suppliedDates = arrival !== null || departure !== null;
  const adjusted = (room !== null && !isRoom(room)) ||
    (suppliedDates && (arrival !== checkIn || departure !== checkOut));
  return {
    initialStay: { room: isRoom(room) ? room : 'ac', guests, checkIn, checkOut },
    online,
    turnstileSiteKey,
    autoCheck: online && suppliedDates && !adjusted && guests !== null,
    adjusted,
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly data: Record<string, unknown>) {
    super(message);
  }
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
    if (!response.ok) {
      throw new ApiError(typeof result.error === 'string' && result.error ? result.error : fallback, response.status, result);
    }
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

// Carry the checkout key across the UPI handoff in this tab only. A guest with
// storage disabled can still see and revisit the normal booking status.
function checkoutKey(reference: string, update?: string | null) {
  try {
    const name = 'rexon-checkout/' + reference;
    if (update === null) sessionStorage.removeItem(name);
    else if (update) sessionStorage.setItem(name, update);
    else if (navigator.cookieEnabled) return sessionStorage.getItem(name);
  } catch {
    // Storage may be unavailable in a private browser.
  }
  return null;
}

type Availability =
  | { kind: 'idle' }
  | { kind: 'checking' | 'unavailable' | 'error'; message: string }
  | { kind: 'available'; quote: Quote; message: string };

function BookingForm({ initialStay, online, turnstileSiteKey, autoCheck, adjusted }: BookingOptions) {
  const [stay, setStay] = useState(initialStay);
  const [availability, setAvailability] = useState<Availability>({ kind: 'idle' });
  const [submitting, setSubmitting] = useState<'opening' | 'verifying' | null>(null);
  const [checkoutError, setCheckoutError] = useState('');
  const [pendingReference, setPendingReference] = useState('');
  const checkInField = useRef<HTMLInputElement>(null);
  const checkOutField = useRef<HTMLInputElement>(null);
  const guestName = useRef<HTMLInputElement>(null);
  const guestEmail = useRef<HTMLInputElement>(null);
  const availabilityRequest = useRef<AbortController | null>(null);
  const checkoutRequest = useRef<AbortController | null>(null);
  const checkouts = useRef(new Map<string, { key: string; reference?: string }>());
  const turnstileContainer = useRef<HTMLDivElement>(null);
  const turnstileWidget = useRef<string | null>(null);
  const challengeToken = useRef('');
  const minimum = todayInIndia();
  const maximum = lastCheckIn(minimum);
  const selected = rooms[stay.room];
  const nights = stay.checkIn >= minimum ? stayNights(stay.checkIn, stay.checkOut) : 0;
  const quote = availability.kind === 'available' ? availability.quote : null;
  const checking = availability.kind === 'checking';

  useEffect(() => {
    if (autoCheck) void checkAvailability(initialStay);
    return () => {
      availabilityRequest.current?.abort();
      checkoutRequest.current?.abort();
      availabilityRequest.current = null;
      checkoutRequest.current = null;
    };
  }, [autoCheck, initialStay]);

  useEffect(() => {
    if (!online || !turnstileSiteKey || !quote) return;
    let active = true;
    void loadTurnstile().then((turnstile) => {
      if (!active || !turnstileContainer.current || turnstileWidget.current) return;
      turnstileWidget.current = turnstile.render(turnstileContainer.current, {
        sitekey: turnstileSiteKey,
        action: 'booking',
        appearance: 'interaction-only',
        callback: (token) => { if (active) challengeToken.current = token; },
        'expired-callback': () => { if (active) challengeToken.current = ''; },
        'error-callback': () => {
          if (!active) return;
          challengeToken.current = '';
          setCheckoutError('Verification could not finish. Please retry or call us to book.');
        },
      });
    }).catch(() => {
      if (active) {
        setAvailability({ kind: 'error', message: 'Verification could not load. Check availability again or call us to book.' });
      }
    });
    return () => {
      active = false;
      const widget = turnstileWidget.current;
      const turnstile = (window as ProviderWindow).turnstile;
      if (widget && turnstile) turnstile.remove(widget);
      turnstileWidget.current = null;
      challengeToken.current = '';
    };
  }, [online, turnstileSiteKey, quote]);

  function resetChallenge() {
    challengeToken.current = '';
    const widget = turnstileWidget.current;
    const turnstile = (window as ProviderWindow).turnstile;
    if (widget && turnstile) turnstile.reset(widget);
  }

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
    if (nextStay.guests !== null) url.searchParams.set('guests', String(nextStay.guests));
    // Only explicit, valid dates should trigger an availability check on reload.
    const datesChanged = nextStay.checkIn !== stay.checkIn || nextStay.checkOut !== stay.checkOut;
    if (datesChanged && nextStay.checkIn >= minimum && nextStay.checkIn <= maximum &&
        stayNights(nextStay.checkIn, nextStay.checkOut)) {
      url.searchParams.set('checkIn', nextStay.checkIn);
      url.searchParams.set('checkOut', nextStay.checkOut);
    } else if (datesChanged) {
      url.searchParams.delete('checkIn');
      url.searchParams.delete('checkOut');
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
    if (nextStay.guests !== stay.guests && (quote || checking)) void checkAvailability(nextStay);
  }

  function validateDates(form: HTMLFormElement) {
    const badArrival = !parseDate(stay.checkIn) || stay.checkIn < todayInIndia() || stay.checkIn > maximum;
    const badDeparture = !stayNights(stay.checkIn, stay.checkOut);
    checkInField.current?.setCustomValidity(badArrival ? 'Choose a check-in date within the next three years.' : '');
    checkOutField.current?.setCustomValidity(badDeparture ? 'Choose a stay of 1 to 365 nights.' : '');
    return form.reportValidity();
  }

  async function checkAvailability(requestedStay: Stay) {
    if (requestedStay.guests === null) return;
    const controller = new AbortController();
    availabilityRequest.current = controller;
    setCheckoutError('');
    setAvailability({ kind: 'checking', message: 'Checking availability for your dates…' });

    const fallback = 'Availability could not be checked. Try again or call Rexon Residency.';
    try {
      const query = new URLSearchParams({ ...requestedStay, guests: String(requestedStay.guests) });
      const result = await api('/api/booking/availability?' + query, fallback, controller);
      if (availabilityRequest.current !== controller) return;
      if (result.available === false) {
        setAvailability({
          kind: 'unavailable',
          message: 'This room is unavailable for those dates. Try different dates or a different room.',
        });
        return;
      }
      if (result.available !== true || !positiveInteger(result.nights) || !positiveInteger(result.total) ||
          result.nights !== stayNights(requestedStay.checkIn, requestedStay.checkOut)) {
        throw new Error(fallback);
      }
      setAvailability({
        kind: 'available',
        quote: { stay: requestedStay, nights: result.nights, total: result.total },
        message: `Room available for ${guestLabel(requestedStay.guests)} · ${currency.format(result.total)} total, taxes included.`,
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
    const { guests } = currentQuote.stay;
    if (guests === null) return;
    const name = guestName.current?.value.trim();
    const email = guestEmail.current?.value.trim().toLowerCase();
    if (!name) {
      guestName.current?.setCustomValidity('Enter your full name.');
      guestName.current?.reportValidity();
      return;
    }
    if (!email) return;

    const details = { ...currentQuote.stay, expectedTotal: currentQuote.total, guestName: name, email };
    const bookingIdentity = JSON.stringify(details);
    const previousPage = window.location.href;
    const previousCheckout = checkouts.current.get(bookingIdentity);
    const challenge = previousCheckout?.reference ? undefined : challengeToken.current;
    if (!previousCheckout?.reference && !challenge) {
      setCheckoutError('Complete the verification before starting checkout.');
      return;
    }
    const body = JSON.stringify({ ...details, ...(challenge && { challengeToken: challenge }) });
    const controller = new AbortController();
    checkoutRequest.current = controller;
    setSubmitting('opening');
    setCheckoutError('');
    setPendingReference(previousCheckout?.reference ?? '');
    const fallback = 'Checkout could not be opened. Try again or call Rexon Residency.';
    try {
      const Razorpay = await loadRazorpay();
      if (checkoutRequest.current !== controller) return;
      // A retry, even after editing and restoring the form, must use the same order.
      const key = previousCheckout?.key ?? crypto.randomUUID();
      if (!previousCheckout) checkouts.current.set(bookingIdentity, { key });
      const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key };
      const result = await api('/api/bookings', fallback, controller, { method: 'POST', headers, body });
      if (checkoutRequest.current !== controller) return;
      const { reference, orderId, keyId, amount, holdUntil } = result;
      if (typeof reference !== 'string' || !uuid.test(reference) ||
          typeof orderId !== 'string' || !/^order_[a-z0-9]+$/i.test(orderId) ||
          typeof keyId !== 'string' || !/^rzp_(test|live)_[a-z0-9]+$/i.test(keyId) ||
          result.currency !== 'INR' || amount !== currentQuote.total * 100 || !positiveInteger(holdUntil)) {
        throw new Error(fallback);
      }
      checkouts.current.set(bookingIdentity, { key, reference });
      setPendingReference(reference);
      const timeout = holdUntil - Math.ceil(Date.now() / 1000);
      if (timeout <= 0) throw new Error('The room hold has ended. Check your booking status before trying again.');
      // A reload during a UPI app handoff should show this booking's status.
      checkoutKey(reference, key);
      reserveReference(reference);
      const payment = await new Promise<Payment>((resolve, reject) => {
        const checkout = new Razorpay({
          key: keyId,
          order_id: orderId,
          amount,
          currency: 'INR',
          name: 'Rexon Residency',
          description: `${selected.label} · ${guestLabel(guests)} · ${stay.checkIn} to ${stay.checkOut}`,
          prefill: { name, email },
          theme: { color: '#a51722' },
          timeout,
          retry: { enabled: false },
          modal: { ondismiss: () => reject(new Error('Checkout closed. If you tried to pay, check your booking status before retrying.')) },
          handler: resolve,
        });
        checkout.on('payment.failed', () => reject(new Error('Payment failed. Check your booking status before retrying.')));
        checkout.open();
      });

      if (checkoutRequest.current !== controller) return;
      setSubmitting('verifying');
      // The signed response is only for the server. A lost response can still
      // be reconciled through the webhook and the booking status page.
      if (payment?.razorpay_order_id === orderId) {
        const { razorpay_payment_id, razorpay_order_id, razorpay_signature } = payment;
        await api('/api/booking/verify', 'Checking payment status…', controller, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference, razorpay_payment_id, razorpay_order_id, razorpay_signature }),
        }).catch(() => null);
      }
      window.location.replace('/book?reference=' + reference);
    } catch (error) {
      if (checkoutRequest.current === controller) {
        resetChallenge();
        if (window.location.href !== previousPage) window.history.replaceState(window.history.state, '', previousPage);
        // Only a definitive server response can retire this key. A timeout or a
        // closed checkout can still be followed by a successful payment.
        const reference = error instanceof ApiError ? error.data.reference : undefined;
        if (error instanceof ApiError && error.status === 409 && error.data.code === 'check_booking' &&
            typeof reference === 'string' && uuid.test(reference) &&
            (!previousCheckout?.reference || previousCheckout.reference === reference)) {
          window.location.replace('/book?reference=' + reference);
          return;
        }
        if (error instanceof ApiError && error.status === 409 && error.data.code === 'checkout_expired' &&
            typeof reference === 'string' && uuid.test(reference) &&
            (!previousCheckout?.reference || previousCheckout.reference === reference)) {
          checkouts.current.delete(bookingIdentity);
          setPendingReference(reference);
          setAvailability({ kind: 'idle' });
          setCheckoutError('Your room hold expired. If you were charged or payment is pending, call us before paying again. Otherwise, check availability again.');
        } else if (error instanceof ApiError && error.status === 503 && error.data.code === 'checkout_rejected' &&
                   !previousCheckout?.reference) {
          checkouts.current.delete(bookingIdentity);
          setAvailability({ kind: 'idle' });
          setCheckoutError('Razorpay couldn’t start checkout. Check availability again to retry or call us to book.');
        } else {
          // A changed rate or sold-out room invalidates this quote. Keep any
          // existing checkout key in case the same stay becomes available again.
          if (error instanceof ApiError && error.status === 409 && !error.data.code) {
            setAvailability({ kind: 'idle' });
          }
          setCheckoutError(errorMessage(error, fallback));
        }
        setSubmitting(null);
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
      <div className="room-fields">
        <div className="booking-field">
          <label htmlFor="room">Room type</label>
          <select id="room" name="room" value={stay.room} required onChange={(event) => {
            const room = event.currentTarget.value;
            if (isRoom(room)) changeStay({ ...stay, room });
          }}>
            <option value="ac">{rooms.ac.label}</option>
            <option value="non-ac">{rooms['non-ac'].label}</option>
          </select>
        </div>
        <div className="booking-field">
          <label htmlFor="guests">Guests</label>
          <select id="guests" name="guests" value={stay.guests ?? ''} required
            aria-describedby={stay.guests === null ? 'guests-note' : undefined}
            onChange={(event) => changeStay({ ...stay, guests: parseGuestCount(event.currentTarget.value) })}>
            {stay.guests === null && <option disabled value="">Select</option>}
            {guestCounts.map(count => <option key={count} value={count}>{guestLabel(count)}</option>)}
          </select>
        </div>
      </div>
      {stay.guests === null && <p id="guests-note" className="booking-note">Choose 1 to 3 guests per room.</p>}
      <RoomFeatures />
      <div className="date-fields">
        <div className="booking-field">
          <label htmlFor="check-in">Check-in</label>
          <input ref={checkInField} id="check-in" name="checkIn" type="date" value={stay.checkIn} min={minimum} max={maximum}
            required aria-describedby="date-note"
            onChange={(event) => {
              const checkIn = event.currentTarget.value;
              const checkOut = checkIn && checkIn >= minimum && checkIn <= maximum && stay.checkOut <= checkIn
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
            ? 'Choose 1 to 365 nights, starting within the next three years.'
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
              Estimated total{stay.guests && ` · ${guestLabel(stay.guests)}`}{nights > 0 && ` · ${nights} ${nights === 1 ? 'night' : 'nights'}`}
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
        <fieldset disabled={!!submitting}>
          <legend>Plan your stay</legend>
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

        <fieldset className="guest-fields" hidden={!quote} disabled={!quote || !!submitting}>
          <legend>Your details</legend>
          <div className="booking-field">
            <label htmlFor="guest-name">Full name</label>
            <input ref={guestName} id="guest-name" name="guestName" autoComplete="name" maxLength={100} required
              onInput={(event) => event.currentTarget.setCustomValidity('')} />
          </div>
          <div className="booking-field">
            <label htmlFor="guest-email">Email address</label>
            <input ref={guestEmail} id="guest-email" name="email" type="email" autoComplete="email" maxLength={254} required />
          </div>
          <div ref={turnstileContainer} className="booking-challenge" aria-label="Checkout verification" />
          <p className="booking-note">We’ll email your booking confirmation once we verify your payment.</p>
          <button className="button button-dark booking-submit" type="submit" disabled={!!submitting}>
            {submitting === 'verifying' ? 'Verifying payment…' : submitting ? 'Opening Razorpay…'
              : `Pay ${quote ? currency.format(quote.total) : ''} with Razorpay`}
          </button>
        </fieldset>
        <p className="booking-feedback" role="status" aria-atomic="true" data-error={checkoutError ? '' : undefined}>
          {checkoutError}
        </p>
        {checkoutError && pendingReference && (
          <a className="booking-return" href={'/book?reference=' + pendingReference}>Check booking status</a>
        )}
        <p className="booking-note booking-feedback">Need help? <a href={phoneLink}>Call {phone}</a></p>
      </form>

      <aside className="booking-card booking-summary" aria-labelledby="summary-title">
        <div className="booking-room-photo">
          <img src={`/assets/${selected.image}.webp`} width={selected.width} height={selected.height} alt={selected.alt} />
        </div>
        <div className="booking-summary-body">
          <h2 id="summary-title">Your stay</h2>
          <p>{selected.label}</p>
          <dl className="booking-breakdown">
            {nights > 0 && <div><dt>Dates</dt><dd>{stayDates.formatRange(parseDate(stay.checkIn)!, parseDate(stay.checkOut)!)}</dd></div>}
            {stay.guests && <div><dt>Occupancy</dt><dd aria-live="polite">{guestLabel(stay.guests)}</dd></div>}
            <div><dt>Nightly rate<small className="tax-note">Taxes included</small></dt><dd>{currency.format(quote ? quote.total / quote.nights : selected.rate)}</dd></div>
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
    description: 'We verified your payment. Look for your confirmation by email and keep your booking reference for check-in.',
    retry: false,
  },
  pending: {
    title: 'Payment pending',
    description: 'We’re waiting for payment confirmation. If you’ve already paid, please wait before trying again.',
    retry: true,
  },
  expired: {
    title: 'Booking hold expired',
    description: 'If you were charged or payment is pending, call us before paying again. Otherwise, you can check availability again.',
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
type BookingDetails = { status: Status; room: Room; guests: GuestCount | null; checkIn: Date; checkOut: Date; total: number; reference: string };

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
    let timer: number | undefined;
    let retries = 0;
    const fallback = 'Booking status could not be checked. Try again or call for help.';

    async function load() {
      try {
        const query = new URLSearchParams({ reference });
        const key = checkoutKey(reference);
        const result = await api('/api/booking/status?' + query, fallback, controller,
          key ? { headers: { 'Idempotency-Key': key } } : undefined);
        if (!isStatus(result.status) || !isRoom(result.room) ||
            typeof result.checkIn !== 'string' || typeof result.checkOut !== 'string' || !stayNights(result.checkIn, result.checkOut) ||
            !positiveInteger(result.total) || typeof result.reference !== 'string' ||
            result.reference.toLowerCase() !== reference.toLowerCase()) {
          throw new Error(fallback);
        }
        if (!active) return;
        if (key && result.status !== 'pending') {
          checkoutKey(reference, null);
          if (result.status === 'confirmed' && result.showConfirmation === true) {
            window.location.replace('/booking-confirmed');
            return;
          }
        }
        setBooking({
          status: result.status, room: result.room, guests: parseGuestCount(result.guests),
          checkIn: parseDate(result.checkIn)!, checkOut: parseDate(result.checkOut)!, total: result.total, reference: result.reference,
        });
        setError('');
        if (result.status === 'pending' && retries < 5) {
          timer = window.setTimeout(load, 3000 + 1000 * retries++);
        }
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
      window.clearTimeout(timer);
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
          {booking.guests && <div><dt>Occupancy</dt><dd>{guestLabel(booking.guests)}</dd></div>}
          <div><dt>Check-in</dt><dd>{displayDate.format(booking.checkIn)}</dd></div>
          <div><dt>Check-out</dt><dd>{displayDate.format(booking.checkOut)}</dd></div>
          <div><dt>Total (INR)</dt><dd>{currency.format(booking.total)}</dd></div>
          <div><dt>Booking reference</dt><dd>{booking.reference}</dd></div>
        </dl>
      )}
      <div className="actions">
        {booking?.status === 'expired' && (
          <a className="button button-dark" href={'/book?' + new URLSearchParams({
            room: booking.room,
            ...(booking.guests && { guests: String(booking.guests) }),
            checkIn: booking.checkIn.toISOString().slice(0, 10),
            checkOut: booking.checkOut.toISOString().slice(0, 10),
          })}>Check availability again</a>
        )}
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
    const reference = query.get('reference')?.toLowerCase();
    if (reference !== undefined) {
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
        const siteKey = config.enabled === true && typeof config.turnstileSiteKey === 'string' &&
          config.turnstileSiteKey.length > 0 && config.turnstileSiteKey.length <= 100
          ? config.turnstileSiteKey : null;
        if (active) setView({ kind: 'form', options: bookingOptions(query, siteKey) });
      } catch {
        // Phone reservations remain available if the booking service cannot be reached.
        if (active) setView({ kind: 'form', options: bookingOptions(query, null) });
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
