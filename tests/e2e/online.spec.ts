import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { stopDrawing, test } from './setup.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  await page.goto('/');
});
test.afterEach(() => { expect(problems).toEqual([]); });

/** A copy of a trained built-in robot, straight into the arena. */
async function own(page: Page, name: string, from = 'dozer') {
  await page.getByRole('button', { name: /^(All designs|New robot)$/ }).click();
  await page.getByLabel('Name').fill(name);
  await page.locator(`.tile input[value="${from}"]`).check();
  await page.getByLabel('Copy training too').check();
  await page.getByRole('button', { name: 'Create robot' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
}
/** A robot's line in the ranking. Its name can also be in others' lines, as their toughest rival. */
const row = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: new RegExp(`^${name}`) }) });
async function fightAs(page: Page, player: string) {
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill(player);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.elo-change dd')).toHaveCount(2);
}

test('a guest fights, finds the robot on the leaderboard, and manages the account', { tag: '@drawn' }, async ({ page }) => {
  await own(page, 'Onna');
  await page.screenshot({ path: 'test-results/arena.png' });
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill('  ');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose a player name.' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await fightAs(page, 'Hana');
  await page.screenshot({ path: 'test-results/first-fight.png' });
  await page.getByRole('link', { name: 'Track ranking' }).click();
  await expect(page.getByRole('heading', { name: 'Onna', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(row(page, 'Onna')).toContainText('Yours');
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
  await page.locator('.account').getByRole('button', { name: 'Connect your agent' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Connect your agent' })).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Take Onna off the leaderboard' }).click();
  await expect(page.getByText('Off the leaderboard until its next ranked fight')).toBeVisible();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(row(page, 'Dozer')).toBeVisible();
  await expect(row(page, 'Onna')).toHaveCount(0);
});

test('players meet in friendlies, and can leave without a trace', async ({ page, browser }) => {
  await own(page, 'Leaver', 'brick');
  await fightAs(page, 'Sora');
  const context = await browser.newContext();
  await stopDrawing(context);
  const other = await context.newPage();
  await other.goto(new URL(page.url()).origin);
  await own(other, 'Visitor');
  await other.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(row(other, 'Leaver')).toContainText('Sora');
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
  await expect(row(other, 'Dozer')).toBeVisible();
  await expect(row(other, 'Leaver')).toHaveCount(0);
  await expect(other.getByRole('link', { name: /^Replay Leaver/ })).toHaveCount(0);
  await context.close();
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

test('an agent\'s rename stops a deletion, and a switch of player keeps unsaved work out of the other garage', async ({ page }) => {
  await own(page, 'Mine');
  await fightAs(page, 'First');
  await page.goto('/#/garage');
  await page.getByRole('button', { name: 'More for Mine' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.evaluate(async () => {
    const { player, robots: [{ id }] } = await (await fetch('/api/garage')).json(), { rev, ...r } = await (await fetch(`/api/garage/${id}`)).json();
    await fetch(`/api/garage/${id}`, { method: 'PUT', headers: { 'x-player': player.id }, body: JSON.stringify({ base: rev, robot: { ...r, format: 'servo-sumo-robot', version: 1, name: 'Renamed' } }) });
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Mine was not deleted.')).toBeVisible();
  await page.getByRole('link', { name: 'Build Renamed' }).click();
  await page.locator('[data-path="top"]').click();
  await page.locator('[data-part="spinner"]').click();
  // An account, unlike a guest, comes back to its robots. So the browser must take the first player for one.
  await page.route('**/api/garage', async r => { const v = await (await r.fetch()).json(); if (v.player) v.player.guest = false; await r.fulfill({ json: v }); });
  await page.evaluate(() => localStorage.setItem('servo-sumo-owner', JSON.stringify({ ...JSON.parse(localStorage.getItem('servo-sumo-owner')!), guest: false })));
  await page.evaluate(async () => {
    const { player } = await (await fetch('/api/me')).json();
    // The other tab also deletes the robot, so nothing here tells any more whose it was.
    await new Promise<void>(ok => { const open = indexedDB.open('servo-sumo'); open.onsuccess = () => { const t = open.result.transaction('robots', 'readwrite'); t.objectStore('robots').clear(); t.oncomplete = () => { open.result.close(); ok(); }; }; });
    await fetch('/api/me', { method: 'DELETE', headers: { 'x-player': player.id } });
    await fetch('/api/guest', { method: 'POST', body: JSON.stringify({ name: 'Second' }) });
  });
  await page.getByRole('button', { name: 'Save robot' }).click();
  await expect(page.getByText('Someone else is playing now')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(async () => (await (await fetch('/api/garage')).json()).robots)).toEqual([]);
});

/** The providers themselves are tested with the server. This is what the page makes of the answers. */
test('signing in, choosing a name, and signing out', { tag: '@drawn' }, async ({ page }) => {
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

test('allow an agent in the browser', { tag: '@drawn' }, async ({ page, request, baseURL }, info) => {
  const kit = spawn('bun', ['kit/main.ts', 'register'], { env: { ...process.env, SERVO_SUMO_URL: baseURL, SERVO_SUMO_DIR: info.outputPath('garage'), SERVO_SUMO_KEY: '', BROWSER: 'true' } });
  try {
    let out = '', err = '';
    kit.stdout.on('data', d => { out += d; }); kit.stderr.on('data', d => { err += d; });
    const ended = new Promise(ok => kit.on('exit', ok));
    await expect.poll(() => err).toMatch(/http\S+\n/);
    await page.goto(err.match(/http\S+/)![0]);
    await expect(page.getByRole('heading', { name: 'Connect your agent?' })).toBeVisible();
    await page.screenshot({ path: 'test-results/connect.png' });
    await page.getByRole('button', { name: 'Allow' }).click();
    await page.getByRole('textbox', { name: 'Player name' }).fill('Mika');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Your agent is connected' })).toBeVisible();
    expect(await ended).toBe(0);
    expect(JSON.parse(out).player).toBe('Mika');
    const { key } = Object.values(JSON.parse(readFileSync(info.outputPath('garage', 'account.json'), 'utf8')))[0] as { key: string };
    expect((await (await request.get('/api/me', { headers: { authorization: `Bearer ${key}` } })).json()).player.name).toBe('Mika');
  } finally { kit.kill(); }
});

test('connect your agent, which then plays under the same name', { tag: '@drawn' }, async ({ page, context, request }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Connect your agent' }).click();
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(new URL('/mcp', page.url()).href);
  await page.screenshot({ path: 'test-results/connect-agent.png' });
  await page.getByRole('button', { name: 'Make a key' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill('Mika');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Copy' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible();
  await page.screenshot({ path: 'test-results/agent.png' });
  const text = await page.evaluate(() => navigator.clipboard.readText()), [, guide, key] = text.match(/Read (\S+) first\. My key is (\S+)$/)!;
  expect(await (await request.get(guide)).text()).toContain('# Servo Sumo for agents');
  const me = await request.get('/api/me', { headers: { authorization: `Bearer ${key}` } });
  expect((await me.json()).player.name).toBe('Mika');
  await page.getByRole('button', { name: 'Done' }).click();
  // Also from the profile menu, on any page.
  await page.goto('/#/leaderboard');
  await page.getByRole('button', { name: 'Account: Mika' }).click();
  await page.locator('#account-menu').getByRole('button', { name: 'Connect your agent' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Connect your agent' })).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.goto('/#/garage');
  await own(page, 'Company');
  await page.goto('/#/garage');
  await expect(page.locator('.page-head').getByRole('button', { name: 'Connect your agent' })).toBeVisible();
  await page.screenshot({ path: 'test-results/garage.png' });
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: 'test-results/garage-mobile.png' });
});

test('an agent connects with the address alone, and this page trains for it', async ({ page, request, baseURL }) => {
  await own(page, 'Early');
  const redirect = `${baseURL}/healthz`, verifier = 'v'.repeat(50), challenge = createHash('sha256').update(verifier).digest('base64url');
  const { client_id } = await (await request.post('/oauth/register', { data: { client_name: 'Claude', redirect_uris: [redirect] } })).json();
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'a/b' })}`);
  await expect(page.getByRole('heading', { name: 'Connect Claude?' })).toBeVisible();
  await page.screenshot({ path: 'test-results/connect-app.png' });
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill('Mika');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/healthz\?code=/);
  const back = new URL(page.url()).searchParams;
  expect(back.get('state')).toBe('a/b');
  const { access_token } = await (await request.post('/oauth/token', { form: { grant_type: 'authorization_code', client_id, code: back.get('code')!, redirect_uri: redirect, code_verifier: verifier } })).json();
  const tool = async (name: string, args: object = {}) => JSON.parse((await (await request.post('/mcp', { headers: { authorization: `Bearer ${access_token}` }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json()).result.content[0].text);

  // A robot from before there was a player is there from the start.
  expect((await tool('robots')).garage).toMatchObject([{ name: 'Early' }]);
  await tool('build', { name: 'Iron Ann', like: 'zippy' });
  const before = (await tool('robot', { name: 'Iron Ann' })).rounds_trained, small = { pairs: 2, episodes: 1 };
  const { open } = await tool('train', { name: 'Iron Ann', lesson: 'move', rounds: 2000, ...small });
  await page.goto(open);
  await expect(page.getByText('Training Iron Ann')).toBeVisible();
  await expect.poll(async () => (await tool('training')).saved_rounds).toBeGreaterThan(4);
  await page.screenshot({ path: 'test-results/run.png' });
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect.poll(async () => (await tool('training')).state).toBe('waiting for a computer');
  await page.getByRole('button', { name: 'Go on training' }).click();
  await expect.poll(async () => (await tool('training')).state).toBe('running');
  await tool('stop');
  await expect(page.getByText('The training of Iron Ann was stopped.')).toBeVisible();
  // The open page takes the next one by itself.
  expect((await tool('train', { name: 'Iron Ann', lesson: 'move', rounds: 3, ...small })).open).toBeUndefined();
  await expect(page.getByText('Iron Ann has finished training.')).toBeVisible();
  expect(await tool('training')).toMatchObject({ state: 'finished', round: 3, saved_rounds: 3 });
  expect((await tool('robot', { name: 'Iron Ann' })).rounds_trained).toBeGreaterThan(before + 7);

  // It is in the player's garage like any other robot.
  const link = (name: string) => page.getByRole('link', { name, exact: true }), banner = page.locator('.banner').filter({ has: page.getByRole('heading', { name: 'Iron Ann', exact: true }) });
  await page.goto('/#/garage');
  await link('Build Iron Ann').click();
  await page.locator('[data-path="top"]').click();
  await page.locator('[data-part="spinner"]').click();
  await page.getByRole('button', { name: 'Save robot' }).click();
  await expect(page.getByText(/Saved Iron Ann/)).toBeVisible();
  const mine = await tool('robot', { name: 'Iron Ann' });
  expect(mine.design.root.slots.top.type).toBe('spinner');
  // The agent changes it while the workshop is open.
  await page.getByRole('button', { name: 'Remove spinner' }).click();
  await tool('build', { name: 'Iron Ann', like: 'dozer' });
  problems.length = 0;
  await page.getByRole('button', { name: 'Save robot' }).click();
  await page.getByRole('button', { name: 'Save as a copy' }).click();
  await expect(page.getByRole('heading', { name: 'Iron Ann copy', level: 1 })).toBeVisible();
  // With the training it had here, not what the agent put in its place.
  expect((await tool('robot', { name: 'Iron Ann copy' })).rounds_trained).toBe(mine.rounds_trained);
  // A robot that the agent deletes meanwhile can be kept as well.
  await page.locator('[data-path="top"]').click();
  await page.locator('[data-part="spinner"]').click();
  await tool('delete', { name: 'Iron Ann copy' });
  await page.getByRole('button', { name: 'Save robot' }).click();
  await page.getByRole('button', { name: 'Save as a copy' }).click();
  await expect.poll(async () => (await tool('robots')).garage.length).toBe(3);
  // Stopping lets the computer that trains it finish its check. The page follows that by itself.
  const last = await tool('train', { name: 'Iron Ann', lesson: 'move', rounds: 50, ...small }), code = last.open.split('/').at(-1);
  const work = async (path: string, data: object) => (await request.post(`/api/work${path}`, { headers: { authorization: `Bearer ${code}` }, data: { runner: 'r', finishes: true, ...data } })).json();
  const { job } = await work('', {});
  await page.goto('/#/garage');
  // A slow double click: the second one comes after the page has changed under the mouse, and is not a second thought.
  const at = (await page.getByRole('button', { name: 'Stop training Iron Ann', exact: true }).boundingBox())!, [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  await page.mouse.click(x, y);
  await expect(banner).toContainText('Its training is ending');
  await expect(page.getByRole('button', { name: 'Stop training Iron Ann without the check' })).toBeVisible();
  await page.mouse.click(x, y);
  await expect(page.getByRole('button', { name: 'Stop training Iron Ann without the check' })).toBeEnabled();
  expect((await tool('training')).state).toBe('stopping');
  await expect(link('Build Iron Ann')).toHaveCount(0);
  await work(`/${job.id}`, { state: 'finished' });
  await expect(link('Build Iron Ann')).toBeVisible();
  // While an agent trains it, it is locked until the player stops that. With nobody at it, that is at once.
  await page.goto('/#/account');
  await tool('train', { name: 'Iron Ann', lesson: 'move', rounds: 50, ...small });
  await page.goto('/#/garage');
  await expect(banner).toContainText('Your agent is training it');
  await expect(link('Build Iron Ann')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/garage-training.png', fullPage: true });
  await page.getByRole('button', { name: 'Stop training Iron Ann' }).click();
  await expect(link('Build Iron Ann')).toBeVisible();
  expect((await tool('training')).state).toBe('stopped');
  // And without a connection it is still there.
  await page.route('**/api/**', r => r.abort());
  await link('Train Iron Ann').click();
  await expect(page.getByRole('button', { name: /^(Start|Continue) training$/ })).toBeVisible();
  await page.unroute('**/api/**');
  problems.length = 0;

  await page.goto('/#/account');
  await page.getByRole('button', { name: 'Disconnect Claude' }).click();
  await expect(page.getByText('Claude is disconnected.')).toBeVisible();
  expect((await request.post('/mcp', { headers: { authorization: `Bearer ${access_token}` }, data: {} })).status()).toBe(401);
});
