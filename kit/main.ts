/**
 * The agent kit: Servo Sumo on the command line. The server packs it into one file (server/kit.ts).
 *   bun kit/main.ts                    lists the commands
 *   bun kit/main.ts work <code>        does the training that an agent asked for over the server's MCP address
 *   bun kit/main.ts env <robot>        a training ring for other languages, see bridge.ts
 */
import { readFileSync } from 'node:fs';
import { isMainThread, parentPort } from 'node:worker_threads';
import { nodePool } from '../src/workers/node-pool.ts';
import { serve } from '../src/workers/protocol.ts';
import { bridge } from './bridge.ts';
import { type Args, check, type Command, COMMANDS, Problem } from './commands.ts';
import { Lab } from './lab.ts';
import { SERVER } from './online.ts';
import { work } from './work.ts';

// Standard output carries answers, so whatever the physics engine has to say goes elsewhere.
console.log = console.info = console.warn = console.error;

/** `--key value`, `--key=value`, and values without a key in the order the command lists. */
function parse(c: Pick<Command, 'name' | 'args' | 'plain'>, words: string[]): Args {
  const a: Args = {}, plain = [...(c.plain ?? [])];
  for (let i = 0; i < words.length; i++) {
    const [, k, inline] = words[i].match(/^--([\w-]+)(?:=(.*))?$/s) ?? [], key = k ?? plain.shift();
    if (!key || !Object.hasOwn(c.args, key)) throw new Problem(`${c.name} does not know "${words[i]}". It takes: ${Object.keys(c.args).map(x => `--${x}`).join(', ') || 'nothing'}.`);
    const type = c.args[key].type;
    if (type === 'boolean') { a[key] = inline !== 'false'; continue; }
    const v = k === undefined ? words[i] : inline ?? words[++i];
    if (v === undefined) throw new Problem(`--${key} needs a value.`);
    if (type === 'array') a[key] = v.split(',').filter(Boolean);
    else if (type === 'object') { try { a[key] = JSON.parse(v.trimStart().startsWith('{') ? v : readFileSync(v, 'utf8')); } catch { throw new Problem(`--${key} must be JSON or a file with JSON.`); } }
    else a[key] = type === 'string' ? v : Number(v);
  }
  return a;
}
const HELP = `Servo Sumo for agents

${COMMANDS.map(c => `  ${[c.name, ...(c.plain ?? []).map(p => (c.needs?.includes(p) ? `<${p}>` : `[${p}]`))].join(' ').padEnd(20)} ${c.about.split('. ')[0].replace(/\.$/, '')}.`).join('\n')}
  work <code>          Does the training that an agent asked for over ${SERVER}/mcp.
  env <robot>          A ring for training with your own code, in any language. See the guide.

"<command> --help" shows its options. Answers are JSON.
Robots are kept in ~/.servo-sumo, or in SERVO_SUMO_DIR.`;

async function main([name, ...words]: string[]) {
  const say = (s: string) => process.stdout.write(`${s}\n`), pool = (n?: number) => nodePool(n, new URL(import.meta.url));
  if (!name || name === 'help' || name === '--help') return say(HELP);
  if (name === 'mcp') throw new Problem(`The MCP server is now at ${SERVER}/mcp. Add that address to your agent instead of this command.`);
  if (name === 'work') return work(words[0], pool);
  const lab = new Lab(pool);
  if (name === 'env') {
    const env = { name, plain: ['robot'], args: { robot: { type: 'string', description: '' }, against: { type: 'array', description: '' }, envs: { type: 'integer', description: '' } } } as const;
    return bridge(lab, parse(env as never, words) as never);
  }
  const c = COMMANDS.find(x => x.name === name);
  if (!c) throw new Problem(`There is no "${name}". Run it without anything to see the commands.`);
  if (words.includes('--help')) return say(`${c.about}\n\n${Object.entries(c.args).map(([k, a]) => `  --${k}  ${a.description}`).join('\n')}`);
  const a = check(c, parse(c, words));
  let out = await c.run(lab, a);
  // The command takes until the player has decided.
  while (name === 'register' && (out as { state?: string }).state === 'waiting') out = await c.run(lab, a);
  if (name !== 'train') return say(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
  process.on('SIGINT', () => { lab.stop().catch(() => {}); });
  process.on('SIGTERM', () => { lab.stop().catch(() => {}); });
  let shown = -1;
  const show = setInterval(async () => { const r = await lab.training() as { round: number }; if (r.round !== shown) console.error(JSON.stringify(r)); shown = r.round; }, 5000);
  await lab.done;
  clearInterval(show);
  const end = await lab.training() as { state: string };
  say(JSON.stringify(end, null, 2));
  if (end.state === 'failed') process.exitCode = 1;
}

if (isMainThread) main(process.argv.slice(2)).catch(e => { console.error(e instanceof Problem ? e.message : e); process.exitCode = 1; });
else { const handle = serve(r => parentPort!.postMessage(r)); parentPort!.on('message', r => void handle(r)); }
