import { Match } from '../../core/match.ts';
import { loadPhysics } from '../../core/physics.ts';
import { type MatchRecord, type RobotRecord, store } from '../../store/index.ts';
import { cleanName, exportRobot, NAME_MAX } from '../../store/transfer.ts';
import { showBout } from '../bout.ts';
import { ask, fill, h, message, toast } from '../dom.ts';
import { type Me, online, type OnlineFight, type OnlineRobot, type ProviderId } from '../online.ts';
import { elo, paintPair, problems, record, resultText } from '../robot-info.ts';
import type { Screen } from '../screen.ts';
import { banner, picture } from '../widgets.ts';

const PROVIDER: Record<ProviderId, string> = { google: 'Google', github: 'GitHub' };
const button = (label: string, onclick: () => void, cls = '', aria?: string) => h('button', { type: 'button', class: `btn ${cls}`, onclick, 'aria-label': aria }, label);
const nameField = (label: string, value = '') => h('label', { class: 'field' }, label, h('input', { name: 'name', value, maxlength: NAME_MAX, required: true, autocomplete: 'nickname', autofocus: true }));
const readName = (f: HTMLFormElement) => cleanName(String(new FormData(f).get('name') ?? ''));
const change = (s: MatchRecord['sides'][0]) => { const d = Math.round(s.eloAfter) - Math.round(s.eloBefore); return `${d >= 0 ? '+' : '−'}${Math.abs(d)}`; };

