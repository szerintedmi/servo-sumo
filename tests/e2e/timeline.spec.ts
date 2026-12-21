import { expect, test } from '@playwright/test';
import { Snapshots } from '../../src/ui/timeline.ts';

test('the timeline keeps the first and newest brains and thins the rest evenly', () => {
  const s = new Snapshots(60);
  for (let i = 0; i <= 1000; i++) {
    s.add(130 + i, i < 40 ? 'move' : 'spar', [i]);
    expect(s.list.length).toBeLessThanOrEqual(60);
    expect(s.list[0].theta[0]).toBe(0);
    expect(s.newest!.theta[0]).toBe(i);
  }
  const gaps = s.list.slice(2, -1).map((x, i) => x.round - s.list[i + 1].round);
  expect(new Set(gaps).size).toBe(1);
  expect(s.list.length).toBeGreaterThan(25);
  s.cut(300);
  expect(s.newest!.round).toBeLessThanOrEqual(300);
});
