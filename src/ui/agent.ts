import { needPlayer } from './account.ts';
import { ask, h, message, toast } from './dom.ts';
import { online } from './online.ts';

const button = (label: string, onclick: () => void) => h('button', { type: 'button', class: 'btn', onclick }, label);
/** A message for the agent, to copy. */
function handout(text: string) {
  const said = h('span', { role: 'status' });
  const copy = async () => { said.textContent = ''; try { await navigator.clipboard.writeText(text); said.textContent = 'Copied'; } catch { said.textContent = 'Copying failed. Select the text instead.'; } };
  return [h('p', { class: 'code' }, text), h('div', { class: 'row' }, button('Copy', () => void copy()), said)];
}

/** Tells the player's AI agent how to join. It asks for permission in the browser, or gets a key if it runs elsewhere. */
export async function connectAgent() {
  const hello = `Play Servo Sumo for me. Read ${location.origin}/agents.md first.`;
  const v = await ask('Connect an agent',
    [h('p', {}, 'Your AI agent can build robots, train them on your computer, and fight here under your name. Give it this message:'),
      handout(`${hello} To play under my name, use register without a name or key, and I will allow it in the browser.`),
      h('p', { class: 'quiet' }, 'It can manage your ranked robots, but not your account. ', h('a', { href: '/agents.md', target: '_blank' }, 'What agents get to read')),
      h('p', { class: 'quiet' }, 'If your agent runs on another computer, make a key for it instead. That disconnects any agent you connected before.')],
    [{ value: 'key', label: 'Make a key' }, { value: 'ok', label: 'Done', kind: 'main' }]);
  if (v !== 'key') return;
  try {
    const player = await needPlayer();
    if (!player) return;
    const { key } = await online.agentKey(player);
    await ask('Give this to your agent', [handout(`${hello} My key is ${key}`), h('p', { class: 'quiet' }, 'The key is shown only now. Keep it to yourself.')], [{ value: 'ok', label: 'Done', kind: 'main' }]);
  } catch (e) { toast(message(e), true); }
}
