import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { check, COMMANDS } from '../kit/commands.ts';
import { Lab } from '../kit/lab.ts';
import { type Claim, run } from '../src/workers/runner.ts';
import { type Reply, serve, WorkerPool } from '../src/workers/protocol.ts';

/** Trains on this thread, so the test needs no worker file. */
const pool = () => { let on = (_: Reply) => {}; const handle = serve(r => on(r)); return new WorkerPool([{ post: r => void setTimeout(() => handle(r)), onReply: fn => { on = fn; }, onError() {}, terminate() {} }]); };
let dir: string, lab: Lab;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sumo-')); lab = new Lab(pool, dir); });
afterEach(async () => { await lab.stop().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });
const car = (front?: object) => ({ root: { type: 'core', size: 'm', slots: { left: { type: 'wheel', size: 'm' }, right: { type: 'wheel', size: 'm' }, ...(front && { front }) } } });

describe('the garage', () => {
  it('says what is wrong with a design instead of refusing it', async () => {
    const heavy = await lab.build({ name: 'Rich', design: { root: { type: 'core', size: 'l', slots: Object.fromEntries(['fl', 'fr', 'bl', 'br', 'front', 'top'].map(s => [s, { type: 'spinner', size: 'l' }])) } } });
    expect(heavy.problems.join()).toMatch(/budget/);
    await expect(lab.train({ name: 'Rich' })).rejects.toThrow(/may not fight/);
    await expect(lab.build({ name: 'Odd', design: { root: { type: 'core', size: 'm', slots: { front: { type: 'laser', size: 'm' } } } } })).rejects.toThrow('"laser"');
    await expect(lab.build({ name: 'Dozer', design: car() })).rejects.toThrow(/built-in robot/);
  });
  it('keeps training through a rebuild, and starts over when asked', async () => {
    await lab.build({ name: 'Al', like: 'zippy' });
    expect(await lab.build({ name: 'Al', design: car() })).toMatchObject({ motors: ['left.roll', 'right.roll'] });
    expect((await lab.robot('Al')).rounds_trained).toBeGreaterThan(0);
    await expect(lab.build({ name: 'Al', net: { hidden: [8] } })).rejects.toThrow(/fresh/);
    expect(await lab.build({ name: 'Al', fresh: true, brain: 'big' })).toMatchObject({ brain: 'big', net: { hidden: [32, 32], activation: 'tanh', memory: 0 } });
    expect(await lab.build({ name: 'Al', fresh: true, brain: 'standard' })).toMatchObject({ brain: 'standard', net: { hidden: [16] } });
    expect(lab.mine('Al').brain!.net).toBeUndefined();
    // Untrained, it may still change its mind.
    expect(await lab.build({ name: 'Al', brain: 'big' })).toMatchObject({ brain: 'big' });
    const al = lab.mine('Al'); lab['write'](lab['path']('Al'), { ...al, brain: { ...al.brain!, generations: 9 } });
    expect(await lab.build({ name: 'Al', brain: 'big' })).toMatchObject({ brain: 'big', rounds_trained: 9 });
    await expect(lab.build({ name: 'Al', brain: 'standard' })).rejects.toThrow(/fresh/);
    await expect(lab.build({ name: 'Al', fresh: true, brain: 'big', net: { hidden: [8] } })).rejects.toThrow(/not both/);
    expect(await lab.build({ name: 'Al', fresh: true, net: { hidden: [8, 8], memory: 2 } })).toMatchObject({ brain: 'custom', rounds_trained: 0, net: { hidden: [8, 8], activation: 'tanh', memory: 2 } });
  });
  it('can build over a robot from an older version of the game', async () => {
    const { file } = await lab.build({ name: 'Al', design: car() }), r = JSON.parse(readFileSync(file!, 'utf8'));
    writeFileSync(file!, JSON.stringify({ ...r, brain: { ...r.brain, theta: r.brain.theta.slice(2) } }));
    await expect(lab.robot('Al')).rejects.toThrow(/older version/);
    expect(await lab.build({ name: 'Al', design: car(), fresh: true })).toMatchObject({ id: r.id, rounds_trained: 0 });
    expect(await lab.robot('Al')).toMatchObject({ name: 'Al' });
  });
  it('trains, saves, and can be stopped', async () => {
    await lab.build({ name: 'Al', design: car() });
    await lab.train({ name: 'Al', lesson: 'move', rounds: 2, pairs: 2, episodes: 1 });
    await expect(lab.train({ name: 'Al' })).rejects.toThrow(/is training/);
    expect(await lab.training(30)).toMatchObject({ state: 'finished', round: 2 });
    expect((await lab.robot('al')).rounds_trained).toBe(2);
    // Long enough for a check of what to keep.
    await lab.train({ name: 'Al', lesson: 'move', rounds: 5, pairs: 2, episodes: 1 });
    const end = await lab.training(60) as { saved_rounds: number };
    expect(end).toMatchObject({ state: 'finished', round: 5, result: expect.stringMatching(/in (160|320) tests, against .* before this training/) });
    expect((await lab.robot('al')).rounds_trained).toBe(2 + end.saved_rounds);
    await lab.train({ name: 'Al', lesson: 'move', rounds: 1000, pairs: 2, episodes: 1 });
    await new Promise(ok => setTimeout(ok, 300));
    expect(await lab.stop()).toMatchObject({ state: 'stopped' });
  });
  it('imports a brain trained elsewhere and explains one that does not fit', async () => {
    await lab.build({ name: 'Al', design: car() });
    const r = lab.file(lab.mine('Al')) as any, f = join(dir, 'x.json');
    writeFileSync(f, JSON.stringify({ ...r, brain: { ...r.brain, theta: [1, 2] } }));
    await expect(lab.import(f)).rejects.toThrow(/2 weights instead of/);
    writeFileSync(f, JSON.stringify({ ...r, brain: { ...r.brain, version: 1 } }));
    expect(await lab.import(f, 'Bo')).toMatchObject({ name: 'Bo' });
    expect(await lab.practice('Bo', ['dozer', f], 2)).toMatchObject({ opponents: [{ against: 'dozer' }, { against: f }] });
  });
});

