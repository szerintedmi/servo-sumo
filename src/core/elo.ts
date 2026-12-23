export const START_ELO = 1000;
const K_NEW = 48, K = 24, NEW_MATCHES = 10;

export function expectedScore(a: number, b: number): number { return 1 / (1 + 10 ** ((b - a) / 400)); }

/** New ratings after one match. `score` is A's result: 1 win, 0.5 draw, 0 loss. Zero-sum once both are established. */
export function updateElo(a: { elo: number; matches: number }, b: { elo: number; matches: number }, score: number): [number, number] {
  const d = score - expectedScore(a.elo, b.elo);
  const k = (n: number) => (n < NEW_MATCHES ? K_NEW : K);
  return [a.elo + k(a.matches) * d, b.elo - k(b.matches) * d];
}

/** `prior`, `spread`: what was believed before any fight, and how far off that may be. `elo`: where to start looking. */
export interface Rated { elo: number; prior: number; spread: number }
/** Fights between two robots, as positions in the list. A pair may come more than once, either way round. `score`: a's wins, plus half its draws. */
export interface Pairing { a: number; b: number; n: number; score: number }
const LOGIT = Math.LN10 / 400;

/**
 * The ratings that explain all results best, whatever order they came in. So more fights always make them more exact,
 * while `updateElo` keeps following the latest results. `margin` is the typical error (one standard deviation).
 */
export function fitRatings(robots: Rated[], pairings: Pairing[]): { elo: number; margin: number }[] {
  const sums = robots.map(() => new Map<number, { foe: number; n: number; score: number }>()), x = robots.map(r => r.elo);
  // One sum per opponent. Split in two, the doubt about that opponent would seem to average out.
  const add = (i: number, foe: number, n: number, score: number) => { const m = sums[i].get(foe); if (m) { m.n += n; m.score += score; } else sums[i].set(foe, { foe, n, score }); };
  for (const { a, b, n, score } of pairings) if (n > 0 && a !== b) { add(a, b, n, score); add(b, a, n, n - score); }
  const met = sums.map(m => [...m.values()]);
  for (let round = 0, moved = Infinity; round < 500 && moved > 1e-5; round++) {
    moved = 0;
    let pull = 0, weight = 0;
    robots.forEach((r, i) => {
      const w = 1 / r.spread ** 2;
      let slope = (r.prior - x[i]) * w, bend = w;
      for (const m of met[i]) { const p = expectedScore(x[i], x[m.foe]); slope += LOGIT * (m.score - m.n * p); bend += LOGIT ** 2 * m.n * p * (1 - p); }
      // Longer steps could overshoot and never settle.
      const step = Math.max(-100, Math.min(100, slope / bend));
      x[i] += step; moved = Math.max(moved, Math.abs(step));
      if (met[i].length) { pull += (r.prior - x[i]) * w; weight += w; }
    });
    // Results only say who is better than whom. Moving everyone together one by one would take very long.
    if (weight) { const all = pull / weight; robots.forEach((_, i) => { if (met[i].length) x[i] += all; }); moved = Math.max(moved, Math.abs(all)); }
  }
  // A result says less about a robot the less is known about its opponent.
  let v = robots.map(r => r.spread ** 2);
  for (let round = 0; round < 30; round++) v = robots.map((r, i) => 1 / met[i].reduce((sum, m) => {
    const p = expectedScore(x[i], x[m.foe]);
    return sum + 1 / (1 / (LOGIT ** 2 * m.n * p * (1 - p)) + v[m.foe]);
  }, 1 / r.spread ** 2));
  return x.map((elo, i) => ({ elo, margin: Math.sqrt(v[i]) }));
}

/** Whether two ratings differ by no more than the typical error of that difference, or `errors` times as much. */
export const tooClose = (a: { elo: number; margin: number }, b: { elo: number; margin: number }, errors = 1) => Math.abs(a.elo - b.elo) <= errors * Math.hypot(a.margin, b.margin);

/**
 * Places for a list sorted by Elo, best first. Robots too close to tell apart share one: only those ahead by more than the
 * typical error of the difference count as better. One whose rating is still settling has no place yet.
 */
export function places(list: { elo: number; margin: number; settled: boolean }[]): (number | null)[] {
  let last = 1;
  return list.map((r, i) => {
    if (!r.settled) return null;
    const better = list.slice(0, i).filter(o => o.settled && !tooClose(o, r)).length;
    return (last = Math.max(last, better + 1));
  });
}
