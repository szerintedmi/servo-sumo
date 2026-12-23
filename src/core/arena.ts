import { type Design, PARTS, walk } from './design.ts';
import { Math } from './math.ts';
import { crateXml, type Motor, type RobotXml, robotXml, worldXml } from './mjcf.ts';
import type { Mujoco } from './physics.ts';
import { BASE_OBS, type Policy } from './policy.ts';
import { Rng } from './rng.ts';
import { CONTROL_DT, CONTROL_STEPS, DT, RULES, type Rules } from './rules.ts';

export type Side = 0 | 1;
/** Who stands opposite robot A: another robot, a crate to push, or nobody (movement drills chase `target` instead). */
export type Opponent = { kind: 'robot'; design: Design } | { kind: 'crate'; mass: number } | { kind: 'none' };
export interface Outcome { winner: Side | null; reason: 'ring-out' | 'destroyed' | 'time' | 'glitch'; time: number }

/** A part that fell off, with everything attached to it. */
export interface Break { side: Side; path: string; time: number }

/** One part that can break, or the body (path ''), which only wears. `geoms` and `bodies` include everything attached to it; `touch` are its own contact sensors. */
interface Piece { side: Side; path: string; tough: number; hurt: number; off: boolean; geoms: number[]; bodies: number[]; motors: number[]; touch: number[]; hit: number }
interface Bot { /** Seconds into the current strike, for weapons that beat; 0 is ready. */ beat: number[]; off: boolean[]; intact: number; /** Of the body: 0 as new, 1 destroyed. */ worn: number; qpos: number; qvel: number; motors: Motor[]; ctrl: number; jq: number[]; jv: number[]; geoms: number[]; x: number; y: number; z: number; vx: number; vy: number; cos: number; sin: number; up: number }
const GEOM = 5, JOINT = 3, SPHERE = 2, CAPSULE = 3, CYLINDER = 5, BOX = 6;

/** One physics world with a ring and up to two robots. Rendering, matches and training all drive this class. */
export class Arena {
  readonly model; readonly data;
  readonly motors: [Motor[], Motor[]];
  readonly rules: Rules;
  time = 0;
  outcome: Outcome | null = null;
  /** What has broken off so far, oldest first. */
  breaks: Break[] = [];
  /** Stand-in opponent position for drills without an opponent. */
  target = { x: 0, y: 0 };
  private mj: Mujoco;
  private bots: Bot[];
  private pieces: Piece[] = [];
  private whole: { mass: Float64Array; inertia: Float64Array; contype: Int32Array; conaffinity: Int32Array; force: Float64Array };

  constructor(mj: Mujoco, a: Design, b: Opponent, rules: Rules = RULES) {
    this.mj = mj; this.rules = rules;
    const xml: RobotXml[] = [robotXml(a, 'a')];
    if (b.kind === 'robot') xml.push(robotXml(b.design, 'b'));
    if (b.kind === 'crate') xml.push(crateXml(b.mass));
    this.motors = [xml[0].motors, xml[1]?.motors ?? []];
    const model = mj.MjModel.from_xml_string(worldXml(xml, rules));
    if (!model) throw new Error('physics rejected the robot');
    this.model = model; this.data = new mj.MjData(model);
    let ctrl = 0;
    const owner = Array.from(model.geom_bodyid as Int32Array, i => model.body_rootid[i] as number);
    this.bots = xml.map((r, i) => {
      const joint = (name: string) => mj.mj_name2id(model, JOINT, name), root = joint(`${'ab'[i]}|root`);
      const body = model.jnt_bodyid[root] as number, start = ctrl;
      ctrl += r.motors.length;
      return {
        beat: r.motors.map(() => 0), off: r.motors.map(() => false), intact: 1, worn: 0, qpos: model.jnt_qposadr[root], qvel: model.jnt_dofadr[root], motors: r.motors, ctrl: start,
        jq: r.motors.map(m => model.jnt_qposadr[joint(m.joint)]), jv: r.motors.map(m => model.jnt_dofadr[joint(m.joint)]),
        geoms: owner.flatMap((o, g) => (o === body ? [g] : [])),
        x: 0, y: 0, z: 0, vx: 0, vy: 0, cos: 1, sin: 0, up: 1,
      };
    });
    this.whole = { mass: Float64Array.from(model.body_mass), inertia: Float64Array.from(model.body_inertia), contype: Int32Array.from(model.geom_contype), conaffinity: Int32Array.from(model.geom_conaffinity), force: Float64Array.from(model.actuator_forcerange) };
    if (rules.breakForce !== null && b.kind === 'robot') this.findPieces([a, b.design], xml);
  }

