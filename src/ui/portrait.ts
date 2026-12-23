import { Box3, PerspectiveCamera, PCFShadowMap, Scene, Vector3, WebGLRenderer } from 'three';
import { Arena } from '../core/arena.ts';
import { type Design, type PartType, PARTS, type SlotName } from '../core/design.ts';
import { loadPhysics } from '../core/physics.ts';
import { lights, RobotMeshes } from './stage.ts';

const W = 360, H = 280;
let kit: { r: WebGLRenderer; scene: Scene; cam: PerspectiveCamera } | null = null;
const cache = new Map<string, string>();

/** One small renderer is shared by the whole app. */
function studio() {
  if (!kit) {
    const r = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }), scene = new Scene(), cam = new PerspectiveCamera(26, W / H, .02, 10);
    r.setSize(W, H, false); r.shadowMap.enabled = true; r.shadowMap.type = PCFShadowMap;
    cam.up.set(0, 0, 1); lights(scene, .6);
    kit = { r, scene, cam };
  }
  return kit;
}

/** A still picture of a robot standing at ease, as an image URL. */
export async function portrait(design: Design, paint: string): Promise<string> {
  const key = paint + JSON.stringify(design), hit = cache.get(key);
  if (hit) return hit;
  const mj = await loadPhysics(), { r, scene, cam } = studio(), arena = new Arena(mj, design, { kind: 'none' });
  arena.reset(1, 0);
  for (let i = 0; i < 40; i++) arena.step(null, null);
  const bot = new RobotMeshes(arena, [paint, paint]);
  scene.add(bot.group);
  const p = arena.pose(0), yaw = heading(arena);
  let reach = .16;
  for (const x of bot.parts) reach = Math.max(reach, Math.hypot(x.p1.x - p.x, x.p1.y - p.y) + .04);
  const d = reach * 4.4, a = yaw - .65;
  cam.position.set(p.x + d * Math.cos(a), p.y + d * Math.sin(a), p.z + d * .5);
  cam.lookAt(p.x, p.y, p.z - .01);
  r.render(scene, cam);
  const url = r.domElement.toDataURL('image/png');
  bot.dispose(); arena.dispose();
  if (cache.size > 200) cache.clear();
  cache.set(key, url);
  return url;
}

/** Where each part shows its best side. */
const POSE: Partial<Record<PartType, SlotName>> = { wheel: 'fr', leg: 'fr', skid: 'fr', hammer: 'top' };
/** A picture of one part by itself, as it looks on a robot. */
export async function partPicture(type: PartType, paint: string): Promise<string> {
  const key = `${type} ${paint}`, hit = cache.get(key);
  if (hit) return hit;
  const slot = POSE[type] ?? 'front', mj = await loadPhysics(), { r, scene, cam } = studio();
  const arena = new Arena(mj, { root: { type: 'core', size: 'm', slots: { [slot]: { type, size: 'm', ...(PARTS[type].slots.length && type === 'segment' && { axis: 'pitch' as const }) } } } }, { kind: 'none' });
  arena.reset(1, 0);
  const bot = new RobotMeshes(arena, [paint, paint]), all = new Box3(), yaw = heading(arena);
  for (const p of bot.parts) { p.mesh.visible = p.path === slot && !arena.geomName(p.geom).endsWith('|bracket'); if (p.mesh.visible) all.expandByObject(p.mesh); }
  scene.add(bot.group);
  const at = all.getCenter(new Vector3()), d = Math.max(.05, all.getSize(new Vector3()).length() / 2) * 4.7, a = yaw - .75;
  cam.position.set(at.x + d * Math.cos(a), at.y + d * Math.sin(a), at.z + d * .45);
  cam.lookAt(at);
  r.render(scene, cam);
  const url = r.domElement.toDataURL('image/png');
  bot.dispose(); arena.dispose();
  cache.set(key, url);
  return url;
}

/** Which way robot A faces, in radians. */
export function heading(arena: Arena): number {
  for (let g = 0; g < arena.model.ngeom; g++) if (arena.geomName(g) === 'a||body') { const R = arena.data.geom_xmat; return Math.atan2(R[9 * g + 3], R[9 * g]); }
  return 0;
}