describe('a robot file that works', () => {
  const saved = (name: string) => readFileSync(join(dir, `${name}.robot.json`), 'utf8');
  it('survives a rebuild that its network is too big for', async () => {
    // Just under the limit with two motors, over it with three.
    await lab.build({ name: 'Big', design: car(), net: { hidden: [128, 40], activation: 'tanh', memory: 0 } });
    const before = saved('big');
    await expect(lab.build({ name: 'Big', design: car({ type: 'spinner', size: 's' }) })).rejects.toThrow(/limit is 10000.*fresh/s);
    expect(saved('big')).toBe(before);
    expect((await lab.robots()).garage).toMatchObject([{ name: 'Big' }]);
    expect(await lab.build({ name: 'Big', design: car({ type: 'spinner', size: 's' }), fresh: true })).toMatchObject({ rounds_trained: 0 });
  });
  it('survives training that goes wrong', async () => {
    await lab.build({ name: 'Al', like: 'zippy' });
    const before = saved('al');
    // Past the argument check on purpose.
    await lab.train({ name: 'Al', lesson: 'move', rounds: 1, pairs: 2, episodes: 1, lr: NaN });
    expect(await lab.training(30)).toMatchObject({ state: 'failed', error: expect.stringContaining('invalid numbers') });
    expect(saved('al')).toBe(before);
  });
  describe('while another program changes the garage', () => {
    let other: Lab;
    const start = async () => { other = new Lab(pool, dir); await lab.build({ name: 'Ann', like: 'zippy' }); await lab.train({ name: 'Ann', lesson: 'move', rounds: 1, pairs: 2, episodes: 1 }); return lab.mine('Ann'); };
    it('gets its training under its new name, and the next robot of the old name is left alone', async () => {
      const ann = await start();
      other.rename('Ann', 'Bea');
      await other.build({ name: 'Ann', design: car() });
      const next = saved('ann');
      expect(await lab.training(30)).toMatchObject({ state: 'finished', robot: 'bea' });
      expect(saved('ann')).toBe(next);
      expect(lab.mine('Bea')).toMatchObject({ id: ann.id, name: 'Bea', design: ann.design, brain: { generations: ann.brain!.generations + 1 } });
    });
    it('keeps a rebuild, and says the training was not saved', async () => {
      await start();
      await other.build({ name: 'Ann', design: car() });
      const rebuilt = saved('ann');
      expect(await lab.training(30)).toMatchObject({ state: 'failed', error: expect.stringContaining('changed meanwhile') });
      expect(saved('ann')).toBe(rebuilt);
    });
    it('is not given to a copy that takes its place while it is being saved', async () => {
      const ann = await start(), file = join(dir, 'ann.robot.json'), open = lab.mine.bind(lab);
      vi.spyOn(lab, 'mine').mockImplementation(name => {
        writeFileSync(file, JSON.stringify({ ...JSON.parse(saved('ann')), id: 'a-copy' }));
        return open(name);
      });
      expect(await lab.training(30)).toMatchObject({ state: 'failed', error: expect.stringMatching(/another robot|no longer/) });
      expect(JSON.parse(saved('ann'))).toMatchObject({ id: 'a-copy', brain: { generations: ann.brain!.generations } });
    });
    it('does not come back once deleted', async () => {
      await start();
      rmSync(join(dir, 'ann.robot.json'));
      expect(await lab.training(30)).toMatchObject({ state: 'failed', error: expect.stringContaining('no longer') });
      expect((await lab.robots()).garage).toEqual([]);
    });
  });
  it('is still listed next to a broken one', async () => {
    await lab.build({ name: 'Al', like: 'zippy' });
    writeFileSync(join(dir, 'bad.robot.json'), '{}');
    expect((await lab.robots()).garage).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Al' }), { name: 'bad', problem: expect.stringContaining('not a robot file') }]));
  });
});