  private findPieces(designs: Design[], xml: RobotXml[]) {
    const names = Array.from({ length: this.model.ngeom }, (_, g) => this.geomName(g).split('|')), sensors = xml.flatMap(r => r.geoms);
    designs.forEach((d, i) => walk(d, (n, path) => {
      if (!path && this.rules.bodyTough === null) return;
      const under = (p: string) => p === path || p.startsWith(`${path}.`), bot = this.bots[i];
      const geoms = names.flatMap(([s, p], g) => (s === 'ab'[i] && p !== undefined && under(p) ? [g] : []));
      this.pieces.push({
        side: i as Side, path, tough: PARTS[n.type].tough[n.size] * (path ? 1 : this.rules.bodyTough!), hurt: 0, off: false, geoms, bodies: [...new Set(geoms.filter(g => names[g][2] !== 'bracket').map(g => this.model.geom_bodyid[g] as number))],
        motors: bot.motors.flatMap((m, k) => (under(m.id.slice(0, m.id.lastIndexOf('.'))) ? [k] : [])),
        touch: sensors.flatMap((g, k) => (g.startsWith(`${'ab'[i]}|${path}|`) ? [3 * k] : [])),
        hit: PARTS[n.type].hit ?? 1,
      });
    }));
  }

  /** How worn a part is: 0 as new, 1 broken off. The body's path is ''. */
  wear(side: Side, path: string): number {
    const p = this.pieces.find(x => x.side === side && x.path === path);
    return !p ? 0 : p.off ? 1 : Math.min(1, p.hurt / p.tough);
  }
  /** Adds up this physics step's hard hits. */
  private feel() {
    const s = this.data.sensordata, limit = this.rules.breakForce!;
    const force = (p: Piece) => { let f = 0; for (const k of p.touch) f = Math.max(f, Math.abs(s[k])); return f; };
    const weapons = this.pieces.filter(p => p.hit > 1 && !p.off).map(p => ({ p, f: force(p) })).filter(w => w.f > limit);
    for (const p of this.pieces) {
      const f = p.off ? 0 : force(p);
      // Once it is decided bodies take no more, or a winner could still fall apart.
      if (f <= limit || (!p.path && this.outcome)) continue;
      // Both sides of a touch feel the same force, which tells what a weapon struck.
      const by = weapons.find(w => w.p.side !== p.side && Math.abs(w.f - f) < 1e-6 * f);
      p.hurt += (f - limit) * DT * (by ? by.p.hit : 1);
    }
    for (const p of this.pieces) if (p.path && !p.off && p.hurt >= p.tough) this.snap(p);
  }
  /** A worn body weakens all motors that are left, and a destroyed one lets them go limp. */
  private weaken() {
    const force = this.model.actuator_forcerange, full = this.whole.force;
    this.bots.forEach((bot, i) => {
      const worn = this.wear(i as Side, '');
      if (worn === bot.worn) return;
      bot.worn = worn;
      const left = worn < 1 ? 1 - this.rules.bodyLoss * worn : 0;
      bot.off.forEach((off, k) => { if (!off) for (let j = 2 * (bot.ctrl + k), end = j + 2; j < end; j++) force[j] = left * full[j]; });
    });
  }
  /** Takes a part and all it carries out of the physics: no weight, no contact, no motor. */
  private snap(p: Piece) {
    const m = this.model, bot = this.bots[p.side];
    for (const q of this.pieces) if (q.side === p.side && (q === p || q.path.startsWith(`${p.path}.`))) q.off = true;
    for (const g of p.geoms) m.geom_contype[g] = m.geom_conaffinity[g] = 0;
    // Not quite nothing: a joint must still have something to move.
    for (const b of p.bodies) { m.body_mass[b] = 1e-3; for (let i = 0; i < 3; i++) m.body_inertia[3 * b + i] = 1e-6; }
    for (const k of p.motors) { bot.off[k] = true; m.actuator_forcerange[2 * (bot.ctrl + k)] = m.actuator_forcerange[2 * (bot.ctrl + k) + 1] = 0; }
    bot.intact = bot.off.filter(x => !x).length / Math.max(1, bot.off.length);
    this.breaks.push({ side: p.side, path: p.path, time: this.time });
  }
  private mend() {
    // Not `b.worn`: after a glitch it can be NaN.
    if (this.breaks.length || this.bots.some(b => b.worn !== 0)) {
      const m = this.model, w = this.whole;
      m.body_mass.set(w.mass); m.body_inertia.set(w.inertia); m.geom_contype.set(w.contype); m.geom_conaffinity.set(w.conaffinity); m.actuator_forcerange.set(w.force);
    }
    this.breaks = [];
    for (const p of this.pieces) { p.hurt = 0; p.off = false; }
    for (const b of this.bots) { b.off.fill(false); b.beat.fill(0); b.intact = 1; b.worn = 0; }
  }

