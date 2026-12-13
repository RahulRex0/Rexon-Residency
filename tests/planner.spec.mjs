import { test, expect } from '@playwright/test';

// The browser is still on 28 February when the property reaches leap day.
test.use({ timezoneId: 'America/Toronto', reducedMotion: 'reduce' });

const beforeMidnight = '2028-02-28T18:29:00Z';
const afterMidnight = '2028-02-28T18:31:00Z';
const button = (page, name) => page.getByRole('button', { name });
const day = (page, name) => page.getByRole('dialog').getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(beforeMidnight);
  await page.route('https://www.google.com/**', route => route.abort());
  await page.route('**/api/booking/config', route => route.fulfill({ json: { enabled: false } }));
  await page.goto('/');
  // The gallery button appears once React has attached its event handlers.
  await expect(button(page, 'View all 9 photos')).toBeVisible();
});

test('Check rates asks for both dates and carries the leap-day stay and selections to booking', async ({ page }) => {
  await button(page, 'Check rates').click();
  await expect(dialog(page, 'Check-in')).toBeVisible();
  await expect(button(page, 'Previous month')).toBeDisabled();
  await expect(day(page, '27 Feb 2028')).toBeDisabled();
  await day(page, '28 Feb 2028').click();
  await expect(dialog(page, 'Check-out')).toBeVisible();
  await expect(day(page, '28 Feb 2028')).toBeDisabled();
  await day(page, '29 Feb 2028').click();
  await page.getByLabel('Room type').selectOption('non-ac');
  await page.getByLabel('Guests').selectOption('3');
  await button(page, 'Check rates').click();
  await expect(page.getByLabel('Check-in')).toHaveValue('2028-02-28');
  await expect(page.getByLabel('Check-out')).toHaveValue('2028-02-29');
  await expect(page.getByLabel('Room type')).toHaveValue('non-ac');
  await expect(page.getByLabel('Guests')).toHaveValue('3');
});

test('check-out first starts on the hotel’s current day, including across a month boundary', async ({ page }) => {
  await page.clock.setFixedTime(afterMidnight);
  await button(page, 'Check-out').click();
  await expect(button(page, 'Previous month')).toBeDisabled();
  await day(page, '1 Mar 2028').click();
  await expect(button(page, /Check-in.*29 Feb 2028/)).toBeVisible();
  await button(page, 'Check rates').click();
  await expect(page.getByLabel('Check-in')).toHaveValue('2028-02-29');
  await expect(page.getByLabel('Check-out')).toHaveValue('2028-03-01');
  await expect(page.getByLabel('Guests')).toHaveValue('2');
});

test('moving check-in to the old check-out clears it and asks for a later departure', async ({ page }) => {
  await button(page, 'Check-in').click();
  await day(page, '28 Feb 2028').click();
  await day(page, '29 Feb 2028').click();
  await button(page, 'Check-in').click();
  await day(page, '29 Feb 2028').click();
  await expect(dialog(page, 'Check-out')).toBeVisible();
  await day(page, '1 Mar 2028').click();
  await expect(button(page, /Check-out.*1 Mar 2028/)).toBeVisible();
});

test('the planner and booking form agree on the last possible arrival', async ({ page }) => {
  await button(page, 'Check-in').click();
  for (let i = 0; i < 36; i++) await button(page, 'Next month').click();
  await expect(button(page, 'Next month')).toBeDisabled();
  await expect(day(page, '28 Feb 2031')).toBeDisabled();
  await day(page, '27 Feb 2031').click();
  await day(page, '28 Feb 2031').click();
  await button(page, 'Check rates').click();
  await expect(page.getByLabel('Check-in')).toHaveValue('2031-02-27');
  await expect(page.getByLabel('Check-in')).toHaveAttribute('max', '2031-02-27');
});

test('a leap year still permits exactly 365 nights', async ({ page }) => {
  await button(page, 'Check-in').click();
  await day(page, '28 Feb 2028').click();
  for (let i = 0; i < 12; i++) await button(page, 'Next month').click();
  await expect(button(page, 'Next month')).toBeDisabled();
  await expect(day(page, '28 Feb 2029')).toBeDisabled();
  await day(page, '27 Feb 2029').click();
  await expect(button(page, /Check-out.*27 Feb 2029/)).toBeVisible();
});

