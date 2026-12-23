import { type Elsewhere, type MatchRecord, type RobotRecord, store } from '../store/index.ts';
import { ask, fill, h, message, toast } from './dom.ts';
import { icon, type IconName } from './icons.ts';
import { type OnlineRobot, standings } from './online.ts';
import { copyName } from '../store/transfer.ts';
import { brainTag } from './brain.ts';
import { portrait } from './portrait.ts';
import { eloChange, PAINT, paintKey, paintOf, rating, record, resultText } from './robot-info.ts';
import { tip } from './tip.ts';

/** A picture that fills in once the robot has been drawn. */
export function picture(r: Pick<RobotRecord, 'id' | 'design'> & { source?: string | null }, paint = PAINT[paintOf(paintKey(r))]): HTMLImageElement {
  const img = h('img', { class: 'portrait', alt: '', width: 360, height: 280 });
  img.style.visibility = 'hidden';
  portrait(r.design, paint).then(url => { img.src = url; img.style.visibility = ''; }, e => console.warn('No picture for this robot.', e));
  return img;
}

/** A button with a menu that opens under it. Choosing an item closes the menu. */
export function popMenu(id: string, button: HTMLButtonElement, ...body: (Node | null)[]): HTMLElement {
  const menu = h('div', { id, popover: 'auto', class: 'menu' }, body);
  button.setAttribute('popovertarget', id);
  menu.addEventListener('click', e => { if ((e.target as Element).closest('a, button')) menu.hidePopover(); });
  menu.addEventListener('toggle', e => {
    if ((e as ToggleEvent).newState !== 'open') return;
    // Browsers without anchor positioning; the others have placed it already (see .menu in style.css).
    if (!CSS.supports('position-area', 'block-end')) {
      const b = button.getBoundingClientRect(), m = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(innerWidth - m.width - 8, b.right - m.width))}px`;
      menu.style.top = `${b.bottom + m.height + 8 > innerHeight ? b.top - m.height - 6 : b.bottom + 6}px`;
    }
    menu.querySelector<HTMLElement>('a, button')?.focus();
  });
  return menu;
}

/** Where a robot is on its way: built, trained, and on the leaderboard. */
export interface Way { built: boolean; trained: boolean; ranked: boolean }
type Step = 'build' | 'train' | 'arena';
const STEPS: [Step, string, IconName, keyof Way][] = [['build', 'Build', 'build', 'built'], ['train', 'Train', 'train', 'trained'], ['arena', 'Fight', 'fight', 'ranked']];
/** The step a robot should take next. */
export const nextStep = (w: Way): Step => STEPS.find(([, , , done]) => !w[done])?.[0] ?? 'arena';
/** Build, train, fight: the way of every robot, as links. `on`: the page that is open. Without one, the next step stands out. */
export function steps(r: Pick<RobotRecord, 'id' | 'name'>, way: Way, on?: Step): HTMLElement {
  const next = nextStep(way);
  return h('ol', { class: `steps ${on ? '' : 'small'}` }, STEPS.map(([id, label, sign, done]) => h('li', { class: `${way[done] ? 'done' : ''} ${!on && id === next ? 'next' : ''}` },
    h('a', { href: `#/${id}/${encodeURIComponent(r.id)}`, 'aria-current': id === on ? 'page' : null, 'aria-label': on ? label : `${label} ${r.name}`, 'aria-description': way[done] ? 'Done' : id === next ? 'Next step' : null },
      h('i', {}, icon(way[done] ? 'check' : sign)), label))));
}

