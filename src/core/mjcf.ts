import { type Design, type PartNode, type Size, type SlotName, PARTS } from './design.ts';
import { DT, RING_HEIGHT, type Rules } from './rules.ts';

/** One motor. `path.joint` identifies it across design edits, which is how a brain survives a rebuild. */
export interface Motor { id: string; joint: string; kind: 'servo' | 'spin'; lo: number; hi: number }
export interface RobotXml { body: string; actuators: string; motors: Motor[] }

const I: Record<Size, number> = { s: 0, m: 1, l: 2 };
const pick = (n: PartNode, v: [number, number, number]) => v[I[n.size]];
const f = (...v: number[]) => v.map(x => +x.toFixed(5)).join(' ');

/** Half-extents of the block-like parts that carry slots. */
function blockHalf(n: PartNode): [number, number, number] {
  return n.type === 'core' ? [pick(n, [.08, .11, .14]), pick(n, [.06, .08, .1]), pick(n, [.025, .03, .035])]
    : [pick(n, [.04, .055, .075]), pick(n, [.04, .05, .06]), pick(n, [.02, .025, .03])];
}

/** Where a slot sits on its block, and which way it faces (yaw in degrees; children build along their local +x). */
export function slotPose(n: PartNode, s: SlotName): { pos: [number, number, number]; yaw: number } {
  const [x, y, z] = blockHalf(n), ox = n.type === 'core' ? 0 : x + SEG_GAP;
  switch (s) {
    case 'front': return { pos: [ox + x, 0, 0], yaw: 0 };
    case 'back': return { pos: [ox - x, 0, 0], yaw: 180 };
    case 'top': return { pos: [ox, 0, z], yaw: 0 };
    case 'fl': return { pos: [ox + x * .7, y, 0], yaw: 90 };
    case 'fr': return { pos: [ox + x * .7, -y, 0], yaw: -90 };
    case 'bl': return { pos: [ox - x * .7, y, 0], yaw: 90 };
    case 'br': return { pos: [ox - x * .7, -y, 0], yaw: -90 };
    case 'left': return { pos: [ox, y, 0], yaw: 90 };
    case 'right': return { pos: [ox, -y, 0], yaw: -90 };
  }
}
const SEG_GAP = 0.015;
/** Grip is the main balance lever: wheels are fast and easy to train, so feet and bellies hold the floor better.
 * Small wheels are cheap and low but slip first; see docs/balance.md. */
const FOOT = 'friction="1.5 .01 .001"', BELLY = 'friction="1.1 .01 .001"', SLICK = 'friction=".05 .005 .0001"', BODY = 'friction=".3 .005 .0001"';

/**
 * Builds one robot. `side` decides names and collision bits: a robot's parts never collide with each other, only with
 * the ring and the opponent. Geom names are `side|path|material`, which is what the renderer styles by.
 */
