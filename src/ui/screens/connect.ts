import { store } from '../../store/index.ts';
import { needPlayer, signIn, whoami } from '../account.ts';
import { h, message } from '../dom.ts';
import { online } from '../online.ts';
import type { Screen } from '../screen.ts';

const page = (title: string, ...body: Parameters<typeof h>[2][]): Screen => ({ title, el: h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h1', {}, title), body)) });
/** Robots made here before there was a player move to the garage, where the agent looks for them. */
const bring = () => store.robots();
const home = () => h('a', { class: 'btn main', href: '#/leaderboard' }, 'Go to the leaderboard');

/** Where Claude, Codex and others send the player when they connect to /mcp. Anyone can use any name, so the page says where the answer goes. */
async function appScreen(query: string): Promise<Screen> {
  let app: Awaited<ReturnType<typeof online.asks>>;
  try { app = await online.asks(query); } catch (e) { return page('This app cannot connect', h('p', {}, message(e)), home()); }
  const me = await whoami(), p = me?.player;
  if (!me) return page('Your account cannot be reached', h('p', {}, 'Check your connection and reload this page.'));
  const err = h('p', { class: 'field-error', role: 'alert' });
  const send = async (player: string | null) => location.replace((await online.authorize(query, player)).to);
  const act = (b: HTMLButtonElement, fn: () => Promise<void>) => async () => { err.textContent = ''; b.disabled = true; try { await fn(); } catch (e) { err.textContent = message(e); } b.disabled = false; };
  const allow: HTMLButtonElement = h('button', { type: 'button', class: 'btn main', onclick: () => void act(allow, async () => { const player = p?.name ? p.id : await needPlayer(); if (player) { await bring(); await send(player); } })() }, 'Allow');
  const cancel: HTMLButtonElement = h('button', { type: 'button', class: 'btn', onclick: () => void act(cancel, () => send(null))() }, 'Cancel');
  return page(`Connect ${app.name}?`,
    h('p', {}, h('b', {}, app.name), ' wants to play Servo Sumo ', p?.name ? ['as ', h('b', {}, p.name)] : 'under your name', '. Your answer goes to ', app.local ? 'a program on this computer' : h('b', {}, app.host), '.'),
    h('ul', {}, h('li', {}, 'It can build and train robots, enter them in ranked fights and take them off the leaderboard. Their names, builds and training become public.'), h('li', {}, 'It cannot rename or delete your account.'), h('li', {}, 'You can disconnect it in your account settings.')),
    h('p', { class: 'quiet' }, 'Allow this only if you just connected it yourself.'),
    err,
    h('div', { class: 'row' }, allow, cancel, me.providers.length && !p?.linked.length ? h('button', { type: 'button', class: 'btn', onclick: () => void signIn() }, 'Sign in first') : null));
}

/** Where the agent kit (kit/login.ts) sends the player to let it play under their name. The answer goes to a port on their own computer. */
export async function connectScreen([port = '', state = '', challenge = '']: string[]): Promise<Screen> {
  if (port === 'app') return appScreen(state);
  if (port === 'done') return page('Your agent is connected', h('p', {}, 'You can close this page and go back to your agent.'), home());
  if (port === 'cancelled') return page('Your agent was not connected', h('p', {}, 'Nothing has changed. You can close this page.'), home());
  if (port === 'failed') return page('Connecting did not work', h('p', {}, 'Ask your agent to register again.'), home());
  if (!/^\d{4,5}$/.test(port) || +port < 1024 || +port > 65535 || ![state, challenge].every(s => /^[\w-]{43}$/.test(s))) return page('This link is not complete', h('p', {}, 'Ask your agent to register again.'), home());
  const me = await whoami(), p = me?.player;
  if (!me) return page('Your account cannot be reached', h('p', {}, 'Check your connection and reload this page.'));

  // Replaces this page, so that going back doesn't offer the same request again.
  const answer = (q: Record<string, string>) => location.replace(`http://127.0.0.1:${port}/callback?${new URLSearchParams({ ...q, state })}`);
  const err = h('p', { class: 'field-error', role: 'alert' });
  const allow = h('button', { type: 'button', class: 'btn main', onclick: async () => {
    err.textContent = ''; allow.disabled = true;
    try {
      const player = p?.name ? p.id : await needPlayer();
      if (player) { await bring(); answer({ code: (await online.connect(challenge, player)).code }); }
    } catch (e) { err.textContent = message(e); }
    allow.disabled = false;
  } }, 'Allow');
  return page('Connect your agent?',
    h('p', {}, 'A program on this computer wants to play Servo Sumo ', p?.name ? ['as ', h('b', {}, p.name)] : 'under your name', '.'),
    h('ul', {}, h('li', {}, 'It can enter robots in ranked fights and take them off the leaderboard. Their names, builds and training become public.'), h('li', {}, 'It cannot rename or delete your account.'), h('li', {}, 'An agent you connected on another computer, or with a key, will be disconnected.')),
    h('p', { class: 'quiet' }, 'Allow this only if you just asked your agent to register.'),
    err,
    h('div', { class: 'row' }, allow, h('button', { type: 'button', class: 'btn', onclick: () => answer({ error: 'access_denied' }) }, 'Cancel'),
      me.providers.length && !p?.linked.length ? h('button', { type: 'button', class: 'btn', onclick: () => void signIn() }, 'Sign in first') : null));
}
