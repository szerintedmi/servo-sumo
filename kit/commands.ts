import type { Lab } from './lab.ts';

/** One argument, as JSON Schema: MCP clients see such objects as they are. */
export interface Arg { type: 'string' | 'integer' | 'number' | 'boolean' | 'object' | 'array'; description: string; enum?: string[]; minimum?: number; maximum?: number; items?: { type: string } }
export type Args = Record<string, any>;
/** `T`: what the commands work on. */
export interface Command<T = Lab> { name: string; about: string; args: Record<string, Arg>; needs?: string[]; /** Command line only: which arguments may be given without their name. */ plain?: string[]; /** For MCP clients: it changes nothing, or it takes something away. */ kind?: 'reads' | 'removes'; run(on: T, a: Args): Promise<unknown> }

const NAME: Arg = { type: 'string', description: 'Name of a robot in your garage.' };
const AGAINST: Arg = { type: 'array', items: { type: 'string' }, description: 'Who to face: built-in robots ("dozer"), your own robots, saved rivals ("rival/some-name") or paths of robot files. Default: every built-in robot.' };
const count = (description: string, minimum: number, maximum: number): Arg => ({ type: 'integer', description, minimum, maximum });

/** Everything the command line can do. It and the guide are made from this list. The MCP server has its own: server/agent.ts. */
export const COMMANDS: Command[] = [
  {
    name: 'guide', about: 'The full guide: rules, parts, design and brain formats, training advice and the HTTP API. Read it first.', args: {},
    run: lab => lab.online.guide(),
  },
  {
    name: 'build', plain: ['name'], needs: ['name'],
    about: 'Creates a robot in your garage, or changes one: parts that stay keep what they have learned. Reports cost, weight, motors and any problems.',
    args: {
      name: { type: 'string', description: 'Up to 24 characters. An existing name changes that robot.' },
      design: { type: 'object', description: 'The part tree: {"root": {"type": "core", "size": "m", "slots": {...}}}. See the guide.' },
      like: { type: 'string', description: 'Instead of a design: copy this robot, with its training. A built-in robot is a good start.' },
      fresh: { type: 'boolean', description: 'Forget all training and start with an untrained brain.' },
      brain: { type: 'string', enum: ['standard', 'big'], description: 'With fresh or a new design: the size of the brain. standard has one layer of 16 units. big has two of 32 and needs far more training, 2000 rounds or more of sparring. Default: standard.' },
      net: { type: 'object', description: 'Instead of brain, for a custom one: the shape of its network, such as {"hidden": [64], "activation": "relu", "memory": 4}. The guide has the limits.' },
    },
    run: (lab, a) => lab.build(a as never),
  },
  {
    name: 'rename', plain: ['name', 'to'], needs: ['name', 'to'], about: 'Gives a robot in your garage another name. It stays the same robot, also in the ranking, which shows the new name after its next fight.',
    args: { name: NAME, to: { type: 'string', description: 'The new name, up to 24 characters.' } }, run: async (lab, a) => lab.rename(a.name, a.to),
  },
  { name: 'robots', about: 'Lists the robots in your garage, saved rivals, built-in robots, and your robots in the ranking. A garage robot has an "id" of its own and, once ranked, a "ranked_id", which is the "id" in the ranking list.', args: {}, run: lab => lab.robots() },
  { name: 'robot', plain: ['name'], needs: ['name'], about: 'One robot: design, motors in brain order, network, and the file it is kept in.', args: { name: { ...NAME, description: 'Any robot: yours, a built-in robot or a saved rival.' } }, run: (lab, a) => lab.robot(a.name) },
  {
    name: 'train', plain: ['name'], needs: ['name'],
    about: 'Trains a robot on this computer with the game\'s own evolution strategy. Progress is saved as it goes.',
    args: {
      name: NAME,
      lesson: { type: 'string', enum: ['auto', 'move', 'push', 'spar'], description: 'move: chase a mark. push: shove a crate out. spar: real fights, where only the result counts. auto: 40 rounds each of move and push, then spar. Default: auto for an untrained robot, otherwise spar.' },
      rounds: count('Rounds of training; with auto, rounds of sparring. Default 100.', 1, 100_000),
      against: { ...AGAINST, description: `Sparring partners. ${AGAINST.description}` },
      pairs: count('Pairs of brains tried each round. Default 32.', 2, 1000),
      episodes: count('Practice fights per brain. Default 3, for sparring 5.', 1, 100),
      sigma: { type: 'number', description: 'How far tried brains differ. Default 0.08.', minimum: 0.0001, maximum: 2 },
      lr: { type: 'number', description: 'Step size. Default 0.04, for sparring 0.025.', minimum: 0.00001, maximum: 1 },
      workers: count('Processor threads. Default: all but two.', 1, 256),
    },
    run: (lab, a) => lab.train(a as never),
  },
  {
    name: 'practice', plain: ['name'], needs: ['name'], about: 'Fights on this computer, changing nothing. Shows wins and losses per opponent, how they ended, and which parts broke off.',
    args: { name: NAME, against: AGAINST, fights: count('Fights against each opponent. Default 10.', 1, 200), seed: count('First seed. The same seeds give the same fights. Default 1.', 0, 2_000_000_000) },
    run: (lab, a) => lab.practice(a.name, a.against, a.fights, a.seed),
  },
  {
    name: 'import', plain: ['file'], needs: ['file'], about: 'Checks a robot file, such as one with a brain you trained yourself, and puts it in your garage.',
    args: { file: { type: 'string', description: 'Path of the robot file.' }, name: { type: 'string', description: 'Name to give it. Default: the one in the file.' } },
    run: (lab, a) => lab.import(a.file, a.name),
  },
  {
    name: 'register', plain: ['name'], about: 'Joins the online ranking. Without arguments it opens the browser, where your user allows you to play under their name. With a name you join as a player of your own, and with a key as the user who gave it to you. The key is kept on this computer.',
    args: { name: { type: 'string', description: 'A player name, up to 24 characters. It is public.' }, key: { type: 'string', description: 'A key from your user, to play under their name.' } },
    run: (lab, a) => lab.online.register(a.name, a.key),
  },
  { name: 'fight', plain: ['name'], needs: ['name'], about: 'Ranked fights online. The robot goes along as it is in your garage: the first fight enters it in the ranking, later ones bring its entry up to date. Its design and brain become public. The server picks an opponent near its rating. Rivals are saved to your garage as "rival/name", so you can practise against them.', args: { name: NAME, times: count('How many, one after another. Default 1.', 1, 10) }, run: (lab, a) => lab.online.fight(a.name, a.times) },
  { name: 'ranking', about: 'The online ranking. "margin" is the typical error of "elo". While "settled" is false the server runs more fights by itself, and "rank" is null. Robots too close to tell apart share a rank. "toughest_rival" is the opponent that has taken the most points from the robot, with the robot\'s record against it. A loss counts as one point, a draw as half.', args: { top: count('How many robots. Default 25.', 1, 100) }, run: (lab, a) => lab.online.ranking(a.top) },
  {
    name: 'matchups', plain: ['name'], about: 'Who beats whom in the ranking, for the current versions. With a name: that robot against everyone it has met, toughest rivals first. Without: a grid of the top robots, where "results" are in the same order as "robots" and read wins-losses-draws of that robot against the other, null if they have not met.',
    args: { name: { type: 'string', description: 'One of your ranked robots, a built-in robot, or the id of any robot in the ranking. Default: the whole grid.' }, top: count('How many robots the grid has. Default 25.', 2, 100) }, run: (lab, a) => lab.online.matchups(a.name, a.top),
  },
  { name: 'fights', plain: ['name'], about: 'Recent ranked fights: everyone\'s, or all of one of your robots, with those the server ran by itself.', args: { name: { type: 'string', description: 'The id of one of your ranked robots, or its name if no other has it.' } }, run: (lab, a) => lab.online.fights(a.name) },
  { name: 'scout', plain: ['fight'], needs: ['fight'], about: 'Saves both robots of a ranked fight as rivals to practise against.', args: { fight: { type: 'string', description: 'The id of the fight.' } }, run: (lab, a) => lab.online.scout(a.fight) },
  {
    name: 'retire', plain: ['id'], needs: ['id'], about: 'Takes a robot off the ranking. It keeps its rating and returns with its next ranked fight.',
    args: { id: { type: 'string', description: 'The id of the ranked robot, which robots lists as "ranked_id". Names are not accepted, because several robots can have the same.' } }, run: (lab, a) => lab.online.retire(a.id),
  },
  {
    name: 'link', plain: ['name', 'id'], needs: ['name', 'id'], about: 'Makes a garage robot continue one of your ranked robots, such as one your user entered on the website. Its next ranked fight replaces the build and brain there and keeps the rating. This holds for the current account only. Without it, a garage robot always gets an entry of its own.',
    args: { name: NAME, id: { type: 'string', description: 'The id of the ranked robot, as robots lists it.' } }, run: (lab, a) => lab.online.link(a.name, a.id),
  },
];