/** How far the server is with the fights that give a robot its rank. */
export function settling(r: OnlineRobot): HTMLElement {
  const pct = Math.round(r.progress * 100);
  return h('div', { class: 'settling', ...tip('It fights on by itself until its rating is reliable, which takes about 350 fights.') },
    h('div', { class: 'bar', role: 'progressbar', 'aria-label': `Calculating the rank of ${r.name}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct }, h('i', { style: `width:${Math.max(3, pct)}%` })), h('small', {}, `Calculating rank, ${r.matches} ${r.matches === 1 ? 'fight' : 'fights'}`));
}
/** Wins, losses and draws as one bar. The numbers belong next to it, so it says nothing to screen readers. */
export const wdlBar = (won: number, lost: number, drawn: number) => h('div', { class: 'wdl', 'aria-hidden': 'true' },
  ([['won', won], ['lost', lost], ['drawn', drawn]] as const).map(([k, n]) => (n ? h('i', { class: k, style: `flex-grow:${n}` }) : null)));

/** A nobori: the tall flag that announces a wrestler. */
export function banner(r: RobotRecord, opts: { paint?: string; level?: 'h1' | 'h2' | 'h3'; /** Whose it is. */ by?: string; /** The page with its results. */ results?: string; /** Its place on the leaderboard, in words. */ rank?: string; body?: (Node | null)[]; note?: string | null; /** Its entry on the leaderboard, if it has one. */ rated?: OnlineRobot } = {}): HTMLElement {
  const o = opts.rated;
  return h('article', { class: 'banner', style: `--paint:${opts.paint ?? PAINT[paintOf(r.id)]}`, 'data-robot': r.id },
    h('div', { class: 'cloth' },
      h(opts.level ?? 'h3', {}, r.name), opts.by ? h('p', {}, opts.by) : null,
      h('div', { class: 'window' }, picture(r, opts.paint)),
      h('dl', { class: 'facts' },
        opts.rank ? h('div', {}, h('dt', {}, 'Rank'), h('dd', {}, opts.rank)) : null,
        o ? h('div', {}, h('dt', {}, 'Elo'), h('dd', { class: 'elo' }, rating(o))) : null,
        o ? h('div', {}, h('dt', {}, 'Record'), h('dd', { title: record(o) }, opts.results ? h('a', { href: opts.results, 'aria-label': `Results of ${r.name}: ${record(o)}` }, wld(o)) : wld(o))) : null,
        r.brain ? h('div', {}, h('dt', {}, 'Training'), h('dd', {}, `${r.brain.generations} rounds`)) : null,
        r.unusable ? null : h('div', {}, h('dt', {}, 'Brain'), h('dd', {}, brainTag(r.name, r.design, r.brain ? r.brain.net : o?.net)))),
      o?.active && !o.settled ? settling(o) : null,
      opts.note ? h('p', { class: 'note' }, opts.note) : null,
      opts.body));
}

/** Heading and way of the pages about one robot. `way` can be called again when something changed. */
export function robotHeader(r: RobotRecord, on: Step, way: Omit<Way, 'ranked'>, extra?: Node): { el: HTMLElement; way(w: Partial<Way>): void } {
  const now: Way = { ...way, ranked: false }, slot = h('nav', { 'aria-label': `${r.name}: build, train, fight` });
  const set = (w: Partial<Way>) => { fill(slot, steps(r, Object.assign(now, w), on)); };
  set({});
  void standings().then(s => { if (s?.of(r)?.active) set({ ranked: true }); });
  return { el: h('div', { class: 'robot-head', style: `--paint:${PAINT[paintOf(r.id)]}` }, h('h1', {}, r.name), slot,
    // The arena shows it on the flag below.
    on === 'arena' ? null : h('div', { class: 'brain-fact' }, 'Brain: ', brainTag(r.name, r.design, r.brain?.net)), extra ?? null), way: set };
}

/** Pictures of robots to choose one from. `value`: the id chosen at first. */
export function robotTiles(name: string, groups: { label: string; robots: Pick<RobotRecord, 'id' | 'name' | 'design'>[]; note?: (id: string) => string }[], value: string): HTMLElement {
  return h('div', { class: 'tiles-box' }, groups.filter(g => g.robots.length).map((g, _, all) => h('fieldset', {}, h('legend', { class: all.length > 1 ? '' : 'sr' }, g.label), h('div', { class: 'tiles' }, g.robots.map(r => h('label', { class: 'tile' },
    h('input', { type: 'radio', name, value: r.id, checked: r.id === value }), h('span', {}, picture(r), h('b', {}, r.name), g.note ? h('small', {}, g.note(r.id)) : null)))))));
}
/** Asks for one robot out of several. Null if the player would rather not. */
export async function pickRobot(title: string, groups: Parameters<typeof robotTiles>[1], value: string): Promise<string | null> {
  let id: string | null = null;
  const v = await ask(title, robotTiles('robot', groups, value), [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Choose', kind: 'main' }], f => { id = new FormData(f).get('robot') as string | null; return id ? null : 'Choose a robot.'; }, 'wide');
  return v === 'ok' ? id : null;
}

/** Fights with their results, newest first. */
export function fightList(fights: MatchRecord[]): HTMLElement {
  return h('ul', { class: 'history' }, fights.map(m => {
    const names: [string, string] = [m.sides[0].name, m.sides[1].name], side = (i: 0 | 1) => h('span', { class: m.winner === i ? 'won' : '' }, h('b', {}, names[i]), h('small', {}, eloChange(m.sides[i])));
    return h('li', {}, h('div', { class: 'pair' }, side(0), h('span', { class: 'vs' }, 'against'), side(1)), h('p', {}, resultText(m, names)),
      h('p', { class: 'quiet' }, h('time', { datetime: new Date(m.at).toISOString() }, new Date(m.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))),
      m.replayable ? h('a', { class: 'btn small', href: `#/replay/${m.id}`, 'aria-label': `Replay ${names[0]} against ${names[1]}` }, icon('play'), 'Replay') : h('span', {}));
  }));
}
export const wld = (r: Pick<OnlineRobot, 'wins' | 'losses' | 'draws'>) => `${r.wins}-${r.losses}-${r.draws}`;
export const unusable = () => new Error('This robot was built with parts from an older version of the game. You can still export or delete it in the garage.');
export const missing = () => new Error('This robot no longer exists. It may have been deleted.');
export const locked = (r: RobotRecord) => new Error(`Your agent is training ${r.name}. Wait until that is finished, or stop it in the garage.`);

/** The robot can't be saved because of what happened elsewhere. Offers to keep this work as another robot. Null if the player would rather not. */
export async function copyInstead(why: Elsewhere, r: Pick<RobotRecord, 'name' | 'design' | 'brain'>): Promise<RobotRecord | null> {
  if (await ask('This robot can\'t be saved', h('p', {}, `${why.message} You can keep your work as a new robot.`), [{ value: '', label: 'Not now' }, { value: 'copy', label: 'Save as a copy', kind: 'main' }]) !== 'copy') return null;
  let copy: RobotRecord;
  // Someone else may have signed in while the question was open. The work is not theirs.
  try { copy = await store.create({ ...r, name: copyName(r.name) }, why.owner); } catch (e) { toast(`Could not save. ${message(e)}`, true); return null; }
  toast(`${copy.name} is in your garage. It starts with a fresh rating.`);
  return copy;
}
