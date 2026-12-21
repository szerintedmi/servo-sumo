import type { RobotRecord } from '../store/index.ts';
import { h } from './dom.ts';
import { portrait } from './portrait.ts';
import { elo, PAINT, paintOf, record } from './robot-info.ts';

/** A picture that fills in once the robot has been drawn. */
export function picture(r: Pick<RobotRecord, 'id' | 'design'>, paint = PAINT[paintOf(r.id)]): HTMLImageElement {
  const img = h('img', { class: 'portrait', alt: '', width: 360, height: 280 });
  img.style.visibility = 'hidden';
  portrait(r.design, paint).then(url => { img.src = url; img.style.visibility = ''; }, e => console.warn('No picture for this robot.', e));
  return img;
}

/** A nobori: the tall flag that announces a wrestler. */
export function banner(r: RobotRecord, opts: { paint?: string; level?: 'h2' | 'h3'; body?: (Node | null)[]; note?: string | null; rating?: boolean } = {}): HTMLElement {
  return h('article', { class: 'banner', style: `--paint:${opts.paint ?? PAINT[paintOf(r.id)]}`, 'data-robot': r.id },
    h('div', { class: 'cloth' },
      h(opts.level ?? 'h3', {}, r.name),
      h('div', { class: 'window' }, picture(r, opts.paint)),
      opts.rating === false ? null : h('dl', { class: 'facts' },
        h('div', {}, h('dt', {}, 'Elo'), h('dd', { class: 'elo' }, elo(r.elo))),
        h('div', {}, h('dt', {}, 'Record'), h('dd', { title: record(r) }, `${r.wins}-${r.losses}-${r.draws}`)),
        h('div', {}, h('dt', {}, 'Training'), h('dd', {}, r.brain ? `${r.brain.generations} rounds` : 'None yet'))),
      opts.note ? h('p', { class: 'note' }, opts.note) : null,
      opts.body));
}

/** Heading and tabs shared by the pages about one robot. */
export function robotHeader(r: RobotRecord, tab: 'build' | 'train', extra?: Node): HTMLElement {
  const link = (id: string, label: string) => h('a', { href: `#/${id}/${encodeURIComponent(r.id)}`, 'aria-current': id === tab ? 'page' : null }, label);
  return h('div', { class: 'robot-head', style: `--paint:${PAINT[paintOf(r.id)]}` },
    h('h1', {}, r.name), h('nav', { 'aria-label': `${r.name} pages` }, link('build', 'Build'), link('train', 'Train'), link('arena', 'Fight')), extra ?? null);
}
export const missing = () => new Error('This robot no longer exists. It may have been deleted.');
