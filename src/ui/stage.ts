import {
  BoxGeometry, type BufferGeometry, CapsuleGeometry, CircleGeometry, Color, CylinderGeometry, DirectionalLight, Group, HemisphereLight,
  type Material, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D, PCFShadowMap, PerspectiveCamera, Quaternion, Raycaster,
  RingGeometry, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Arena } from '../core/arena.ts';
import { CONTROL_DT, RING_HEIGHT } from '../core/rules.ts';
import { BodyWear } from './bodywear.ts';
import { Debris, type Moving } from './debris.ts';

export const SKY = '#cfe6e4';
const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const reducedMotion = () => calm.matches;

export function disposeTree(o: Object3D) {
  o.traverse(x => {
    const m = x as Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    for (const mat of [m.material].flat() as (Material & { map?: { dispose(): void } | null })[]) { mat.map?.dispose(); mat.dispose(); }
  });
  o.removeFromParent();
}

/** Which way each geom kind looks. `paint` is the robot's own colour. */
function look(material: string, paint: string, crate: boolean): MeshStandardMaterial {
  const m = (color: string, roughness = .55, metalness = 0) => new MeshStandardMaterial({ color, roughness, metalness });
  if (crate) return m('#b98a4e', .85);
  switch (material) {
    case 'body': return m(paint, .42);
    case 'rubber': return m('#2b2e36', .9);
    case 'joint': return m('#f0bd45', .4);
    case 'limb': return m('#e9ecec', .35);
    case 'tool': return m('#f0bd45', .35);
    case 'metal': return m('#dfe6ea', .25, .35);
    case 'steel': case 'bracket': return m('#66707c', .35, .4);
    default: return m('#ffffff', .2);
  }
}

const SPHERE = 2, CAPSULE = 3, CYLINDER = 5, BOX = 6;
interface Part extends Moving { geom: number; path: string; side: 0 | 1; /** Broken off: moved by its debris, not by the physics. */ off: boolean }
/** Everything painted on one part, to scuff it as the part wears down. */
interface Skin { side: 0 | 1; path: string; worn: number; paint: { m: MeshStandardMaterial; clean: Color }[] }
const SCUFFED = new Color('#54402f');

