import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { Math as Exact } from '../src/core/math.ts';

const near = (f: (x: number) => number, g: (x: number) => number, lo: number, hi: number) => {
  let worst = 0;
  for (let i = 0; i <= 20_000; i++) { const x = lo + (hi - lo) * i / 20_000, y = g(x); worst = Math.max(worst, Math.abs(f(x) - y) / Math.max(1e-3, Math.abs(y))); }
  return worst;
};

test('the exact maths agrees with the built-in one', () => {
  expect(near(Exact.sin, Math.sin, -700, 700)).toBeLessThan(1e-12);
  expect(near(Exact.cos, Math.cos, -700, 700)).toBeLessThan(1e-12);
  expect(near(Exact.exp, Math.exp, -30, 30)).toBeLessThan(1e-14);
  expect(near(Exact.tanh, Math.tanh, -25, 25)).toBeLessThan(1e-14);
  expect(near(Exact.log, Math.log, 1e-9, 50)).toBeLessThan(1e-13);
  for (let a = -3.1; a < 3.1; a += .001) expect(Math.abs(Exact.atan2(3 * Math.sin(a), 3 * Math.cos(a)) - a)).toBeLessThan(1e-14);
});

test('edge cases', () => {
  expect([Exact.tanh(0), Exact.tanh(1e9), Exact.tanh(-1e9), Exact.atan2(0, 0), Exact.atan2(1, 0), Exact.atan2(0, -1), Exact.exp(-1e4)]).toEqual([0, 1, -1, 0, Math.PI / 2, Math.PI, 0]);
  for (const f of [Exact.sin, Exact.cos, Exact.exp, Exact.tanh, Exact.log, Exact.atan]) expect(f(NaN)).toBeNaN();
  expect(Exact.sin(Infinity)).toBeNaN();
});

// Elo is worked out once, on the server. Training only has to be good, not repeatable elsewhere.
const FREE = ['math.ts', 'elo.ts', 'training.ts', 'lessons.ts', 'keep.ts'];
test('fight code uses the exact maths', () => {
  for (const f of readdirSync('src/core').filter(f => !FREE.includes(f))) {
    const code = readFileSync(`src/core/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    if (/\bMath\.(a?sinh?|a?cosh?|a?tanh?|atan2|exp|expm1|log\w*|pow|hypot|cbrt)\b/.test(code)) expect(code, `${f} must import Math from ./math.ts`).toContain("import { Math } from './math.ts'");
    expect(/\*\*/.test(code), `${f} uses **, which engines may round differently`).toBe(false);
  }
});
