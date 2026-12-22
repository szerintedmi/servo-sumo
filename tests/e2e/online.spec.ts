import { expect, type Page, test } from '@playwright/test';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto('/');
});
test.afterEach(() => { expect(problems).toEqual([]); });

/** A copy of a trained house robot, straight into the arena. */
async function own(page: Page, name: string, from = 'dozer') {
  await page.getByRole('button', { name: 'New robot' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Start from').selectOption(from);
  await page.getByRole('button', { name: 'Create robot' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
}
async function fightAs(page: Page, player: string) {
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill(player);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.elo-change dd')).toHaveCount(2);
}

test('a guest fights, finds the robot on the leaderboard, and manages the account', async ({ page }) => {
  await own(page, 'Onna');
  await page.screenshot({ path: 'test-results/arena.png' });
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill('  ');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a player name.' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await fightAs(page, 'Hana');
  await page.getByRole('link', { name: 'See the leaderboard' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Onna' })).toContainText('Yours');
  await page.screenshot({ path: 'test-results/leaderboard.png' });
  await page.getByRole('link', { name: /^Replay Onna against/ }).first().click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.getByRole('link', { name: 'Back to the leaderboard' })).toBeVisible({ timeout: 60_000 });

  await page.getByRole('button', { name: 'Account: Hana' }).click();
  await expect(page.getByText('Guest', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/menu.png' });
  await page.getByRole('link', { name: 'Account settings' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill('Hanako');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('button', { name: 'Account: Hanako' })).toBeVisible();
  await page.screenshot({ path: 'test-results/account.png', fullPage: true });
  await page.getByRole('button', { name: 'Take Onna off the leaderboard' }).click();
  await expect(page.getByText('Off the leaderboard until its next ranked fight')).toBeVisible();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Dozer' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Onna' })).toHaveCount(0);
});

test('players meet in friendlies, and can leave without a trace', async ({ page, browser }) => {
  await own(page, 'Leaver', 'brick');
  await fightAs(page, 'Sora');
  const other = await (await browser.newContext()).newPage();
  await other.goto(new URL(page.url()).origin);
  await own(other, 'Visitor');
  await other.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(other.getByRole('row').filter({ hasText: 'Leaver' })).toContainText('Sora');
  await other.getByRole('link', { name: 'Friendly fight against Leaver' }).click();
  await other.getByRole('button', { name: 'Start the fight' }).click();
  await other.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(other.locator('.result h2')).toBeVisible();
  await expect(other.locator('.elo-change')).toHaveCount(0);

  await page.goto('/#/account');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Your account is deleted.')).toBeVisible();
  await other.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(other.getByRole('row').filter({ hasText: 'Dozer' })).toBeVisible();
  await expect(other.getByRole('row').filter({ hasText: 'Leaver' })).toHaveCount(0);
  await expect(other.getByRole('link', { name: /^Replay Leaver/ })).toHaveCount(0);
  await other.context().close();
});

test('a page left open cannot touch the account another tab switched to', async ({ page, context }) => {
  await own(page, 'Swapper');
  await fightAs(page, 'First');
  await page.goto('/#/account');
  await expect(page.getByRole('textbox', { name: 'Player name' })).toHaveValue('First');
  // Another tab becomes someone else. The first one gets no focus event here, so only the server can notice.
  await page.evaluate(async () => {
    const { player } = await (await fetch('/api/me')).json();
    await fetch('/api/me', { method: 'DELETE', headers: { 'x-player': player.id } });
    await fetch('/api/guest', { method: 'POST', body: JSON.stringify({ name: 'Second' }) });
  });
  problems.length = 0;
  await page.getByRole('button', { name: 'Delete account' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('You are now playing as Second.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Player name' })).toHaveValue('Second');
  // The browser logs the refusal.
  expect(problems.splice(0)).toEqual([expect.stringContaining('412')]);

  // And on coming back to a tab it catches up by itself.
  const tab = await context.newPage();
  await tab.goto('/#/account');
  await tab.getByRole('textbox', { name: 'Player name' }).fill('Renamed');
  await tab.getByRole('button', { name: 'Save name' }).click();
  await expect(tab.getByRole('button', { name: 'Account: Renamed' })).toBeVisible();
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: 'Account: Renamed' })).toBeVisible();
});

test('a first fight does not go to a player who signed in from another tab meanwhile', async ({ page }) => {
  await own(page, 'Stray');
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill('Newcomer');
  await page.evaluate(() => fetch('/api/guest', { method: 'POST', body: JSON.stringify({ name: 'Other' }) }));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('You are now playing as Other.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account: Other' })).toBeVisible();
  expect(problems.splice(0)).toEqual([expect.stringContaining('412')]);
  expect(await page.evaluate(async () => (await fetch('/api/robots')).json())).toEqual([]);
  // Knowing that, the player can go on.
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await expect(page.locator('.clock')).toBeVisible();
});

/** The providers themselves are tested with the server. This is what the page makes of the answers. */
test('signing in, choosing a name, and signing out', async ({ page }) => {
  let player: { id: string; name: string; linked: string[] } | null = null;
  await page.route('**/api/me', async r => {
    if (r.request().method() === 'PATCH') player!.name = r.request().postDataJSON().name;
    await r.fulfill({ json: { player, providers: ['google', 'github'], game: 'x' } });
  });
  await page.route('**/api/logout', r => { player = null; return r.fulfill({ json: {} }); });
  await page.route('**/auth/google', r => { player = { id: 'p', name: '', linked: ['google'] }; return r.fulfill({ status: 302, headers: { location: '/#/account/new' } }); });
  await page.goto('/#/leaderboard');
  await page.reload();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Continue with GitHub' })).toBeVisible();
  await page.screenshot({ path: 'test-results/signin.png' });
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to Servo Sumo' })).toBeVisible();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a player name.' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Player name' }).fill('Kei');
  await page.getByRole('button', { name: 'Create account' }).click();
  // Back where the sign-in started.
  await expect(page.getByRole('heading', { name: 'Leaderboard' })).toBeVisible();
  await page.getByRole('button', { name: 'Account: Kei' }).click();
  await expect(page.getByText('Signed in with Google')).toBeVisible();
  await expect(page.getByText('GitHub')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole('button', { name: 'Account: Kei' }).click();
  await page.screenshot({ path: 'test-results/mobile.png' });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});