/** Meshes for every robot geom in an arena. Call `capture` after every step and `draw` once per frame. */
export class RobotMeshes {
  readonly group = new Group();
  readonly parts: Part[] = [];
  private arena: Arena;
  private m4 = new Matrix4();
  private skins: Skin[] = []; private turn = 0;
  private debris: Debris[] = []; private bodies: BodyWear | null = null; private breaks: Arena['breaks']; private seen = 0;
  constructor(arena: Arena, paints: [string, string]) {
    this.arena = arena; this.breaks = arena.breaks;
    const T = arena.model.geom_type, S = arena.model.geom_size, names = Array.from({ length: arena.model.ngeom }, (_, g) => arena.geomName(g));
    names.forEach((name, g) => {
      const [side, path, material] = name.split('|');
      if (material === undefined) return;
      const a = S[3 * g], b = S[3 * g + 1], c = S[3 * g + 2], i = side === 'a' ? 0 : 1;
      let geo: BufferGeometry;
      if (T[g] === SPHERE) geo = new SphereGeometry(a, 20, 14);
      else if (T[g] === CAPSULE) geo = new CapsuleGeometry(a, 2 * b, 6, 14).rotateX(Math.PI / 2);
      else if (T[g] === CYLINDER) geo = new CylinderGeometry(a, a, 2 * b, 28).rotateX(Math.PI / 2);
      else if (T[g] === BOX) geo = new BoxGeometry(2 * a, 2 * b, 2 * c);
      else return;
      const crate = i === 1 && !arena.motors[1].length;
      const mesh = new Mesh(geo, look(material, paints[i], crate));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.path = path; mesh.userData.side = i;
      // Parts are told apart by their shapes and motors, which is all the physics knows about them.
      const motor = arena.motors[i].find(m => m.id.slice(0, m.id.lastIndexOf('.')) === path), box = T[g] === BOX;
      if (path === '') { if (!crate) dress(mesh, a, b, c, !names.some(n => n.startsWith(`${side}|top|`))); }
      else if (material === 'rubber' && T[g] === CYLINDER) hub(mesh, a, b);
      else if (material === 'steel' && !box) hammerHead(mesh, a, b);
      else if (material === 'limb' && names.includes(`${side}|${path}|steel`)) mesh.material.color.set('#c08a4a');
      else if (material === 'steel') { if (motor) blade(mesh, a, b, c); else truss(mesh, a, b, c); }
      else if (material === 'tool' && motor?.kind === 'slide') glove(mesh, a, b, c, motor.hi);
      else if (material === 'metal' && Math.min(a, c) > .004) rivets(mesh, a, b, c);
      this.group.add(mesh);
      this.parts.push({ mesh, geom: g, path, side: i, off: false, p0: new Vector3(), p1: new Vector3(), q0: new Quaternion(), q1: new Quaternion() });
      if (path === '') return;
      let skin = this.skins.find(s => s.side === i && s.path === path);
      if (!skin) this.skins.push(skin = { side: i, path, worn: 0, paint: [] });
      mesh.traverse(o => { const m = (o as Mesh).material as MeshStandardMaterial; skin.paint.push({ m, clean: m.color.clone() }); });
    });
    if (arena.rules.bodyTough !== null && arena.rules.breakForce !== null && arena.motors[1].length) this.group.add((this.bodies = new BodyWear(arena, this.parts.filter(p => p.path === ''))).group);
    this.capture(); this.capture(); this.draw(1);
  }
  /** Reads the newest poses. The arrays are fetched every time because physics memory can move when it grows. */
  capture() {
    for (const d of this.debris) d.move(CONTROL_DT);
    this.wreck();
    const P = this.arena.data.geom_xpos, R = this.arena.data.geom_xmat;
    for (const x of this.parts) {
      if (x.off) continue;
      const p = 3 * x.geom, r = 9 * x.geom;
      x.p0.copy(x.p1); x.q0.copy(x.q1);
      x.p1.set(P[p], P[p + 1], P[p + 2]);
      this.m4.set(R[r], R[r + 1], R[r + 2], 0, R[r + 3], R[r + 4], R[r + 5], 0, R[r + 6], R[r + 7], R[r + 8], 0, 0, 0, 0, 1);
      x.q1.setFromRotationMatrix(this.m4);
    }
    this.bodies?.move(CONTROL_DT, reducedMotion());
  }
  /** Moves what has broken off, smokes or drips. `capture` does this too; call it only once the physics has stopped. */
  fall(dt: number) { for (const d of this.debris) d.move(dt); this.bodies?.move(dt, reducedMotion()); }
  /** Follows the arena's damage: new breaks fly off, worn parts get scuffed, and a reset makes everything whole. */
  private wreck() {
    const { arena, parts, skins } = this;
    if (arena.breaks !== this.breaks || arena.breaks.length < this.seen) {
      this.breaks = arena.breaks; this.seen = 0; this.debris = []; this.bodies?.clear();
      for (const p of parts) p.off = false;
      for (const s of skins) this.scuff(s, 0);
    }
    for (; this.seen < arena.breaks.length; this.seen++) {
      const { side, path } = arena.breaks[this.seen], lost = parts.filter(p => !p.off && p.side === side && (p.path === path || p.path.startsWith(`${path}.`)));
      if (!lost.length) continue;
      for (const p of lost) p.off = true;
      const d = new Debris(lost, parts.find(p => p.side === side && p.path === '')!.p1, arena.rules.ringRadius, CONTROL_DT, this.seen);
      if (reducedMotion()) for (let i = 0; i < 200; i++) d.move(CONTROL_DT);
      this.debris.push(d);
    }
    // A few parts at a time is plenty: wear only grows with hard hits.
    for (let i = 0; i < Math.min(3, skins.length); i++) { const s = skins[this.turn = (this.turn + 1) % skins.length]; this.scuff(s, arena.wear(s.side, s.path)); }
  }
  private scuff(s: Skin, worn: number) {
    if (Math.abs(worn - s.worn) < .04 && (worn || !s.worn)) return;
    s.worn = worn;
    for (const { m, clean } of s.paint) m.color.copy(clean).lerp(SCUFFED, worn * .75);
  }
  /** Places meshes between the last two captured poses, so 50 Hz physics looks smooth on any screen. */
  draw(alpha: number) {
    for (const x of this.parts) { x.mesh.position.lerpVectors(x.p0, x.p1, alpha); x.mesh.quaternion.slerpQuaternions(x.q0, x.q1, alpha); }
    this.bodies?.draw((1 - alpha) * CONTROL_DT);
  }
  dispose() { this.bodies?.dispose(); disposeTree(this.group); }
}