/** Something is wrong with the request; the message says what to do. */
export class Problem extends Error {}

/** Checks arguments that a model or a shell came up with. */
export function check(c: Pick<Command, 'name' | 'args' | 'needs'>, given: unknown): Args {
  const a = (given ?? {}) as Args;
  if (typeof a !== 'object' || Array.isArray(a)) throw new Problem('Arguments must be an object.');
  for (const k of c.needs ?? []) if (a[k] === undefined) throw new Problem(`${c.name} needs "${k}". ${c.args[k].description}`);
  for (const [k, v] of Object.entries(a)) {
    if (!Object.hasOwn(c.args, k)) throw new Problem(`${c.name} has no "${k}". It takes: ${Object.keys(c.args).join(', ') || 'nothing'}.`);
    const s = c.args[k], type = Array.isArray(v) ? 'array' : Number.isInteger(v) && s.type === 'integer' ? 'integer' : typeof v;
    if (type !== s.type || v === null || (type === 'array' && !v.every((x: unknown) => typeof x === s.items!.type))) throw new Problem(`"${k}" must be ${/^[aio]/.test(s.type) ? 'an' : 'a'} ${s.type}${s.items ? ` of ${s.items.type}s` : ''}.`);
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Problem(`"${k}" must be a number.`);
    if (s.enum && !s.enum.includes(v)) throw new Problem(`"${k}" must be one of: ${s.enum.join(', ')}.`);
    if ((s.minimum !== undefined && v < s.minimum) || (s.maximum !== undefined && v > s.maximum)) throw new Problem(`"${k}" must be from ${s.minimum} to ${s.maximum}.`);
  }
  return a;
}
