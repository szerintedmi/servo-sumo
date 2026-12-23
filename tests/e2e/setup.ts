import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { type BrowserContext, test as base } from '@playwright/test';

/**
 * Lets pages run without drawing the 3D picture. CI has no graphics card, so the processor would draw every frame, which
 * takes most of its time and slows every click down. All else stays real: the frame loop, the physics, compiling the shaders.
 */
export const stopDrawing = (context: BrowserContext) => context.addInitScript(() => {
  const gl = WebGL2RenderingContext.prototype;
  gl.drawArrays = gl.drawElements = gl.drawArraysInstanced = gl.drawElementsInstanced = gl.drawRangeElements = () => {};
});

/**
 * Swaps the training workers for one that answers with made-up scores after a moment, so a round takes about a third of a
 * second on any computer. All else about training stays real. Whether robots learn is for training.test.ts and protocol.test.ts.
 */
const fakeTraining = (context: BrowserContext) => context.route('**/assets/browser-worker-*.js', r => r.fulfill({ contentType: 'text/javascript',
  body: `onmessage = ({ data: r }) => setTimeout(() => postMessage({ id: r.id, scores: r.type === 'each' ? r.seeds.map(s => s % 7) : r.candidates?.map(c => (c.seed ?? 0) % 7) }), 100);` }));

export const test = base.extend<object, { server: string }>({
  /**
   * The real server with an empty database, one for each worker. Ranked opponents are drawn at random, so on a shared one a test
   * could meet a robot whose account another test deletes at that moment, and its fight could not be replayed.
   */
  server: [async ({}, use, { parallelIndex }) => {
    const port = 5199 + parallelIndex, url = `http://localhost:${port}`, data = `node_modules/.e2e-data-${parallelIndex}`;
    rmSync(data, { recursive: true, force: true });
    const server = spawn('bun', ['server/main.ts'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT: String(port), PUBLIC_URL: url, DIST_DIR: 'node_modules/.e2e', DATA_DIR: data, BACKGROUND_FIGHTS: 'off' } });
    const ended = new Promise<void>(ok => server.on('exit', () => ok()));
    try {
      // Checks that ours still runs, so that a forgotten server on this port is never tested instead.
      for (let i = 0; !(await fetch(`${url}/healthz`).then(r => r.ok, () => false)) || server.exitCode !== null; i++) {
        if (server.exitCode !== null || i > 300) throw new Error(`The server did not start on port ${port}.`);
        await new Promise(ok => setTimeout(ok, 100));
      }
      await use(url);
    } finally { server.kill('SIGKILL'); await ended; }
  }, { scope: 'worker' }],
  baseURL: async ({ server }, use) => { await use(server); },
  /** Nothing is drawn unless a test is tagged @drawn, as those that take screenshots are, and training is made up unless it is tagged @trained. */
  context: async ({ context }, use, info) => {
    if (!info.tags.includes('@drawn')) await stopDrawing(context);
    if (!info.tags.includes('@trained')) await fakeTraining(context);
    await use(context);
  },
});
