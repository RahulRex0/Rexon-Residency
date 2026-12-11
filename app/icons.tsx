const paths = {
  right: "M3 12h18m-7-7 7 7-7 7",
  left: "M21 12H3m7-7-7 7 7 7",
  external: "M5 19 19 5M6 5h13v13",
  down: "m6 9 6 6 6-6",
  close: "m5 5 14 14M19 5 5 19",
  menu: "M2 7h20M2 16h20",
  phone: "M21 16.7v3a2 2 0 0 1-2.2 2A18.7 18.7 0 0 1 2.3 5.2a2 2 0 0 1 2-2.2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.6a2 2 0 0 1-.45 2.1l-1.3 1.3a15 15 0 0 0 5.1 5.1l1.3-1.3a2 2 0 0 1 2.1-.45c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.55 1.95Z",
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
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

export function Brand() {
  return (
    <a className="brand" href="/" aria-label="Rexon Residency home">
      <svg width="58" height="46" viewBox="0 0 60 46" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 33 21 15l22 22M15 21l7 3 2-5M28 21l8-8 22 21M31 18l6 3 3-4M32 25l5-4M12 33l9-9 10 10M41 26l11 10" />
        <path d="M5 37q13-6 26 0t22 0M13 40q7-2.6 16 1t15 1M25 16a7 7 0 0 1 12-7M30 1v3m-8 0 2 2m-7 3 3 1m18-6-2 2m7 3-3 1" />
      </svg>
      <span>Rexon<small>Residency</small></span>
    </a>
  );
}