/** The ranking everyone shares. The server picks opponents and decides fights; this page shows them. */
export async function onlineScreen([fightId]: string[]): Promise<Screen> {
  const root = h('div', { class: 'page board' });
  let me: Me, mine: OnlineRobot[] = [], closed = false, busy = false, endBout = () => {};
  const screen: Screen = { title: 'Online ranking', nav: 'online', el: root, dispose() { closed = true; endBout(); } };

  /** Runs one request at a time and says what went wrong. */
  async function act(fn: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { toast(message(e), true); } finally { busy = false; }
  }

  async function lobby() {
    const [who, board, own, fights] = await Promise.all([online.me(), online.board(), online.mine(), online.fights()]);
    if (closed) return;
    me = who; mine = own;
    fill(root, h('div', { class: 'page-head' }, h('h1', {}, 'Online ranking'), button('Enter a robot', () => void act(() => enter()), 'main')),
      account(),
      own.length ? h('div', { class: 'banners' }, own.map(card)) : h('p', {}, 'Enter a trained robot from your garage. It then fights robots of other players, even while you are away.'),
      h('div', { class: 'page-head second' }, h('h2', {}, 'Ranking')),
      h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': 'Online ranking' }, h('table', { class: 'ranks' },
        h('thead', {}, h('tr', {}, ['Rank', 'Robot', 'Elo', 'Won-lost-drawn'].map(t => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, board.map((r, i) => h('tr', { class: r.owner === 'me' ? 'mine' : '', 'data-robot': r.id },
          h('td', { class: 'rank' }, i + 1),
          h('th', { scope: 'row' }, h('div', { class: 'who' }, picture(r), h('span', {}, r.name, h('small', {}, r.owner === 'me' ? 'Yours' : r.owner === 'house' ? 'House' : r.player)))),
          h('td', { class: 'elo' }, elo(r.elo)), h('td', { title: record(r) }, `${r.wins}-${r.losses}-${r.draws}`)))))),
      h('h2', {}, 'Recent fights'),
      fights.length ? h('ul', { class: 'history' }, fights.slice(0, 25).map(m => {
        const names: [string, string] = [m.sides[0].name, m.sides[1].name], side = (i: 0 | 1) => h('span', { class: m.winner === i ? 'won' : '' }, h('b', {}, names[i]), h('small', {}, change(m.sides[i])));
        return h('li', {}, h('div', { class: 'pair' }, side(0), h('span', { class: 'vs' }, 'against'), side(1)), h('p', {}, resultText(m, names)),
          h('p', { class: 'quiet' }, h('time', { datetime: new Date(m.at).toISOString() }, new Date(m.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))),
          m.replayable ? h('a', { class: 'btn', href: `#/online/${m.id}`, 'aria-label': `Replay ${names[0]} against ${names[1]}` }, 'Replay') : h('span', {}));
      })) : h('p', { class: 'quiet' }, 'Nobody has fought yet.'));
  }

  function account(): HTMLElement | null {
    const signIn = (label: string) => me.providers.filter(p => !me.player?.linked.includes(p)).map(p => h('a', { class: 'btn small', href: `/auth/${p}` }, `${label} ${PROVIDER[p]}`));
    if (!me.player) return me.providers.length ? h('div', { class: 'row' }, h('span', { class: 'quiet' }, 'Played here before?'), signIn('Sign in with')) : null;
    const guest = !me.player.linked.length;
    return h('div', { class: 'row' }, h('span', {}, 'Playing as ', h('b', {}, me.player.name)), button('Rename', () => void act(rename), 'small', 'Rename yourself'),
      signIn(guest ? 'Keep your robots with' : 'Also sign in with'),
      // A guest who signs out could never come back.
      guest ? null : button('Sign out', () => void act(async () => { await online.signOut(); await lobby(); }), 'small'),
      button('Delete account', () => void act(forget), 'small danger'));
  }
  function card(r: OnlineRobot): HTMLElement {
    // The picture and name are all a banner needs here.
    return banner({ ...r, brain: null } as unknown as RobotRecord, {
      rating: false, note: r.ready ? null : 'The game has changed. Train it again, then update it here.',
      body: [h('p', { class: 'blurb' }, `Elo ${elo(r.elo)}. ${record(r)}.`), h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn main', disabled: !r.ready, 'aria-label': `Fight with ${r.name}`, onclick: () => void act(async () => bout(await online.challenge(r.id), r)) }, 'Fight'),
        button('Update', () => void act(() => enter(r)), '', `Update ${r.name}`), button('Retire', () => void act(() => retire(r)), '', `Retire ${r.name}`))],
    });
  }

  /** Sends a robot from the garage, as a new one or as the latest version of `to`. Asks for a player name the first time. */
  async function enter(to?: OnlineRobot) {
    const mj = await loadPhysics(), can = (await store.robots()).filter(r => r.owner === 'me' && r.brain && !problems(mj, r.design).length);
    if (!can.length) { toast('Your garage has no trained robot that may fight. Build and train one first.', true); return; }
    const like = can.find(r => r.name === to?.name) ?? can[0];
    const pick = h('select', { name: 'robot' }, can.map(r => h('option', { value: r.id, selected: r === like }, `${r.name} (${r.brain!.generations} rounds of training)`)));
    let form!: FormData, name = '';
    const v = await ask(to ? `Update ${to.name}` : 'Enter a robot',
      [me.player ? null : nameField('Your player name'), h('label', { class: 'field' }, 'Robot from your garage', pick),
        h('p', { class: 'quiet' }, to ? 'It gets this build and training, and keeps its Elo.' : 'Its name, build and training become public. Changes in your garage only count once you update it here.')],
      [{ value: '', label: 'Cancel' }, { value: 'ok', label: to ? 'Update' : 'Enter', kind: 'main' }],
      f => { form = new FormData(f); name = readName(f); return me.player || name ? null : 'Choose a player name.'; });
    if (v !== 'ok') return;
    const r = can.find(x => x.id === form.get('robot'))!;
    if (!me.player) await online.join(name);
    try {
      if (to) await online.update(to.id, r, exportRobot); else await online.enter(r, exportRobot);
      toast(to ? `${r.name} is up to date.` : `${r.name} is in the ranking.`);
    } finally { await lobby(); }
  }
  async function rename() {
    let name = '';
    if (await ask('Your player name', nameField('Name', me.player!.name), [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Rename', kind: 'main' }], f => { name = readName(f); return name ? null : 'Choose a name.'; }) !== 'ok') return;
    await online.rename(name); await lobby();
  }
  async function retire(r: OnlineRobot) {
    if (await ask(`Retire ${r.name}?`, h('p', {}, 'It leaves the ranking for good and its Elo is lost. The robot in your garage stays.'), [{ value: '', label: 'Keep it' }, { value: 'ok', label: 'Retire', kind: 'danger' }]) !== 'ok') return;
    await online.retire(r.id); await lobby();
  }
  async function forget() {
    if (await ask('Delete your account?', h('p', {}, 'Your player name, sign-ins and ranked robots are deleted from the server. Results of past fights stay. Your garage is not touched.'), [{ value: '', label: 'Keep it' }, { value: 'ok', label: 'Delete', kind: 'danger' }]) !== 'ok') return;
    await online.forget(); await lobby();
    toast('Your account is deleted.');
  }

  async function bout({ match: rec, data }: OnlineFight, mineToo?: OnlineRobot) {
    const names: [string, string] = [rec.sides[0].name, rec.sides[1].name], ids: [string, string] = [rec.sides[0].id, rec.sides[1].id], paints = paintPair(...ids);
    if (!data) { fill(root, h('div', { class: 'empty' }, h('h1', {}, 'This replay is too old'), h('p', {}, `${names[0]} and ${names[1]} fought in an older version of the game, which can no longer be shown. The result still counts.`), h('a', { class: 'btn main', href: '#/online' }, 'Back to the ranking'))); return; }
    const match = new Match(await loadPhysics(), ...data.fighters, rec.seed, data.rules);
    if (closed) { match.dispose(); return; }
    const row = (i: 0 | 1) => h('div', { style: `--paint:${paints[i]}` }, h('dt', {}, names[i]), h('dd', {}, elo(rec.sides[i].eloAfter), h('small', {}, change(rec.sides[i]))));
    const leave = async (again: boolean) => {
      // Asked for first: while the fight still shows, a refusal has somewhere to appear.
      const next = again ? await online.challenge(mineToo!.id) : null;
      endBout();
      if (next) await bout(next, mineToo); else await lobby();
    };
    const b = showBout({ match, seed: rec.seed, result: rec, names, ids, designs: [data.fighters[0].design, data.fighters[1].design], elos: [rec.sides[0].eloBefore, rec.sides[1].eloBefore], replay: !mineToo, panel: again => [
      h('dl', { class: 'elo-change', 'aria-label': 'New Elo' }, row(0), row(1)),
      h('div', { class: 'row' }, mineToo ? button('Fight again', () => void act(() => leave(true)), 'main') : null, again,
        mineToo ? button('Back to the ranking', () => void act(() => leave(false))) : h('a', { class: 'btn', href: '#/online' }, 'Back to the ranking'))] });
    root.className = 'page arena';
    endBout = () => { endBout = () => {}; root.className = 'page board'; b.dispose(); };
    fill(root, b.el);
    b.focus();
  }

  try { if (fightId) { screen.title = 'Replay'; await bout(await online.fight(fightId)); } else await lobby(); }
  catch (e) { fill(root, h('div', { class: 'empty' }, h('h1', {}, 'Online ranking'), h('p', {}, message(e)), h('p', {}, 'Your garage and arena work without it.'), h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage'))); }
  return screen;
}

/** Where the browser lands after a sign-in. */
export async function accountScreen([how]: string[]): Promise<Screen> {
  history.replaceState(null, '', '#/online');
  if (how === 'done') toast('You are signed in. Your robots are safe.');
  else toast(how === 'cancelled' ? 'Sign-in was cancelled.' : 'Sign-in did not work. Try again.', true);
  return onlineScreen([]);
}
