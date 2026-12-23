import { Match } from '../core/match.ts';
import { loadPhysics } from '../core/physics.ts';
import { CONTROL_DT, RULES } from '../core/rules.ts';
import type { RobotRecord } from '../store/index.ts';
import { fighter, newSeed, paintPair } from './robot-info.ts';
import { Dohyo, reducedMotion, RobotMeshes, Stage } from './stage.ts';

/** Built-in robots fighting one bout after another, to show newcomers what this is about. */
export async function demoBout(robots: RobotRecord[]): Promise<{ el: HTMLElement; dispose(): void }> {
  const mj = await loadPhysics(), stage = new Stage('Two robots wrestling in a clay ring', { far: 4.5 }), floor = new Dohyo(RULES.ringRadius);
  stage.look([0, -2.15, 1.25], [0, 0, -.06]);
  stage.scene.add(floor.group);
  let match: Match | null = null, bots: RobotMeshes | null = null, clock = 0, after = 0, n = 0;
  const end = () => { bots?.dispose(); match?.dispose(); bots = match = null; };
  function next() {
    end();
    const a = robots[n % robots.length], b = robots[(n + 1) % robots.length];
    n += 1; clock = after = 0;
    match = new Match(mj, fighter(a), fighter(b), newSeed(), { ...RULES });
    bots = new RobotMeshes(match.arena, paintPair(a.id, b.id));
    stage.scene.add(bots.group);
  }
  next();
  // Without motion it stays a picture.
  if (!reducedMotion()) stage.onframe = dt => {
    clock += dt;
    while (match && bots && clock >= CONTROL_DT) {
      clock -= CONTROL_DT;
      if (match.arena.outcome && (match.arena.outcome.reason === 'glitch' || (after += CONTROL_DT) > 1.6)) { next(); break; }
      match.step(); bots.capture();
    }
    if (match && bots) { floor.set(match.arena.radius()); bots.draw(clock / CONTROL_DT); }
  };
  return { el: stage.el, dispose() { end(); floor.dispose(); stage.dispose(); } };
}
