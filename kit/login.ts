import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Problem } from './commands.ts';

const MINUTES = 10;
const secret = () => randomBytes(32).toString('base64url');

/** Opens the player's browser. False if there is none to open, as on a server. BROWSER can name another program. */
export function openPage(url: string): Promise<boolean> {
  const [cmd, ...args] = process.env.BROWSER ? [process.env.BROWSER] : process.platform === 'darwin' ? ['open'] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : ['xdg-open'];
  return new Promise(ok => {
    const p = spawn(cmd, [...args, url], { stdio: 'ignore', detached: true });
    p.on('error', () => ok(false)); p.on('exit', code => ok(code === 0));
    // Some stay around for as long as the browser is open.
    setTimeout(() => ok(true), 2000).unref();
    p.unref();
  });
}

export interface Login<T> { /** The page where the player allows it. */ url: string; done: Promise<T>; stop(why: string): void }
/**
 * Signs in through the browser. The site sends a code to a port on this computer only, so a link sent to somebody else
 * gives nothing away. The code is worthless without the verifier, which stays here until it is exchanged.
 */
export async function login<T>(server: string, exchange: (code: string, verifier: string) => Promise<T>, save: (v: T) => void): Promise<Login<T>> {
  const state = secret(), verifier = secret(), challenge = createHash('sha256').update(verifier).digest('base64url');
  let used = false, over = false, resolve!: (v: T) => void, reject!: (e: Error) => void;
  const done = new Promise<T>((a, b) => { resolve = a; reject = b; });
  // It may fail while nobody is waiting; whoever asks next gets to hear it.
  done.catch(() => {});
  const http = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1'), code = u.searchParams.get('code');
    if (req.method !== 'GET' || u.pathname !== '/callback' || u.searchParams.get('state') !== state || used) { res.writeHead(404, { connection: 'close' }).end('Not found'); return; }
    used = true;
    const back = (how: string) => res.writeHead(302, { location: `${server}/connect/${how}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' }).end();
    if (!code) { back('cancelled'); end(() => reject(new Problem('Your user did not allow it in the browser.'))); return; }
    try {
      const v = await exchange(code, verifier);
      if (over) { back('failed'); return; }
      save(v); back('done'); end(() => resolve(v));
    } catch (e) { back('failed'); end(() => reject(e as Error)); }
  });
  await new Promise<void>((ok, no) => { http.once('error', no); http.listen(0, '127.0.0.1', ok); });
  const end = (tell: () => void) => { if (over) return; over = true; clearTimeout(timer); http.close(); tell(); };
  const stop = (why: string) => end(() => reject(new Problem(why)));
  const timer = setTimeout(() => stop(`Nobody allowed it in the browser within ${MINUTES} minutes. Use register again for a new try.`), MINUTES * 60_000);
  return { url: `${server}/connect/${(http.address() as AddressInfo).port}/${state}/${challenge}`, done, stop };
}
