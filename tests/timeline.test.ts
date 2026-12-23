import { expect, test } from 'vitest';
import { Snapshots } from '../src/ui/timeline.ts';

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

test('a round that was thinned out can be put back in its place', () => {
  const s = new Snapshots(10), rounds = () => s.list.map(x => x.round);
  for (let i = 0; i <= 40; i++) s.add(i, 'spar', [i]);
  expect(rounds()).not.toContain(13);
  s.put({ round: 13, drill: 'spar', theta: Float32Array.from([13]) }); s.put({ round: 13, drill: 'spar', theta: Float32Array.from([13]) });
  expect(rounds().filter(r => r === 13)).toHaveLength(1);
  expect(rounds()).toEqual(rounds().toSorted((a, b) => a - b));
  expect(s.newest!.round).toBe(40);
});
