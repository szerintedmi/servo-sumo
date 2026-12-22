import type { Design } from './design.ts';
import { Math } from './math.ts';
import { crateXml, type Motor, type RobotXml, robotXml, worldXml } from './mjcf.ts';
import type { Mujoco } from './physics.ts';
import { BASE_OBS, type Policy } from './policy.ts';
import { Rng } from './rng.ts';
import { CONTROL_DT, CONTROL_STEPS, RULES, type Rules } from './rules.ts';

export type Side = 0 | 1;
/** Who stands opposite robot A: another robot, a crate to push, or nobody (movement drills chase `target` instead). */
export type Opponent = { kind: 'robot'; design: Design } | { kind: 'crate'; mass: number } | { kind: 'none' };
export interface Outcome { winner: Side | null; reason: 'ring-out' | 'time' | 'glitch'; time: number }

interface Bot { qpos: number; qvel: number; motors: Motor[]; ctrl: number; jq: number[]; jv: number[]; geoms: number[]; x: number; y: number; z: number; vx: number; vy: number; cos: number; sin: number; up: number }
const GEOM = 5, JOINT = 3, SPHERE = 2, CAPSULE = 3, CYLINDER = 5, BOX = 6;

/** One physics world with a ring and up to two robots. Rendering, matches and training all drive this class. */
export class Arena {
  readonly model; readonly data;
  readonly motors: [Motor[], Motor[]];
  readonly rules: Rules;
  time = 0;
  outcome: Outcome | null = null;
  /** Stand-in opponent position for drills without an opponent. */
  target = { x: 0, y: 0 };
  private mj: Mujoco;
  private bots: Bot[];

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
        qpos: model.jnt_qposadr[root], qvel: model.jnt_dofadr[root], motors: r.motors, ctrl: start,
        jq: r.motors.map(m => model.jnt_qposadr[joint(m.joint)]), jv: r.motors.map(m => model.jnt_dofadr[joint(m.joint)]),
        geoms: owner.flatMap((o, g) => (o === body ? [g] : [])),
        x: 0, y: 0, z: 0, vx: 0, vy: 0, cos: 1, sin: 0, up: 1,
      };
    });
  }

  dispose() { this.data.delete(); this.model.delete(); }

  geomName(i: number): string { return this.mj.mj_id2name(this.model, GEOM, i); }

  /** Total mass in kg of one robot. */
  mass(side: Side = 0): number {
    const ids = new Set(this.bots[side].geoms.map(g => this.model.geom_bodyid[g] as number));
    let m = 0; for (const b of ids) m += this.model.body_mass[b]; return m;
  }

  /** Puts the robots on their marks. The start is random but mirrored, so neither side is favoured. */
  reset(seed: number, distance?: number) {
    const rng = new Rng(seed), { mj, model, data } = this;
    mj.mj_resetData(model, data);
    this.time = 0; this.outcome = null;
    const R = this.rules.ringRadius, a0 = rng.range(0, 2 * Math.PI), r = distance ?? rng.range(.4, .5) * R, twist = rng.range(-.6, .6);
    this.bots.forEach((b, i) => {
      const ang = a0 + i * Math.PI, yaw = ang + Math.PI + twist, q = data.qpos;
      q[b.qpos] = r * Math.cos(ang); q[b.qpos + 1] = r * Math.sin(ang); q[b.qpos + 2] = 1;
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
    if (k !== BASE_OBS) throw new Error('observation layout mismatch');
    for (let m = 0; m < b.motors.length; m++) {
      const servo = b.motors[m].kind === 'servo';
      out[k++] = servo ? q[b.jq[m]] : 0;
      out[k++] = v[b.jv[m]] * (servo ? .1 : .05);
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
      bot.motors.forEach((m, k) => { const u = p ? p.act[k] : 0; c[bot.ctrl + k] = u >= 0 || m.kind === 'spin' ? u * m.hi : -u * m.lo; });
    });
    for (let i = 0; i < CONTROL_STEPS; i++) mj.mj_step(model, data);
    this.time += CONTROL_DT;
    this.sense();
    if (!this.outcome) this.outcome = this.judge();
  }

  private judge(): Outcome | null {
    const time = this.time, R = this.radius(), [a, b] = this.bots, rad = (t: Bot) => Math.hypot(t.x, t.y);
    const broken = this.bots.map(t => !Number.isFinite(t.x + t.y + t.z) || t.z > 3);
    if (broken.some(Boolean)) return { winner: null, reason: 'glitch', time };
    const out = this.bots.map(t => rad(t) > R || t.z < 0);
    if (out[0] && out[1]) return { winner: rad(a) === rad(b) ? null : rad(a) < rad(b) ? 0 : 1, reason: 'ring-out', time };
    if (out[0] || out[1]) return { winner: out[0] ? 1 : 0, reason: 'ring-out', time };
    if (time < this.rules.timeLimit - 1e-9) return null;
    const d = b ? rad(b) - rad(a) : 0;
    const centre = this.rules.onTimeout === 'centre' && Math.abs(d) > this.rules.centreMargin;
    return { winner: centre ? (d > 0 ? 0 : 1) : null, reason: 'time', time };
  }
}
