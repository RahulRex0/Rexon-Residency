"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { guestLabel } from "../guests";

const roomLabels = {
  ac: "Deluxe Room (AC)",
  "non-ac": "Deluxe Room (Non-AC)",
};
type RoomType = keyof typeof roomLabels;
type Capacity = Record<RoomType, number>;

const bookingStates = {
  pending: "Payment pending",
  confirmed: "Confirmed",
  payment_review: "Payment under review",
  expired: "Expired",
  cancelled: "Cancelled",
};
type BlockDetails = { room: RoomType; checkIn: string; checkOut: string; rooms: number; note: string };
type Block = BlockDetails & { id: string };
type Booking = {
  reference: string;
  room: RoomType;
  checkIn: string;
  checkOut: string;
  status: string;
  guestName: string;
  guests: number | null;
  email: string;
  total: number;
};
type BookingPage = { bookings: Booking[]; nextCursor: string | null };
type Overview = BookingPage & { rooms: Capacity; blocks: Block[] };
type Gate = { kind: "loading" | "unauthorized" | "forbidden" | "error"; title: string; message: string };
type Feedback = { message: string; failed?: boolean };
type Action = "capacity" | "block" | "remove" | "refresh" | "bookings";

const loadingGate: Gate = {
  kind: "loading",
  title: "Loading availability",
  message: "Checking staff access and loading room availability…",
};
const indiaCalendar = new Intl.DateTimeFormat("en-IN", {
  year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Kolkata",
});
const indiaDate = new Intl.DateTimeFormat("en-IN", {
  day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata",
});
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

class RequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = typeof result?.error === "string"
      ? result.error : "Availability could not be updated.";
    throw new RequestError(message, response.status);
  }
  return result as T;
}

function errorGate(error: unknown): Gate | undefined {
  if (!(error instanceof RequestError)) return;
  if (error.status === 401) {
    return {
      kind: "unauthorized",
      title: "Staff sign-in required",
      message: "Reload the staff page and enter your staff username and password when prompted by your browser.",
    };
  }
  if (error.status === 403) {
    return {
      kind: "forbidden",
      title: "Staff access only",
      message: "Reload the staff page and try again. Contact the site administrator if the problem continues.",
    };
  }
}

function indiaMidnight(day: string) {
  return new Date(`${day}T00:00:00+05:30`);
}

function dayText(day: string) {
  const date = indiaMidnight(day);
  return Number.isNaN(date.getTime()) ? "—" : indiaDate.format(date);
}

function dateInputValue(date: Date) {
  const { year, month, day } = Object.fromEntries(
    indiaCalendar.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return [year, month, day].join("-");
}

function departure(day: string, nights: number) {
  const time = indiaMidnight(day).getTime();
  if (!Number.isNaN(time)) return dateInputValue(new Date(time + nights * 86_400_000));
}

function FeedbackText({ value, refresh = false }: { value?: Feedback; refresh?: boolean }) {
  return (
    <p className={refresh ? "admin-feedback refresh-feedback" : "admin-feedback"}
      data-error={value?.failed ? "" : undefined} role="status">
      {value?.message}
    </p>
  );
}

function Table({ columns, name, children }: { columns: string[]; name: string; children: ReactNode }) {
  return (
    <table className="admin-table" role="table" aria-labelledby={name}>
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((column) => <th key={column} scope="col" role="columnheader">{column}</th>)}
        </tr>
      </thead>
      <tbody role="rowgroup">{children}</tbody>
    </table>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td role="cell">
      <span className="cell-label" aria-hidden="true">{label}</span>
      <span>{children}</span>
    </td>
  );
}

