import { trained } from '../../core/brains.ts';
import type { Design } from '../../core/design.ts';
import { loadPhysics } from '../../core/physics.ts';
import { type RobotRecord, store } from '../../store/index.ts';
import { cleanName, copyName, exportRobot, importRobot, NAME_MAX } from '../../store/transfer.ts';
import { connectAgent } from '../agent.ts';
import { demoBout } from '../demo.ts';
import { ask, fill, h, message, toast } from '../dom.ts';
import { icon, type IconName } from '../icons.ts';
import { online, type Standings, standings } from '../online.ts';
import { problems, untrainedNote } from '../robot-info.ts';
import { go, type Screen } from '../screen.ts';
import { tip } from '../tip.ts';
import { banner, picture, popMenu, robotTiles, steps } from '../widgets.ts';

const CORE_ONLY: Design = { root: { type: 'core', size: 'm' } };
/** Asks for a bare core rather than a built-in robot. */
const CORE = 'core';
const results = (id: string) => `#/robot/${encodeURIComponent(id)}`;
const nameField = (value: string) => h('label', { class: 'field' }, 'Name', h('input', { name: 'name', value, maxlength: NAME_MAX, required: true, autocomplete: 'off', autofocus: true }));
const readName = (f: HTMLFormElement) => cleanName(String(new FormData(f).get('name') ?? ''));
const needName = (f: HTMLFormElement) => (readName(f) ? null : 'Give the robot a name.');

/** Bodies that differ most in how they fight, for a first choice. */
const STARTERS = ['dozer', 'crab', 'tosser', 'knocker', 'zippy', 'noodle'];