describe('the lock', () => {
  it('lets one program in at a time, also after one was killed', async () => {
    const count = join(dir, 'count'), lock = join(dir, '.lock');
    writeFileSync(count, '0'); writeFileSync(lock, '999999999'); utimesSync(lock, 1, 1);
    const code = `import { Lock } from ${JSON.stringify(join(process.cwd(), 'kit/lock.ts'))}; import { readFileSync, writeFileSync } from 'node:fs';
      const l = new Lock(${JSON.stringify(lock)}), f = ${JSON.stringify(count)};
      for (let i = 0; i < 50; i++) l.run(() => l.run(() => writeFileSync(f, String(+readFileSync(f, 'utf8') + 1))));`;
    const ends = await Promise.all([1, 2, 3, 4].map(() => new Promise(ok => spawn('bun', ['-e', code], { stdio: 'inherit' }).on('exit', ok))));
    expect(ends).toEqual([0, 0, 0, 0]);
    expect(readFileSync(count, 'utf8')).toBe('200');
    expect(existsSync(lock)).toBe(false);
  }, 20_000);
});

describe('the ranking', () => {
  type Entry = { id: string; name: string; source: string | null; active: boolean };
  let entries: Entry[], sent: string[], keys: (string | null)[], onFight: () => Promise<unknown>;
  const entry = (id: string, name: string, more: Partial<Entry> = {}): Entry => ({ id, name, source: `web-${id}`, active: true, ...more });
  const side = { id: 'x', name: 'Al', eloBefore: 1000, eloAfter: 1010 };
  beforeEach(async () => {
    entries = []; sent = []; keys = []; onFight = async () => {};
    vi.stubEnv('SERVO_SUMO_KEY', 'env-key');
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname.slice(5);
      if (init.method !== 'GET') sent.push(`${init.method} ${path}`);
      if (path === 'me') return Response.json({ player: { id: `player of ${new Headers(init.headers).get('authorization')}`, name: new Headers(init.headers).get('authorization') } });
      if (path.endsWith('/fight')) { keys.push(new Headers(init.headers).get('authorization')); await onFight(); }
      if (path !== 'robots') return Response.json({ match: { id: 'f', sides: [side, { ...side, id: 'dozer', name: 'Dozer' }], winner: 0, reason: 'ring-out', time: 3 }, data: null });
      return Response.json(entries);
    });
    await lab.build({ name: 'Iron Ann', like: 'zippy' });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
  const garage = async () => (await lab.robots()).garage as { name: string; id: string; ranked_id: string | null }[];
  const fought = async (name: string) => { sent = []; await lab.online.fight(name); return sent[0].split('/')[1]; };

  it('retires by id only, however often it is asked', async () => {
    entries = [entry(A, 'Iron Ann'), entry(B, 'Iron-Ann')];
    await expect(lab.online.retire('Iron Ann')).rejects.toThrow(/id of a ranked robot/);
    await lab.online.retire(A); entries[0].active = false; await lab.online.retire(A);
    expect(sent).toEqual([`DELETE robots/${A}`, `DELETE robots/${A}`]);
  });
  it('keeps a robot\'s id through training, rebuilding, importing and renaming', async () => {
    const [{ id }] = await garage();
    expect(await fought('Iron Ann')).toBe(id);
    await lab.train({ name: 'Iron Ann', lesson: 'move', rounds: 1, pairs: 2, episodes: 1 }); await lab.done;
    expect(await fought('Iron Ann')).toBe(id);
    await lab.build({ name: 'Iron Ann', design: car() });
    const f = join(dir, 'x.json'); writeFileSync(f, JSON.stringify(lab.file(lab.mine('Iron Ann'))));
    await lab.import(f);
    expect(await fought('Iron Ann')).toBe(id);
    lab.rename('Iron Ann', 'Steel Bea');
    expect(await garage()).toMatchObject([{ name: 'Steel Bea', id }]);
    expect(await fought('Steel Bea')).toBe(id);
    // The old name is free, and is another robot now.
    await lab.build({ name: 'Iron Ann', like: 'zippy' });
    expect(await fought('Iron Ann')).not.toBe(id);
    expect(() => lab.rename('Iron Ann', 'steel bea')).toThrow(/already/);
  });
  it('gives copies their own id, and refuses a file copied by hand', async () => {
    await lab.build({ name: 'Copy', like: 'Iron Ann' });
    const file = join(dir, 'iron-ann.robot.json');
    await lab.import(file, 'Import');
    expect(new Set((await garage()).map(r => r.id)).size).toBe(3);
    writeFileSync(join(dir, 'twin.robot.json'), readFileSync(file));
    await expect(lab.online.fight('twin')).rejects.toThrow(/same id/);
  });
  it('gives a file without an id a lasting one', async () => {
    writeFileSync(join(dir, 'old.robot.json'), JSON.stringify({ ...lab.file(lab.mine('Iron Ann')) as object, name: 'Old' }));
    expect(await fought('old')).toBe(await fought('old'));
  });
  it('continues a robot from the website only when told to', async () => {
    entries = [entry(A, 'Iron Ann'), entry(B, 'Iron Ann')];
    const [{ id, ranked_id }] = await garage();
    expect(ranked_id).toBeNull(); expect(await fought('Iron Ann')).toBe(id);
    await expect(lab.online.link('Iron Ann', 'Iron Ann')).rejects.toThrow(/None of your/);
    await lab.online.link('Iron Ann', B);
    expect(await garage()).toMatchObject([{ id, ranked_id: B }]);
    expect(await fought('Iron Ann')).toBe(`web-${B}`);
    await lab.build({ name: 'Other', like: 'zippy' });
    await expect(lab.online.link('Other', B)).rejects.toThrow(/already is/);
  });
  it('links for one account, and is itself again under another', async () => {
    const [{ id }] = await garage();
    entries = [entry(B, 'Iron Ann')]; vi.stubEnv('SERVO_SUMO_KEY', 'key-b');
    await lab.online.link('Iron Ann', B);
    entries = [entry(A, 'Iron Ann', { source: id })]; vi.stubEnv('SERVO_SUMO_KEY', 'key-a');
    expect(await garage()).toMatchObject([{ id, ranked_id: A }]);
    expect(await fought('Iron Ann')).toBe(id);
    vi.stubEnv('SERVO_SUMO_KEY', 'key-b');
    expect(await fought('Iron Ann')).toBe(`web-${B}`);
  });
  it('links the robot that had the name when asked, and only for the account of then', async () => {
    entries = [entry(B, 'Iron Ann')];
    const link = lab.online.link('Iron Ann', B);
    lab.rename('Iron Ann', 'Bea'); await lab.build({ name: 'Iron Ann', like: 'zippy' });
    await link;
    expect(await fought('Bea')).toBe(`web-${B}`);
    expect(await fought('Iron Ann')).toBe(lab.mine('Iron Ann').id);
    entries = [entry(A, 'New')];
    const late = lab.online.link('Iron Ann', A);
    vi.stubEnv('SERVO_SUMO_KEY', 'key-b');
    await expect(late).rejects.toThrow(/Another account/);
    vi.stubEnv('SERVO_SUMO_KEY', 'env-key');
    expect(await fought('Iron Ann')).toBe(lab.mine('Iron Ann').id);
  });
  it('looks up fights by id or by a name only one robot has', async () => {
    entries = [entry(A, 'Iron Ann'), entry(B, 'Iron Ann')];
    await expect(lab.online.fights('Iron Ann')).rejects.toThrow(/could be any/);
    await expect(lab.online.fights('Nobody')).rejects.toThrow(/not in the ranking/);
  });
  it('shows who beats whom, of one robot or of all', async () => {
    const rival = (id: string, won: number, lost: number, drawn = 0) => ({ id, name: id, elo: 1000.4, won, lost, drawn }), asked: string[] = [];
    entries = [entry(A, 'Iron Ann')];
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname.slice(5); asked.push(path);
      return Response.json(path === 'robots' ? entries : path === 'board' ? [{ id: A, name: 'Iron Ann', rank: 1, toughest: rival('dozer', 1, 3) }, { id: 'dozer', name: 'Dozer', rank: 2 }, { id: B, name: 'Bea', rank: 3 }]
        : path === 'matchups' ? { ids: ['dozer', A], names: ['Dozer', 'Iron Ann'], pairs: [[0, 1, 3, 2, 1]] } : { robot: entry(A, 'Iron Ann'), rivals: [rival('bully', 5, 1), rival('dozer', 1, 3), rival('zippy', 0, 1)] });
    });
    expect((await lab.online.ranking(1))[0].toughest_rival).toMatchObject({ id: 'dozer', lost: 3 });
    expect(((await lab.online.matchups()) as { robots: { results: unknown[] }[] }).robots.map(r => r.results)).toEqual([[null, '1-3-2', null], ['3-1-2', null, null], [null, null, null]]);
    expect(await lab.online.matchups('Iron Ann')).toMatchObject({ id: A, rivals: [{ id: 'dozer', elo: 1000 }, { id: 'zippy' }, { id: 'bully' }] });
    await lab.online.matchups('Dozer');
    expect(asked.filter(p => p.startsWith('profile/'))).toEqual([`profile/${A}`, 'profile/dozer']);
  });
  it('stops a series when another account is registered', async () => {
    vi.stubEnv('SERVO_SUMO_KEY', '');
    await lab.online.register(undefined, 'key-a');
    onFight = () => lab.online.register(undefined, 'key-b');
    expect(await lab.online.fight('Iron Ann', 3)).toMatchObject([{ result: 'win' }, { stopped: expect.stringContaining('Another account') }]);
    expect(keys).toEqual(['Bearer key-a']);
  });
  it('fights for nobody when the account changes before the first fight', async () => {
    vi.stubEnv('SERVO_SUMO_KEY', '');
    await lab.online.register(undefined, 'key-a');
    const fight = lab.online.fight('Iron Ann'); lab.online['save']({ key: 'key-b' });
    await expect(fight).rejects.toThrow(/Another account/);
    expect(sent).toEqual([]);
  });
  it('does not take a key that the environment would overrule', async () => {
    await expect(lab.online.register(undefined, 'other-key')).rejects.toThrow(/SERVO_SUMO_KEY/);
    await expect(lab.online.register('Ann')).rejects.toThrow(/already registered.*SERVO_SUMO_KEY/);
    expect(await lab.online.register(undefined, 'env-key')).toEqual({ player: 'Bearer env-key' });
    vi.stubEnv('SERVO_SUMO_KEY', '');
    expect(await lab.online.register(undefined, 'other-key')).toEqual({ player: 'Bearer other-key' });
  });
});