export function robotXml(d: Design, side: 'a' | 'b'): RobotXml {
  const col = side === 'a' ? 'contype="1" conaffinity="6"' : 'contype="2" conaffinity="5"';
  const motors: Motor[] = [];
  const acts: string[] = [];

  const servo = (path: string, name: string, lo: number, hi: number, torque: number, kp: number) => {
    const joint = `${side}|${path}|${name}`;
    motors.push({ id: `${path}.${name}`, joint, kind: 'servo', lo, hi });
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

  const part = (n: PartNode, path: string, slot: SlotName): string => {
    const g = (mat: string, attrs: string) => `<geom name="${side}|${path}|${mat}" ${col} ${attrs}/>`;
    const onTop = slot === 'top';
    switch (n.type) {
      case 'core': return '';
      case 'segment': {
        const h = blockHalf(n), x = h[0] + SEG_GAP;
        const yaw = n.axis === 'yaw', R = yaw ? 50 : 60;
        const j = servo(path, yaw ? 'bend' : 'arch', -R * deg, R * deg, pick(n, [2.5, 3.5, 5]), pick(n, [14, 20, 28]));
        return `<joint name="${j}" axis="${yaw ? '0 0 1' : '0 -1 0'}" range="${-R} ${R}" armature=".004" damping=".05"/>`
          + g('body', `type="box" size="${f(...h)}" pos="${f(x, 0, 0)}" mass="${pick(n, [.2, .3, .45])}" ${BELLY}`) + kids(n, path);
      }
      case 'wheel': {
        const r = pick(n, [.04, .055, .072]), w = .016;
        // Spin axis points to the robot's left on both sides, so positive always rolls forward.
        const left = !(slot === 'fr' || slot === 'br' || slot === 'right');
        const j = spin(path, 'roll', pick(n, [16, 18, 20]), pick(n, [.5, .6, .7]));
        return `<body pos="${f(w + .006, 0, -.012)}"><joint name="${j}" axis="${left ? 1 : -1} 0 0" armature=".0008" damping=".002"/>`
          + g('rubber', `type="cylinder" size="${f(r, w)}" euler="0 90 0" mass="${pick(n, [.12, .16, .22])}" friction="${pick(n, [.6, .8, .95])} .01 .001"`) + '</body>';
      }
      case 'leg': {
        const L = pick(n, [.07, .09, .115]), out = L * .7;
        const hip = servo(path, 'swing', -45 * deg, 45 * deg, pick(n, [2.2, 2.8, 3.6]), pick(n, [14, 18, 24]));
        const upper = `<joint name="${hip}" axis="0 0 1" range="-45 45" armature=".003" damping=".04"/>`
          + g('joint', `type="capsule" size=".014" fromto="0 0 0 ${f(out)} 0 0" mass="${pick(n, [.08, .1, .13])}" ${BODY}`);
        const knee = servo(path, 'lift', -55 * deg, 55 * deg, pick(n, [2.2, 2.8, 3.6]), pick(n, [14, 18, 24]));
        return upper + `<body pos="${f(out, 0, 0)}"><joint name="${knee}" axis="0 -1 0" range="-55 55" armature=".003" damping=".04"/>`
          + `<geom name="${side}|${path}|limb" ${col} type="capsule" size=".011" fromto="0 0 0 .012 0 ${f(-L)}" mass="${pick(n, [.04, .05, .07])}" ${BODY}/>`
          + g('rubber', `type="sphere" size=".018" pos="${f(.012, 0, -L)}" mass=".03" ${FOOT}`) + '</body>';
      }
      case 'flipper': {
        const L = pick(n, [.05, .065, .085]), w = pick(n, [.04, .055, .07]);
        const j = servo(path, 'flip', -40 * deg, 100 * deg, pick(n, [2.5, 4, 6]), pick(n, [16, 26, 38]));
        return `<body pos="${onTop ? '0 0 .012' : '.008 0 0'}"><joint name="${j}" axis="0 -1 0" range="-40 100" armature=".004" damping=".05"/>`
          + g('tool', `type="box" size="${f(L, w, .006)}" pos="${f(L, 0, 0)}" mass="${pick(n, [.1, .15, .22])}" ${BODY}`) + '</body>';
      }
      case 'spinner': {
        const L = pick(n, [.07, .09, .115]);
        const j = spin(path, 'whirl', pick(n, [22, 20, 18]), pick(n, [.35, .5, .7]));
        return `<body pos="${onTop ? '0 0 .02' : f(L + .01, 0, 0)}"><joint name="${j}" axis="0 0 1" armature=".001" damping=".002"/>`
          + g('tool', `type="box" size="${f(L, .012, .01)}" mass="${pick(n, [.12, .2, .32])}" ${BODY}`) + '</body>';
      }
      case 'wedge': {
        const L = pick(n, [.04, .055, .07]), w = pick(n, [.055, .08, .105]);
        // Free hinge: gravity rests the lip on the floor whatever the ride height.
        return `<body pos="0 0 0"><joint name="${side}|${path}|hinge" axis="0 -1 0" range="-75 10" damping=".01" armature=".0005"/>`
          + g('metal', `type="box" size="${f(L, w, .003)}" pos="${f(L, 0, 0)}" mass="${pick(n, [.1, .15, .2])}" ${SLICK}`) + '</body>';
      }
      case 'plate':
        return g('metal', `type="box" size="${f(.006, pick(n, [.05, .075, .1]), pick(n, [.025, .035, .045]))}" pos="${f(.006, 0, 0)}" mass="${pick(n, [.15, .25, .4])}" ${BODY}`);
      case 'weight': {
        const h = pick(n, [.02, .026, .032]);
        return g('steel', `type="box" size="${f(h, h * 1.3, h * .8)}" pos="${onTop ? f(0, 0, h * .8) : f(h, 0, 0)}" mass="${pick(n, [.4, .8, 1.3])}" ${BODY}`);
      }
      case 'skid': {
        const r = pick(n, [.012, .015, .018]), z = pick(n, [-.028, -.04, -.055]);
        return g('slick', `type="capsule" size="${f(r)}" fromto="${f(r, 0, 0, r, 0, z)}" mass=".03" ${SLICK}`);
      }
    }
  };
  const kids = (n: PartNode, path: string): string => PARTS[n.type].slots.map(s => {
    const c = n.slots?.[s];
    if (!c) return '';
    const p = slotPose(n, s), cp = path ? `${path}.${s}` : s;
    return `<body name="${side}|${cp}" pos="${f(...p.pos)}" euler="0 0 ${p.yaw}">${part(c, cp, s)}</body>`;
  }).join('');

  const h = blockHalf(d.root);
  const body = `<body name="${side}" pos="0 ${side === 'a' ? 0 : 1} 1"><freejoint name="${side}|root"/>`
    + `<geom name="${side}||body" ${col} type="box" size="${f(...h)}" mass="${pick(d.root, [.6, .9, 1.3])}" ${BODY}/>${kids(d.root, '')}</body>`;
  return { body, actuators: acts.join(''), motors };
}

/** Practice opponent: a heavy crate with no motors. */
export function crateXml(mass: number): RobotXml {
  return {
    motors: [], actuators: '',
    body: `<body name="b" pos="0 1 1"><freejoint name="b|root"/><geom name="b||body" contype="2" conaffinity="5" type="box" size=".08 .08 .05" mass="${mass}" friction=".5 .005 .0001"/></body>`,
  };
}

/** The ring's own friction is tiny because MuJoCo uses the larger of the two surfaces: grip belongs to the parts. */
export function worldXml(robots: RobotXml[], rules: Rules): string {
  return `<mujoco><compiler angle="degree" eulerseq="XYZ"/><option timestep="${DT}" integrator="implicitfast" iterations="20"><flag autoreset="disable"/></option>`
    + `<default><geom condim="3" solref=".01 1"/></default><worldbody>`
    + `<geom name="ring" type="cylinder" size="${rules.ringRadius} ${RING_HEIGHT / 2}" pos="0 0 ${-RING_HEIGHT / 2}" contype="4" conaffinity="0" friction=".05 .005 .0001"/>`
    + `<geom name="ground" type="plane" size="0 0 1" pos="0 0 ${-RING_HEIGHT}" contype="4" conaffinity="0" friction=".6 .005 .0001"/>`
    + `${robots.map(r => r.body).join('')}</worldbody><actuator>${robots.map(r => r.actuators).join('')}</actuator></mujoco>`;
}