const plain = (color: string, roughness = .6, metalness = 0) => new MeshStandardMaterial({ color, roughness, metalness });
/** Adds a piece of decoration that counts as part of `on` when clicked. */
function put(on: Mesh, g: BufferGeometry, m: Material, x = 0, y = 0, z = 0) {
  const o = new Mesh(g, m);
  o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; o.userData.path = on.userData.path; on.add(o);
  return o;
}

/** A wrestler's belt, eyes that show which way is forward, and a topknot if nothing else sits on its head. */
function dress(core: Mesh, x: number, y: number, z: number, bareHead: boolean) {
  put(core, new BoxGeometry(2 * x + .006, 2 * y + .006, z * .7), plain('#20264f', .8), 0, 0, -z * .35);
  const e = z * .52;
  for (const s of [1, -1]) {
    put(core, new SphereGeometry(e, 18, 14), plain('#ffffff', .25), x - e * .55, s * y * .45, z + e * .35);
    put(core, new SphereGeometry(e * .5, 14, 10), plain('#15182e', .2), x + e * .08, s * y * .43, z + e * .5);
  }
  if (bareHead) {
    const k = put(core, new CapsuleGeometry(z * .28, z * .9, 4, 10), plain('#15182e', .5), -x * .25, 0, z * 1.45);
    k.rotation.z = Math.PI / 2;
    put(core, new CylinderGeometry(z * .24, z * .34, z * .5, 12).rotateX(Math.PI / 2), plain('#15182e', .5), -x * .45, 0, z * 1.15);
  }
}
/** A steel head with a bright band around each striking end. */
function hammerHead(head: Mesh, r: number, half: number) {
  const band = plain('#f0bd45', .4);
  for (const s of [1, -1]) put(head, new CylinderGeometry(r + .001, r + .001, half * .3, 28).rotateX(Math.PI / 2), band, 0, 0, s * half * .72);
}
/** A spinner's bar: a hub in the middle and painted cutting tips. */
function blade(bar: Mesh, x: number, y: number, z: number) {
  const tip = plain('#cf3a29', .4);
  put(bar, new CylinderGeometry(y * .95, y * .95, 2 * z + .008, 16).rotateX(Math.PI / 2), plain('#f0bd45', .4));
  for (const s of [1, -1]) put(bar, new BoxGeometry(x * .2, 2 * y + .001, 2 * z + .001), tip, s * x * .9);
}
/** Turns a solid block into an open truss. The block itself stays as the shape to click and outline. */
function truss(block: Mesh, x: number, y: number, z: number) {
  (block.material as Material).visible = false;
  const t = z * .42, steel = plain('#7c8896', .4, .3), brace = plain('#f0bd45', .45), ex = x - t / 2, ey = y - t / 2, ez = z - t / 2;
  for (const i of [1, -1]) for (const j of [1, -1]) {
    put(block, new BoxGeometry(2 * x, t, t), steel, 0, i * ey, j * ez);
    put(block, new BoxGeometry(t, 2 * y, t), steel, i * ex, 0, j * ez);
    put(block, new BoxGeometry(t, t, 2 * z), steel, i * ex, j * ey, 0);
  }
  for (const s of [1, -1]) put(block, new BoxGeometry(2 * Math.hypot(ex, ey), t * .8, t * .8), brace).rotation.z = s * Math.atan2(ey, ex);
}
/** A boxing glove on a piston. The rod is long enough to still reach its robot at full stretch. */
function glove(block: Mesh, x: number, y: number, z: number, reach: number) {
  (block.material as Material).visible = false;
  const g = new SphereGeometry(1, 28, 20), at = g.attributes.position, v = new Vector3();
  // A ball pushed out towards the corners of the block it stands for.
  for (let i = 0; i < at.count; i++) { v.fromBufferAttribute(at, i); v.divideScalar(Math.hypot(v.x ** 2, v.y ** 2, v.z ** 2) ** .5); at.setXYZ(i, v.x * x, v.y * y, v.z * z); }
  g.computeVertexNormals();
  const red = plain('#d8412f', .35), length = reach + y * .3 + .004;
  put(block, g, red);
  put(block, new SphereGeometry(y * .34, 14, 10).scale(1.5, 1, .8), red, -x * .05, y * .35, z * .85);
  put(block, new CylinderGeometry(y * .62, y * .62, x * .3, 20).rotateZ(Math.PI / 2), plain('#ffffff', .6), -x * .85);
  put(block, new CylinderGeometry(y * .24, y * .24, length, 14).rotateZ(Math.PI / 2), plain('#c3ccd4', .25, .3), -x - length / 2);
}
/** Thick plate with a rivet in every corner, on the side that faces the rival. */
function rivets(slab: Mesh, x: number, y: number, z: number) {
  (slab.material as MeshStandardMaterial).color.set('#8796a6');
  const lying = z < x, w = lying ? x : z, r = Math.min(w, y) * .13, dot = plain('#3f4958', .4, .3), panel = plain('#a5b2bf', .35, .3);
  if (lying) put(slab, new BoxGeometry(2 * x * .62, 2 * y * .62, .002), panel, 0, 0, z); else put(slab, new BoxGeometry(.002, 2 * y * .7, 2 * z * .5), panel, x);
  for (const i of [1, 0, -1]) for (const j of [1, -1]) put(slab, new SphereGeometry(r, 12, 8).scale(lying ? 1 : .5, 1, lying ? .5 : 1), dot, lying ? j * x * .8 : x, i * y * .84, lying ? z : j * z * .74);
}
function hub(wheel: Mesh, r: number, w: number) {
  put(wheel, new CylinderGeometry(r * .52, r * .52, 2 * w + .003, 6).rotateX(Math.PI / 2), plain('#f0bd45', .4));
}

