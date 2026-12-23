import { type Claim, Final, run } from '../src/workers/runner.ts';
import type { WorkerPool } from '../src/workers/protocol.ts';
import { Problem } from './commands.ts';
import { BUILD, SERVER } from './online.ts';

/** Trains on this computer what an agent asked for over the server's MCP address. Ends when there is nothing left to do. */
export async function work(code: string | undefined, pool: () => WorkerPool): Promise<void> {
  if (!code) throw new Problem('work needs the code that your agent got from the tool train.');
  const stop = new AbortController(), say = (v: object) => console.error(JSON.stringify(v));
  let failed = false, busy = false, jobs = 0;
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => stop.abort());
  await run({
    signal: stop.signal, pool, game: BUILD.game ?? undefined,
    async call(path, body) {
      const r = await fetch(`${SERVER}/api/work${path && `/${path}`}`, { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${code}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const v = await r.json().catch(() => ({})) as { error?: string } & Claim;
      if (r.status >= 400 && r.status < 500) throw new Final(v.error ?? `The server answered ${r.status}.`);
      if (!r.ok) throw new Error(v.error ?? `The server answered ${r.status}.`);
      return v;
    },
    idle: b => { busy = b; return false; },
    begin: j => { jobs++; say({ training: j.robot, rounds: j.of, done: j.done ?? 0 }); },
    lap: (_, l) => { if (l.round % 10 === 0) say(l); },
    end: (j, state, note) => { failed = state === 'failed'; process.stdout.write(`${JSON.stringify({ robot: j.robot, state, ...(note && { [failed ? 'error' : 'result']: note }) })}\n`); },
  }).catch(e => {
    if (!(e instanceof Final)) throw e;
    throw new Problem(e.message.startsWith('The game has been updated') ? 'The game has been updated since this command was made. Ask your agent to call training for the new one.' : e.message);
  });
  if (!jobs && !stop.signal.aborted) process.stdout.write(`${JSON.stringify({ state: busy ? 'Another window or program is already training.' : 'There is nothing to train.' })}\n`);
  if (failed) process.exitCode = 1;
}
