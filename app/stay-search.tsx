"use client";

import { useRef, useState } from "react";
import { lastCheckIn, nextDay, parseDate, stayNights, todayInIndia } from "./dates";
import { defaultGuests, guestCounts, guestLabel, parseGuestCount, type GuestCount } from "./guests";
import { rooms } from "./hotel";
import { Icon } from "./icons";

const display = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const heading = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const weekday = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

function Calendar({ from, until, arrival, departure, choose, close }: {
  from: string; until?: string; arrival: string; departure: string; choose: (date: string) => void; close: () => void;
}) {
  const value = until ? departure : arrival;
  const maximum = until ?? lastCheckIn(from);
  const [month, setMonth] = useState(() => parseDate((value >= from ? value : from).slice(0, 7) + "-01")!);
  const year = month.getUTCFullYear();
  const index = month.getUTCMonth();
  const days = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
  const prefix = month.toISOString().slice(0, 7);

  return (
    <div className="calendar">
      <div className="calendar-heading">
        <h2 id="pick-date">{until ? "Check-out" : "Check-in"}</h2>
        <button type="button" autoFocus onClick={close} aria-label="Close calendar"><Icon name="close"/></button>
      </div>
      <div className="month">
        <button type="button" disabled={prefix <= from.slice(0, 7)} aria-label="Previous month"
          onClick={() => setMonth(new Date(Date.UTC(year, index - 1, 1)))}><Icon name="left" size={18}/></button>
        <strong aria-live="polite">{heading.format(month)}</strong>
        <button type="button" disabled={prefix >= maximum.slice(0, 7)} aria-label="Next month"
          onClick={() => setMonth(new Date(Date.UTC(year, index + 1, 1)))}><Icon name="right" size={18}/></button>
      </div>
      <div className="days">
        {weekday.map(day => <span key={day}>{day}</span>)}
        {Array.from({length: month.getUTCDay()}, (_, i) => <i key={i}/>)}
        {Array.from({length: days}, (_, i) => {
          const date = prefix + "-" + String(i + 1).padStart(2, "0");
          return (
            <button key={date} type="button" disabled={date < from || date > maximum}
              aria-pressed={date === arrival || date === departure} aria-label={display.format(parseDate(date)!)}
              aria-description={date === arrival ? "Check-in" : date === departure ? "Check-out" : undefined}
              onClick={() => choose(date)}>{i + 1}</button>
          );
        })}
      </div>
    </div>
  );
}

export default function StaySearch() {
  const [room, setRoom] = useState<keyof typeof rooms>("ac");
  const [guests, setGuests] = useState<GuestCount>(defaultGuests);
  const [arrival, setArrival] = useState("");
  const [departure, setDeparture] = useState("");
  const [picker, setPicker] = useState<"in" | "out" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [today, setToday] = useState(todayInIndia);
  const lastDay = parseDate(arrival || today)!;
  lastDay.setUTCDate(lastDay.getUTCDate() + 365);

  function show(which: "in" | "out") {
    const current = todayInIndia();
    setToday(current);
    setPicker(arrival && arrival < current ? "in" : which);
    dialog.current?.showModal();
  }

  function choose(date: string) {
    // The tab or the picker itself can stay open past midnight at the hotel.
    const current = todayInIndia();
    setToday(current);
    if (picker === "in") {
      if (date < current) return;
      setArrival(date);
      if (!stayNights(date, departure)) {
        setDeparture("");
        setPicker("out");
        return;
      }
    } else {
      if (arrival && arrival < current) {
        setPicker("in");
        return;
      }
      if (date <= current) return;
      if (!arrival) setArrival(current);
      setDeparture(date);
    }
    dialog.current?.close();
  }

  return (
    <form className="stay-search content" method="get" action="/book" aria-label="Plan your stay"
      onSubmit={event => {
        const needsArrival = arrival < todayInIndia();
        if (needsArrival || !stayNights(arrival, departure)) {
          event.preventDefault();
          show(needsArrival ? "in" : "out");
        }
      }}>
      <input type="hidden" name="checkIn" value={arrival}/>
      <input type="hidden" name="checkOut" value={departure}/>
      {(["in", "out"] as const).map(key => {
        const date = parseDate(key === "in" ? arrival : departure);
        return (
          <button key={key} className="search-field" type="button" onClick={() => show(key)} aria-haspopup="dialog">
            <Icon name="calendar" size={26} />
            <span>Check-{key}<small>{date ? display.format(date) : "Select date"}</small></span>
            <Icon name="down" size={17} />
          </button>
        );
      })}
      <label className="search-field">
        <Icon name="bed" size={28} />
        <span>Room type<small>{rooms[room].shortName}</small></span>
        <select name="room" aria-label="Room type" value={room}
          onChange={event => setRoom(event.target.value === "ac" ? "ac" : "non-ac")}>
          {Object.values(rooms).map(option => (
            <option value={option.id} key={option.id}>{option.shortName}</option>
          ))}
        </select>
        <Icon name="down" size={17} />
      </label>
      <label className="search-field">
        <Icon name="guests" size={26} />
        <span>Guests<small>{guestLabel(guests)}</small></span>
        <select name="guests" aria-label="Guests" value={guests}
          onChange={event => setGuests(parseGuestCount(event.target.value) ?? defaultGuests)}>
          {guestCounts.map(count => (
            <option value={count} key={count}>{guestLabel(count)}</option>
          ))}
        </select>
        <Icon name="down" size={17} />
      </label>
      <button className="button button-dark search-submit" type="submit"><Icon name="search" /> Check rates</button>
      <dialog ref={dialog} aria-labelledby="pick-date" onClose={() => setPicker(null)}
        onClick={event => { if (event.currentTarget === event.target) dialog.current?.close(); }}>
        {picker && <Calendar key={picker + today} arrival={arrival} departure={departure}
          from={picker === "in" ? today : nextDay(arrival >= today ? arrival : today)}
          until={picker === "in" ? undefined : lastDay.toISOString().slice(0, 10)}
          choose={choose} close={() => dialog.current?.close()}/>}
      </dialog>
    </form>
  );
}
