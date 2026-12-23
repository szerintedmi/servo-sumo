import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { validateDesign } from '../../src/core/design.ts';
import { HOUSE } from '../../src/core/house.ts';
import { robotXml } from '../../src/core/mjcf.ts';
import { newBrain } from '../../src/core/policy.ts';
import { Rng } from '../../src/core/rng.ts';
import { test } from './setup.ts';

/** Stand-in house brains that twitch at random, so these tests don't depend on how the real ones were last trained. */
const houseBrains = JSON.stringify({ robots: Object.fromEntries(HOUSE.map((h, i) => {
  const b = newBrain(robotXml(h.design, 'a').motors, i), rng = new Rng(i);
  return [h.id, { brain: { ...b, theta: b.theta.map(x => x + .2 * rng.normal()), generations: 50 } }];
})) });

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem('servo-sumo-effort', 'quiet'));
  await page.route('**/house-brains.json', r => r.fulfill({ contentType: 'application/json', body: houseBrains }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Choose a starting design' })).toBeVisible();
});
test.afterEach(() => { expect(problems).toEqual([]); });

const card = (page: Page, name: string) => page.locator('.banner').filter({ has: page.getByRole('heading', { name, exact: true }) });
const elo = async (page: Page, name: string) => Number.parseInt((await card(page, name).locator('.elo').textContent())!);
/** Starts the first ranked fight, which asks for a player name. */
async function firstFight(page: Page, player: string) {
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('textbox', { name: 'Player name' }).fill(player);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.clock')).toBeVisible();
}
/** Changes the only robot in the garage behind the game's back. */
const tamper = (page: Page, change: string) => page.evaluate(change => new Promise<void>((ok, fail) => {
  const open = indexedDB.open('servo-sumo');
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const t = open.result.transaction('robots', 'readwrite'), s = t.objectStore('robots'), all = s.getAll();
    all.onsuccess = () => { const r = all.result[0]; if (change === 'brain') r.brain.theta.length -= 40; else r.design.root.slots.top = { type: 'plate', size: 'm' }; s.put(r); };
    t.oncomplete = () => { open.result.close(); ok(); };
  };
}), change);