  dispose() { this.data.delete(); this.model.delete(); }

  geomName(i: number): string { return this.mj.mj_id2name(this.model, GEOM, i); }

  /** Total mass in kg of one robot. */
  mass(side: Side = 0): number {
    const ids = new Set(this.bots[side].geoms.map(g => this.model.geom_bodyid[g] as number));
    let m = 0; for (const b of ids) m += this.model.body_mass[b]; return m;
  }

  /** Puts the robots on their marks. The start is random but mirrored, so neither side is favoured. Practice may move the pair `shift` metres off centre. */
  reset(seed: number, distance?: number, shift = 0) {
    const rng = new Rng(seed), { mj, model, data } = this;
    mj.mj_resetData(model, data);
    this.mend();
    this.time = 0; this.outcome = null;
    const R = this.rules.ringRadius, a0 = rng.range(0, 2 * Math.PI), r = distance ?? rng.range(.4, .5) * R, twist = rng.range(-.6, .6), to = shift ? rng.range(0, 2 * Math.PI) : 0;
    this.bots.forEach((b, i) => {
      const ang = a0 + i * Math.PI, yaw = ang + Math.PI + twist, q = data.qpos;
      q[b.qpos] = r * Math.cos(ang) + shift * Math.cos(to); q[b.qpos + 1] = r * Math.sin(ang) + shift * Math.sin(to); q[b.qpos + 2] = 1;
      q[b.qpos + 3] = Math.cos(yaw / 2); q[b.qpos + 4] = 0; q[b.qpos + 5] = 0; q[b.qpos + 6] = Math.sin(yaw / 2);
    });
    mj.mj_forward(model, data);
    for (const b of this.bots) data.qpos[b.qpos + 2] = 1 - this.lowest(b) + .003;
    mj.mj_forward(model, data);
    this.sense();
  }

  private lowest(b: Bot): number {
    const p = this.data.geom_xpos, R = this.data.geom_xmat, S = this.model.geom_size, T = this.model.geom_type;
    let lo = Infinity;
    for (const g of b.geoms) {
      const zx = Math.abs(R[9 * g + 6]), zy = Math.abs(R[9 * g + 7]), zz = Math.abs(R[9 * g + 8]);
      const s0 = S[3 * g], s1 = S[3 * g + 1], s2 = S[3 * g + 2];
      const e = T[g] === SPHERE ? s0 : T[g] === CAPSULE ? s0 + s1 * zz : T[g] === CYLINDER ? s0 * Math.hypot(zx, zy) + s1 * zz
        : T[g] === BOX ? s0 * zx + s1 * zy + s2 * zz : 0;
      lo = Math.min(lo, p[3 * g + 2] - e);
    }
    return lo;
  }

