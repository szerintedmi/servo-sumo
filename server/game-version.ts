import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The files that decide how a fight goes. */
const FILES = ['arena', 'design', 'match', 'math', 'mjcf', 'physics', 'policy', 'rng', 'rules'];
/**
 * Names the game's physics and rules. Replays only play back under the version they were fought in, and robots are
 * checked again when it changes. Taken from the source, so nobody has to remember to raise a number.
 */
export function gameVersion(): string {
  const h = createHash('sha256'), src = new URL('../src/core/', import.meta.url);
  const seen = new Set<string>(), add = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = readFileSync(new URL(name, src), 'utf8');
    h.update(name).update(text);
    // Follows imports, so a new file counts without being listed here.
    for (const m of text.matchAll(/from '\.\/([\w-]+\.ts)'/g)) add(m[1]);
  };
  FILES.forEach(f => add(`${f}.ts`));
  return h.update(readFileSync(new URL('../node_modules/@mujoco/mujoco/package.json', import.meta.url), 'utf8')).digest('hex').slice(0, 16);
}
