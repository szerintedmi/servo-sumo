import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { COMMANDS } from '../kit/commands.ts';
import { PARTS } from '../src/core/design.ts';
import { HOUSE } from '../src/core/house.ts';
import { robotXml } from '../src/core/mjcf.ts';
import { BIG_ROUNDS, BRAINS } from '../src/core/brains.ts';
import { BASE_OBS, NET_LIMITS, paramCount } from '../src/core/policy.ts';
import { RULES } from '../src/core/rules.ts';
import { exportRobot } from '../src/store/transfer.ts';
import type { RobotRecord } from '../src/store/types.ts';
import { TOOLS } from './agent.ts';
import { LIMITS, RATING } from './limits.ts';

const at = (path: string) => new URL(`../${path}`, import.meta.url), read = (path: string) => readFileSync(at(path), 'utf8');

/**
 * What agents get: a guide to read, and a package that trains on their own computer. Both are made here from the
 * running source, so they can't fall behind the game.
 */
export class AgentKit {
  private pack: Promise<{ bytes: Uint8Array<ArrayBuffer>; name: string }> | null = null;
  private page: Promise<string> | null = null;
  constructor(private origin: string, private game: string) {}

  /** The package for `npx <address>`. Its name changes with its content, because npx never fetches an address twice. */
  private build() {
    return (this.pack ??= (async () => {
      const define = { 'process.env.SERVO_SUMO_BUILD': JSON.stringify(JSON.stringify({ server: this.origin, game: this.game })) };
      const r = await Bun.build({ entrypoints: [at('kit/main.ts').pathname], target: 'node', format: 'esm', external: ['@mujoco/mujoco'], define });
      const code = await r.outputs[0].text(), mujoco = JSON.parse(read('node_modules/@mujoco/mujoco/package.json')).version as string;
      const id = createHash('sha256').update(code).digest('hex').slice(0, 12);
      const about = { name: 'servo-sumo', version: `1.0.0-k${id}`, type: 'module', description: 'Build, train and fight Servo Sumo robots from the command line.', homepage: `${this.origin}/agents.md`, bin: { 'servo-sumo': 'sumo.mjs' }, engines: { node: '>=22' }, dependencies: { '@mujoco/mujoco': mujoco } };
      const files = { 'package/package.json': JSON.stringify(about, null, 2), 'package/sumo.mjs': code.startsWith('#!') ? code : `#!/usr/bin/env node\n${code}` };
      return { bytes: await new Bun.Archive(files, { compress: 'gzip' }).bytes(), name: `servo-sumo-${id}.tgz` };
    })());
  }
  /** Where to get the package. */
  async address() { return `${this.origin}/kit/${(await this.build()).name}`; }
  async tarball() { return (await this.build()).bytes; }
  example(name: string): string | null {
    return /^[\w-]+\.py$/.test(name) && existsSync(at(`kit/examples/${name}`)) ? read(`kit/examples/${name}`) : null;
  }
  guide(): Promise<string> {
    return (this.page ??= (async () => {
      const kit = await this.address(), table = (head: string[], rows: (string | number)[][]) => [head, head.map(() => '---'), ...rows].map(r => `| ${r.join(' | ')} |`).join('\n');
      const zippy = HOUSE.find(h => h.id === 'zippy')!, robot = exportRobot({ name: 'My robot', design: zippy.design, brain: null } as RobotRecord), motors = robotXml(zippy.design, 'a').motors.map(m => m.id);
      const fill: Record<string, string> = {
        origin: this.origin, kit, game: this.game, robot, motors: JSON.stringify(motors), weights: String(paramCount(motors.length)), weights_max: String(NET_LIMITS.weights), standard_units: String(BRAINS.standard.hidden[0]), big_units: `two of ${BRAINS.big.hidden[0]}`, big_rounds: String(BIG_ROUNDS), base: String(BASE_OBS), base_next: String(BASE_OBS + 1),
        parts: table(['type', 'cost s / m / l', 'motors', 'toughness s / m / l', 'slots', 'what it does'], Object.entries(PARTS).map(([id, p]) => {
          const v = (x: Record<string, number>) => (x.s === Infinity ? 'never breaks' : `${x.s} / ${x.m} / ${x.l}`);
          return [`\`${id}\``, v(p.cost), p.motors, v(p.tough), p.slots.join(', ') || 'none', p.blurb + (p.hit ? ` Its hits do ${p.hit} times the damage.` : '')];
        })),
        house: HOUSE.map(h => `\`${h.id}\` (${h.blurb.replace(/\.$/, '')})`).join(', '),
        commands: COMMANDS.map(c => `### ${c.name}\n\n${c.about}\n${Object.entries(c.args).map(([k, a]) => `- \`${k}\` (${a.type}${c.needs?.includes(k) ? ', required' : ''}): ${a.description}`).map(l => `\n${l}`).join('')}`).join('\n\n'),
        tools: TOOLS.map(t => `- \`${t.name}\`: ${t.about}`).join('\n'),
        examples: readdirSync(at('kit/examples')).filter(f => f.endsWith('.py')).map(f => `curl -O ${this.origin}/kit/${f}`).join('\n'),
      };
      for (const [k, v] of Object.entries({ ...RULES, ...LIMITS, versionsPerDay: RATING.versionsPerDay, ...NET_LIMITS, bodyLossPercent: Math.round(100 * RULES.bodyLoss) })) fill[k] ??= String(v);
      return read('kit/agents.md').replace(/\{\{(\w+)\}\}/g, (_, k: string) => { if (!(k in fill)) throw new Error(`the guide asks for an unknown value: ${k}`); return fill[k]; });
    })());
  }
}
