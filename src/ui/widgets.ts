import { type Elsewhere, type RobotRecord, store } from '../store/index.ts';
import { ask, h, message, toast } from './dom.ts';
import type { OnlineRobot } from './online.ts';
import { copyName } from '../store/transfer.ts';
import { brainTag } from './brain.ts';
import { portrait } from './portrait.ts';
import { PAINT, paintOf, rating, record } from './robot-info.ts';

/** A picture that fills in once the robot has been drawn. */
export function picture(r: Pick<RobotRecord, 'id' | 'design'>, paint = PAINT[paintOf(r.id)]): HTMLImageElement {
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

/** A nobori: the tall flag that announces a wrestler. */
export function banner(r: RobotRecord, opts: { paint?: string; level?: 'h2' | 'h3'; body?: (Node | null)[]; note?: string | null; /** Its entry on the leaderboard, if it has one. */ rated?: OnlineRobot } = {}): HTMLElement {
  return h('article', { class: 'banner', style: `--paint:${opts.paint ?? PAINT[paintOf(r.id)]}`, 'data-robot': r.id },
    h('div', { class: 'cloth' },
      h(opts.level ?? 'h3', {}, r.name),
      h('div', { class: 'window' }, picture(r, opts.paint)),
      h('dl', { class: 'facts' },
        h('div', {}, h('dt', {}, 'Elo'), h('dd', { class: 'elo' }, opts.rated ? rating(opts.rated) : 'None yet')),
        h('div', {}, h('dt', {}, 'Record'), h('dd', opts.rated ? { title: record(opts.rated) } : {}, opts.rated ? wld(opts.rated) : 'None yet')),
        h('div', {}, h('dt', {}, 'Training'), h('dd', {}, r.brain ? `${r.brain.generations} rounds` : 'None yet')),
        r.unusable ? null : h('div', {}, h('dt', {}, 'Brain'), h('dd', {}, brainTag(r.name, r.design, r.brain ? r.brain.net : opts.rated?.net)))),
      opts.note ? h('p', { class: 'note' }, opts.note) : null,
      opts.body));
}

/** Heading and tabs shared by the pages about one robot. */
export function robotHeader(r: RobotRecord, tab: 'build' | 'train', extra?: Node): HTMLElement {
  const link = (id: string, label: string) => h('a', { href: `#/${id}/${encodeURIComponent(r.id)}`, 'aria-current': id === tab ? 'page' : null }, label);
  return h('div', { class: 'robot-head', style: `--paint:${PAINT[paintOf(r.id)]}` },
    h('h1', {}, r.name), h('nav', { 'aria-label': `${r.name} pages` }, link('build', 'Build'), link('train', 'Train'), link('arena', 'Fight')), h('div', { class: 'brain-fact' }, 'Brain: ', brainTag(r.name, r.design, r.brain?.net)), extra ?? null);
}
export const wld = (r: OnlineRobot) => `${r.wins}-${r.losses}-${r.draws}`;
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
