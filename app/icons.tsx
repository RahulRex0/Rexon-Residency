const paths = {
  guests: "M15 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM6.5 20v-2a5.5 5.5 0 0 1 11 0v2M7 9a2.25 2.25 0 1 1-4.5 0A2.25 2.25 0 1 1 7 9Zm14.5 0A2.25 2.25 0 1 1 17 9a2.25 2.25 0 1 1 4.5 0ZM1 19v-1.5a3.8 3.8 0 0 1 4-3.8m14 0a3.8 3.8 0 0 1 4 3.8V19",
  right: "m9 5 7 7-7 7",
  left: "m15 5-7 7 7 7",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5.5 5.5",
  down: "m6 9 6 6 6-6",
  close: "m5 5 14 14M19 5 5 19",
  menu: "M2 7h20M2 16h20",
  phone: "M21 16.7v3a2 2 0 0 1-2.2 2A18.7 18.7 0 0 1 2.3 5.2a2 2 0 0 1 2-2.2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.6a2 2 0 0 1-.45 2.1l-1.3 1.3a15 15 0 0 0 5.1 5.1l1.3-1.3a2 2 0 0 1 2.1-.45c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.55 1.95Z",
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  route: "M8 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm13 14a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM8 5h9.5a3.5 3.5 0 0 1 0 7h-11a3.5 3.5 0 0 0 0 7H16",
  calendar: "M5 4.5h14a2 2 0 0 1 2 2V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2ZM8 2v5m8-5v5M3 10h18m-13 4h.1m3.9 0h.1m3.9 0h.1M8 17.5h.1m3.9 0h.1",
  bed: "M2 20v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6M2 17h20M4 12V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6M7 12V9a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3-3a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v3",
  gallery: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM2.5 18l5.4-5.4 3.5 3.5 5.8-6 4.8 4.8M11.4 16.1l2.5 2.5M10 8.7a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 1 1 3.2 0Z",
  wifi: "M1 8a17 17 0 0 1 22 0M4.5 12a12 12 0 0 1 15 0M8 16a6 6 0 0 1 8 0m-3.3 3.5a.7.7 0 1 1-1.4 0 .7.7 0 0 1 1.4 0",
  car: "M2 10 4 11l2-5.5A2 2 0 0 1 8 4h8a2 2 0 0 1 2 1.5L20 11l2-1M4 11h16l2 3v5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-1H6v1a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5l2-3Zm1 3 2 1m12-1-2 1",
  service: "M1 17h22M3 20h18M3 17a9 9 0 1 1 18 0M12 8V5m-2 0h4m-7 9q1-2 3-2.5",
  shower: "M3 22V6a4 4 0 0 1 8 0m-3 6a5 5 0 0 1 10 0H8Zm2 3-.5 1m4-1v1m4-1 .5 1m-9 3-.5 1m5-1v1m5-1 .5 1M11 6l1 1",
};

export function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <span className="rexon">Rexon</span>{" "}
      <span className="residency">Residency</span>
    </span>
  );
}

export function Brand() {
  return (
    <a className="brand" href="/" aria-label="Rexon Residency home">
      <img className="brand-symbol" src="/assets/rexon-symbol.svg" width="34" height="40" alt="" />
      <Wordmark />
    </a>
  );
}
