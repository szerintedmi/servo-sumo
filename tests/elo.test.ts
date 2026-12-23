import { describe, expect, it } from 'vitest';
import { expectedScore, fitRatings, places, tooClose, updateElo } from '../src/core/elo.ts';

const r = (elo: number, matches = 50) => ({ elo, matches });

describe('elo', () => {
  it('has symmetric expected scores', () => {
    expect(expectedScore(1000, 1000)).toBe(0.5);
    expect(expectedScore(1200, 900) + expectedScore(900, 1200)).toBeCloseTo(1, 12);
    expect(expectedScore(1200, 900)).toBeGreaterThan(0.5);
  });

  it('raises the winner and lowers the loser, for either side', () => {
    const [a, b] = updateElo(r(1000), r(1000), 1);
    expect(a).toBeGreaterThan(1000);
    expect(b).toBeLessThan(1000);
    const [c, d] = updateElo(r(1000), r(1000), 0);
    expect(c).toBeLessThan(1000);
    expect(d).toBeGreaterThan(1000);
  });

  it('rewards an upset more than an expected win', () => {
    const upset = updateElo(r(900), r(1200), 1)[0] - 900;
    const expected = updateElo(r(1200), r(900), 1)[0] - 1200;
    expect(upset).toBeGreaterThan(expected);
  });

  it('changes nothing on a draw between equals', () => {
    expect(updateElo(r(1100), r(1100), 0.5)).toEqual([1100, 1100]);
  });

  it('is zero-sum for established robots', () => {
    for (const score of [0, 0.5, 1]) {
      const [a, b] = updateElo(r(1250), r(980), score);
      expect(a + b).toBeCloseTo(2230, 9);
    }
  });
});

describe('fitted ratings', () => {
  const start = (prior = 1000, spread = 300) => ({ elo: prior, prior, spread });
  /** Everyone against everyone, with exactly the results their true ratings predict. */
  const league = (truth: number[], n: number) => truth.flatMap((x, a) => truth.slice(a + 1).map((y, i) => ({ a, b: a + 1 + i, n, score: n * expectedScore(x, y) })));

  it('finds the true ratings, wherever it starts looking', () => {
    const truth = [700, 900, 1000, 1100, 1300], pairs = league(truth, 500);
    for (const elo of [1000, -2000, 4000]) fitRatings(truth.map(() => ({ ...start(), elo })), pairs).forEach((r, i) => expect(Math.abs(r.elo - truth[i])).toBeLessThan(5));
  });
  it('stays finite for a robot that always wins, and leaves one without fights as it was', () => {
    const [a, b, c] = fitRatings([start(), start(), start(1234, 200)], [{ a: 0, b: 1, n: 200, score: 200 }]);
    expect(a.elo).toBeGreaterThan(1300); expect(a.elo).toBeLessThan(3000); expect(b.elo).toBeLessThan(700);
    expect(c).toEqual({ elo: 1234, margin: expect.closeTo(200, 9) });
  });
  it('gets surer with more fights, and less so against an unknown opponent', () => {
    const margin = (n: number, foe = 30) => fitRatings([start(), start(1000, foe)], [{ a: 0, b: 1, n, score: n / 2 }])[0].margin;
    expect(margin(10)).toBeLessThan(300); expect(margin(100)).toBeLessThan(margin(10));
    expect(margin(100, 300)).toBeGreaterThan(margin(100));
  });
  it('does not care which side a robot fought on', () => {
    const fit = (pairs: { a: number; b: number; n: number; score: number }[]) => fitRatings([start(), start()], pairs);
    const one = fit([{ a: 0, b: 1, n: 100, score: 70 }]), both = fit([{ a: 0, b: 1, n: 50, score: 40 }, { a: 1, b: 0, n: 50, score: 20 }]);
    both.forEach((r, i) => { expect(r.elo).toBeCloseTo(one[i].elo, 3); expect(r.margin).toBeCloseTo(one[i].margin, 3); });
  });
  it('gives margins that match the real errors', () => {
    // A fixed stream of random numbers, so this can't fail by chance.
    let s = 1; const random = () => (s = s * 48271 % 2147483647) / 2147483647;
    const truth = [800, 900, 950, 1000, 1050, 1100, 1200], off: number[] = [];
    for (let t = 0; t < 60; t++) {
      const r = fitRatings(truth.map(() => start()), league(truth, 16).map(p => { let score = 0; for (let i = 0; i < 16; i++) score += +(random() < p.score / 16); return { ...p, score }; }));
      r.forEach((x, i) => off.push((x.elo - truth[i]) / x.margin));
    }
    const typical = Math.sqrt(off.reduce((a, x) => a + x * x, 0) / off.length);
    expect(typical).toBeGreaterThan(.6); expect(typical).toBeLessThan(1.1);
  });
  it('calls ratings too close within the typical error of their difference', () => {
    const r = (elo: number) => ({ elo, margin: 30 });
    expect(tooClose(r(1000), r(1042))).toBe(true); expect(tooClose(r(1043), r(1000))).toBe(false);
    expect(tooClose(r(1084), r(1000), 2)).toBe(true); expect(tooClose(r(1000), r(1085), 2)).toBe(false);
  });
  it('shares places between robots too close to tell apart', () => {
    const r = (elo: number, settled = true, margin = 40) => ({ elo, margin, settled });
    expect(places([r(1500, false, 300), r(1337), r(1323), r(1317), r(1225), r(1155), r(1150)])).toEqual([null, 1, 1, 1, 4, 5, 5]);
  });
});
