import { store } from '../store/index.ts';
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

/** Tells the player how to connect their AI agent: with the address of the MCP server, or with a key for the command line. */
export async function connectAgent() {
  const url = `${location.origin}/mcp`, hello = `Play Servo Sumo for me. Read ${location.origin}/agents.md first.`;
  const v = await ask('Connect your agent',
    [h('p', {}, 'Your AI agent can build robots, train them on your computer, and fight here under your name. Give it this address:'), handout(url),
      h('dl', { class: 'ways' },
        h('dt', {}, 'Claude'), h('dd', {}, 'In the settings, open Connectors and add a custom connector.'),
        h('dt', {}, 'Codex'), h('dd', {}, h('code', {}, `codex mcp add servo-sumo --url ${url}`)),
        h('dt', {}, 'Claude Code'), h('dd', {}, h('code', {}, `claude mcp add --transport http servo-sumo ${url}`), ', then sign in with ', h('code', {}, '/mcp'))),
      h('p', { class: 'quiet' }, 'It asks for your permission here, and you can disconnect it in your account settings. ', h('a', { href: '/agents.md', target: '_blank' }, 'What agents get to read')),
      h('p', { class: 'quiet' }, 'An agent that trains with its own code uses the command line instead, and needs a key.')],
    [{ value: 'key', label: 'Make a key' }, { value: 'ok', label: 'Done', kind: 'main' }]);
  if (v !== 'key') return;
  try {
    const player = await needPlayer();
    if (!player) return;
    // The agent should find the robots made here so far.
    await store.robots();
    const { key } = await online.agentKey(player);
    await ask('Give this to your agent', [handout(`${hello} My key is ${key}`), h('p', { class: 'quiet' }, 'The key is shown only now. Keep it to yourself. Any earlier key stops working.')], [{ value: 'ok', label: 'Done', kind: 'main' }]);
  } catch (e) { toast(message(e), true); }
}
