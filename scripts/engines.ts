/**
 * Do fights end the same in every engine? Replays store only a seed, so they must.
 *   bun scripts/engines.ts [--browsers chromium,firefox,webkit]     (bunx playwright install firefox webkit)
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium, firefox, webkit } from '@playwright/test';
import { createServer } from 'vite';
import { fingerprint } from './fingerprint.ts';
import { args, load } from './lib.ts';

const brains = load('public/house-brains.json').robots, want = String(args().browsers ?? 'chromium,firefox,webkit').split(',').filter(Boolean);
const base = await fingerprint(brains);
let bad = 0;
function report(name: string, got: string[]) {
  const off = base.filter((x, i) => x !== got[i]).length + Math.abs(base.length - got.length);
  if (off) bad++;
  console.log(`${name.padEnd(9)} ${off ? `${off} of ${base.length} fights differ from Bun` : `same as Bun in all ${base.length} fights`}`);
}
if (!base.length) throw new Error('No trained house robots to compare.');
const vite = await createServer({ server: { port: 5198 }, logLevel: 'error' });
await vite.listen();
// One thread each, so they can all run at once.
const runs: Record<string, () => Promise<string[]>> = {
  // This process is Bun; Node stands for Chrome's engine without a browser.
  node: async () => JSON.parse((await promisify(execFile)('node', ['--input-type=module', '-e', `import { readFileSync } from 'node:fs'; import { fingerprint } from './scripts/fingerprint.ts';
    console.log(JSON.stringify(await fingerprint(JSON.parse(readFileSync('public/house-brains.json', 'utf8')).robots)));`])).stdout),
};
for (const [name, type] of Object.entries({ chromium, firefox, webkit })) if (want.includes(name)) runs[name] = async () => {
  const browser = await type.launch();
  try {
    const page = await browser.newPage();
    await page.goto(vite.resolvedUrls!.local[0]);
    return await page.evaluate(async b => (await import(/* @vite-ignore */ '/scripts/fingerprint.ts' as string)).fingerprint(b), brains as never) as string[];
  } finally { await browser.close(); }
};
await Promise.all(Object.entries(runs).map(async ([name, run]) => {
  try { report(name, await run()); } catch (e) { bad++; console.log(`${name.padEnd(9)} failed: ${(e as Error).message.split('\n')[0]}`); }
}));
await vite.close();
process.exit(bad ? 1 : 0);