  /** Legal ring radius right now. */
  radius(): number {
    const { ringRadius: R, shrinkStart, shrinkTo, timeLimit } = this.rules;
    if (shrinkStart === null || this.time <= shrinkStart) return R;
    return R + (shrinkTo - R) * Math.min(1, (this.time - shrinkStart) / (timeLimit - shrinkStart));
  }

  private sense() {
    const q = this.data.qpos, v = this.data.qvel;
    for (const b of this.bots) {
      const w = q[b.qpos + 3], x = q[b.qpos + 4], y = q[b.qpos + 5], z = q[b.qpos + 6];
      b.x = q[b.qpos]; b.y = q[b.qpos + 1]; b.z = q[b.qpos + 2]; b.vx = v[b.qvel]; b.vy = v[b.qvel + 1];
      const hx = 1 - 2 * (y * y + z * z), hy = 2 * (x * y + w * z), n = Math.hypot(hx, hy) || 1;
      b.cos = hx / n; b.sin = hy / n; b.up = 1 - 2 * (x * x + y * y);
    }
  }

  pose(side: Side): Readonly<{ x: number; y: number; z: number; up: number; r: number }> {
    const b = this.bots[side];
    return b ? { x: b.x, y: b.y, z: b.z, up: b.up, r: Math.hypot(b.x, b.y) } : { ...this.target, z: 0, up: 1, r: Math.hypot(this.target.x, this.target.y) };
  }

  /** Fills the policy's inputs. Everything is relative to the robot, so a brain works from either side. */
  observe(side: Side, p: Policy) {
    const b = this.bots[side], o = this.bots[1 - side], q = this.data.qpos, v = this.data.qvel, out = p.obs, i0 = b.qpos + 3;
    const w = q[i0], x = q[i0 + 1], y = q[i0 + 2], z = q[i0 + 3];
    const loc = (dx: number, dy: number): [number, number] => [b.cos * dx + b.sin * dy, b.cos * dy - b.sin * dx];
    const [vx, vy] = loc(b.vx, b.vy), ox = o ? o.x : this.target.x, oy = o ? o.y : this.target.y;
    const [rx, ry] = loc(ox - b.x, oy - b.y), dist = Math.hypot(rx, ry) + 1e-6;
    const [rvx, rvy] = loc((o ? o.vx : 0) - b.vx, (o ? o.vy : 0) - b.vy), [cx, cy] = loc(-b.x, -b.y);
    let k = 0;
    out[k++] = 1;
    out[k++] = 2 * (x * z - w * y); out[k++] = 2 * (y * z + w * x); out[k++] = 1 - 2 * (x * x + y * y);
    out[k++] = b.z * 5; out[k++] = vx * 2; out[k++] = vy * 2; out[k++] = v[b.qvel + 2];
    out[k++] = v[b.qvel + 3] * .2; out[k++] = v[b.qvel + 4] * .2; out[k++] = v[b.qvel + 5] * .2;
    out[k++] = rx / dist; out[k++] = ry / dist; out[k++] = Math.min(dist, 2);
    out[k++] = Math.max(-1, Math.min(1, 4 * Math.atan2(ry, rx) / Math.PI));
    out[k++] = rvx; out[k++] = rvy; out[k++] = o ? o.up : 1;
    out[k++] = cx; out[k++] = cy; out[k++] = Math.max(0, 1 - 4 * (this.radius() - Math.hypot(b.x, b.y)));
    out[k++] = Math.sin(p.phase); out[k++] = Math.cos(p.phase); out[k++] = Math.sin(2 * p.phase);
    // Stride times direction: lets a brain steer by lengthening strides on one side.
    for (const s of [Math.sin(p.phase), Math.cos(p.phase)]) { out[k++] = s * rx / dist; out[k++] = s * ry / dist; }
    // How much of each robot's drive is gone.
    out[k++] = 1 - b.intact; out[k++] = o ? 1 - o.intact : 0;
    // How worn each body is.
    out[k++] = b.worn; out[k++] = o ? o.worn : 0;
    if (k !== BASE_OBS) throw new Error('observation layout mismatch');
    for (let m = 0; m < b.motors.length; m++) {
      const { kind, hi } = b.motors[m];
      // A missing motor reads as a position no working one can reach.
      out[k++] = b.off[m] ? 3 : kind === 'servo' ? q[b.jq[m]] : kind === 'slide' ? q[b.jq[m]] / hi : 0;
      out[k++] = b.off[m] ? 0 : v[b.jv[m]] * (kind === 'servo' ? .1 : kind === 'slide' ? .5 : .05);
    }
    for (let i = 0; i < k; i++) if (!(Math.abs(out[i]) < 5)) out[i] = out[i] > 0 ? 5 : out[i] < 0 ? -5 : 0;
  }