test('a stay left open overnight must be reconfirmed before submitting a past date', async ({ page }) => {
  await button(page, 'Check-in').click();
  await day(page, '28 Feb 2028').click();
  await button(page, 'Next month').click();
  await day(page, '2 Mar 2028').click();
  await expect(page.getByRole('heading', { name: 'Check-out', includeHidden: true })).toHaveCount(0);
  await page.clock.setFixedTime(afterMidnight);
  await button(page, 'Check rates').click();
  await expect(dialog(page, 'Check-in')).toBeVisible();
  await expect(day(page, '28 Feb 2028')).toBeDisabled();
  await day(page, '29 Feb 2028').click();
  await expect(button(page, /Check-out.*2 Mar 2028/)).toBeVisible();
});

test('an open calendar cannot accept a check-in that just passed in India', async ({ page }) => {
  await button(page, 'Check-in').click();
  await page.clock.setFixedTime(afterMidnight);
  await day(page, '28 Feb 2028').click();
  await expect(dialog(page, 'Check-in')).toBeVisible();
  await expect(day(page, '28 Feb 2028')).toBeDisabled();
});

test('check-out first cannot default to yesterday when midnight passes', async ({ page }) => {
  await button(page, 'Check-out').click();
  await page.clock.setFixedTime(afterMidnight);
  await day(page, '29 Feb 2028').click();
  await expect(dialog(page, 'Check-out')).toBeVisible();
  await day(page, '1 Mar 2028').click();
  await expect(button(page, /Check-in.*29 Feb 2028/)).toBeVisible();
});

test('an expired arrival moves the picker to the new month before choosing departure', async ({ page }) => {
  await button(page, 'Check-in').click();
  await day(page, '29 Feb 2028').click();
  await page.clock.setFixedTime('2028-03-01T00:00:00Z');
  await day(page, '2 Mar 2028').click();
  await expect(dialog(page, 'Check-in')).toBeVisible();
  await expect(button(page, 'Previous month')).toBeDisabled();
  await day(page, '1 Mar 2028').click();
  await day(page, '2 Mar 2028').click();
  await expect(button(page, /Check-in.*1 Mar 2028/)).toBeVisible();
});

for (const [room, label] of [['ac', 'Deluxe AC Room'], ['non-ac', 'Deluxe Non-AC Room']]) {
  test(`booking from the ${label} card preserves its room and nightly rate`, async ({ page }) => {
    const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: label }) });
    const rate = await card.locator('strong').innerText();
    await card.getByRole('link', { name: 'Book ' + label }).click();
    await expect(page.getByLabel('Room type')).toHaveValue(room);
    await expect(page.getByText(rate + ' per night', { exact: true })).toBeVisible();
  });
}

test('mobile navigation closes on Escape and jumps to the selected section', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const menu = button(page, 'Open menu');
  await menu.click();
  const rooms = page.getByRole('link', { name: 'Rooms', exact: true });
  await rooms.focus();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await menu.click();
  await rooms.click();
  await expect(page).toHaveURL(/\/#rooms$/);
  await expect(page.getByRole('heading', { name: 'Our rooms' })).toBeInViewport();
  await expect(page.getByRole('navigation')).toBeHidden();
});

test('the panorama wraps in both directions and links to the photo gallery', async ({ page }) => {
  await button(page, 'Previous slide').click();
  await expect(page.getByRole('img', { name: /^Illuminated Rexon/ })).toBeVisible();
  await button(page, 'Next slide').click();
  await expect(page.getByRole('img', { name: /^Illustration of sunrise/ })).toBeVisible();
  await page.getByRole('link', { name: 'View gallery' }).click();
  await expect(page.getByRole('heading', { name: 'Photo gallery' })).toBeInViewport();
});

test('the photo gallery loads all nine images, wraps and restores keyboard focus', async ({ page }) => {
  const opener = button(page, 'View all 9 photos');
  await opener.click();
  const gallery = dialog(page, 'Rexon Residency photos');
  await page.keyboard.press('ArrowLeft');
  for (const index of [9, 1, 2, 3, 4, 5, 6, 7, 8]) {
    await expect(gallery.getByText(new RegExp('· ' + index + ' of 9$'))).toBeVisible();
    await gallery.getByRole('img').evaluate(image => image.decode());
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});

test('homepage fits narrow phones through desktop widths without horizontal scrolling', async ({ page }) => {
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 375, 390, 540, 600, 768, 850, 960, 1200]) {
    await page.setViewportSize({ width, height: 700 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect.soft(overflow, 'Viewport of ' + width + ' px').toBe(0);
  }
});
