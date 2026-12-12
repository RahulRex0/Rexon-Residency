"use client";

import { useEffect, useState } from "react";
import { parseDate, stayNights } from "../dates";
import { currency, phoneLink, rooms } from "../hotel";
import { guestLabel, parseGuestCount } from "../guests";
import { Icon } from "../icons";

const directions = "https://www.google.com/maps/dir/?api=1&destination=Rexon+Residency%2C+Kattappana&destination_place_id=ChIJBSAuh-OpBzsRhIKqSvoRWUY";
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The Worker supplies these details only on the verified payment response.
function readConfirmation() {
  const encoded = document.querySelector<HTMLMetaElement>('meta[name="rexon-confirmation"]')?.content;
  if (!encoded) return null;
  try {
    const data: unknown = JSON.parse(decodeURIComponent(encoded));
    if (!data || typeof data !== "object") return null;
    const { status, reference, room, guests, checkIn, checkOut, total } = data as Record<string, unknown>;
    if (status !== "confirmed" || typeof reference !== "string" || !uuid.test(reference) ||
        (room !== "ac" && room !== "non-ac") || typeof total !== "number" ||
        !Number.isSafeInteger(total) || total <= 0 || typeof checkIn !== "string" ||
        typeof checkOut !== "string" || !stayNights(checkIn, checkOut)) return null;
    return { reference, room: rooms[room], guests: parseGuestCount(guests), checkIn, checkOut, total };
  } catch {
    return null;
  }
}

export default function Confirmation() {
  const [stay, setStay] = useState<ReturnType<typeof readConfirmation>>();
  useEffect(() => {
    const details = readConfirmation();
    if (details) document.title = "Booking confirmed · Rexon Residency";
    setStay(details);
  }, []);

  if (stay === undefined) return <p role="status">Loading your stay details…</p>;
  if (!stay) return (
    <>
      <h1>Booking details unavailable</h1>
      <p>Open the link in your booking email or <a href={phoneLink}>call the hotel</a> to check your reservation.</p>
    </>
  );

  const { room, guests, checkIn, checkOut, total, reference } = stay;
  return (
    <>
      <header>
        <p className="confirmation-paid">
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
            <circle cx="12" cy="12" r="10" />
            <path d="m7.5 12 3 3 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Payment received
        </p>
        <h1>Booking confirmed</h1>
        <p>Check your email for the confirmation and keep your booking reference for check-in.</p>
      </header>
      <section className="confirmation-stay" aria-labelledby="room-title">
        <div className="confirmation-photo">
          <img src={`/assets/${room.image}.webp`} alt={room.alt} width={room.width} height={room.height} />
        </div>
        <div className="confirmation-details">
          <h2 id="room-title">{room.label}</h2>
          <dl>
            <div>
              <dt>Check-in</dt>
              <dd><time dateTime={checkIn}>{day.format(parseDate(checkIn)!)}</time></dd>
            </div>
            <div>
              <dt>Check-out</dt>
              <dd><time dateTime={checkOut}>{day.format(parseDate(checkOut)!)}</time></dd>
            </div>
            {guests && <div><dt>Occupancy</dt><dd>{guestLabel(guests)}</dd></div>}
            <div className="confirmation-reference">
              <dt>Booking reference</dt>
              <dd>{reference}</dd>
            </div>
            <div className="confirmation-total">
              <dt>Amount paid <small>Taxes included</small></dt>
              <dd>{currency.format(total)}</dd>
            </div>
          </dl>
        </div>
      </section>
      <div className="actions">
        <a className="button button-dark" href={directions} target="_blank" rel="noopener noreferrer">
          <Icon name="pin" size={18} /> Get directions
        </a>
        <a className="button button-outline" href={phoneLink}><Icon name="phone" size={17} /> Call hotel</a>
        <a className="confirmation-link" href={"/book?reference=" + reference}>View booking status</a>
      </div>
    </>
  );
}