export default function Availability() {
  const [data, setData] = useState<Overview | null>(null);
  const [gate, setGate] = useState<Gate>(loadingGate);
  const [busy, setBusy] = useState(false);
  const [connectionLost, setConnectionLost] = useState(false);
  const [feedback, setFeedback] = useState<Partial<Record<Action, Feedback>>>({});
  const [capacity, setCapacity] = useState({ ac: "", "non-ac": "" });
  const [today, setToday] = useState("");
  const [checkIn, setCheckIn] = useState("");
  const [room, setRoom] = useState<RoomType>("ac");
  const inFlight = useRef(false);
  const accessHeading = useRef<HTMLHeadingElement>(null);
  const blocksHeading = useRef<HTMLHeadingElement>(null);

  const loadAvailability = useCallback(async (refreshing: boolean, signal?: AbortSignal) => {
    if (!signal) {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      if (!refreshing) setGate(loadingGate);
      setFeedback((current) => ({ ...current, refresh: undefined }));
    }

    try {
      const overview = await request<Overview>("/api/admin/availability", { signal });
      if (signal?.aborted) return;
      setData(overview);
      setToday(dateInputValue(new Date()));
      setCapacity({ ac: String(overview.rooms.ac), "non-ac": String(overview.rooms["non-ac"]) });
      setConnectionLost(false);
      if (refreshing) setFeedback({ refresh: { message: "Availability refreshed." } });
    } catch (error) {
      if (signal?.aborted) return;
      const authorization = errorGate(error);
      if (authorization) {
        setData(null);
        setGate(authorization);
      } else if (refreshing) {
        setConnectionLost(true);
        setFeedback((current) => ({ ...current, refresh: {
          message: "Availability could not be refreshed. Try refreshing again before making changes.",
          failed: true,
        } }));
      } else {
        const message = error instanceof RequestError
          ? error.message : "Room availability could not be loaded. Try again when your connection is available.";
        setGate({ kind: "error", title: "Availability unavailable", message });
      }
    } finally {
      if (!signal) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAvailability(false, controller.signal);
    return () => controller.abort();
  }, [loadAvailability]);

  useEffect(() => {
    if (gate.kind === "unauthorized" || gate.kind === "forbidden") accessHeading.current?.focus();
  }, [gate.kind]);

  async function runAction<T>(action: Action, operation: () => Promise<T>, apply: (result: T) => void, success: string) {
    if (!data || inFlight.current || connectionLost) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback((current) => ({ ...current, [action]: undefined }));

    try {
      apply(await operation());
      setFeedback((current) => ({ ...current, [action]: { message: success } }));
    } catch (error) {
      const authorization = errorGate(error);
      if (authorization) {
        setData(null);
        setGate(authorization);
      } else if (action === "bookings") {
        setFeedback((current) => ({ ...current, bookings: {
          message: "Could not load more reservations. Try again.", failed: true,
        } }));
      } else {
        const uncertain = !(error instanceof RequestError) || error.status >= 500 || error.status < 400;
        if (uncertain) setConnectionLost(true);
        const message = uncertain
          ? "The change could not be verified. Refresh availability before trying again."
          : (error as RequestError).message;
        setFeedback((current) => ({ ...current, [action]: { message, failed: true } }));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function saveCapacity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const rooms = { ac: Number(capacity.ac), "non-ac": Number(capacity["non-ac"]) };
    void runAction("capacity", () => request<{ rooms: Capacity }>("/api/admin/capacity", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rooms),
    }), (result) => {
      setData((current) => current && { ...current, rooms: result.rooms });
      setCapacity({ ac: String(result.rooms.ac), "non-ac": String(result.rooms["non-ac"]) });
    }, "Online room capacity saved.");
  }

  function addBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Staff may leave this form open across midnight in India.
    const currentDay = dateInputValue(new Date());
    setToday(currentDay);
    if (checkIn < currentDay) {
      setFeedback((current) => ({ ...current, block: {
        message: "That check-in date has passed. Choose a new date.", failed: true,
      } }));
      return;
    }
    const form = event.currentTarget;
    const fields = new FormData(form);
    const block: BlockDetails = {
      room,
      checkIn: String(fields.get("checkIn")),
      checkOut: String(fields.get("checkOut")),
      rooms: Number(fields.get("rooms")),
      note: String(fields.get("note") || "").trim(),
    };

    void runAction("block", () => request<{ block: Block }>("/api/admin/blocks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(block),
    }), (result) => {
      setData((current) => current && { ...current, blocks: [...current.blocks, result.block] });
      form.reset();
      setCheckIn("");
    }, "Room block added.");
  }

  function removeBlock(id: string) {
    void runAction("remove", () => request<{ removed: true }>("/api/admin/blocks/" + encodeURIComponent(id), {
      method: "DELETE",
    }), () => {
      setData((current) => current && { ...current, blocks: current.blocks.filter((block) => block.id !== id) });
      blocksHeading.current?.focus();
    }, "Room block removed.");
  }

  function loadMoreBookings() {
    const after = data?.nextCursor;
    if (!after) return;
    void runAction("bookings", () => request<BookingPage>("/api/admin/bookings?after=" + encodeURIComponent(after)), (page) => {
      setData((current) => current && {
        ...current, bookings: [...current.bookings, ...page.bookings], nextCursor: page.nextCursor,
      });
    }, "Reservations updated.");
  }

  const disabled = busy || connectionLost;
  const sortedBlocks = data ? [...data.blocks].sort((a, b) => a.checkIn.localeCompare(b.checkIn)) : [];

  return (
    <main className="admin-frame admin-main" id="main">
      <div className="admin-intro">
        <div>
          <h1>Manage availability</h1>
          <p>Set the number of rooms available online, block dates, and review reservations.</p>
        </div>
        {data && (
          <button className="button button-outline" id="refresh" type="button" onClick={() => void loadAvailability(true)} disabled={busy}>
            Refresh availability
          </button>
        )}
      </div>

      <FeedbackText value={feedback.refresh} refresh />

      {!data && (
        <section className="admin-card admin-gate" id="access-panel" aria-labelledby="access-title">
          <h2 id="access-title" ref={accessHeading} tabIndex={-1}>{gate.title}</h2>
          <p role="status">{gate.message}</p>
          {gate.kind === "unauthorized" && (
            <a className="button button-dark" href="/admin">Reload staff page</a>
          )}
          {gate.kind === "error" && (
            <button className="button button-dark" id="retry" type="button" onClick={() => void loadAvailability(false)} disabled={busy}>
              Try again
            </button>
          )}
        </section>
      )}

      <noscript>
        <p className="admin-card admin-gate noscript-note">Enable JavaScript to manage room availability.</p>
      </noscript>

      {data && (
        <>
          <div className="admin-panel-grid">
            <section className="admin-card" aria-labelledby="capacity-title">
              <h2 id="capacity-title">Online room capacity</h2>
              <p className="admin-section-note">Enter the number of rooms of each type that can be booked through this website. Set a room type to zero to pause it.</p>
              <form id="capacity-form" onSubmit={saveCapacity}>
                <fieldset disabled={disabled}>
                  <div className="admin-form-grid">
                    {(Object.keys(roomLabels) as RoomType[]).map((type) => (
                      <label key={type}>{roomLabels[type]}
                        <input name={type} inputMode="numeric" type="number" min="0" step="1" required
                          value={capacity[type]} onChange={(event) => setCapacity({ ...capacity, [type]: event.currentTarget.value })} />
                      </label>
                    ))}
                  </div>
                  <button className="button button-dark" type="submit">Save capacity</button>
                </fieldset>
                <FeedbackText value={feedback.capacity} />
              </form>
            </section>

            <section className="admin-card" aria-labelledby="block-title">
              <h2 id="block-title">Block rooms for a stay</h2>
              <p className="admin-section-note" id="dates-note">Enter India local dates for up to 365 nights. Rooms can be booked again on the check-out date.</p>
              <form id="block-form" onSubmit={addBlock}>
                <fieldset disabled={disabled}>
                  <div className="admin-form-grid">
                    <label>Room type
                      <select name="room" required value={room} onChange={(event) => setRoom(event.currentTarget.value as RoomType)}>
                        {(Object.keys(roomLabels) as RoomType[]).map((type) => (
                          <option key={type} value={type}>{roomLabels[type]}</option>
                        ))}
                      </select>
                    </label>
                    <label>Rooms to block
                      <input name="rooms" inputMode="numeric" type="number" min="1" step="1" defaultValue="1" required />
                    </label>
                    <label>Check-in
                      <input name="checkIn" type="date" min={today || undefined} aria-describedby="dates-note" required
                        value={checkIn} onChange={(event) => setCheckIn(event.currentTarget.value)} />
                    </label>
                    <label>Check-out
                      <input name="checkOut" type="date" min={departure(checkIn || today, 1)}
                        max={checkIn ? departure(checkIn, 365) : undefined} aria-describedby="dates-note" required />
                    </label>
                    <label className="admin-field-wide">Staff note <span>(optional)</span>
                      <input name="note" type="text" maxLength={180} />
                    </label>
                  </div>
                  <button className="button button-dark" type="submit">Block rooms</button>
                </fieldset>
                <FeedbackText value={feedback.block} />
              </form>
            </section>
          </div>

          <section className="admin-card admin-table-card" aria-labelledby="blocks-title">
            <h2 id="blocks-title" ref={blocksHeading} tabIndex={-1}>Room blocks</h2>
            <FeedbackText value={feedback.remove} />
            {sortedBlocks.length === 0 ? (
              <p className="admin-table-empty">No room blocks.</p>
            ) : (
              <Table name="blocks-title" columns={["Room type", "Check-in", "Check-out", "Rooms", "Staff note", "Action"]}>
                {sortedBlocks.map((block) => (
                  <tr key={block.id} role="row">
                    <Cell label="Room type">{roomLabels[block.room]}</Cell>
                    <Cell label="Check-in">{dayText(block.checkIn)}</Cell>
                    <Cell label="Check-out">{dayText(block.checkOut)}</Cell>
                    <Cell label="Rooms">{block.rooms}</Cell>
                    <Cell label="Staff note">{block.note || "—"}</Cell>
                    <Cell label="Action">
                      <button type="button" className="button button-outline remove-block" disabled={disabled}
                        aria-label={`Remove block for ${roomLabels[block.room]}, ${dayText(block.checkIn)} to ${dayText(block.checkOut)}`}
                        onClick={() => removeBlock(block.id)}>
                        Remove
                      </button>
                    </Cell>
                  </tr>
                ))}
              </Table>
            )}
          </section>

          <section className="admin-card admin-table-card" aria-labelledby="bookings-title">
            <h2 id="bookings-title">Reservations</h2>
            {data.bookings.length === 0 ? (
              <p className="admin-table-empty">No online reservations.</p>
            ) : (
              <Table name="bookings-title" columns={["Reference", "Guest", "Room type", "Check-in", "Check-out", "Status", "Total"]}>
                {data.bookings.map((booking) => (
                  <tr key={booking.reference} role="row">
                    <Cell label="Reference">{booking.reference}</Cell>
                    <Cell label="Guest">
                      {booking.guestName}
                      <span className="guest-email">{booking.email}</span>
                    </Cell>
                    <Cell label="Room type">
                      {roomLabels[booking.room]}
                      {booking.guests && <span className="guest-count">{guestLabel(booking.guests)}</span>}
                    </Cell>
                    <Cell label="Check-in">{dayText(booking.checkIn)}</Cell>
                    <Cell label="Check-out">{dayText(booking.checkOut)}</Cell>
                    <Cell label="Status">
                      <span className="admin-status" data-status={booking.status}>
                        {Object.hasOwn(bookingStates, booking.status)
                          ? bookingStates[booking.status as keyof typeof bookingStates] : "Unknown"}
                      </span>
                    </Cell>
                    <Cell label="Total">{Number.isFinite(booking.total) ? rupees.format(booking.total) : "—"}</Cell>
                  </tr>
                ))}
              </Table>
            )}
            {data.nextCursor && (
              <button type="button" className="button button-outline" disabled={disabled} onClick={loadMoreBookings}>
                Show more reservations
              </button>
            )}
            <FeedbackText value={feedback.bookings} />
          </section>
        </>
      )}
    </main>
  );
}