/** `#/garage/new/<id>` opens the dialog for a copy of that built-in robot. */
export async function garageScreen([task, from]: string[] = []): Promise<Screen> {
  const mj = await loadPhysics();
  let all: RobotRecord[] = [], ranks: Standings | null = null, closed = false;
  let demo: Awaited<ReturnType<typeof demoBout>> | null = null, welcomed = false;
  const root = h('div', { class: 'page garage' });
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
  /** A training that is ending is over within a minute or so, and then the robot is free again. */
  let following = false;
  /** When a stop was last asked for here. */
  let asked = -Infinity;
  async function follow() {
    if (following) return;
    following = true;
    while (!closed && all.some(r => r.training?.stopping)) { await new Promise(ok => setTimeout(ok, 2000)); if (!closed) await look().catch(e => console.warn(e)); }
    following = false;
  }
  function draw() {
    void follow();
    const own = all.filter(r => r.owner === 'me');
    if (!own.length) { welcome(); return; }
    demo?.dispose(); demo = null; welcomed = false;
    const more = h('button', { type: 'button', class: 'btn dots', 'aria-label': 'More for the garage' }, icon('dots'));
    fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Your garage'), h('div', { class: 'row' }, more,
      popMenu('garage-more', more, h('button', { type: 'button', onclick: () => file.click() }, 'Import a robot')), file,
      h('button', { type: 'button', class: 'btn', onclick: () => void connectAgent() }, 'Connect your agent'),
      h('button', { type: 'button', class: 'btn main', onclick: () => void create() }, icon('plus'), 'New robot'))),
      h('div', { class: 'banners' }, own.map(ownCard)));
  }
  /** What a newcomer sees: the game itself, the way of a robot, and bodies to start from. */
  function welcome() {
    if (welcomed) return;
    welcomed = true;
    const houses = all.filter(r => r.owner === 'house'), show = h('div', { class: 'show' });
    const act = (sign: IconName, name: string, text: string) => h('li', {}, icon(sign), h('b', {}, name), h('span', {}, text));
    const start = (r: RobotRecord) => h('button', { type: 'button', class: 'tile', 'aria-label': `Start with ${r.name}`, onclick: () => void create(r.id), ...tip(r.blurb ?? '') }, h('span', {}, picture(r), h('b', {}, r.name)));
    fill(root, h('section', { class: 'hero' },
      h('div', {}, h('h1', {}, 'Build a robot. Teach it sumo.'), h('ol', { class: 'acts' }, act('build', 'Build', 'From scratch, or from a starter design'), act('train', 'Train', 'It learns to move, then spars with other robots'), act('fight', 'Fight', 'Start one ranked fight, the rest run by themselves'))), show),
      h('div', { class: 'page-head' }, h('h2', {}, 'Choose a starting design'), h('button', { type: 'button', class: 'btn', onclick: () => void connectAgent() }, 'Connect your agent')),
      h('div', { class: 'tiles starters' }, h('button', { type: 'button', class: 'tile', onclick: () => void create(CORE), ...tip('Just the body. You add every part.') }, h('span', {}, picture({ id: '', design: CORE_ONLY }), h('b', {}, 'Build from scratch'))),
        STARTERS.map(id => houses.find(r => r.id === id)).filter(r => r !== undefined).map(start),
        h('button', { type: 'button', class: 'tile', onclick: () => void create() }, h('span', {}, icon('grid'), h('b', {}, 'All designs')))));
    const fighters = houses.filter(r => r.brain).sort(() => Math.random() - .5);
    if (fighters.length > 1) demoBout(fighters).then(d => { if (closed || !welcomed || demo) d.dispose(); else { demo = d; show.append(d.el); } }, e => console.warn('No demo.', e));
  }

  function ownCard(r: RobotRecord): HTMLElement {
    const item = (label: string, fn: () => unknown, cls = '') => h('button', { type: 'button', class: cls, onclick: () => void fn() }, label);
    if (r.unusable) return banner(r, {
      note: 'Its parts are from an older version of the game, so it can no longer be used.',
      body: [h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', 'aria-label': `Export ${r.name}`, onclick: () => save(r) }, 'Export'), h('button', { type: 'button', class: 'btn', 'aria-label': `Delete ${r.name}`, onclick: () => void remove(r) }, 'Delete'))],
    });
    const bad = problems(mj, r.design), rated = ranks?.of(r), more = h('button', { type: 'button', class: 'btn dots', 'aria-label': `More for ${r.name}` }, icon('dots'));
    const menu = popMenu(`more-${r.id}`, more, rated?.active ? h('a', { href: results(rated.id) }, 'Results') : null, item('Rename', () => rename(r)), item('Duplicate', () => duplicate(r)), item('Export', () => save(r)), r.training ? null : item('Delete', () => remove(r), 'danger'));
    return banner(r, {
      rated, results: rated?.active ? results(rated.id) : undefined, note: r.training?.stopping ? 'Its training is ending: a last check of what it learned. This can take a minute.' : r.training ? `Your agent is training it: round ${r.training.round} of ${r.training.of}. Until that ends it can't be changed here.` : r.held ? `Its latest state is only in this browser. ${r.held}` : bad.length ? `Can't fight yet: ${bad[0]}` : r.outdated ? untrainedNote(r) : null,
      body: [h('div', { class: 'row way' }, r.training ? [stopButton(r), h('a', { class: 'btn', href: `#/arena/${r.id}`, 'aria-label': `Fight ${r.name}` }, 'Fight')] : steps(r, { built: !bad.length, trained: trained(r.brain), ranked: !!rated?.active }), more), menu],
    });
  }

  /** `from`: a built-in robot to copy, or CORE. Without one the player chooses. */
  async function create(from = '') {
    const houses = all.filter(r => r.owner === 'house'), copied = houses.find(r => r.id === from);
    const bodies = from === CORE ? h('div', { class: 'chosen' }, picture({ id: '', design: CORE_ONLY }), h('p', {}, 'Just the body. You add every part.')) : copied ? h('div', { class: 'chosen' }, picture(copied), h('p', {}, copied.blurb))
      : robotTiles('from', [{ label: 'Starting design', robots: [{ id: '', name: 'Build from scratch', design: CORE_ONLY }, ...houses] }], '');
    const keepText = h('span', {}), keep = h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'keep' }), keepText);
    const chosen = (f: FormData) => copied ?? houses.find(r => r.id === f.get('from'));
    const sync = () => { const f = keep.closest('form'); const b = (f ? chosen(new FormData(f)) : copied)?.brain; keep.hidden = !b; keepText.textContent = `Copy training too (${b?.generations} rounds)`; };
    bodies.addEventListener('change', sync); sync();
    let form!: FormData;
    const v = await ask(copied ? `Start from ${copied.name}` : 'New robot', [nameField(''), bodies, keep],
      [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Create robot', kind: 'main' }], f => { form = new FormData(f); return needName(f); }, copied || from === CORE ? '' : 'wide');
    if (v !== 'ok') return;
    const src = chosen(form);
    const r = await store.create({ name: cleanName(String(form.get('name'))), design: src?.design ?? CORE_ONLY, brain: src && form.has('keep') ? src.brain : null });
    go(`#/build/${r.id}`);
  }
  async function rename(r: RobotRecord) {
    let name = '';
    if (await ask(`Rename ${r.name}`, nameField(r.name), [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Rename', kind: 'main' }], f => { name = readName(f); return needName(f); }) !== 'ok') return;
    try { await store.update(r.id, { name }); } catch (e) { toast(`Could not rename it. ${message(e)}`, true); }
    await refresh();
  }
  /** While a training is ending, the button ends it at once instead. It takes that button's place, so a double click must not reach it. */
  function stopButton(r: RobotRecord) {
    const now = !!r.training?.stopping, wait = now ? asked + 1500 - performance.now() : 0;
    const b = h('button', { type: 'button', class: 'btn', disabled: wait > 0, 'aria-label': `Stop training ${r.name}${now ? ' without the check' : ''}`, onclick: () => void stop(r, b) }, now ? 'Stop without the check' : 'Stop training');
    if (wait > 0) setTimeout(() => { b.disabled = false; }, wait);
    return b;
  }
  async function stop(r: RobotRecord, button: HTMLButtonElement) {
    button.disabled = true; asked = performance.now();
    try { await store.stop(r.id, r.training!.id, !!r.training!.stopping); await refresh(); if (!all.find(x => x.id === r.id)?.training) toast(`The training of ${r.name} is stopped. What was saved so far is kept.`); } catch (e) { button.disabled = false; toast(message(e), true); }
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
  if (task === 'new') setTimeout(() => { if (!closed) void create(from); });
  // Once only: coming back to this page should not ask again.
  return { title: 'Garage', nav: 'garage', el: root, address: task === 'new' ? '#/garage' : undefined, dispose() { closed = true; demo?.dispose(); removeEventListener('focus', back); } };
}
