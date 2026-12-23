import { type Claim, Final, run } from '../../workers/runner.ts';
import { browserPool } from '../../workers/browser-pool.ts';
import { fill, h, message } from '../dom.ts';
import type { Screen } from '../screen.ts';

const DOING = { move: 'Learning to move', push: 'Learning to push', spar: 'Sparring' };

/** The page an agent sends its player to: it does the training that the agent asked for, for as long as it is open. */
export async function runScreen([token = '']: string[]): Promise<Screen> {
  const title = h('h1', {}, 'Training for your agent'), status = h('p', { role: 'status' }, 'Looking for something to train…'), bar = h('progress', { 'aria-label': 'Training progress', hidden: true }), detail = h('p', { class: 'quiet' });
  const help = h('p', {}, 'Your agent decides what to train, and this computer does the work. Keep this page open. It carries on in the background, and picks up the next training by itself.');
  const actions = h('div', { class: 'row' });
  const el = h('div', { class: 'page' }, h('div', { class: 'empty' }, title, status, bar, detail, help, actions));
  let stop = new AbortController(), training = false, closed = false, after = '';

  function rest(text: string, note: string, button?: string) {
    training = false; bar.hidden = true; status.textContent = text; detail.textContent = note;
    fill(actions, button ? h('button', { type: 'button', class: 'btn main', onclick: start }, button) : h('a', { class: 'btn', href: '#/leaderboard' }, 'Go to the leaderboard'));
  }
  function start() {
    stop = new AbortController();
    fill(actions);
    const { signal } = stop;
    run({
      signal, pool: () => browserPool(),
      async call(path, body) {
        // Asking for work is held open by the server. The last word goes out even while the page closes.
        const r = await fetch(`/api/work${path && `/${path}`}`, { method: 'POST', keepalive: signal.aborted, ...(!path && { signal }), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const v = await r.json().catch(() => ({})) as { error?: string } & Claim;
        if (r.status >= 400 && r.status < 500) throw new Final(v.error ?? `The server answered ${r.status}.`);
        if (!r.ok) throw new Error(v.error ?? `The server answered ${r.status}.`);
        return v;
      },
      idle(busy) { rest(busy ? 'Another window or program is doing the training.' : after || 'Nothing to train right now.', busy ? 'This page takes over if that one stops.' : 'Waiting for your agent. Leave this page open.'); return true; },
      begin(j) {
        training = true; bar.hidden = false; bar.max = j.of; bar.value = j.done ?? 0;
        status.textContent = `Training ${j.robot}`; detail.textContent = `Round ${j.done ?? 0} of ${j.of}`;
        fill(actions, h('button', { type: 'button', class: 'btn', onclick: () => { stop.abort(); rest('Paused.', 'It goes on from the last saved round.', 'Go on training'); } }, 'Pause'));
      },
      lap(j, l) { if (signal.aborted) return; bar.value = l.round; status.textContent = `Training ${j.robot}`; detail.textContent = `${DOING[l.drill]}. Round ${l.round} of ${j.of}, average score ${l.average.toFixed(1)}`; },
      end(j, state, note) {
        if (signal.aborted) return;
        training = false;
        after = state === 'finished' ? `${j.robot} has finished training. ${note ?? ''}` : state === 'stopped' ? `The training of ${j.robot} was stopped. ${note ?? ''}` : `The training of ${j.robot} failed. ${note ?? ''}`;
      },
    }).catch(e => { if (!signal.aborted && !closed) rest('This page can do no more training.', e instanceof Final && e.message.startsWith('The game') ? 'The game has been updated. Reload this page to go on.' : message(e)); });
  }
  // Hands the job back at once, so another page needn't wait to see whether this one returns.
  const leave = () => stop.abort();
  // Browsers may bring back a page that was left, just as it was.
  const back = (e: PageTransitionEvent) => { if (e.persisted) start(); };
  addEventListener('pagehide', leave); addEventListener('pageshow', back);
  start();
  return { title: 'Training for your agent', el, dirty: () => training, dispose() { closed = true; removeEventListener('pagehide', leave); removeEventListener('pageshow', back); leave(); } };
}
