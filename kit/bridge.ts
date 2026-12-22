import { createInterface } from 'node:readline';
import { Arena } from '../src/core/arena.ts';
import { type Fighter } from '../src/core/match.ts';
import { loadPhysics } from '../src/core/physics.ts';
import { adaptBrain, Policy } from '../src/core/policy.ts';
import { type Drill, Evaluator } from '../src/core/training.ts';
import { Problem } from './commands.ts';
import type { Lab } from './lab.ts';

/** A robot steered from outside: it sees what a brain would see and does what it is told. */
class Remote extends Policy {
  override step() { this.tick(); return this.act; }
}
interface Ring { arena: Arena; foe: Policy; of: number }
type Request = { reset?: number[]; step?: number[][]; score?: { thetas: number[][]; seeds: number[]; drill?: Drill } };

/**
 * A ring for training code in any language: one JSON request per line in, one answer per line out. Several fights run
 * side by side. The Python helper (examples/sumo.py) shows every request.
 */
export async function bridge(lab: Lab, a: { robot: string; against?: string[]; envs?: number }) {
  if (!a.robot) throw new Problem('env needs a robot: a name from your garage or a file.');
  const [me] = await lab.opponents([a.robot]), foes: Fighter[] = await lab.opponents(a.against), mj = await loadPhysics(), envs = a.envs ?? 1;
  if (!Number.isInteger(envs) || envs < 1 || envs > 256) throw new Problem('--envs must be from 1 to 256.');
  const say = (v: unknown) => process.stdout.write(`${JSON.stringify(v)}\n`), round = (x: ArrayLike<number>) => Array.from(x, v => +v.toFixed(5));
  const net = me.brain.net, m = me.brain.motors.length, idle: Ring[][] = foes.map(() => []), rings: Ring[] = [];
  const pilots = Array.from({ length: envs }, () => new Remote(m, new Float64Array(new Policy(m, me.brain.theta, net).theta.length), net));
  let next = Math.floor(Math.random() * 1e6);
  const judges = new Map<string, Evaluator>();

  function begin(i: number, seed = Math.floor(Math.random() * 2 ** 31)) {
    if (rings[i]) idle[rings[i].of].push(rings[i]);
    const of = next++ % foes.length, foe = foes[of];
    const ring = idle[of].pop() ?? (() => { const arena = new Arena(mj, me.design, { kind: 'robot', design: foe.design }), b = adaptBrain(foe.brain, arena.motors[1], 1); return { arena, of, foe: new Policy(b.motors.length, b.theta, b.net) }; })();
    ring.arena.reset(seed); ring.foe.reset(); pilots[i].reset(); rings[i] = ring;
  }
  const look = (i: number) => { rings[i].arena.observe(0, pilots[i]); return round(pilots[i].obs); };
  const pose = (r: Ring, side: 0 | 1) => { const p = r.arena.pose(side); return round([p.x, p.y, p.z, p.up]); };

  function handle(q: Request): unknown {
    if (q.reset) { for (let i = 0; i < envs; i++) begin(i, q.reset[i]); return { obs: pilots.map((_, i) => look(i)) }; }
    if (q.step) {
      if (!rings.length) throw new Problem('Send a reset first.');
      if (q.step.length !== envs || q.step.some(x => x.length !== m || !x.every(Number.isFinite))) throw new Problem(`step needs ${envs} lists of ${m} numbers.`);
      const info = q.step.map((act, i) => {
        const r = rings[i];
        pilots[i].act.set(act.map(x => Math.max(-1, Math.min(1, x))));
        r.arena.step(pilots[i], r.foe);
        const o = r.arena.outcome, out = { me: pose(r, 0), foe: pose(r, 1), radius: +r.arena.radius().toFixed(4), done: !!o, result: o ? (o.winner === null ? 0 : o.winner === 0 ? 1 : -1) : null, time: +r.arena.time.toFixed(2) };
        // The next observation is already from the next fight.
        if (o) begin(i);
        return out;
      });
      return { obs: pilots.map((_, i) => look(i)), info };
    }
    if (q.score) {
      const drill = q.score.drill ?? 'spar';
      if (!['move', 'push', 'spar'].includes(drill)) throw new Problem('drill must be move, push or spar.');
      let e = judges.get(drill);
      if (!e) judges.set(drill, e = new Evaluator(mj, { design: me.design, motorIds: me.brain.motors, net, drill, sparring: drill === 'spar' ? foes : [] }));
      return { scores: q.score.thetas.map(t => e.score(t, q.score!.seeds)) };
    }
    throw new Problem('Send reset, step or score.');
  }
  say({ motors: me.brain.motors, obs: pilots[0].obs.length, envs, net: net ?? null, weights: me.brain.theta.length, theta: me.brain.theta, robot: lab.file({ name: 'Robot', ...me }) });
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    try { say(handle(JSON.parse(line))); } catch (e) { say({ error: (e as Error).message }); }
  }
}