/** The clay ring. The painted edge always sits at the legal radius, which can shrink during a fight. */
export class Dohyo {
  readonly group = new Group();
  private line: Mesh; private outside: Mesh;
  private full: number; private last = -1;
  private paint = new MeshBasicMaterial({ color: '#ffffff' });
  constructor(radius: number) {
    this.full = radius;
    const add = (g: BufferGeometry, m: Material, z: number) => { const o = new Mesh(g, m); o.position.z = z; o.receiveShadow = true; this.group.add(o); return o; };
    const clay = new MeshStandardMaterial({ color: '#cf9a63', roughness: 1 });
    const side = new MeshStandardMaterial({ color: '#a9744a', roughness: 1 });
    const body = new Mesh(new CylinderGeometry(radius, radius + .1, RING_HEIGHT, 96).rotateX(Math.PI / 2), [side, clay, side]);
    body.position.z = -RING_HEIGHT / 2; body.receiveShadow = true; this.group.add(body);
    // Straw bales around the rim, set just below the clay so they never hide where the edge is.
    const straw = new MeshStandardMaterial({ color: '#ecc65f', roughness: .9 }), n = 40;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, bale = new Mesh(new CapsuleGeometry(.021, 2 * Math.PI * radius / n - .052, 5, 10), straw);
      bale.position.set((radius + .012) * Math.cos(a), (radius + .012) * Math.sin(a), -.021); bale.rotation.z = a; bale.castShadow = true;
      this.group.add(bale);
    }
    const white = new MeshBasicMaterial({ color: '#fff7e8' });
    for (const s of [1, -1]) add(new BoxGeometry(.022, .22, .001), white, .0006).position.x = s * .13;
    this.outside = add(new RingGeometry(.5, 1, 96), new MeshBasicMaterial({ color: '#d8412f', transparent: true, opacity: .35, depthWrite: false }), .0012);
    this.line = add(new RingGeometry(.975, 1, 128), this.paint, .0018);
    add(new CircleGeometry(12, 64), new MeshStandardMaterial({ color: '#9fcac4', roughness: 1 }), -RING_HEIGHT);
    this.set(radius);
  }
  set(r: number) {
    if (r === this.last) return;
    this.last = r;
    const shrunk = r < this.full - 1e-4;
    this.line.scale.set(r, r, 1);
    this.paint.color.set(shrunk ? '#d8412f' : '#ffffff');
    this.outside.visible = shrunk;
    if (shrunk) { this.outside.geometry.dispose(); this.outside.geometry = new RingGeometry(r, this.full, 96); }
  }
  dispose() { disposeTree(this.group); }
}

