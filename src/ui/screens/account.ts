import { connectAgent } from '../agent.ts';
import { store } from '../../store/index.ts';
import { nameField, PROVIDER, readName, refreshAccount, returnTo, saveName, signIn, whoami } from '../account.ts';
import { ask, fill, h, message, toast } from '../dom.ts';
import { online, type OnlineRobot } from '../online.ts';
import { rating, record } from '../robot-info.ts';
import { go, type Screen } from '../screen.ts';
import { picture } from '../widgets.ts';

/** A name field with its own button. Says next to the field what is wrong. */
function nameForm({ id, name: value }: { id: string; name: string }, button: string, saved: () => void): HTMLFormElement {
  const err = h('p', { class: 'field-error', role: 'alert' }), submit = h('button', { type: 'submit', class: 'btn main' }, button);
  return h('form', { class: 'name-form', novalidate: true, onsubmit: async (e: Event) => {
    e.preventDefault();
    const name = readName(e.currentTarget as HTMLFormElement);
    err.textContent = name ? '' : 'Choose a player name.';
    if (!name) return;
    submit.disabled = true;
    try { await saveName(name, id); saved(); } catch (x) { err.textContent = message(x); }
    submit.disabled = false;
  } }, nameField('Player name', value), err, submit);
}

export async function accountScreen([step]: string[]): Promise<Screen> {
  const me = await whoami(), p = me?.player;
  if (!p) return { title: 'Account', el: h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h1', {}, me ? 'You are not signed in' : 'Your account cannot be reached'), h('p', {}, me ? 'Your garage works without an account. You need one, or just a player name, for ranked fights.' : 'Check your connection and try again. Your garage works without it.'),
    me?.providers.length ? h('button', { type: 'button', class: 'btn main', onclick: () => void signIn() }, 'Sign in') : h('a', { class: 'btn main', href: '#/garage' }, 'Go to the garage'))) };
  if (step === 'new' || !p.name) return { title: 'Welcome', el: h('div', { class: 'page account' }, h('h1', {}, 'Welcome to Servo Sumo'), h('p', {}, 'What should other players call you? The name appears on the leaderboard next to your robots, and you can change it later.'),
    nameForm(p, 'Create account', () => { toast('Your account is ready.'); go(returnTo()); })) };

  const guest = !p.linked.length, robots = h('div', {}), apps = h('div', {}), mine = new Set((await store.robots()).filter(r => r.owner === 'me').map(r => r.id));
  async function drawRobots() {
    // Only the garage can bring a robot back, so those off the leaderboard are listed where they are.
    const list = (await online.mine()).filter(r => r.active || mine.has(r.source!));
    fill(robots, list.length ? h('ul', { class: 'my-robots' }, list.map(r => h('li', {}, h('div', { class: 'who' }, picture(r), h('span', {}, r.name, h('small', {}, `Elo ${rating(r)}. ${record(r)}.`))),
      r.active ? h('button', { type: 'button', class: 'btn small', 'aria-label': `Take ${r.name} off the leaderboard`, onclick: () => void retire(r) }, 'Take off') : h('span', { class: 'quiet' }, 'Off the leaderboard until its next ranked fight')))) : h('p', { class: 'quiet' }, 'None yet. A robot joins the leaderboard with its first ranked fight.'));
  }
  async function retire(r: OnlineRobot) {
    try { await online.retire(r.id); await drawRobots(); toast(`${r.name} is off the leaderboard. It keeps its Elo and returns with its next ranked fight.`); } catch (e) { toast(message(e), true); }
  }
  async function drawApps() {
    const list = await online.apps();
    fill(apps, list.length ? h('ul', { class: 'my-robots' }, list.map(a => h('li', {}, h('div', { class: 'who' }, h('span', {}, a.name, h('small', {}, `${['localhost', '127.0.0.1', '[::1]'].includes(a.host) ? 'On a computer' : a.host}, since ${new Date(a.since).toLocaleDateString()}.`))),
      h('button', { type: 'button', class: 'btn small', 'aria-label': `Disconnect ${a.name}`, onclick: () => void disconnect(a) }, 'Disconnect')))) : h('p', { class: 'quiet' }, 'None yet.'));
  }
  async function disconnect(a: { id: string; name: string }) {
    try { await online.disconnect(a.id, p!.id); await drawApps(); toast(`${a.name} is disconnected.`); } catch (e) { toast(message(e), true); }
  }
  async function forget() {
    if (await ask('Delete your account?', [h('p', {}, 'This deletes your player name, your sign-in and your robots on the leaderboard for good. Agents are disconnected.'), h('p', {}, 'Results of past fights stay. Your garage stays too, but only in this browser.')], [{ value: '', label: 'Keep it' }, { value: 'ok', label: 'Delete', kind: 'danger' }]) !== 'ok') return;
    try { await store.release(safe => online.forget(p!.id, safe)); } catch (e) { toast(`Your account could not be deleted. ${message(e)}`, true); return; }
    await refreshAccount();
    toast('Your account is deleted.');
    go('#/garage');
  }
  await Promise.all([drawRobots(), drawApps()]);
  return {
    title: 'Account settings',
    el: h('div', { class: 'page account' }, h('h1', {}, 'Account settings'),
      h('section', {}, h('h2', {}, 'Profile'), nameForm(p, 'Save name', () => toast('Your player name is saved.'))),
      h('section', {}, h('h2', {}, 'Sign-in'), h('p', {}, guest ? 'You are playing as a guest. If this browser forgets you, your garage and your place on the leaderboard are lost.' : `You sign in with ${p.linked.map(x => PROVIDER[x]).join(' or ')}.`),
        guest && me.providers.length ? h('button', { type: 'button', class: 'btn', onclick: () => void signIn() }, 'Sign in to keep your robots') : null),
      h('section', {}, h('h2', {}, 'Robots on the leaderboard'), robots),
      h('section', {}, h('h2', {}, 'Connected agents'), apps, h('button', { type: 'button', class: 'btn', onclick: () => void connectAgent() }, 'Connect your agent')),
      h('section', {}, h('h2', {}, 'Delete account'), h('p', {}, 'Removes you, your robots on the leaderboard and the server\'s copy of your garage for good. The garage stays in this browser.'), h('button', { type: 'button', class: 'btn danger', onclick: () => void forget() }, 'Delete account'))),
  };
}
