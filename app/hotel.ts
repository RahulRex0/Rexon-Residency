export const phone = "+91 85939 96047";
export const phoneLink = `tel:${phone.replaceAll(" ", "")}`;

export const rooms = {
  ac: {
    id: "ac",
    label: "Deluxe AC Room",
    shortName: "Deluxe AC",
    image: "room-bright",
    width: 1400,
    height: 933,
    alt: "Deluxe AC room with a king-size bed and orange curtains",
    description: "Air conditioning, a flat-screen TV and a private shower.",
    rate: 1760,
  },
  "non-ac": {
    id: "non-ac",
    label: "Deluxe Non-AC Room",
    shortName: "Deluxe Non-AC",
    image: "room-red",
    width: 1280,
    height: 960,
    alt: "Deluxe non-AC room with a king-size bed, red wall and ceiling fan",
    description: "A ceiling fan, a flat-screen TV and a private shower.",
    rate: 1260,
  },
} as const;

export const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
