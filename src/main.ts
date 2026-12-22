import './ui/style.css';
import { fill, h, message } from './ui/dom.ts';
import type { Mount, Screen } from './ui/screen.ts';
import { arenaScreen } from './ui/screens/arena.ts';
import { garageScreen } from './ui/screens/garage.ts';
import { leaderboardScreen } from './ui/screens/leaderboard.ts';
import { accountScreen, onlineScreen } from './ui/screens/online.ts';
import { replayScreen } from './ui/screens/replay.ts';
import { trainingScreen } from './ui/screens/training.ts';
import { workshopScreen } from './ui/screens/workshop.ts';

const ROUTES: Record<string, Mount> = { garage: garageScreen, build: workshopScreen, train: trainingScreen, arena: arenaScreen, leaderboard: leaderboardScreen, replay: replayScreen, online: onlineScreen, account: accountScreen };
const main = document.getElementById('main')!;
let current: Screen | null = null, shown = '', turn = 0, asking = false, first = true;

async function route() {
  const hash = location.hash || '#/garage';
  if (hash === shown || asking) return;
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
  // A screen may settle on another address, as the sign-in landing does.
  shown = location.hash || shown;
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
void route();
