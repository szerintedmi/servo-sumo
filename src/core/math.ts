/**
 * Maths that gives the same bits in every JavaScript engine, so a fight replays from its seed anywhere.
 *
 * Engines may round Math.sin, exp, tanh and friends differently, and fights amplify the last bit into another winner.
 * Only + - * / and sqrt are exact by the standard, so everything here is built from those. Code that a fight's outcome
 * depends on does `import { Math } from './math.ts'`, which hides the built-in one. `**` is not exact either: multiply.
 * scripts/engines.ts checks it in real browsers.
 */
const { PI, abs, floor, round, sqrt } = globalThis.Math;
// pi/2 and ln 2 in two pieces each, so taking away a multiple loses nothing.
const PIO2_HI = 1.57079632673412561417, PIO2_LO = 6.07710050650619224932e-11;
const LN2_HI = 6.93147180369123816490e-1, LN2_LO = 1.90821492927058770002e-10;

/** x + x^3 c1 + x^5 c2 ... with each term made from the one before. |x| <= pi/4. */
function sinSmall(x: number): number { const q = x * x; let t = x, s = 0; for (let i = 2; i < 20; i += 2) { t *= -q / (i * (i + 1)); s += t; } return x + s; }
function cosSmall(x: number): number { const q = x * x; let t = 1, s = 0; for (let i = 1; i < 19; i += 2) { t *= -q / (i * (i + 1)); s += t; } return 1 + s; }
function turn(x: number, quarter: number): number {
  if (!(abs(x) < 1e6)) return x - x === 0 ? turn(x % (2 * PI), quarter) : NaN;
  const n = floor(x / (PI / 2) + .5), r = x - n * PIO2_HI - n * PIO2_LO, k = (((n + quarter) % 4) + 4) % 4;
  return k === 0 ? sinSmall(r) : k === 1 ? cosSmall(r) : k === 2 ? -sinSmall(r) : -cosSmall(r);
}
const sin = (x: number) => turn(x, 0);
const cos = (x: number) => turn(x, 1);

function exp(x: number): number {
  if (x !== x) return x;
  if (x > 709.7) return Infinity;
  if (x < -745) return 0;
  const k = floor(x / (LN2_HI + LN2_LO) + .5), r = x - k * LN2_HI - k * LN2_LO;
  let t = 1, s = 0;
  for (let i = 1; i < 16; i++) { t *= r / i; s += t; }
  let y = 1 + s;
  for (let i = abs(k); i > 0; i--) y *= k > 0 ? 2 : .5;
  return y;
}
function tanh(x: number): number {
  if (abs(x) > 20) return x > 0 ? 1 : -1;
  if (abs(x) > .5) { const e = exp(2 * abs(x)), y = 1 - 2 / (e + 1); return x > 0 ? y : -y; }
  // Near 0 the line above would lose digits.
  const q = x * x;
  let a = x, s = x, b = 1, c = 1;
  for (let i = 1; i < 9; i++) { b *= q / ((2 * i - 1) * 2 * i); c += b; a *= q / (2 * i * (2 * i + 1)); s += a; }
  return s / c;
}
/** Halves or doubles its way to near 1, so it is meant for ordinary numbers, not 1e-300. */
function log(x: number): number {
  if (!(x > 0)) return x === 0 ? -Infinity : NaN;
  if (x === Infinity) return x;
  let k = 0;
  while (x > 1.4142135623730951) { x /= 2; k++; }
  while (x < .7071067811865476) { x *= 2; k--; }
  const z = (x - 1) / (x + 1), q = z * z;
  let t = z, s = 0;
  for (let i = 3; i < 27; i += 2) { t *= q; s += t / i; }
  return k * LN2_HI + (2 * (z + s) + k * LN2_LO);
}
function atan(x: number): number {
  if (x !== x) return x;
  if (x < 0) return -atan(-x);
  if (x > 1) return PI / 2 - atan(1 / x);
  // Halving the angle twice brings it below pi/16.
  let y = x;
  for (let i = 0; i < 2; i++) y /= 1 + sqrt(1 + y * y);
  const q = y * y;
  let t = y, s = 0;
  for (let i = 3; i < 25; i += 2) { t *= -q; s += t / i; }
  return 4 * (y + s);
}
function atan2(y: number, x: number): number {
  if (x > 0) return atan(y / x);
  if (x < 0) return y >= 0 ? atan(y / x) + PI : atan(y / x) - PI;
  return y > 0 ? PI / 2 : y < 0 ? -PI / 2 : x === 0 && y === 0 ? 0 : NaN;
}
function hypot(a: number, b: number, c = 0): number { return sqrt(a * a + b * b + c * c); }

const { min, max, sign, trunc, ceil, imul } = globalThis.Math;
/** Only what is safe. Anything missing here is missing on purpose: add an exact version first. */
const exact = { PI, abs, floor, round, sqrt, min, max, sign, trunc, ceil, imul, sin, cos, exp, tanh, log, atan, atan2, hypot };
export { exact as Math };
