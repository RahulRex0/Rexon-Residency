import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'America/Toronto' });

const overview = { rooms: { ac: 2, 'non-ac': 6 }, blocks: [], bookings: [], nextCursor: null };
const block = {
  id: '00000000-0000-4000-8000-000000000001',
  room: 'non-ac', rooms: 2, checkIn: '2096-02-29', checkOut: '2096-03-01', note: 'Repairs',
};
const stay = {
  reference: '00000000-0000-4000-8000-000000000002',
  room: 'ac', guests: 3, guestName: 'Sample Guest', email: 'sample@example.test',
  checkIn: '2096-03-05', checkOut: '2096-03-06', total: 1760, status: 'confirmed',
};

async function openAdmin(page, data = overview) {
  await page.route('**/api/admin/availability', route => route.fulfill({ json: data }));
  await page.goto('/admin');
  await expect(page.getByRole('button', { name: 'Save capacity' })).toBeEnabled();
}

async function enterBlock(page) {
  await page.getByLabel('Room type').selectOption(block.room);
  await page.getByLabel('Rooms to block').fill(String(block.rooms));
  await page.getByLabel('Check-in').fill(block.checkIn);
  await page.getByLabel('Check-out').fill(block.checkOut);
  await page.getByLabel('Staff note').fill('  ' + block.note + '  ');
}

test('staff can recover from an unavailable dashboard without reloading', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/admin/availability', route => route.fulfill(++attempts === 1
    ? { status: 503, json: { error: 'Inventory unavailable' } }
    : { json: overview }));
  await page.goto('/admin');
  await expect(page.getByText('Inventory unavailable')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('input[name=ac]')).toHaveValue('2');
  await expect(page.getByText('No online reservations.')).toBeVisible();
});

test('losing staff access clears guest details and removes controls', async ({ page }) => {
  await openAdmin(page, { ...overview, bookings: [stay] });
  await expect(page.getByText(stay.email)).toBeVisible();
  await expect(page.getByText('3 guests')).toBeVisible();
  await page.route('**/api/admin/availability', route => route.fulfill({ status: 401, json: {} }));
  await page.getByRole('button', { name: 'Refresh availability' }).click();
  await expect(page.getByRole('heading', { name: 'Staff sign-in required' })).toBeFocused();
  await expect(page.getByText(stay.email)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save capacity' })).toHaveCount(0);
});

test('zero capacity pauses a room type and leaves the other unchanged', async ({ page }) => {
  await openAdmin(page);
  const requests = [];
  await page.route('**/api/admin/capacity', route => {
    requests.push([route.request().method(), route.request().postDataJSON()]);
    return route.fulfill({ json: { rooms: { ac: 0, 'non-ac': 6 } } });
  });
  await page.locator('input[name=ac]').fill('0');
  await page.getByRole('button', { name: 'Save capacity' }).click();
  await expect(page.getByText('Online room capacity saved.')).toBeVisible();
  expect(requests).toEqual([['PUT', { ac: 0, 'non-ac': 6 }]]);
  await expect(page.locator('input[name=ac]')).toHaveValue('0');
});

test('room blocks use India dates and allow 1–365 nights across leap day', async ({ page }) => {
  // Still February 28 in UTC, already February 29 in India.
  await page.clock.setFixedTime(new Date('2096-02-28T18:31:00Z'));
  await openAdmin(page);
  const arrival = page.getByLabel('Check-in');
  const departure = page.getByLabel('Check-out');
  await expect(arrival).toHaveAttribute('min', '2096-02-29');
  await arrival.fill('2096-02-29');
  await expect(departure).toHaveAttribute('min', '2096-03-01');
  for (const [day, valid] of [
    ['2096-02-29', false], ['2096-03-01', true], ['2097-02-28', true], ['2097-03-01', false],
  ]) {
    await departure.fill(day);
    expect(await departure.evaluate(input => input.checkValidity()), day).toBe(valid);
  }
});

test('a dashboard left open overnight cannot submit yesterday’s check-in', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2096-02-29T18:29:00Z'));
  await openAdmin(page);
  await enterBlock(page);
  let sent = false;
  await page.route('**/api/admin/blocks', route => {
    sent = true;
    return route.fulfill({ status: 400, json: { error: 'Past check-in' } });
  });
  await page.clock.setFixedTime(new Date('2096-02-29T18:31:00Z'));
  await page.getByRole('button', { name: 'Block rooms' }).click();
  await expect(page.getByText(/That check-in date has passed/)).toBeVisible();
  await expect(page.getByLabel('Check-in')).toHaveAttribute('min', '2096-03-01');
  await expect(page.getByLabel('Staff note')).toHaveValue('  Repairs  ');
  expect(sent).toBe(false);
});