export function lights(scene: Scene, size: number) {
  scene.add(new HemisphereLight('#f4fbff', '#c9a37a', 2.1));
  const sun = new DirectionalLight('#fff3dd', 2.6);
  sun.position.set(1.2, -1.6, 3.2);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -.0006; sun.shadow.normalBias = .004;
  Object.assign(sun.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: .5, far: 7 });
  scene.add(sun);
}

/** A canvas with a camera the player can turn. Owns its renderer and frame loop. */
export class Stage {
  readonly el: HTMLElement;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(36, 1, .02, 30);
  readonly controls: OrbitControls;
  /** Runs before each frame with the seconds since the last one. */
  onframe: (dt: number) => void = () => {};
  private renderer = new WebGLRenderer({ antialias: true });
  private watch: ResizeObserver;
  private last = 0;
  private active = true; private minGap = 0; private slide = 0; private slideTo = 0;
  constructor(label: string, opts: { size?: number; far?: number; near?: number } = {}) {
    const c = this.renderer.domElement;
    c.setAttribute('role', 'img'); c.setAttribute('aria-label', label);
    this.el = document.createElement('div'); this.el.className = 'stage'; this.el.append(c);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = PCFShadowMap;
    this.scene.background = new Color(SKY);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, c);
    Object.assign(this.controls, { enableDamping: !reducedMotion(), maxPolarAngle: 1.5, minDistance: opts.near ?? .3, maxDistance: opts.far ?? 5, enablePan: false });
    lights(this.scene, opts.size ?? 1.2);
    this.watch = new ResizeObserver(() => this.fit());
    this.watch.observe(this.el);
    this.renderer.setAnimationLoop(this.frame);
  }
  private frame = (t: number) => {
      if (document.hidden || t - this.last < this.minGap) return;
      const dt = Math.min(.1, (t - (this.last || t)) / 1000); this.last = t;
      if (this.slide !== this.slideTo) {
        this.slide = reducedMotion() || Math.abs(this.slideTo - this.slide) < .002 ? this.slideTo : this.slide + (this.slideTo - this.slide) * Math.min(1, dt * 6);
        this.fit();
      }
      this.onframe(dt);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
  };
  private fit() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Keep the whole subject in view on tall, narrow screens.
    this.camera.zoom = Math.min(1, (w / h) / 1.25);
    if (this.slide) this.camera.setViewOffset(w, h, w * this.slide, 0, w, h); else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }
  /** Stops or restarts all stepping and drawing. */
  setActive(on: boolean) { if (on === this.active) return; this.active = on; this.last = 0; this.renderer.setAnimationLoop(on ? this.frame : null); }
  /** Draws less often and less finely, to leave the computer to the training. */
  setLight(on: boolean) {
    // A little under 1/30 s, so a 60 Hz screen settles on every second frame.
    this.minGap = on ? 30 : 0;
    this.renderer.setPixelRatio(on ? 1 : Math.min(devicePixelRatio, 2));
    this.fit();
  }
  /** Where a point of the scene is on the stage, in CSS pixels. Null if it is behind the camera. */
  project(v: Vector3): { x: number; y: number } | null {
    const p = v.clone().project(this.camera);
    return p.z > 1 ? null : { x: (p.x + 1) / 2 * this.el.clientWidth, y: (1 - p.y) / 2 * this.el.clientHeight };
  }
  look(from: [number, number, number], at: [number, number, number] = [0, 0, 0]) { this.camera.position.set(...from); this.controls.target.set(...at); this.controls.update(); }
  /** Moves the picture left by a share of the width, to make room for a panel on screens wide enough to have one there. */
  shift(share: number) { this.slideTo = innerWidth > 896 ? share : 0; }
  /** The nearest part or slot of `objects` under the pointer. Outlines carry no path and are ignored. */
  pick(e: PointerEvent | MouseEvent, objects: Object3D[]): Object3D | null {
    const r = this.renderer.domElement.getBoundingClientRect(), ray = new Raycaster();
    ray.setFromCamera(new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
    return ray.intersectObjects(objects, true).find(i => i.object.userData.path !== undefined)?.object ?? null;
  }
  get canvas() { return this.renderer.domElement; }
  dispose() {
    this.renderer.setAnimationLoop(null);
    this.watch.disconnect(); this.controls.dispose();
    disposeTree(this.scene);
    this.renderer.dispose(); this.renderer.forceContextLoss();
    this.el.remove();
  }
}

