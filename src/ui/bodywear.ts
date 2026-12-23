import { BoxGeometry, type BufferAttribute, type BufferGeometry, CircleGeometry, Color, DynamicDrawUsage, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, type Material, type Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, Vector3 } from 'three';
import type { Arena } from '../core/arena.ts';
import { Rng } from '../core/rng.ts';
import { RING_HEIGHT } from '../core/rules.ts';
import type { Moving } from './debris.ts';

interface Bit { x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; age: number; life: number }
const at = new Object3D(), v = new Vector3(), shade = new Color();
const between = (lo: number, hi: number) => lo + (hi - lo) * Math.random();

/** Loose bits of one kind in a single draw call. They are made once: a new bit takes the place of the oldest. */
class Bits {
  readonly mesh: InstancedMesh;
  readonly all: Bit[];
  private next = 0; private live = false;
  /** `grown`: how big a bit is at a share of its life. */
  private grown: (t: number, b: Bit) => number;
  constructor(g: BufferGeometry, m: Material, most: number, grown: (t: number, b: Bit) => number) {
    this.mesh = new InstancedMesh(g, m, most); this.grown = grown;
    this.all = Array.from({ length: most }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, age: 1, life: 0 }));
    for (let i = 0; i < most; i++) this.mesh.setColorAt(i, shade.set('#ffffff'));
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage); this.mesh.frustumCulled = false; this.mesh.count = 0;
  }
  add(p: Vector3, vx: number, vy: number, vz: number, size: number, life: number, color?: Color) {
    const i = this.next, b = this.all[i];
    this.next = (i + 1) % this.all.length; this.mesh.count = Math.max(this.mesh.count, i + 1); this.live = true;
    b.x = p.x; b.y = p.y; b.z = p.z; b.vx = vx; b.vy = vy; b.vz = vz; b.size = size; b.age = 0; b.life = life;
    if (color) { this.mesh.setColorAt(i, color); this.mesh.instanceColor!.needsUpdate = true; }
  }
  move(dt: number, pull: number) {
    if (!this.live) return;
    for (const b of this.all) if (b.age < b.life) { b.age += dt; b.vz += pull * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; }
  }
  /** `back`: seconds to look back from the newest state, so slow motion stays smooth. */
  draw(back: number) {
    if (!this.live) return;
    this.live = false;
    for (let i = 0; i < this.mesh.count; i++) {
      const b = this.all[i], on = b.age < b.life;
      this.live ||= on;
      at.position.set(b.x - b.vx * back, b.y - b.vy * back, b.z - b.vz * back); at.scale.setScalar(on ? b.size * this.grown(b.age / b.life, b) : 0);
      at.updateMatrix(); this.mesh.setMatrixAt(i, at.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  clear() { for (const b of this.all) b.life = 0; this.next = this.mesh.count = 0; this.live = false; }
  dispose() { this.mesh.geometry.dispose(); (this.mesh.material as Material).dispose(); this.mesh.dispose(); this.mesh.removeFromParent(); }
}

interface Dent { x: number; y: number; z: number; nx: number; ny: number; nz: number; r: number; deep: number }
interface Body { side: 0 | 1; core: Moving; half: Vector3; shells: { geo: BufferGeometry; flat: Float32Array; z: number; paint: Color; rough: Float32Array }[]; dents: Dent[]; shown: number; puffs: number; drops: number; /** Drops of oil still in a wreck. */ oil: number; wrecked: boolean }
const WRECK_OIL = 20;
const METAL = new Color('#a9b0b8'), SCORCHED = new Color('#241f22'), LIGHT = new Color('#a3a7ad'), DARK = new Color('#33323a'), SPARK = new Color('#ffcf4a'), EMBER = new Color('#ff7a2e');

/**
 * What a worn body looks like: dents from a quarter on, smoke from a half, dripping oil from three quarters, and a burst
 * when it is destroyed. For show: it only reads the physics. `move` once per physics step, `draw` once per frame.
 */
export class BodyWear {
  readonly group = new Group();
  private arena: Arena; private bodies: Body[];
  private smoke = new Bits(new IcosahedronGeometry(1, 2), new MeshStandardMaterial({ roughness: 1, transparent: true, opacity: .75, depthWrite: false }), 120, t => (t < .55 ? .35 + .65 * t / .55 : 1 - (t - .55) / .45));
  private sparks = new Bits(new BoxGeometry(1, 1, 1), new MeshBasicMaterial(), 48, t => 1 - t);
  private oil = new Bits(new IcosahedronGeometry(1, 1), new MeshStandardMaterial({ color: '#17141c', roughness: .15 }), 24, () => 1);
  private stains = new Bits(new CircleGeometry(1, 18), new MeshStandardMaterial({ color: '#1d1820', roughness: .2, transparent: true, opacity: .82, depthWrite: false }), 70, (_, b) => Math.min(1, .3 + b.age * 2.5));

  constructor(arena: Arena, cores: Moving[]) {
    this.arena = arena;
    this.bodies = cores.map((core, i) => {
      // The body and the belt around it, cut finely enough to be bent.
      const shells = [core.mesh, core.mesh.children[0] as Mesh].map(m => {
        const { width: x, height: y, depth: z } = (m.geometry as BoxGeometry).parameters, geo = new BoxGeometry(x, y, z, 26, 20, 8);
        m.geometry.dispose(); m.geometry = geo;
        geo.setAttribute('color', new Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3).fill(1), 3));
        (m.material as MeshStandardMaterial).vertexColors = true;
        // From here on every corner has its own colour. `rough`: chance, the same for corners that share a place.
        const { color } = m.material as MeshStandardMaterial, paint = color.clone(), rough = new Float32Array(geo.attributes.position.count);
        color.set('#ffffff');
        for (let i = 0, p = geo.attributes.position; i < p.count; i++) { const h = Math.sin(Math.round(p.getX(i) * 1e4) * 12.9898 + Math.round(p.getY(i) * 1e4) * 78.233 + Math.round(p.getZ(i) * 1e4) * 37.719) * 43758.5453; rough[i] = h - Math.floor(h); }
        return { geo, paint, rough, flat: Float32Array.from(geo.attributes.position.array), z: m === core.mesh ? 0 : m.position.z };
      });
      const { width, height, depth } = (core.mesh.geometry as BoxGeometry).parameters, half = new Vector3(width, height, depth).multiplyScalar(.5), rng = new Rng(i + 5);
      // Around the upper rim, where they change the outline and can be seen from every camera.
      const dents = Array.from({ length: 10 }, (_, k): Dent => {
        const turn = (k * 2.4 + rng.range(-.3, .3)), c = Math.cos(turn), s = Math.sin(turn), far = 1 / Math.max(Math.abs(c), Math.abs(s));
        const x = c * far * half.x, y = s * far * half.y;
        v.set(-c * .7, -s * .7, -.75).normalize();
        return { x, y, z: half.z * rng.range(.6, 1), nx: v.x, ny: v.y, nz: v.z, r: half.y * rng.range(.6, .95), deep: half.z * rng.range(.6, 1) };
      });
      const b: Body = { side: i as 0 | 1, core, half, shells, dents, shown: 0, puffs: 0, drops: 0, oil: WRECK_OIL, wrecked: false };
      this.bend(b, 0);
      return b;
    });
    this.sparks.mesh.renderOrder = 1;
    this.group.add(this.smoke.mesh, this.sparks.mesh, this.oil.mesh, this.stains.mesh);
  }

  /** Bends the metal inwards and scrapes and blackens its paint. Dents come one after the other, each getting deeper for a while. */
  private bend(b: Body, worn: number) {
    b.shown = worn;
    for (const { geo, flat, paint, rough, z: up } of b.shells) {
      const pos = geo.attributes.position as BufferAttribute, col = geo.attributes.color as BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = flat[3 * i], y = flat[3 * i + 1], z = flat[3 * i + 2];
        let dx = 0, dy = 0, dz = 0, soot = 0;
        for (let k = 0; k < b.dents.length; k++) {
          const d = b.dents[k], grown = Math.min(1, (worn - .16 - .05 * k) / .18);
          if (grown <= 0) break;
          const q = ((x - d.x) ** 2 + (y - d.y) ** 2 + (z + up - d.z) ** 2) / (d.r * d.r);
          if (q >= 1) continue;
          const g = grown * (1 - q) ** 2;
          dx += g * d.deep * d.nx; dy += g * d.deep * d.ny; dz += g * d.deep * d.nz; soot += g;
        }
        pos.setXYZ(i, x + dx, y + dy, z + dz);
        shade.copy(paint).lerp(rough[i] > .72 ? METAL : SCORCHED, Math.min(.8, soot * 1.3)).lerp(SCORCHED, worn < 1 ? worn * .25 : .8);
        col.setXYZ(i, shade.r, shade.g, shade.b);
      }
      pos.needsUpdate = col.needsUpdate = true; geo.computeVertexNormals();
    }
  }
  /** A point of the body, from -1 to 1 along each of its axes, in the world. Shared: use it at once. */
  private spot(b: Body, x: number, y: number, z: number) { return v.set(x, y, z).multiply(b.half).applyQuaternion(b.core.q1).add(b.core.p1); }
  private stain(p: Vector3, size: number) {
    const r = Math.hypot(p.x, p.y), R = this.arena.rules.ringRadius;
    // None on the slope between the ring and the ground.
    if (r > R - size && r < R + .1 + size) return;
    p.z = (r < R ? .0028 : .001 - RING_HEIGHT) + Math.random() * .0004;
    this.stains.add(p, 0, 0, 0, size, Infinity);
  }
  private burst(b: Body) {
    for (let i = 0; i < 26; i++) this.smoke.add(this.spot(b, between(-1, 1), between(-1, 1), 1), between(-.35, .35), between(-.35, .35), between(.15, .7), between(.04, .075), between(.8, 1.7), shade.lerpColors(DARK, LIGHT, Math.random() * .5));
    for (let i = 0; i < 24; i++) this.sparks.add(this.spot(b, between(-.6, .6), between(-.6, .6), 1), between(-1.3, 1.3), between(-1.3, 1.3), between(1, 2.8), between(.008, .017), between(.4, .9), i % 2 ? SPARK : EMBER);
    for (let i = 0; i < 6; i++) this.oil.add(this.spot(b, between(-.8, .8), between(-.8, .8), 0), between(-.5, .5), between(-.5, .5), between(.3, 1), between(.006, .01), 2);
  }

  /** `calm`: nothing drifts, drips or flies. Smoke stands still above the body and stains are simply there. */
  move(dt: number, calm: boolean) {
    const { smoke, sparks, oil, stains } = this;
    if (calm) smoke.clear();
    for (const b of this.bodies) {
      const worn = this.arena.wear(b.side, '');
      if (Math.abs(worn - b.shown) > .03 || (worn >= 1 && b.shown < 1)) this.bend(b, worn);
      if (worn >= .5) {
        const thick = (worn - .5) * 2;
        if (calm) for (let i = 0; i <= Math.round(4 * thick); i++) smoke.add(this.spot(b, -.3, 0, 1).add(at.position.set(.02 * Math.sin(i * 2.1), .02 * Math.cos(i * 1.7), .045 * i)), 0, 0, 0, .1 + .025 * i, 2, shade.lerpColors(LIGHT, DARK, thick));
        else for (b.puffs += (6 + 24 * thick) * dt; b.puffs >= 1; b.puffs--) {
          smoke.add(this.spot(b, between(-.6, 0), between(-.3, .3), .9), between(-.06, .06), between(-.06, .06), between(.22, .4), (.024 + .036 * thick) * between(.75, 1.25), between(.9, 1.5), shade.lerpColors(LIGHT, DARK, Math.min(1, thick * between(.7, 1.1))));
        }
      }
      if (worn >= .75 && b.oil > 0) for (b.drops += (3 + 5 * (worn - .75) * 4) * dt; b.drops >= 1; b.drops--) {
        if (worn >= 1) b.oil--;
        const p = this.spot(b, between(-.7, .7), between(-.7, .7), -1);
        if (calm) this.stain(p, between(.008, .02)); else oil.add(p, 0, 0, 0, between(.005, .008), 2);
      }
      if (worn >= 1 && !b.wrecked) { b.wrecked = true; if (!calm) this.burst(b); }
    }
    smoke.move(dt, 0); sparks.move(dt, -9.8); oil.move(dt, -9.8); stains.move(dt, 0);
    for (const d of oil.all) if (d.age < d.life && d.z < (Math.hypot(d.x, d.y) < this.arena.rules.ringRadius ? 0 : -RING_HEIGHT)) { d.life = 0; this.stain(v.set(d.x, d.y, 0), d.size * between(1.6, 3)); }
  }
  draw(back: number) { for (const b of [this.smoke, this.sparks, this.oil]) b.draw(back); this.stains.draw(0); }
  clear() {
    for (const b of [this.smoke, this.sparks, this.oil, this.stains]) b.clear();
    for (const b of this.bodies) { if (b.shown) this.bend(b, 0); b.puffs = b.drops = 0; b.oil = WRECK_OIL; b.wrecked = false; }
  }
  dispose() { for (const b of [this.smoke, this.sparks, this.oil, this.stains]) b.dispose(); }
}
