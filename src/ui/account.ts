import { store } from '../store/index.ts';
import { cleanName, NAME_MAX } from '../store/transfer.ts';
import { connectAgent } from './agent.ts';
import { ask, fill, h, message, toast } from './dom.ts';
import { type Me, online, type ProviderId } from './online.ts';
import { go } from './screen.ts';
import { popMenu } from './widgets.ts';

export const PROVIDER: Record<ProviderId, string> = { google: 'Google', github: 'GitHub' };
const RETURN_KEY = 'servo-sumo-return';

let known: Promise<Me | null> | null = null;
/** Who is playing, or null while the server can't be reached. */
export async function whoami(): Promise<Me | null> {
  const me = await (known ??= online.me().catch(e => { console.warn('No account.', e); return null; }));
  if (!me) known = null;
  return me;
}
/** Asks the server again and redraws the corner of the page. */
export async function refreshAccount() { known = null; await drawAccount(); }

let syncing: Promise<void> | null = null;
/** Catches up with what other tabs did to the account, which they share through the cookie. */
export function syncAccount(): Promise<void> {
  return syncing ??= (async () => {
    const before = await known, now = await online.me().catch(() => null);
    if (!before || !now || JSON.stringify(before) === JSON.stringify(now)) return;
    known = Promise.resolve(now);
    await drawAccount();
    if (before.player?.id === now.player?.id) return;
    toast(now.player ? `You are now playing as ${now.player.name || 'a new player'}.` : 'You are signed out.');
    dispatchEvent(new Event('account'));
  })().finally(() => { syncing = null; });
}

export const nameField = (label: string, value = '') => h('label', { class: 'field' }, label, h('input', { name: 'name', value, maxlength: NAME_MAX, required: true, autocomplete: 'nickname', spellcheck: 'false', autofocus: true }));
export const readName = (f: HTMLFormElement) => cleanName(String(new FormData(f).get('name') ?? ''));

/** Saves a player name: for the given account, or for a new guest. Returns the player's id. */
export async function saveName(name: string, player?: string): Promise<string> {
  const { player: p } = await (player ? online.rename(name, player) : online.join(name));
  await refreshAccount();
  return p!.id;
}
/** The id of who is playing. Asks for a player name if there is none yet; null if the player would rather not. */
export async function needPlayer(): Promise<string | null> {
  const had = (await whoami())?.player;
  if (had?.name) return had.id;
  // Someone may have signed in from another tab since.
  await refreshAccount();
  const p = (await whoami())?.player;
  if (p?.name) return p.id;
  let name = '';
  const v = await ask('Choose a player name', [nameField('Player name'), h('p', { class: 'quiet' }, 'It appears on the leaderboard next to your robots. Their names, builds and training become public too.')],
    [{ value: '', label: 'Cancel' }, { value: 'ok', label: 'Continue', kind: 'main' }], f => { name = readName(f); return name ? null : 'Choose a player name.'; });
  if (v !== 'ok') return null;
  return saveName(name, p?.id);
}

const LOGO: Record<ProviderId, string> = {
  google: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#ea4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285f4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#fbbc05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34a853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  github: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>',
};
export async function signIn() {
  const me = await whoami();
  if (!me) { toast('The server cannot be reached. Try again later.', true); return; }
  const link = (p: ProviderId) => {
    const a = h('a', { class: 'btn provider', href: `/auth/${p}`, onclick: () => sessionStorage.setItem(RETURN_KEY, location.hash) });
    a.innerHTML = LOGO[p];
    a.append(`Continue with ${PROVIDER[p]}`);
    return a;
  };
  await ask('Sign in', [h('p', {}, me.player ? 'Your robots come with you, and you can get back to them from any browser.' : 'New here? This creates your account. We only store your user id there, not your email address.'), me.providers.map(link)], [{ value: '', label: 'Cancel' }]);
}
/** Where the player was before leaving to sign in. Only for this tab, and only once. */
export function returnTo(): string {
  const to = sessionStorage.getItem(RETURN_KEY);
  sessionStorage.removeItem(RETURN_KEY);
  return to?.startsWith('#/') && !to.startsWith('#/account') ? to : '#/garage';
}
async function signOut() {
  try { await online.signOut(); } catch (e) { toast(message(e), true); return; }
  await store.leave();
  await refreshAccount();
  toast('You are signed out. Your robots are back when you sign in again.');
  dispatchEvent(new Event('account'));
}

/** The corner of the page: a sign-in button, or who is playing with a menu. */
export async function drawAccount() {
  const slot = document.getElementById('account')!, me = await whoami(), p = me?.player;
  if (!me || (!p && !me.providers.length)) { fill(slot); return; }
  if (!p) { fill(slot, h('button', { type: 'button', class: 'btn', onclick: () => void signIn() }, 'Sign in')); return; }
  const guest = !p.linked.length, name = p.name || 'New player';
  const button = h('button', { type: 'button', class: 'me', 'aria-label': `Account: ${name}` }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, [...name][0].toUpperCase()), h('span', { class: 'my-name' }, name));
  fill(slot, button, popMenu('account-menu', button,
    h('p', { class: 'menu-head' }, h('b', {}, name), h('small', {}, guest ? 'Guest' : `Signed in with ${p.linked.map(x => PROVIDER[x]).join(' and ')}`)),
    guest && me.providers.length ? h('button', { type: 'button', onclick: () => void signIn() }, 'Sign in to keep your robots') : null,
    h('button', { type: 'button', onclick: () => void connectAgent() }, 'Connect your agent'),
    h('a', { href: '#/account' }, 'Account settings'),
    // A guest who signs out could never come back.
    guest ? null : h('button', { type: 'button', onclick: () => void signOut() }, 'Sign out')));
  if (!p.name && !/^#\/(account|connect)/.test(location.hash)) go('#/account/new');
}