/** A robot's line in the ranking. Its name can also be in others' lines, as their toughest rival. */
const row = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: new RegExp(`^${name}`) }) });
async function create(page: Page, name: string, from: string) {
  await page.getByRole('button', { name: /^(All designs|New robot)$/ }).click();
  await page.getByLabel('Name').fill(name);
  await page.locator(`.tile input[value="${from}"]`).check();
  if (from) await page.getByLabel('Copy training too').check();
  await page.getByLabel('Name').press('Enter');
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}
async function train(page: Page, rounds: number) {
  const count = page.getByTestId('rounds'), before = Number(await count.textContent());
  await page.getByRole('button', { name: /^(Start|Continue) training$/ }).click();
  await expect.poll(async () => Number(await count.textContent()), { timeout: 120_000 }).toBeGreaterThanOrEqual(before + rounds);
  await page.getByRole('button', { name: 'Stop training' }).click();
  await expect(page.getByRole('button', { name: 'Save training' })).toBeVisible();
}
const toGarage = async (page: Page) => { await page.getByRole('link', { name: 'Garage', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Your garage' })).toBeVisible(); };

test('build, train, fight, and find everything again after a reload', { tag: '@trained' }, async ({ page }) => {
  await create(page, 'Tester', 'dozer');
  await page.locator('[data-path="fl"]').click();
  await page.getByRole('radio', { name: /Large/ }).check();
  await expect(page.locator('[data-path="fr"]')).toContainText('Large');
  await page.locator('[data-path="top"]').click();
  await page.locator('[data-part="armour"]').click();
  await page.getByRole('button', { name: 'Save robot' }).click();
  await expect(page.getByText(/Saved Tester/)).toBeVisible();

  await page.getByRole('link', { name: 'Train', exact: true }).click();
  const rounds = page.getByTestId('rounds');
  await expect(rounds).toBeVisible();
  const before = Number(await rounds.textContent());
  await page.getByRole('radio', { name: /^Move/ }).check();
  await page.getByRole('button', { name: /^(Start|Continue) training$/ }).click();
  await expect.poll(async () => Number(await rounds.textContent()), { timeout: 120_000 }).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Stop training' }).click();
  await page.getByRole('button', { name: 'Save training' }).click();
  await expect(page.getByText(/^Saved\. Tester has trained/)).toBeVisible();
  const after = Number(await rounds.textContent());

  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await firstFight(page, 'Builder');
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.result h2')).toHaveText(/wins|draw/);
  await expect(page.locator('.elo-change dd')).toHaveCount(2);

  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(row(page, 'Tester')).toContainText(/1-0-0|0-1-0|0-0-1/);
  await expect(page.locator('.history li').filter({ hasText: 'Tester' })).toHaveCount(1);
  await page.reload();
  await toGarage(page);
  await expect(card(page, 'Tester')).toContainText(`${after} rounds`);
  await expect(card(page, 'Tester').locator('.facts')).toContainText(/1-0-0|0-1-0|0-0-1/);
  await page.getByRole('link', { name: 'Build Tester' }).click();
  await expect(page.locator('[data-path="top"]')).toContainText('Armour');
});

test('a newcomer is led from a body to training, a first fight and its results', async ({ page }) => {
  await page.getByRole('button', { name: 'Start with Dozer' }).click();
  await page.getByLabel('Name').fill('Rookie');
  await page.getByRole('button', { name: 'Create robot' }).click();
  const way = page.getByRole('navigation', { name: 'Rookie: build, train, fight' });
  await page.locator('[data-path="top"]').click();
  await page.locator('[data-part="armour"]').hover();
  await expect(page.getByRole('tooltip')).toContainText('Thick steel');
  await page.locator('[data-part="armour"]').click();
  await page.getByRole('button', { name: 'Save and train' }).click();
  // A copied body knows nothing yet, so there is no way around training.
  await expect(page.getByTestId('rounds')).toHaveText('0');
  await way.getByRole('link', { name: 'Fight' }).click();
  await expect(page.getByRole('button', { name: 'Start the fight' })).toBeDisabled();
  await page.getByRole('link', { name: 'Train it first' }).click();
  await train(page, 1);
  await page.getByRole('button', { name: 'Save training' }).click();
  await page.getByRole('link', { name: 'Go to the arena' }).click();
  await expect(page.locator('.ladder [aria-current]')).toContainText('You start one fight');
  await firstFight(page, 'Newbie');
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.result')).toContainText('Rookie is on the leaderboard!');
  await page.getByRole('link', { name: 'Track ranking' }).click();
  await expect(page.getByRole('heading', { name: 'Rookie', level: 1 })).toBeVisible();
  await expect(page.locator('.rivals li')).toHaveCount(1);
  await expect(page.locator('.rivals li')).toContainText(/1-0-0|0-1-0|0-0-1/);
  const rival = await page.locator('.rivals b').textContent();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await page.getByRole('link', { name: 'Matchups' }).click();
  await expect(page.locator('.grid tbody tr').filter({ has: page.getByRole('rowheader', { name: 'Rookie' }) }).locator('.cell[data-tip*="won"]')).toHaveAttribute('data-tip', new RegExp(`^Rookie against ${rival}: `));
  await toGarage(page);
  await page.getByRole('link', { name: 'Fight Rookie' }).click();
  await expect(page.locator('.ladder [aria-current]')).toContainText('It fights on by itself');
});

test('a robot from the command line keeps to itself until it is added to the garage', async ({ page }) => {
  await create(page, 'Homebody', 'crab');
  const robot = { format: 'servo-sumo-robot', version: 1, name: 'Shell', design: HOUSE[0].design, brain: JSON.parse(houseBrains).robots[HOUSE[0].id].brain };
  const id = await page.evaluate(async robot => {
    const { player } = await (await fetch('/api/guest', { method: 'POST', body: JSON.stringify({ name: 'Coder' }) })).json();
    const r = await (await fetch('/api/robots/from-the-shell/fight', { method: 'POST', headers: { 'x-player': player.id }, body: JSON.stringify({ robot }) })).json();
    return r.match.sides[0].id as string;
  }, robot);
  await page.goto(`/#/robot/${id}`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Shell', level: 1 })).toBeVisible();
  await expect(page.locator('.facts')).toContainText(/About \d+ of \d+/);
  await expect(page.getByRole('link', { name: 'Fight', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Friendly fight' }).click();
  await expect(page.locator('.corner').last()).toContainText('Shell');
  await page.goto(`/#/robot/${id}`);
  await page.getByRole('button', { name: 'Add to your garage' }).click();
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Shell', level: 1 })).toBeVisible();
  // The same robot, so still the same entry.
  await expect(page.locator('.ladder [aria-current]')).toContainText('It fights on by itself');
  await page.goto('/#/arena/nobody');
  await expect(page.getByText('This robot no longer exists.')).toBeVisible();
  problems.length = 0;
});

test('a robot too far down for the leaderboard still has its page and can be fought', async ({ page }) => {
  await create(page, 'Seeker', 'crab');
  await page.route('**/api/board', async r => r.fulfill({ json: (await (await r.fetch()).json()).filter((x: { id: string }) => x.id !== 'zippy') }));
  // Built-in robots are in every garage page, so it has to look like another player's.
  await page.route('**/api/profile/zippy', async r => { const v = await (await r.fetch()).json(); v.robot = { ...v.robot, id: 'deep', name: 'Deep', owner: 'other', player: 'Lo' }; await r.fulfill({ json: v }); });
  await page.route('**/api/profile/deep', async r => { const v = await (await r.fetch({ url: r.request().url().replace('deep', 'zippy') })).json(); v.robot = { ...v.robot, id: 'deep', name: 'Deep', owner: 'other', player: 'Lo' }; await r.fulfill({ json: v }); });
  await page.goto('/#/robot/deep');
  await expect(page.getByRole('heading', { name: 'Deep', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Friendly fight' }).click();
  await expect(page.locator('.corner').last()).toContainText('Deep');
  // The page may still be asking for the board. An answer cut off by the end of the test would count as a failure.
  await page.unrouteAll({ behavior: 'wait' });
});

test('a matchup can be chosen by tap and by keyboard, and stays in view', async ({ page }) => {
  await page.route('**/api/matchups', r => r.fulfill({ json: { ids: ['dozer', 'crab'], names: ['Dozer', 'Crab'], pairs: [[0, 1, 3, 1, 2]] } }));
  await page.goto('/#/leaderboard/grid');
  const cell = page.getByRole('button', { name: 'Dozer against Crab: 3 won, 2 lost, 1 drawn' }), said = page.locator('.matchup');
  await cell.dispatchEvent('click');
  await expect(said).toContainText('Dozer: 3 won, 2 lost, 1 drawn');
  await expect(said).toBeInViewport();
  await cell.focus();
  await page.keyboard.press('ArrowDown');
  await expect(said).not.toContainText('Dozer: 3 won');
  await page.keyboard.press('ArrowUp');
  await expect(said).toContainText('Dozer: 3 won, 2 lost, 1 drawn');
  await expect(page.locator('.grid [tabindex="0"]')).toHaveCount(1);
});

test('a slow page does not take over the address of the next one', async ({ page }) => {
  let held = 0;
  await page.route('**/api/robots', async r => { held++; await new Promise(ok => setTimeout(ok, 1500)); await r.continue(); });
  await page.evaluate(() => { location.hash = '#/garage/new/dozer'; });
  await expect.poll(() => held).toBeGreaterThan(0);
  const late = page.waitForResponse('**/api/robots');
  await page.evaluate(() => { location.hash = '#/leaderboard/grid'; });
  await expect(page.locator('.grid')).toBeVisible();
  await late;
  await page.waitForTimeout(300);
  expect(new URL(page.url()).hash).toBe('#/leaderboard/grid');
  await page.evaluate(() => { location.hash = '#/garage/new/dozer'; });
  await expect(page.getByRole('dialog')).toContainText('Start from Dozer');
  expect(new URL(page.url()).hash).toBe('#/garage');
});

test('Auto goes on where it was stopped, and parts are priced as they would be fitted', async ({ page }) => {
  await create(page, 'Pupil', 'mantis');
  // The frame there carries more parts, which leave with it, and so does its twin.
  await page.locator('[data-path="fl"]').click();
  await expect(page.locator('.picker h2')).toHaveText('Front left + right');
  await expect(page.locator('[data-part="wheel"]')).not.toHaveClass(/over/);
  await page.locator('[data-part="wheel"]').click();
  await expect(page.locator('.verdict')).not.toContainText('budget is');
  await page.getByRole('button', { name: 'Save and train' }).click();
  await page.getByRole('radio', { name: /^Auto/ }).check();
  await train(page, 4);
  const bar = page.locator('.course .on i'), width = async () => Number.parseInt((await bar.getAttribute('style'))!.match(/\d+/)![0]);
  const before = await width();
  expect(before).toBeGreaterThanOrEqual(10);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop training' })).toBeVisible();
  expect(await width()).toBeGreaterThanOrEqual(before);
  await page.getByRole('button', { name: 'Stop training' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.course .on')).toHaveCount(0);
});

test('leaving a ranked fight still counts it, once', async ({ page }) => {
  await create(page, 'Runaway', 'crab');
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await firstFight(page, 'Quitter');
  await toGarage(page);
  await expect(card(page, 'Runaway').locator('.facts')).toContainText(/1-0-0|0-1-0|0-0-1/);
  const before = await elo(page, 'Runaway');
  await page.reload();
  expect(await elo(page, 'Runaway')).toBe(before);
});

test('friendly fights leave ratings alone', async ({ page }) => {
  await create(page, 'Pal', 'zippy');
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await page.getByRole('radio', { name: 'Friendly' }).check();
  await page.getByRole('button', { name: 'Start the fight' }).click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.result h2')).toBeVisible();
  await expect(page.locator('.elo-change')).toHaveCount(0);
  await toGarage(page);
  await expect(card(page, 'Pal')).toBeVisible();
  await expect(card(page, 'Pal').locator('.elo')).toHaveCount(0);
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(row(page, 'Dozer')).toBeVisible();
  await expect(page.getByText('Pal', { exact: true })).toHaveCount(0);
});

test('a fight can be watched again, and from history after more training, without touching Elo', async ({ page }) => {
  await create(page, 'Star', 'dozer');
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await firstFight(page, 'Fan');
  await page.locator('.stage').click({ position: { x: 20, y: 300 } });
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: 'Follow' }).check();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  const title = await page.locator('.result h2').textContent();
  await page.getByRole('button', { name: 'Watch again' }).click();
  await expect(page.getByText('No Elo changes')).toBeVisible();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.result h2')).toHaveText(title!);
  await expect(page.locator('.result [role=alert]')).toHaveCount(0);

  // Change the robot: the stored fight must not care.
  await page.getByRole('link', { name: 'Train Star' }).click();
  await train(page, 1);
  await page.getByRole('button', { name: 'Save training' }).click();
  await expect(page.getByText(/^Saved\. Star/)).toBeVisible();
  await toGarage(page);
  const before = await elo(page, 'Star');
  await page.reload();
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await page.getByRole('link', { name: /^Replay Star/ }).click();
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.result h2')).toHaveText(title!);
  await expect(page.locator('.result [role=alert]')).toHaveCount(0);
  await toGarage(page);
  expect(await elo(page, 'Star')).toBe(before);
});

test('earlier rounds can be played back during and after training', async ({ page }) => {
  await create(page, 'Student', 'zippy');
  await page.getByRole('link', { name: 'Train', exact: true }).click();
  await page.getByRole('radio', { name: /^Move/ }).check();
  const badge = page.getByTestId('watching'), slider = page.getByRole('slider', { name: 'Round to watch' });
  await expect(slider).toBeHidden();
  await page.getByRole('button', { name: /^(Start|Continue) training$/ }).click();
  await expect.poll(async () => Number(await page.getByTestId('rounds').textContent())).toBeGreaterThanOrEqual(56);
  await expect(badge).toContainText('Live');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(badge).toContainText('Looking back: round 50 of');
  const rounds = Number(await page.getByTestId('rounds').textContent());
  await expect.poll(async () => Number(await page.getByTestId('rounds').textContent()), { timeout: 60_000 }).toBeGreaterThan(rounds);
  await expect(badge).toContainText('Looking back: round 50 of');
  await page.keyboard.press('ArrowRight');
  await expect(badge).toContainText('Looking back: round 51 of');
  await page.getByRole('button', { name: 'Back to live' }).click();
  await expect(badge).toContainText('Live');
  await page.getByRole('button', { name: 'Stop training' }).click();
  await expect(page.getByRole('button', { name: 'Discard' })).toBeVisible();
  // Both brains get the same made-up results, so nothing speaks against the newest.
  await expect(page.getByTestId('kept')).toContainText('too close to call');
  await expect(badge).toContainText('Newest: round');
  await slider.press('ArrowLeft');
  await expect(badge).toContainText('Looking back');
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(badge).toContainText('Newest: round 50');
  await page.getByRole('button', { name: 'Turn view off' }).click();
  await expect(page.locator('.stage')).toBeHidden();
});

/** In the test fights the brain from before always wins and the new one always loses. */
async function losing(page: Page) {
  await page.addInitScript(() => {
    let fights = 0;
    window.Worker = class extends Worker {
      override postMessage(m: any) {
        if (m.type !== 'each') { super.postMessage(m); return; }
        const scores = m.seeds.map(() => (fights++ % 320 < 160 ? 5 : -5));
        setTimeout(() => this.onmessage?.(new MessageEvent('message', { data: { id: m.id, scores } })));
      }
    };
  });
}
test('training that did harm is not kept, unless the player wants it', async ({ page }) => {
  await losing(page);
  await page.reload();
  await create(page, 'Student', 'zippy');
  await page.getByRole('link', { name: 'Train', exact: true }).click();
  await page.getByRole('radio', { name: /^Spar/ }).check();
  const badge = page.getByTestId('watching'), rounds = page.getByTestId('rounds'), told = page.getByTestId('kept'), slider = page.getByRole('slider', { name: 'Round to watch' });
  const session = async (least = 56) => {
    await page.getByRole('button', { name: /^(Start training|Continue( training)?)$/ }).click();
    await expect.poll(async () => Number(await rounds.textContent()), { timeout: 120_000 }).toBeGreaterThanOrEqual(least);
    await page.getByRole('button', { name: 'Stop training' }).click();
    await expect(told).toContainText('won 0 of 320 test fights (draws count half), against 320 before');
  };
  await session();
  await expect(told).toContainText('the brain from round 50 was kept');
  await expect(rounds).toHaveText('50');
  await expect(badge).toContainText('Kept: round 50 of');
  await expect(page.getByRole('button', { name: 'Save training' })).toBeHidden();
  await slider.press('End');
  await expect(badge).toContainText('Not kept: round');
  await page.getByRole('button', { name: 'Back to the kept one' }).click();
  await expect(badge).toContainText('Kept: round 50 of');
  // Training again starts from the kept brain, and forgets the other.
  await session();
  await page.getByRole('button', { name: /^Keep round \d+ instead$/ }).click();
  await expect(told).toBeHidden();
  await expect(badge).toContainText('Newest: round');
  expect(Number(await rounds.textContent())).toBeGreaterThanOrEqual(56);
  // Back to this round, with something to save and something to choose instead. Not both at once.
  const kept = Number(await rounds.textContent());
  await session(kept + 6);
  await expect(rounds).toHaveText(String(kept));
  const choice = await page.getByRole('button', { name: /^Keep round \d+ instead$/ }).evaluateHandle(b => b.parentElement!);
  expect(await page.getByRole('button', { name: 'Save training' }).evaluate(async (save: HTMLButtonElement, box) => {
    save.click();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    return box.querySelector('button')!.disabled;
  }, choice)).toBe(true);
  await expect(page.getByText(`Saved. Student has trained for ${kept} rounds.`)).toBeVisible();
  await toGarage(page);
  await expect(card(page, 'Student')).toContainText(`${kept} rounds`);
});

test('leaving with a new brain that learned nothing does not replace the trained one', async ({ page }) => {
  await losing(page);
  await page.reload();
  await create(page, 'Student', 'zippy');
  await page.getByRole('link', { name: 'Train', exact: true }).click();
  await page.getByRole('radio', { name: /^Big/ }).check();
  await page.getByRole('button', { name: 'Start over with this brain' }).click();
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect.poll(async () => { const n = Number(await page.getByTestId('rounds').textContent()); return n >= 6 && n < 50; }, { timeout: 60_000 }).toBe(true);
  await page.getByRole('link', { name: 'Garage', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your garage' })).toBeVisible();
  await expect(page.getByText(/This training made it worse/)).toBeVisible();
  await expect(card(page, 'Student')).toContainText('50 rounds');
  await expect(card(page, 'Student').getByRole('button', { name: /^Standard brain/ })).toBeVisible();
});

test('sparring partners: all, none, several and its past self', async ({ page }) => {
  await create(page, 'Loner', 'zippy');
  await page.getByRole('link', { name: 'Train', exact: true }).click();
  const start = page.getByRole('button', { name: /^(Start|Continue) training$/ }), picked = page.getByTestId('picked');
  await page.locator('summary', { hasText: 'Sparring partners' }).click();
  await page.getByRole('button', { name: 'None partners' }).click();
  await expect(picked).toHaveText(/^0 of/);
  await expect(start).toBeDisabled();
  await expect(page.getByText('Choose at least one sparring partner first.')).toBeVisible();
  await page.getByRole('checkbox', { name: /Its past self/ }).check();
  await page.getByRole('checkbox', { name: /^Dozer/ }).check();
  await expect(picked).toHaveText(/^2 of/);
  await page.getByLabel('Watch it against').selectOption('past');
  await expect(page.getByTestId('watching')).toContainText('against Its past self');
  await train(page, 1);
  await page.getByRole('button', { name: 'All partners' }).click();
  await expect(picked).toHaveText(/^(\d+) of \1$/);
});

test('parts that break off are listed, and are back when the fight starts over', async ({ page }) => {
  await create(page, 'Fragile', 'dozer');
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await firstFight(page, 'Glazier');
  await page.getByRole('button', { name: 'Skip to the result' }).click();
  await expect(page.locator('.result h2')).toBeVisible();
  // A real fight may break nothing. This turns the stored one into glass robots in a ring so small that they start out overlapping.
  await page.route('**/api/fights/*', async r => {
    const a = await (await r.fetch()).json();
    a.data.rules = { ...a.data.rules, breakForce: 1, ringRadius: .2 }; a.data.fighters[1] = a.data.fighters[0];
    await r.fulfill({ json: a });
  });
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await page.getByRole('link', { name: /^Replay Fragile/ }).click();
  const body = page.getByRole('meter', { name: /^Body of/ }), lost = page.locator('.lost').filter({ hasText: 'Lost: ' }), skip = page.getByRole('button', { name: 'Skip to the result' });
  await skip.click();
  await expect(lost.first()).toContainText(/(wheel|armour)/);
  const all = await lost.allTextContents(), bodies = () => body.evaluateAll(x => x.map(e => Number(e.getAttribute('aria-valuenow')))), worn = await bodies();
  expect(Math.min(...worn)).toBeLessThan(100);
  // In one go, so that the fight cannot get anywhere before it is paused.
  await page.evaluate(() => { for (const t of ['Watch again', 'Pause']) [...document.querySelectorAll('button')].find(b => b.textContent === t)!.click(); });
  await expect(lost).toHaveCount(0);
  expect(await bodies()).toEqual([100, 100]);
  await skip.click();
  await expect.poll(() => lost.allTextContents()).toEqual(all);
  expect(await bodies()).toEqual(worn);
});

test('training from an older version counts as none', async ({ page }) => {
  await create(page, 'Relic', 'dozer');
  await tamper(page, 'brain');
  await toGarage(page);
  await expect(card(page, 'Relic')).toContainText('older version of the game');
  await page.getByRole('link', { name: 'Fight Relic' }).click();
  await expect(page.getByRole('button', { name: 'Start the fight' })).toBeDisabled();
  await page.getByRole('link', { name: 'Train it first' }).click();
  await expect(page.getByRole('button', { name: /^(Start|Continue) training$/ })).toBeEnabled();
});

test('a robot with parts that no longer exist can be exported or deleted, and harms nothing else', async ({ page }) => {
  await create(page, 'Fossil', 'dozer');
  await tamper(page, 'design');
  await toGarage(page);
  await expect(card(page, 'Fossil')).toContainText('can no longer be used');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Fossil' }).click();
  expect(await readFile(await (await download).path(), 'utf8')).toContain('plate');
  await page.getByRole('link', { name: 'Arena' }).click();
  await expect(page.getByRole('heading', { name: 'You need a robot to fight' })).toBeVisible();
  await toGarage(page);
  await page.getByRole('button', { name: 'Delete Fossil' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(card(page, 'Fossil')).toHaveCount(0);
});

test('a chain of parts that got too long can be shortened again', async ({ page }) => {
  await create(page, 'Ladder', '');
  for (let i = 1; i <= 9; i++) {
    await page.locator(`[data-path="${Array(i).fill('front').join('.')}"]`).click();
    await page.locator('[data-part="frame"]').click();
  }
  await page.getByRole('button', { name: 'Save robot' }).click();
  await expect(page.getByText(/Saved Ladder/)).toBeVisible();
  await toGarage(page);
  await expect(card(page, 'Ladder')).toContainText('chained too deep');
  await page.getByRole('link', { name: 'Build Ladder' }).click();
  await page.locator(`[data-path="${Array(9).fill('front').join('.')}"]`).click();
  // Even with a wider font, as some systems have, no row may run under the 3D view.
  expect(await page.locator('.tree').evaluate(t => { (t as HTMLElement).style.letterSpacing = '.06em'; const right = t.getBoundingClientRect().right; return Math.max(...[...t.querySelectorAll('button, button *')].map(x => x.getBoundingClientRect().right)) - right; })).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'test-results/chain.png' });
  await page.getByRole('button', { name: 'Remove frame' }).click();
  await expect(page.locator('.verdict')).not.toContainText('chained too deep');
});

test('mirroring skips a twin that has no such slot', async ({ page }) => {
  await create(page, 'Lopsided', '');
  const mirror = page.getByRole('checkbox', { name: 'Mirror left and right' }), put = async (slot: string, part: string) => { await page.locator(`[data-path="${slot}"]`).click(); await page.locator(`[data-part="${part}"]`).click(); };
  await mirror.uncheck();
  await put('fl', 'frame'); await put('fr', 'wheel');
  await mirror.check();
  await put('fl.left', 'skid');
  await expect(page.locator('[data-path="fl.left"]')).toContainText('Skid');
  await expect(page.locator('.verdict')).toContainText('Allowed in the ring');
});

test('export and import, and refuse a damaged file', async ({ page }) => {
  await create(page, 'Traveller', 'spider');
  await toGarage(page);
  await page.getByRole('button', { name: 'More for Traveller' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  const text = await readFile(await (await download).path(), 'utf8'), robot = JSON.parse(text);
  expect(robot.brain.theta.length).toBeGreaterThan(100);

  await page.getByRole('button', { name: 'More for Traveller' }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(card(page, 'Traveller')).toHaveCount(0);

  // Importing is for a garage that is in use, not for newcomers.
  await create(page, 'Keeper', '');
  await toGarage(page);
  const load = (body: string) => page.getByLabel('Robot file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(body) });
  await load(text);
  await expect(card(page, 'Traveller')).toHaveCount(1);
  await expect(card(page, 'Traveller')).toContainText(`${robot.brain.generations} rounds`);

  // Every reason to refuse a file is in transfer.test.ts.
  await load(JSON.stringify({ ...robot, brain: { ...robot.brain, theta: robot.brain.theta.slice(1) } }));
  await expect(page.getByRole('alert').filter({ hasText: /wrong length/ })).toBeVisible();
  await expect(card(page, 'Traveller')).toHaveCount(1);
});

test('an over-budget robot can be kept but not trained or fought', async ({ page }) => {
  await create(page, 'Greedy', '');
  await expect(page.locator('.verdict')).toContainText('Needs at least one motor');
  const fit = async (slot: string, part: string) => {
    await page.locator(`[data-path="${slot}"]`).click();
    await page.locator(`[data-part="${part}"]`).click();
    await page.getByRole('radio', { name: /Large/ }).check();
  };
  await fit('fl', 'leg'); await fit('bl', 'leg'); await fit('front', 'spinner'); await fit('back', 'flipper'); await fit('top', 'spinner');
  await expect(page.locator('.verdict')).toContainText('budget is');
  await page.getByRole('link', { name: 'Train', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Fix the robot before training it' })).toBeVisible();
  await page.getByRole('link', { name: 'Fight', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start the fight' })).toBeDisabled();
});

test('a robot can get a big or a custom brain, and keeps the saved one until the new training is saved', async ({ page }) => {
  await create(page, 'Thinker', 'zippy');
  await page.getByRole('link', { name: 'Train', exact: true }).click();
  const tag = page.getByRole('button', { name: /brain of Thinker/ }), rounds = page.getByTestId('rounds'), over = page.getByRole('button', { name: 'Start over with this brain' });
  await expect(tag).toHaveText('Standard');
  await expect(page.getByText(/2,000 rounds or more/)).toBeHidden();
  await page.getByRole('radio', { name: /^Big/ }).check();
  await expect(page.getByText(/2,000 rounds or more/)).toBeVisible();
  // A new brain starts with the basics.
  await expect(page.getByRole('radio', { name: /^Auto/ })).toBeChecked();
  await over.click();
  await page.getByRole('button', { name: 'Keep this brain' }).click();
  await expect(rounds).toHaveText('50');
  await expect(page.getByRole('radio', { name: /^Standard/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: /^Spar/ })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Continue training' })).toBeVisible();
  await page.getByRole('radio', { name: /^Big/ }).check();
  await over.click();
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect.poll(async () => Number(await rounds.textContent()), { timeout: 60_000 }).toBeLessThan(50);
  await expect.poll(async () => Number(await rounds.textContent()), { timeout: 60_000 }).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Stop training' }).click();
  await page.getByRole('button', { name: 'Back to the saved brain' }).click();
  await expect(rounds).toHaveText('50');
  await expect(page.getByRole('radio', { name: /^Standard/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: /^Spar/ })).toBeChecked();

  await page.getByRole('radio', { name: /^Custom/ }).check();
  await page.getByLabel('Layer 1: units').fill('500');
  await page.getByLabel('Layer 1: units').blur();
  await expect(page.getByRole('alert').filter({ hasText: 'from 1 to 128' })).toBeVisible();
  await page.getByLabel('Layer 1: units').fill('128');
  await page.getByRole('button', { name: 'Add a layer' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'the limit is 10000' })).toBeVisible();
  await page.getByLabel('Layer 2: units').fill('8');
  await page.getByRole('radio', { name: /^relu/ }).check();
  await page.getByLabel(/^Memory/).fill('2');
  // Straight from the field: leaving it must not swallow the click.
  await over.click();
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect.poll(async () => { const n = Number(await rounds.textContent()); return n > 0 && n < 50; }, { timeout: 60_000 }).toBe(true);
  await page.getByRole('button', { name: 'Stop training' }).click();
  await page.getByRole('button', { name: 'Save training' }).click();
  await expect(tag).toHaveText('Custom');
  await page.reload();
  await expect(page.getByLabel('Layer 2: units')).toHaveValue('8');
  await page.getByRole('radio', { name: /^Big/ }).check();
  await page.getByRole('radio', { name: /^Custom/ }).check();
  await expect(page.getByLabel('Layer 1: units')).toHaveValue('128');
  await expect(page.getByRole('button', { name: 'Continue training' })).toBeVisible();
  await toGarage(page);
  await card(page, 'Thinker').getByRole('button', { name: /^Custom brain/ }).click();
  await expect(card(page, 'Thinker').locator('.net')).toContainText('128 + 8 units');
  await expect(card(page, 'Thinker').locator('.net')).toContainText('relu');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Leaderboard', exact: true }).click();
  await expect(page.getByRole('row', { name: /Dozer/ }).getByRole('button', { name: /brain of Dozer/ })).toHaveText('Standard');
});

test('the network on the build page follows a saved change of motors', async ({ page }) => {
  await create(page, 'Shrinker', 'zippy');
  const weights = async () => { await page.getByRole('button', { name: /brain of Shrinker/ }).click(); const t = await page.locator('.robot-head .net').textContent(); await page.keyboard.press('Escape'); return t; };
  expect(await weights()).toContain('Weights771');
  await page.locator('[data-path="left"]').click();
  await page.getByRole('button', { name: /^Remove/ }).click();
  await page.getByRole('button', { name: 'Save robot' }).click();
  await expect(page.getByText(/Saved Shrinker/)).toBeVisible();
  expect(await weights()).toContain('Weights595');
});
