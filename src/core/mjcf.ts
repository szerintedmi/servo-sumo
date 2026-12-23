import { type Design, type PartNode, PARTS, type SlotName } from './design.ts';
import { axle, blockAt, blockHalf, DIM, fit, hammerRaise, mount, pick, wheelAt } from './fit.ts';
import { DT, RING_HEIGHT, type Rules } from './rules.ts';

/** One motor. `path.joint` identifies it across design edits, which is how a brain survives a rebuild. */
export interface Motor {
  id: string; joint: string; kind: 'servo' | 'spin' | 'slide'; lo: number; hi: number;
  /** A weapon that strikes by itself for as long as its brain wants it to: seconds spent striking, then drawing back. */
  beat?: [number, number];
}
export interface RobotXml { body: string; actuators: string; motors: Motor[]; /** Geom names, for the contact sensors. */ geoms: string[] }

const f = (...v: number[]) => v.map(x => +x.toFixed(5)).join(' ');

/** Grip is the main balance lever: wheels are fast and easy to train, so feet and bellies hold the floor better.
 * Small wheels are cheap and low but slip first; see docs/balance.md. */
const FOOT = 'friction="1.5 .01 .001"', BELLY = 'friction="1.1 .01 .001"', SLICK = 'friction=".05 .005 .0001"', BODY = 'friction=".3 .005 .0001"';

/**
 * Builds one robot. `side` decides names and collision bits: a robot's parts never collide with each other, only with
 * the ring and the opponent; `fit` keeps them apart instead. Geom names are `side|path|material`, which is what the renderer styles by.
 */
