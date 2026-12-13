const indiaDate = new Intl.DateTimeFormat('en-IN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: 'Asia/Kolkata',
});

export function todayInIndia() {
  const parts = Object.fromEntries(indiaDate.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
}

export function parseDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

export function nextDay(value: string) {
  return addDays(value, 1);
}

export function lastCheckIn(today: string) {
  return addDays(today, 1095);
}

function addDays(value: string, days: number) {
  const date = parseDate(value);
  if (!date || !Number.isSafeInteger(days)) return '';
  date.setUTCDate(date.getUTCDate() + days);
  if (date.getUTCFullYear() > 9999) return '';
  return date.toISOString().slice(0, 10);
}

export function stayNights(checkIn: string, checkOut: string) {
  const arrival = parseDate(checkIn);
  const departure = parseDate(checkOut);
  if (!arrival || !departure) return 0;
  const nights = (departure.valueOf() - arrival.valueOf()) / 86_400_000;
  return nights > 0 && nights <= 365 ? nights : 0;
}