describe('the browser login', () => {
  let page: string, replies: Record<string, () => Response>, tokens: any[];
  const real = fetch;
  /** What the site does once the player has decided. */
  const decide = (q: Record<string, string>, more: Record<string, string> = {}) => { const [, port, state] = page.match(/connect\/(\d+)\/([\w-]+)\//)!; return real(`http://127.0.0.1:${port}/callback?${new URLSearchParams({ state, ...q, ...more })}`, { redirect: 'manual' }); };
  beforeEach(() => {
    page = ''; tokens = [];
    vi.stubEnv('SERVO_SUMO_KEY', ''); vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    replies = { healthz: () => Response.json({}), me: () => Response.json({ player: { name: 'Mika' } }), token: () => Response.json({ player: { name: 'Mika' }, key: 'new-key' }), agents: () => Response.json({ player: { name: 'Robo' }, key: 'robo-key' }) };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { const p = url.split('/').pop()!; if (p === 'token') tokens.push(JSON.parse(init.body as string)); return replies[p](); });
    lab.online.openPage = async url => { page = url; return true; };
    lab.online.patience = 100;
  });
  afterEach(async () => { await lab.online.register(undefined, 'end').catch(() => {}); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  const saved = () => { try { return Object.values(JSON.parse(readFileSync(join(dir, 'account.json'), 'utf8')) as Record<string, { key: string }>)[0].key; } catch { return null; } };

  it('waits across calls, then saves the key', async () => {
    expect(await lab.online.register()).toMatchObject({ state: 'waiting', open: expect.stringContaining('/connect/') });
    const first = page;
    expect(await lab.online.register()).toMatchObject({ state: 'waiting', open: first });
    // Another site can reach the port, but doesn't know the state.
    expect((await decide({ code: 'c' }, { state: 'forged' })).status).toBe(404);
    expect((await decide({ code: 'c' })).headers.get('location')).toMatch(/\/connect\/done$/);
    expect(tokens).toEqual([{ code: 'c', verifier: expect.stringMatching(/^[\w-]{43}$/) }]);
    expect(await lab.online.register()).toMatchObject({ player: 'Mika' });
    expect(saved()).toBe('new-key');
    expect(await lab.online.register()).toMatchObject({ player: 'Mika', note: expect.stringContaining('already') });
  });
  it('tells once that it was refused, then asks anew', async () => {
    await lab.online.register();
    expect((await decide({ error: 'access_denied' })).headers.get('location')).toMatch(/cancelled$/);
    await expect(lab.online.register()).rejects.toThrow(/did not allow/);
    const before = page;
    expect(await lab.online.register()).toMatchObject({ state: 'waiting' });
    expect(page).not.toBe(before);
  });
  it('gives the link at once without a browser, and replaces a key that is no longer valid', async () => {
    await lab.online.register(undefined, 'old-key');
    replies.me = () => Response.json({ error: 'not valid' }, { status: 401 });
    lab.online.openPage = async url => { page = url; return false; };
    lab.online.patience = 60_000;
    expect(await lab.online.register()).toMatchObject({ state: 'waiting', note: expect.stringContaining('No browser') });
    const next = lab.online.register();
    await decide({ code: 'c' }); await next;
    expect(saved()).toBe('new-key');
  });
  it('gives way to an account registered meanwhile', async () => {
    await lab.online.register();
    await lab.online.register('Robo');
    await expect(decide({ code: 'c' })).rejects.toThrow();
    expect(saved()).toBe('robo-key');
  });
  it('gives way before it has even opened the browser', async () => {
    let go!: () => void;
    const slow = new Promise<void>(ok => { go = ok; }), quick = fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { if (url.endsWith('/healthz')) await slow; return quick(url, init); });
    const first = lab.online.register();
    await lab.online.register('Robo');
    go();
    await expect(first).rejects.toThrow(/Another registration/);
    expect(page).toBe(''); expect(saved()).toBe('robo-key');
  });
  describe('with answers that overlap', () => {
    /** Holds back the server's answer about one key. */
    const hold = (key: string) => {
      let go!: () => void;
      const slow = new Promise<void>(ok => { go = ok; }), quick = fetch;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const mine = new Headers(init.headers).get('authorization')?.slice(7);
        if (!url.endsWith('/me')) return quick(url, init);
        if (mine === key) await slow;
        return Response.json({ player: { name: `player of ${mine}` } });
      });
      return go;
    };
    it.each(['this program', 'another program'])('keeps the key that %s registered first', async who => {
      const go = hold('key-a'), b = who === 'this program' ? lab : new Lab(pool, dir);
      const a = lab.online.register(undefined, 'key-a');
      await b.online.register(undefined, 'key-b');
      go();
      await expect(a).rejects.toThrow(/Another account/);
      expect(saved()).toBe('key-b');
    });
    it('takes the same key twice', async () => {
      const go = hold('key-a'), both = [1, 2].map(() => lab.online.register(undefined, 'key-a'));
      go();
      expect(await Promise.all(both)).toEqual([{ player: 'player of key-a' }, { player: 'player of key-a' }]);
    });
    it.each(['this program', 'another program'])('does not name an account that %s has replaced', async who => {
      await lab.online.register(undefined, 'key-a');
      const go = hold('key-a'), b = who === 'this program' ? lab : new Lab(pool, dir);
      const asked = [lab.online.register(), lab.online.register('Ann')].map(p => p.then(r => JSON.stringify(r), (e: Error) => e.message));
      await b.online.register(undefined, 'key-b');
      go();
      for (const said of await Promise.all(asked)) { expect(said).toMatch(/Another (account|registration)/); expect(said).not.toContain('key-a'); }
      expect(await lab.online.register()).toMatchObject({ player: 'player of key-b' });
    });
  });
  it('leaves an account alone that another program registered meanwhile, before or during the exchange', async () => {
    const other = new Lab(pool, dir);
    await lab.online.register();
    await other.online.register('Robo');
    expect((await decide({ code: 'c' })).headers.get('location')).toMatch(/failed$/);
    await expect(lab.online.register()).rejects.toThrow(/Another account/);
    expect(tokens).toEqual([]); expect(saved()).toBe('robo-key');

    rmSync(join(dir, 'account.json'));
    await lab.online.register();
    const token = replies.token;
    replies.token = () => { other.online['save']({ key: 'third-key' }); return token(); };
    expect((await decide({ code: 'c' })).headers.get('location')).toMatch(/failed$/);
    await expect(lab.online.register()).rejects.toThrow(/Another account/);
    expect(saved()).toBe('third-key');
  });
});

