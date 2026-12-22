import { Box3, type Mesh, Quaternion, Vector3 } from 'three';
import { Rng } from '../core/rng.ts';
import { RING_HEIGHT } from '../core/rules.ts';

/** A mesh that moves with the physics, between its last two poses. */
export interface Moving { mesh: Mesh; p0: Vector3; p1: Vector3; q0: Quaternion; q1: Quaternion }

const UP = new Vector3(0, 0, 1);

/** Something that broke off: flies as one piece, falls, and tips over onto its flat side. For show: it touches no robot. */
export class Debris {
  private parts: { of: Moving; at: Vector3; turn: Quaternion }[];
  private pos = new Vector3(); private v: Vector3; private turn = new Quaternion(); private axis: Vector3; private spin: number;
  /** Corners of a box around it, and that box's thinnest direction. */
  private corners: Vector3[] = []; private flat: Vector3; private reach = 0;
  private ring: number; private below = false; private still = false;
  private t = new Vector3(); private q = new Quaternion();

  /** `from`: the middle of the robot it leaves. `dt`: seconds between the two last poses of the parts. */
  constructor(parts: Moving[], from: Vector3, ring: number, dt: number, seed: number) {
    const rng = new Rng(seed), { pos } = this;
    this.ring = ring;
    for (const p of parts) pos.addScaledVector(p.p1, 1 / parts.length);
    this.parts = parts.map(of => ({ of, at: of.p1.clone().sub(pos), turn: of.q1.clone() }));

    // Measured along the first shape's own axes, so a wheel is seen as the flat disc it is.
    const own = parts[0].q1, back = own.clone().invert(), box = new Box3();
    for (const { of, at, turn } of this.parts) {
      of.mesh.geometry.computeBoundingBox();
      const { min, max } = of.mesh.geometry.boundingBox!;
      for (let i = 0; i < 8; i++) box.expandByPoint(new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyQuaternion(turn).add(at).applyQuaternion(back));
    }
    const { min, max } = box, size = box.getSize(new Vector3()), thin = Math.min(size.x, size.y, size.z);
    for (let i = 0; i < 8; i++) this.corners.push(new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyQuaternion(own));
    this.flat = new Vector3(+(size.x === thin), +(size.x !== thin && size.y === thin), +(size.x !== thin && size.y !== thin)).applyQuaternion(own);
    this.reach = size.length() / 2;

    const out = pos.clone().sub(from).setZ(0).normalize();
    this.v = parts[0].p1.clone().sub(parts[0].p0).divideScalar(dt).clampLength(0, 1.5).addScaledVector(out, rng.range(.4, .8));
    this.v.z = rng.range(1.3, 1.9);
    this.axis = new Vector3(rng.range(-1, 1), rng.range(-1, 1), .2).normalize(); this.spin = rng.range(6, 13);
  }

  private lowest() { let z = Infinity; for (const c of this.corners) z = Math.min(z, this.t.copy(c).applyQuaternion(this.turn).z); return z; }

  move(dt: number) {
    const { pos, v, turn, parts, ring, t, q } = this;
    for (const { of } of parts) { of.p0.copy(of.p1); of.q0.copy(of.q1); }
    if (this.still) return;
    v.z -= 9.8 * dt; pos.addScaledVector(v, dt);
    turn.premultiply(q.setFromAxisAngle(this.axis, this.spin * dt));
    let low = this.lowest(), r = Math.hypot(pos.x, pos.y);
    if (r >= ring && pos.z + low < 0) this.below = true;
    // Next to the ring there is a wall of clay, wider at the foot.
    const wall = ring + .1 + this.reach;
    if (this.below && r < wall) { pos.x *= wall / r; pos.y *= wall / r; r = wall; }
    const floor = this.below || r >= ring ? -RING_HEIGHT : 0;
    if (pos.z + low <= floor) {
      if (v.z < -.8) { v.z *= -.3; this.spin *= .5; } else {
        this.spin = v.z = 0; v.multiplyScalar(Math.exp(-6 * dt));
        t.copy(this.flat).applyQuaternion(turn);
        const side = t.z < 0 ? -1 : 1, lean = Math.acos(Math.min(1, t.z * side));
        q.setFromUnitVectors(t.multiplyScalar(side), UP).multiply(turn);
        turn.slerp(q, 1 - Math.exp(-14 * dt)).normalize();
        low = this.lowest();
        this.still = lean < .01 && v.length() < .02;
      }
      pos.z = floor - low;
    }
    for (const { of, at, turn: own } of parts) { of.p1.copy(at).applyQuaternion(turn).add(pos); of.q1.multiplyQuaternions(turn, own); }
  }
}