export function robotXml(d: Design, side: 'a' | 'b'): RobotXml {
  const col = side === 'a' ? 'contype="1" conaffinity="6"' : 'contype="2" conaffinity="5"';
  const motors: Motor[] = [], geoms = [`${side}||body`];
  const acts: string[] = [];

  const servo = (path: string, name: string, lo: number, hi: number, torque: number, kp: number, beat?: [number, number]) => {
    const joint = `${side}|${path}|${name}`;
    motors.push({ id: `${path}.${name}`, joint, kind: 'servo', lo, hi, ...(beat && { beat }) });
    acts.push(`<position name="${joint}" joint="${joint}" kp="${kp}" kv="${f(kp * .02)}" forcerange="${-torque} ${torque}"/>`);
    return joint;
  };
  const spin = (path: string, name: string, speed: number, torque: number) => {
    const joint = `${side}|${path}|${name}`;
    motors.push({ id: `${path}.${name}`, joint, kind: 'spin', lo: -speed, hi: speed });
    acts.push(`<velocity name="${joint}" joint="${joint}" kv="${f(torque / speed * 3)}" forcerange="${-torque} ${torque}"/>`);
    return joint;
  };
  const deg = Math.PI / 180;

  const brackets = fit(d).out;
  const part = (n: PartNode, path: string, slot: SlotName, yaw: number): string => {
    const g = (mat: string, attrs: string) => { geoms.push(`${side}|${path}|${mat}`); return `<geom name="${side}|${path}|${mat}" ${col} ${attrs}/>`; };
    const onTop = slot === 'top';
    switch (n.type) {
      case 'core': return '';
      case 'segment': {
        const h = blockHalf(n), [x] = blockAt(n, slot);
        const flat = n.axis === 'yaw', R = flat ? 50 : 60;
        const j = servo(path, flat ? 'bend' : 'arch', -R * deg, R * deg, pick(n, [2.5, 3.5, 5]), pick(n, [14, 20, 28]));
        return `<joint name="${j}" axis="${flat ? '0 0 1' : '0 -1 0'}" range="${-R} ${R}" armature=".004" damping=".05"/>`
          + g('body', `type="box" size="${f(...h)}" pos="${f(x, 0, 0)}" mass="${pick(n, [.2, .3, .45])}" ${BELLY}`) + kids(n, path, slot, yaw);
      }
      case 'wheel': {
        const [ax, ay] = axle(yaw), j = spin(path, 'roll', pick(n, [16, 16, 14]), pick(n, [.5, .6, .7]));
        return `<body pos="${f(...wheelAt(n, slot, yaw))}"><joint name="${j}" axis="${ax} ${ay} 0" armature=".0008" damping=".002"/>`
          + g('rubber', `type="cylinder" size="${f(pick(n, DIM.wheel.r), DIM.wheel.half)}" euler="${ax ? '0 90 0' : '90 0 0'}" mass="${pick(n, [.12, .16, .22])}" friction="${pick(n, [.7, .75, .8])} .01 .001"`) + '</body>';
      }
      case 'leg': {
        // On top it is an arm: it points up, and finds the floor when the robot lies on its back.
        const D = DIM.leg, L = pick(n, D.long), out = L * D.out, z = onTop ? D.raise : 0, tip = onTop ? L : -L;
        const hip = servo(path, 'swing', -45 * deg, 45 * deg, pick(n, [2.2, 2.8, 3.6]), pick(n, [14, 18, 24]));
        const upper = `<joint name="${hip}" axis="0 0 1" range="-45 45" armature=".003" damping=".04"/>`
          + g('joint', `type="capsule" size="${D.hip}" fromto="${f(0, 0, z, out, 0, z)}" mass="${pick(n, [.08, .1, .13])}" ${BODY}`);
        const knee = servo(path, 'lift', -55 * deg, 55 * deg, pick(n, [2.2, 2.8, 3.6]), pick(n, [14, 18, 24]));
        return upper + `<body pos="${f(out, 0, z)}"><joint name="${knee}" axis="0 -1 0" range="-55 55" armature=".003" damping=".04"/>`
          + g('limb', `type="capsule" size=".011" fromto="${f(0, 0, 0, D.toe, 0, tip)}" mass="${pick(n, [.04, .05, .07])}" ${BODY}`)
          + g('rubber', `type="sphere" size="${D.foot}" pos="${f(D.toe, 0, tip)}" mass=".03" ${FOOT}`) + '</body>';
      }
      case 'flipper': {
        const D = DIM.flipper, L = pick(n, D.long);
        const j = servo(path, 'flip', -40 * deg, 100 * deg, pick(n, [4, 6, 9]), pick(n, [26, 38, 56]));
        return `<body pos="${onTop ? f(0, 0, D.raise) : f(D.gap, 0, 0)}"><joint name="${j}" axis="0 -1 0" range="-40 100" armature=".004" damping=".05"/>`
          + g('tool', `type="box" size="${f(L, pick(n, D.wide), D.thick)}" pos="${f(L, 0, 0)}" mass="${pick(n, [.1, .15, .22])}" ${BODY}`) + '</body>';
      }
      case 'hammer': {
        const D = DIM.hammer, L = pick(n, D.long), r = pick(n, D.r);
        // A gentle motor: a strong one tips the robot over backwards with every swing.
        const low = onTop ? -25 : -35, j = servo(path, 'swing', low * deg, 100 * deg, pick(n, [.4, .7, 1.1]), pick(n, [12, 20, 32]), [.24, pick(n, [.3, .36, .42])]);
        return `<body pos="${onTop ? f(0, 0, hammerRaise(n)) : f(D.gap, 0, 0)}"><joint name="${j}" axis="0 -1 0" range="${low} 100" armature=".003" damping=".03"/>`
          + g('limb', `type="capsule" size="${D.handle}" fromto="0 0 0 ${f(L)} 0 0" mass="${pick(n, [.05, .07, .1])}" ${BODY}`)
          + g('steel', `type="cylinder" size="${f(r, r * D.tall)}" pos="${f(L, 0, 0)}" mass="${pick(n, [.14, .22, .34])}" ${BODY}`) + '</body>';
      }
      case 'fist': {
        const D = DIM.fist, reach = pick(n, [.05, .065, .085]), w = pick(n, D.wide), force = pick(n, [45, 65, 90]);
        const joint = `${side}|${path}|punch`;
        motors.push({ id: `${path}.punch`, joint, kind: 'slide', lo: 0, hi: reach });
        acts.push(`<position name="${joint}" joint="${joint}" kp="${f(force / reach * 1.5)}" kv="${f(force * .25)}" forcerange="${-force} ${force}"/>`);
        return `<body pos="${f(w + D.gap, 0, onTop ? w : 0)}"><joint name="${joint}" type="slide" axis="1 0 0" range="0 ${f(reach)}" armature=".05" damping="2"/>`
          + g('tool', `type="box" size="${f(w * D.deep, w, w * D.deep)}" mass="${pick(n, [.12, .18, .27])}" ${BODY}`) + '</body>';
      }
      case 'spinner': {
        const D = DIM.spinner, L = pick(n, D.long);
        const j = spin(path, 'whirl', pick(n, [50, 44, 38]), pick(n, [.3, .42, .6]));
        return `<body pos="${onTop ? f(0, 0, D.raise) : f(L + D.gap, 0, 0)}"><joint name="${j}" axis="0 0 1" armature=".0006" damping=".001"/>`
          + g('steel', `type="box" size="${f(L, D.wide, D.thick)}" mass="${pick(n, [.14, .22, .34])}" ${BODY}`) + '</body>';
      }
      case 'wedge': {
        const D = DIM.wedge, L = pick(n, D.long);
        // Free hinge: gravity rests the lip on the floor whatever the ride height. On top it is a loose flap.
        return `<body pos="${f(0, 0, onTop ? D.raise : 0)}"><joint name="${side}|${path}|hinge" axis="0 -1 0" range="${onTop ? '0 75' : '-75 10'}" damping=".01" armature=".0005"/>`
          + g('metal', `type="box" size="${f(L, pick(n, D.wide), D.thick)}" pos="${f(L, 0, 0)}" mass="${pick(n, [.1, .15, .2])}" ${SLICK}`) + '</body>';
      }
      case 'armour': {
        const D = DIM.armour, w = pick(n, D.wide), t = pick(n, D.thick);
        return g('metal', `type="box" ${onTop ? `size="${f(w, w * D.top, t)}" pos="${f(0, 0, t)}"` : `size="${f(t, w, pick(n, D.tall))}" pos="${f(t, 0, 0)}"`} mass="${pick(n, [.35, .6, .95])}" ${BODY}`);
      }
      case 'frame': {
        const h = blockHalf(n), [x, z] = blockAt(n, slot);
        return g('steel', `type="box" size="${f(...h)}" pos="${f(x, 0, z)}" mass="${pick(n, [.08, .12, .18])}" ${BODY}`) + kids(n, path, slot, yaw);
      }
      case 'skid': {
        // Tucked under the edge, clear of anything next to it. On top it stands up.
        const D = DIM.skid, r = pick(n, D.r), x = onTop ? 0 : -r - D.inset, z = pick(n, D.low);
        return g('slick', `type="capsule" size="${f(r)}" fromto="${f(x, 0, 0, x, 0, onTop ? -z : z)}" mass=".03" ${SLICK}`);
      }
    }
  };
  const kids = (n: PartNode, path: string, on: SlotName | null, yaw: number): string => PARTS[n.type].slots.map(s => {
    const c = n.slots?.[s];
    if (!c) return '';
    const cp = path ? `${path}.${s}` : s, out = brackets.get(cp) ?? 0, from = mount(n, s, on, 0).pos, p = mount(n, s, on, out);
    // Only for show: it sits on the carrying part, weighs nothing and touches nothing.
    const bracket = out ? `<geom name="${side}|${cp}|bracket" type="box" contype="0" conaffinity="0" mass="0" size="${s === 'top' ? f(.012, .012, out / 2) : f(out / 2, .012, .008)}" pos="${f(...from.map((v, i) => (v + p.pos[i]) / 2))}" euler="0 0 ${p.yaw}"/>` : '';
    return `${bracket}<body name="${side}|${cp}" pos="${f(...p.pos)}" euler="0 0 ${p.yaw}">${part(c, cp, s, yaw + p.yaw)}</body>`;
  }).join('');

  const h = blockHalf(d.root);
  const body = `<body name="${side}" pos="0 ${side === 'a' ? 0 : 1} 1"><freejoint name="${side}|root"/>`
    + `<geom name="${side}||body" ${col} type="box" size="${f(...h)}" mass="${pick(d.root, [.6, .9, 1.3])}" ${BODY}/>${kids(d.root, '', null, 0)}</body>`;
  return { body, actuators: acts.join(''), motors, geoms };
}

