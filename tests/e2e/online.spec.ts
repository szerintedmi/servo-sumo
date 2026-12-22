import { expect, type Page, test } from '@playwright/test';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto('/');
});
test.afterEach(() => { expect(problems).toEqual([]); });

/** A copy of a trained house robot, straight into the garage. */
async function own(page: Page, name: string, from = 'dozer') {
  await page.getByRole('button', { name: 'New robot' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Start from').selectOption(from);
  await page.getByRole('button', { name: 'Create robot' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Online' }).click();
}

test('enter a robot as a guest, fight, and watch it again', async ({ page }) => {
  await own(page, 'Onna');
  await page.getByRole('button', { name: 'Enter a robot' }).click();
  await page.getByLabel('Your player name').fill('  ');
  await page.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a player name.' })).toBeVisible();
  await page.getByLabel('Your player name').fill('Hana');
  await page.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.getByText('Playing as Hana')).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'Onna' });
  await expect(row).toContainText('0-0-0');
  await page.screenshot({ path: 'test-results/online.png' });

  await page.getByRole('button', { name: 'Fight with Onna' }).click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.getByRole('button', { name: 'Back to the ranking' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Back to the ranking' }).click();
  await expect(row).not.toContainText('0-0-0');

  await page.reload();
  await expect(page.getByText('Playing as Hana')).toBeVisible();
  await page.getByRole('link', { name: /^Replay Onna against/ }).first().click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.getByRole('link', { name: 'Back to the ranking' })).toBeVisible({ timeout: 60_000 });
});

test('players see each other, and can leave without a trace', async ({ page, browser }) => {
  await own(page, 'Leaver', 'brick');
  await page.getByRole('button', { name: 'Enter a robot' }).click();
  await page.getByLabel('Your player name').fill('Sora');
  await page.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.getByText('Playing as Sora')).toBeVisible();
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${new URL(page.url()).origin}/#/online`);
  await expect(other.getByRole('row').filter({ hasText: 'Leaver' })).toContainText('Sora');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Your account is deleted.')).toBeVisible();
  await other.reload();
  await expect(other.getByRole('row').filter({ hasText: 'Dozer' })).toBeVisible();
  await expect(other.getByRole('row').filter({ hasText: 'Leaver' })).toHaveCount(0);
  await other.context().close();
});
