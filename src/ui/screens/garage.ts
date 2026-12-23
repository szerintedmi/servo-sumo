import { trained } from '../../core/brains.ts';
import type { Design } from '../../core/design.ts';
import { loadPhysics } from '../../core/physics.ts';
import { type RobotRecord, store } from '../../store/index.ts';
import { cleanName, copyName, exportRobot, importRobot, NAME_MAX } from '../../store/transfer.ts';
import { ask, fill, h, message, toast } from '../dom.ts';
import { online, type Standings, standings } from '../online.ts';
import { problems, untrainedNote } from '../robot-info.ts';
import { go, type Screen } from '../screen.ts';
import { banner, popMenu } from '../widgets.ts';

const CORE_ONLY: Design = { root: { type: 'core', size: 'm' } };
const nameField = (value: string) => h('label', { class: 'field' }, 'Name', h('input', { name: 'name', value, maxlength: NAME_MAX, required: true, autocomplete: 'off', autofocus: true }));
const readName = (f: HTMLFormElement) => cleanName(String(new FormData(f).get('name') ?? ''));
const needName = (f: HTMLFormElement) => (readName(f) ? null : 'Give the robot a name.');

export async function garageScreen(): Promise<Screen> {
  const mj = await loadPhysics();
  let all: RobotRecord[] = [], ranks: Standings | null = null, closed = false;
  const mine = h('div', { class: 'banners' }), house = h('div', { class: 'banners' });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-label': 'Robot file', onchange: () => void load() });

  async function refresh() {
    [all, ranks] = await Promise.all([store.robots(), standings()]);
    draw();
  }
  /** Agents and other windows may have been busy while the player was away. */
  async function look() {
    const now = await store.robots();
    if (closed || JSON.stringify(now) === JSON.stringify(all) || document.querySelector('dialog[open], .menu:popover-open')) return;
    all = now; draw();
  }
  const back = () => void look().catch(e => console.warn(e));
  function draw() {
    const own = all.filter(r => r.owner === 'me');
    fill(mine, own.length ? own.map(ownCard) : h('div', { class: 'empty' },
      h('h3', {}, 'No robots yet'), h('p', {}, 'Copy a house robot to start fighting right away, or build your own from a bare core.'),
      h('button', { type: 'button', class: 'btn main', onclick: () => void create() }, 'Build your first robot')));
    fill(house, all.filter(r => r.owner === 'house').map(r => banner(r, {
      rated: ranks?.of(r), body: [h('p', { class: 'blurb' }, r.blurb), h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => void create(r.id), 'aria-label': `Copy ${r.name}` }, 'Copy'),
        h('a', { class: 'btn', href: `#/arena//${r.id}`, 'aria-label': `Challenge ${r.name}` }, 'Challenge'))],
    })));
  }

  function ownCard(r: RobotRecord): HTMLElement {
    const item = (label: string, fn: () => unknown, cls = '') => h('button', { type: 'button', class: cls, onclick: () => void fn() }, label);
    if (r.unusable) return banner(r, {
      note: 'Its parts are from an older version of the game, so it can no longer be used.',
      body: [h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', 'aria-label': `Export ${r.name}`, onclick: () => save(r) }, 'Export'), h('button', { type: 'button', class: 'btn', 'aria-label': `Delete ${r.name}`, onclick: () => void remove(r) }, 'Delete'))],
    });
    const bad = problems(mj, r.design), more = h('button', { type: 'button', class: 'btn', 'aria-label': `More for ${r.name}` }, 'More');
    const menu = popMenu(`more-${r.id}`, more, item('Rename', () => rename(r)), item('Duplicate', () => duplicate(r)), item('Export', () => save(r)), r.training ? null : item('Delete', () => remove(r), 'danger'));
    const link = (page: string, label: string, cls = '') => h('a', { class: `btn ${cls}`, href: `#/${page}/${r.id}`, 'aria-label': `${label} ${r.name}` }, label);
    return banner(r, {
      rated: ranks?.of(r), note: r.training ? `Your agent is training it: round ${r.training.round} of ${r.training.of}. Until that ends it can't be changed here.` : r.held ? `Its latest state is only in this browser. ${r.held}` : bad.length ? `Can't fight yet: ${bad[0]}` : untrainedNote(r),
      body: [h('div', { class: 'row' }, r.training ? h('button', { type: 'button', class: 'btn', 'aria-label': `Stop training ${r.name}`, onclick: () => void stop(r) }, 'Stop training') : [link('build', 'Build', bad.length ? 'main' : ''), link('train', 'Train', !bad.length && !trained(r.brain) ? 'main' : '')], link('arena', 'Fight', !bad.length && trained(r.brain) ? 'main' : ''), more), menu],
    });
  }

  async function create(from = '') {
    const houses = all.filter(r => r.owner === 'house');
    const pick = h('select', { name: 'from' }, h('option', { value: '' }, 'A bare core'), houses.map(r => h('option', { value: r.id, selected: r.id === from }, `A copy of ${r.name}`)));
    const keep = h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'keep', checked: true }), 'Keep its training');
    const name = nameField('');
    const sync = () => { keep.hidden = !houses.find(r => r.id === pick.value)?.brain; };
    pick.addEventListener('change', sync); sync();
    let form!: FormData;
    const v = await ask('New robot', [name, h('label', { class: 'field' }, 'Start from', pick), keep],
      [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Create robot', kind: 'main' }], f => { form = new FormData(f); return needName(f); });
    if (v !== 'ok') return;
    const src = houses.find(r => r.id === form.get('from'));
    const r = await store.create({ name: cleanName(String(form.get('name'))), design: src?.design ?? CORE_ONLY, brain: src && form.has('keep') ? src.brain : null });
    go(`#/build/${r.id}`);
  }
  async function rename(r: RobotRecord) {
    let name = '';
    if (await ask(`Rename ${r.name}`, nameField(r.name), [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Rename', kind: 'main' }], f => { name = readName(f); return needName(f); }) !== 'ok') return;
    try { await store.update(r.id, { name }); } catch (e) { toast(`Could not rename it. ${message(e)}`, true); }
    await refresh();
  }
  async function stop(r: RobotRecord) {
    try { await store.stop(r.id); await refresh(); toast(`The training of ${r.name} is stopped. What was saved so far is kept.`); } catch (e) { toast(message(e), true); }
  }
  async function duplicate(r: RobotRecord) {
    const copy = await store.create({ name: copyName(r.name), design: r.design, brain: r.brain });
    await refresh();
    toast(`${copy.name} is in your garage. It starts with a fresh rating.`);
  }
  function save(r: RobotRecord) {
    const url = URL.createObjectURL(new Blob([exportRobot(r)], { type: 'application/json' }));
    h('a', { href: url, download: `${r.name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase() || 'robot'}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  async function remove(r: RobotRecord) {
    const v = await ask(`Delete ${r.name}?`, h('p', {}, 'Its design and training will be gone, and it leaves the leaderboard. Export it first if you may want it back.'), [{ value: '', label: 'Keep it' }, { value: 'ok', label: 'Delete', kind: 'danger' }]);
    if (v !== 'ok') return;
    try { await store.remove(r.id, r); } catch (e) { toast(`${r.name} was not deleted. ${message(e)}`, true); await refresh(); return; }
    const now = ranks ?? await standings(), rated = now?.of(r);
    if (!now) toast(`The leaderboard cannot be reached. If ${r.name} is on it, take it off in your account settings.`, true);
    if (rated?.active) await online.retire(rated.id).catch(e => toast(`${r.name} is still on the leaderboard. ${message(e)}`, true));
    await refresh();
    toast(`Deleted ${r.name}.`);
  }
  async function load() {
    const f = file.files?.[0];
    if (!f) return;
    try {
      if (f.size > 5e6) throw new Error('This file is too big to be a robot.');
      const r = await store.create(importRobot(await f.text()));
      await refresh();
      toast(`Imported ${r.name}.`);
    } catch (e) { toast(`Could not import ${f.name}. ${message(e)}`, true); }
    file.value = '';
  }

  await refresh();
  addEventListener('focus', back);
  return {
    title: 'Garage', nav: 'garage', dispose() { closed = true; removeEventListener('focus', back); },
    el: h('div', { class: 'page garage' },
      h('div', { class: 'page-head' }, h('h1', {}, 'Your stable'), h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Import'), file,
        h('button', { type: 'button', class: 'btn main', onclick: () => void create() }, 'New robot'))),
      mine, h('div', { class: 'page-head second' }, h('h2', {}, 'House robots'), h('p', {}, 'Copy one as a starting point, or challenge it.')), house),
  };
}
