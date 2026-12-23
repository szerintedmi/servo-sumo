import './ui/style.css';
import { drawAccount, returnTo, syncAccount } from './ui/account.ts';
import { fill, h, message, toast } from './ui/dom.ts';
import type { Mount, Screen } from './ui/screen.ts';
import { accountScreen } from './ui/screens/account.ts';
import { arenaScreen } from './ui/screens/arena.ts';
import { connectScreen } from './ui/screens/connect.ts';
import { garageScreen } from './ui/screens/garage.ts';
import { leaderboardScreen } from './ui/screens/leaderboard.ts';
import { robotScreen } from './ui/screens/robot.ts';
import { replayScreen } from './ui/screens/replay.ts';
import { runScreen } from './ui/screens/run.ts';
import { trainingScreen } from './ui/screens/training.ts';
import { workshopScreen } from './ui/screens/workshop.ts';
import { icon, type IconName } from './ui/icons.ts';
import { startTips } from './ui/tip.ts';

const ROUTES: Record<string, Mount> = { garage: garageScreen, build: workshopScreen, train: trainingScreen, arena: arenaScreen, leaderboard: leaderboardScreen, replay: replayScreen, account: accountScreen, connect: connectScreen, run: runScreen, robot: robotScreen };
const main = document.getElementById('main')!;
let current: Screen | null = null, shown = '', turn = 0, asking = false, first = true;

/** Where the browser lands after a sign-in. */
function landed() {
  const how = location.hash.match(/^#\/account\/(done|cancelled|failed)$/)?.[1];
  if (!how) return;
  history.replaceState(null, '', returnTo());
  if (how === 'done') toast('You are signed in.');
  else toast(how === 'cancelled' ? 'Sign-in was cancelled.' : 'Sign-in did not work. Try again.', true);
}

async function route(again = false) {
  landed();
  const hash = location.hash || '#/garage';
  if ((hash === shown && !again) || asking) return;
  if (current?.canLeave) {
    asking = true;
    const ok = await current.canLeave();
    asking = false;
    if (!ok) { history.replaceState(null, '', shown); return; }
  }
  const mine = ++turn, target = location.hash || '#/garage', [name, ...params] = target.replace(/^#\//, '').split('/').map(decodeURIComponent);
  shown = target;
  current?.dispose?.();
  current = null;
  fill(main, h('p', { class: 'loading' }, 'Sweeping the ring…'));
  let next: Screen;
  try {
    next = await (Object.hasOwn(ROUTES, name) ? ROUTES[name] : garageScreen)(params);
  } catch (e) {
    console.error(e);
    next = { title: 'Something went wrong', el: h('section', { class: 'empty' }, h('h1', {}, 'This page could not open'), h('p', {}, message(e)), h('a', { class: 'btn main', href: '#/garage' }, 'Back to the garage')) };
  }
  if (mine !== turn) { next.dispose?.(); return; }
  current = next;
  // Not if the player is already on the way to another page.
  if (next.address && (location.hash || '#/garage') === target) { history.replaceState(null, '', next.address); shown = next.address; }
  document.title = `${next.title} | Servo Sumo`;
  for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-nav]')) {
    if (a.dataset.nav === next.nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  fill(main, next.el);
  scrollTo(0, 0);
  if (!first) main.focus({ preventScroll: true });
  first = false;
}

addEventListener('hashchange', () => void route());
addEventListener('beforeunload', e => { if (current?.dirty?.()) e.preventDefault(); });
document.querySelector<HTMLAnchorElement>('.skip')!.addEventListener('click', e => { e.preventDefault(); main.focus(); });
// Someone signed out or in: what the page shows may no longer be theirs. Unsaved work is, and it needs no account.
addEventListener('account', () => { if (!current?.dirty?.()) void route(true); });
addEventListener('account-stale', () => void syncAccount());
addEventListener('focus', () => void syncAccount());
document.addEventListener('visibilitychange', () => { if (!document.hidden) void syncAccount(); });
for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-nav]')) a.prepend(icon(({ garage: 'garage', arena: 'fight', leaderboard: 'trophy' } as Record<string, IconName>)[a.dataset.nav!]));
startTips();
void route();
void drawAccount();