test('room blocks preserve edits on conflict and clear the form after saving', async ({ page }) => {
  await openAdmin(page);
  const requests = [];
  await page.route('**/api/admin/blocks', route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill(requests.length === 1
      ? { status: 409, json: { error: 'Insufficient rooms' } }
      : { status: 201, json: { block } });
  });
  await enterBlock(page);
  const submit = page.getByRole('button', { name: 'Block rooms' });
  await submit.click();
  await expect(page.getByText('Insufficient rooms')).toBeVisible();
  await expect(page.getByLabel('Check-in')).toHaveValue(block.checkIn);
  await expect(page.getByLabel('Rooms to block')).toHaveValue('2');
  await submit.click();
  await expect(page.getByText('Room block added.')).toBeVisible();
  const { id, ...input } = block;
  expect(requests).toEqual([input, input]);
  await expect(page.getByRole('table', { name: 'Room blocks' })).toContainText(block.note);
  await expect(page.getByLabel('Check-in')).toHaveValue('');
  await expect(page.getByLabel('Staff note')).toHaveValue('');
});

test('an uncertain block removal disables writes until staff refresh', async ({ page }) => {
  await openAdmin(page, { ...overview, blocks: [block] });
  await page.route('**/api/admin/blocks/' + block.id, route => route.abort());
  const remove = page.getByRole('button', { name: /Remove block/ });
  await remove.click();
  await expect(page.getByText(/The change could not be verified/)).toBeVisible();
  await expect(remove).toBeDisabled();
  const save = page.getByRole('button', { name: 'Save capacity' });
  await expect(save).toBeDisabled();
  await page.route('**/api/admin/availability', route => route.fulfill({ json: overview }));
  await page.getByRole('button', { name: 'Refresh availability' }).click();
  await expect(page.getByText('No room blocks.')).toBeVisible();
  await expect(save).toBeEnabled();
});

test('staff can retry and append later reservations without losing pending edits', async ({ page }) => {
  const nextCursor = [stay.checkIn, 1, stay.reference].join(',');
  await openAdmin(page, { ...overview, bookings: [stay], nextCursor });
  const later = { ...stay, reference: '00000000-0000-4000-8000-000000000003', guests: null,
    guestName: 'Another Guest', status: 'payment_review' };
  let attempts = 0;
  await page.route('**/api/admin/bookings?after=' + encodeURIComponent(nextCursor), route => route.fulfill(++attempts === 1
    ? { status: 503, json: {} }
    : { json: { bookings: [later], nextCursor: null } }));
  const capacity = page.locator('input[name=ac]');
  await capacity.fill('5');
  const more = page.getByRole('button', { name: 'Show more reservations' });
  await more.click();
  await expect(page.getByText(/Could not load more reservations/)).toBeVisible();
  await more.click();
  await expect(page.getByText('Payment under review')).toBeVisible();
  await expect(page.getByText(stay.reference)).toBeVisible();
  await expect(page.getByText(later.reference)).toBeVisible();
  await expect(page.getByText('3 guests')).toHaveCount(1);
  await expect(more).toHaveCount(0);
  await expect(capacity).toHaveValue('5');
});