  /** Advances one control step (20 ms). Robots without a policy hold still. Keeps simulating after the outcome. */
  step(a: Policy | null, b: Policy | null) {
    const { data, model, mj } = this, ps = [a, b];
    this.bots.forEach((bot, i) => { const p = ps[i]; if (p && bot.motors.length) { this.observe(i as Side, p); p.step(); } });
    const c = data.ctrl;
    this.bots.forEach((bot, i) => {
      const p = ps[i];
      bot.motors.forEach((m, k) => {
        const u = p ? p.act[k] : 0;
        if (m.beat && p) {
          // The brain only pulls the trigger. Once started, a strike is finished.
          const [down, up] = m.beat, t = bot.beat[k];
          c[bot.ctrl + k] = t < down && (t > 0 || u > 0) ? m.lo : m.hi;
          bot.beat[k] = t > 0 || u > 0 ? (t + CONTROL_DT >= down + up ? 0 : t + CONTROL_DT) : 0;
          return;
        }
        c[bot.ctrl + k] = u >= 0 || m.kind === 'spin' ? u * m.hi : -u * m.lo;
      });
    });
    for (let i = 0; i < CONTROL_STEPS; i++) { mj.mj_step(model, data); if (this.pieces.length) this.feel(); }
    this.weaken();
    this.time += CONTROL_DT;
    this.sense();
    if (!this.outcome) this.outcome = this.judge();
  }

  private judge(): Outcome | null {
    const time = this.time, R = this.radius(), [a, b] = this.bots, rad = (t: Bot) => Math.hypot(t.x, t.y);
    const broken = this.bots.map(t => !Number.isFinite(t.x + t.y + t.z) || t.z > 3);
    if (broken.some(Boolean)) return { winner: null, reason: 'glitch', time };
    // Before ring-outs: a body falls apart during the step, while who is outside is only looked at when it ends.
    const wrecked = this.bots.map(t => t.worn >= 1);
    if (wrecked[0] || wrecked[1]) return { winner: wrecked[0] && wrecked[1] ? null : wrecked[0] ? 1 : 0, reason: 'destroyed', time };
    const out = this.bots.map(t => rad(t) > R || t.z < 0);
    if (out[0] && out[1]) return { winner: rad(a) === rad(b) ? null : rad(a) < rad(b) ? 0 : 1, reason: 'ring-out', time };
    if (out[0] || out[1]) return { winner: out[0] ? 1 : 0, reason: 'ring-out', time };
    if (time < this.rules.timeLimit - 1e-9) return null;
    const d = b ? rad(b) - rad(a) : 0;
    const centre = this.rules.onTimeout === 'centre' && Math.abs(d) > this.rules.centreMargin;
    return { winner: centre ? (d > 0 ? 0 : 1) : null, reason: 'time', time };
  }
}