describe('arguments', () => {
  it('are checked, with answers that say what to do', () => {
    expect(() => check(COMMANDS.find(c => c.name === 'build')!, { nam: 'x' })).toThrow(/needs "name"/);
    const train = COMMANDS.find(c => c.name === 'train')!;
    expect(() => check(train, { name: 'a', rounds: 0 })).toThrow(/from 1/);
    expect(() => check(train, { name: 'a', rounds: 1.5 })).toThrow(/integer/);
    for (const lr of [NaN, Infinity]) expect(() => check(train, { name: 'a', lr })).toThrow(/number/);
    expect(() => check(train, { name: 'a', against: 'dozer' })).toThrow(/array of strings/);
    expect(() => check(train, { name: 'a', lesson: 'dance' })).toThrow(/one of/);
  });
});

describe('training for an agent elsewhere', () => {
  const course = async () => { await lab.build({ name: 'Al', design: car() }); const { design, brain } = lab.mine('Al'); return { id: 'j', robot: 'Al', of: 7, design, brain: brain!, sparring: [], options: { pairs: 2, episodes: 1 }, plan: [['move', 3], ['push', 4]] as [any, number][] }; };
  /** A server with one job. `answer` may throw or say stop. */
  async function play(job: any, answer: (path: string, body: any) => any = () => ({ go: true }), stop = new AbortController()) {
    const sent: any[] = [], ends: string[] = [];
    let given = false;
    await run({ signal: stop.signal, pool, pause: 1, begin() {}, lap() {}, end: (_, state) => { ends.push(state); }, idle: () => false,
      async call(path, body) { if (!path) { const c: Claim = { job: given ? null : job, game: 'g' }; given = true; return c; } sent.push(body); return answer(path, body); } });
    return { sent, ends, kept: sent.filter(b => b.brain) };
  }
  it('goes on where the last computer stopped, and survives a server that is away for a moment', async () => {
    let fails = 2;
    const { kept, sent, ends } = await play({ ...await course(), done: 2 }, (_, b) => { if (b.brain && fails-- > 0) throw new Error('away'); return { go: true }; });
    expect(ends).toEqual(['finished']);
    expect(kept.at(-1)).toMatchObject({ round: 7, brain: { generations: 5 } });
    expect(new Set(kept.map(k => k.round))).toEqual(new Set([3, 7]));
    expect(sent.at(-1).state).toBe('finished');
    // This computer did only four rounds of the last drill, too few to check.
    expect(sent.at(-1).check).toBeUndefined();
  });
  it('passes on what a drill began with, so that a job closed during the check is still checked', async () => {
    const c = { ...await course(), of: 6, plan: [['move', 6]] as [any, number][] }, stop = new AbortController();
    // Closed as soon as the last round is saved.
    const first = await play(c, (_, b) => { if (b.round === 6 && b.brain) stop.abort(); return { go: true }; }, stop);
    expect(first.kept.map(k => [k.round, k.began])).toEqual([[5, 0], [6, 0]]);
    const next = await play({ ...c, brain: first.kept[1].brain, done: 6, began: { round: 0, brain: c.brain } });
    expect(next.sent).toHaveLength(1);
    expect(next.sent[0]).toMatchObject({ state: 'finished', check: { drill: 'move' } });
    expect([0, 6]).toContain(next.sent[0].kept);
  });
  it('names its game when it asks for work, and gives up if the server has another', async () => {
    const asked: any[] = [];
    await expect(run({ signal: new AbortController().signal, pool, game: 'old', begin() {}, lap() {}, end() {}, idle: () => true, async call(_, body) { asked.push(body); return { job: null, game: 'new' }; } })).rejects.toThrow(/updated/);
    expect(asked).toMatchObject([{ game: 'old', finishes: true }]);
  });
  it('checks what it learned when it is asked to stop early', async () => {
    const c = { ...await course(), of: 500, plan: [['move', 500]] as [any, number][] };
    const { sent, ends } = await play(c, (_, b) => ({ go: true, ...(b.round >= 5 && { stop: true }) }));
    expect(ends).toEqual(['stopped']);
    expect(sent.at(-1)).toMatchObject({ state: 'finished', check: { drill: 'move' } });
    expect(Math.max(...sent.map(b => b.round ?? 0))).toBeLessThan(10);
  });
  it('stops when told to, and hands the job back when it is closed', async () => {
    const told = await play(await course(), () => ({ go: false }));
    expect(told.ends).toEqual(['stopped']); expect(told.sent).toHaveLength(1);
    const stop = new AbortController(), closed = await play(await course(), () => { stop.abort(); return { go: true }; }, stop);
    expect(closed.ends).toEqual(['stopped']); expect(closed.sent.at(-1)).toMatchObject({ state: 'queued' });
    expect(closed.sent.some(b => b.state === 'failed')).toBe(false);
  });
});
