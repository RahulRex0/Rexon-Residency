export const guestCounts = [1, 2, 3] as const;
export type GuestCount = (typeof guestCounts)[number];
export const defaultGuests = 2;

export function parseGuestCount(value: unknown): GuestCount | null {
  return guestCounts.find(count => value === count || value === String(count)) ?? null;
}

export function guestLabel(guests: number) {
  return guests === 1 ? '1 guest' : `${guests} guests`;
}