/** Practice opponent: a heavy crate with no motors. */
export function crateXml(mass: number): RobotXml {
  return {
    motors: [], geoms: [], actuators: '',
    body: `<body name="b" pos="0 1 1"><freejoint name="b|root"/><geom name="b||body" contype="2" conaffinity="5" type="box" size=".08 .08 .05" mass="${mass}" friction=".5 .005 .0001"/></body>`,
  };
}

/** The ring's own friction is tiny because MuJoCo uses the larger of the two surfaces: grip belongs to the parts. */
export function worldXml(robots: RobotXml[], rules: Rules): string {
  // One sensor per part shape: the hardest touch from the other robot in this physics step.
  const sensors = rules.breakForce === null || robots.length < 2 || robots.some(r => !r.geoms.length) ? '' : robots.map((r, i) => r.geoms.map(g => `<contact geom1="${g}" subtree2="${'ab'[1 - i]}" num="1" reduce="maxforce" data="force"/>`).join('')).join('');
  return `<mujoco><compiler angle="degree" eulerseq="XYZ"/><option timestep="${DT}" integrator="implicitfast" iterations="20"><flag autoreset="disable"/></option>`
    + `<default><geom condim="3" solref=".01 1"/></default><worldbody>`
    + `<geom name="ring" type="cylinder" size="${rules.ringRadius} ${RING_HEIGHT / 2}" pos="0 0 ${-RING_HEIGHT / 2}" contype="4" conaffinity="0" friction=".05 .005 .0001"/>`
    + `<geom name="ground" type="plane" size="0 0 1" pos="0 0 ${-RING_HEIGHT}" contype="4" conaffinity="0" friction=".6 .005 .0001"/>`
    + `${robots.map(r => r.body).join('')}</worldbody><actuator>${robots.map(r => r.actuators).join('')}</actuator><sensor>${sensors}</sensor></mujoco>`;
}
