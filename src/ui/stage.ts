import {
  BoxGeometry, type BufferGeometry, CapsuleGeometry, CircleGeometry, Color, CylinderGeometry, DirectionalLight, Group, HemisphereLight,
  type Material, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D, PCFShadowMap, PerspectiveCamera, Quaternion, Raycaster,
  RingGeometry, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Arena } from '../core/arena.ts';
import { RING_HEIGHT } from '../core/rules.ts';

export const SKY = '#cfe6e4';
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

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
    case 'steel': return m('#66707c', .35, .4);
    default: return m('#ffffff', .2);
  }
}

const SPHERE = 2, CAPSULE = 3, CYLINDER = 5, BOX = 6;
interface Part { mesh: Mesh; geom: number; path: string; p0: Vector3; p1: Vector3; q0: Quaternion; q1: Quaternion }

/** Meshes for every robot geom in an arena. Call `capture` after stepping and `draw` once per frame. */
export class RobotMeshes {
  readonly group = new Group();
  readonly parts: Part[] = [];
  private arena: Arena;
  private m4 = new Matrix4();
  constructor(arena: Arena, paints: [string, string]) {
    this.arena = arena;
    const T = arena.model.geom_type, S = arena.model.geom_size;
    for (let g = 0; g < arena.model.ngeom; g++) {
      const [side, path, material] = arena.geomName(g).split('|');
      if (material === undefined) continue;
      const a = S[3 * g], b = S[3 * g + 1], c = S[3 * g + 2], i = side === 'a' ? 0 : 1;
      let geo: BufferGeometry;
      if (T[g] === SPHERE) geo = new SphereGeometry(a, 20, 14);
      else if (T[g] === CAPSULE) geo = new CapsuleGeometry(a, 2 * b, 6, 14).rotateX(Math.PI / 2);
      else if (T[g] === CYLINDER) geo = new CylinderGeometry(a, a, 2 * b, 28).rotateX(Math.PI / 2);
      else if (T[g] === BOX) geo = new BoxGeometry(2 * a, 2 * b, 2 * c);
      else continue;
      const crate = i === 1 && !arena.motors[1].length;
      const mesh = new Mesh(geo, look(material, paints[i], crate));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.path = path; mesh.userData.side = i;
      if (path === '' && !crate) dress(mesh, a, b, c, !this.has(arena, side, 'top'));
      if (T[g] === CYLINDER) hub(mesh, a, b);
      this.group.add(mesh);
      this.parts.push({ mesh, geom: g, path, p0: new Vector3(), p1: new Vector3(), q0: new Quaternion(), q1: new Quaternion() });
    }
    this.capture(); this.capture(); this.draw(1);
  }
  private has(arena: Arena, side: string, path: string) {
    for (let g = 0; g < arena.model.ngeom; g++) if (arena.geomName(g).startsWith(`${side}|${path}|`)) return true;
    return false;
  }
  /** Reads the newest poses. The arrays are fetched every time because physics memory can move when it grows. */
  capture() {
    const P = this.arena.data.geom_xpos, R = this.arena.data.geom_xmat;
    for (const x of this.parts) {
      const p = 3 * x.geom, r = 9 * x.geom;
      x.p0.copy(x.p1); x.q0.copy(x.q1);
      x.p1.set(P[p], P[p + 1], P[p + 2]);
      this.m4.set(R[r], R[r + 1], R[r + 2], 0, R[r + 3], R[r + 4], R[r + 5], 0, R[r + 6], R[r + 7], R[r + 8], 0, 0, 0, 0, 1);
      x.q1.setFromRotationMatrix(this.m4);
    }
  }
  /** Places meshes between the last two captured poses, so 50 Hz physics looks smooth on any screen. */
  draw(alpha: number) {
    for (const x of this.parts) { x.mesh.position.lerpVectors(x.p0, x.p1, alpha); x.mesh.quaternion.slerpQuaternions(x.q0, x.q1, alpha); }
  }
  dispose() { disposeTree(this.group); }
}

/** A wrestler's belt, eyes that show which way is forward, and a topknot if nothing else sits on its head. */
function dress(core: Mesh, x: number, y: number, z: number, bareHead: boolean) {
  const plain = (c: string, r = .6) => new MeshStandardMaterial({ color: c, roughness: r });
  const put = (g: BufferGeometry, m: Material, px: number, py: number, pz: number) => { const o = new Mesh(g, m); o.position.set(px, py, pz); o.castShadow = true; o.userData.path = ''; core.add(o); return o; };
  put(new BoxGeometry(2 * x + .006, 2 * y + .006, z * .7), plain('#20264f', .8), 0, 0, -z * .35);
  const e = z * .52;
  for (const s of [1, -1]) {
    put(new SphereGeometry(e, 18, 14), plain('#ffffff', .25), x - e * .55, s * y * .45, z + e * .35);
    put(new SphereGeometry(e * .5, 14, 10), plain('#15182e', .2), x + e * .08, s * y * .43, z + e * .5);
  }
  if (bareHead) {
    const k = put(new CapsuleGeometry(z * .28, z * .9, 4, 10), plain('#15182e', .5), -x * .25, 0, z * 1.45);
    k.rotation.z = Math.PI / 2;
    put(new CylinderGeometry(z * .24, z * .34, z * .5, 12).rotateX(Math.PI / 2), plain('#15182e', .5), -x * .45, 0, z * 1.15);
  }
}
function hub(wheel: Mesh, r: number, w: number) {
  const cap = new Mesh(new CylinderGeometry(r * .52, r * .52, 2 * w + .003, 6).rotateX(Math.PI / 2), new MeshStandardMaterial({ color: '#f0bd45', roughness: .4 }));
  cap.userData.path = wheel.userData.path;
  wheel.add(cap);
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

