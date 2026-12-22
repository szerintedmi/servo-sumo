import { BoxGeometry, Color, InstancedMesh, MeshStandardMaterial, Object3D } from 'three';
import { RING_HEIGHT } from '../core/rules.ts';

const COLORS = ['#7d479b', '#cf3a29', '#2f5fb3', '#f0bd45'], THICK = .022;
interface Cushion { x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw: number; tilt: number; spin: number; wait: number }

/** Seat cushions the crowd throws at the ring, as it does when a champion falls. For show: they touch nothing. */
export class Cushions {
  readonly mesh: InstancedMesh;
  private all: Cushion[] = [];
  private o = new Object3D();
  private ring: number;
  constructor(ring: number, most = 40) {
    this.ring = ring;
    this.mesh = new InstancedMesh(new BoxGeometry(.13, .13, THICK), new MeshStandardMaterial({ roughness: .9 }), most);
    for (let i = 0; i < most; i++) this.mesh.setColorAt(i, new Color(COLORS[i % COLORS.length]));
    this.mesh.castShadow = true; this.mesh.frustumCulled = false; this.mesh.count = 0;
  }
  /** With `still`, they are simply lying there. */
  throw(count: number, still: boolean) {
    this.all = Array.from({ length: Math.min(count, this.mesh.instanceMatrix.count) }, () => {
      const a = Math.random() * 2 * Math.PI, to = Math.random() * 2 * Math.PI, r = this.ring * (.5 + .9 * Math.random()), time = .9 + .5 * Math.random();
      const x = 2.6 * Math.cos(a), y = 2.6 * Math.sin(a), z = .3, tx = r * Math.cos(to), ty = r * Math.sin(to);
      return { x, y, z, vx: (tx - x) / time, vy: (ty - y) / time, vz: 4.9 * time - z / time, yaw: Math.random() * 6, tilt: Math.random() * 6, spin: 4 + 8 * Math.random(), wait: Math.random() * .9 };
    });
    if (still) for (let i = 0; i < 150; i++) this.move(.02);
    this.move(0);
  }
  clear() { this.all = []; this.mesh.count = 0; }
  move(dt: number) {
    if (!this.all.length) return;
    this.mesh.count = this.all.length;
    this.all.forEach((c, i) => {
      if (c.wait > 0) c.wait -= dt;
      else {
        const floor = (Math.hypot(c.x, c.y) < this.ring ? 0 : -RING_HEIGHT) + THICK / 2;
        c.vz -= 9.8 * dt; c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt; c.yaw += c.spin * dt * .3; c.tilt += c.spin * dt;
        if (c.z <= floor) { c.z = floor; c.vx = c.vy = c.vz = c.spin = c.tilt = 0; }
      }
      this.o.position.set(c.x, c.y, c.z); this.o.rotation.set(c.tilt, 0, c.yaw); this.o.scale.setScalar(c.wait > 0 ? 0 : 1); this.o.updateMatrix(); this.mesh.setMatrixAt(i, this.o.matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as MeshStandardMaterial).dispose(); this.mesh.dispose(); this.mesh.removeFromParent(); }
}
