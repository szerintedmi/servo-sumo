export const START_ELO = 1000;
const K_NEW = 48, K = 24, NEW_MATCHES = 10;

export function expectedScore(a: number, b: number): number { return 1 / (1 + 10 ** ((b - a) / 400)); }

/** New ratings after one match. `score` is A's result: 1 win, 0.5 draw, 0 loss. Zero-sum once both are established. */
export function updateElo(a: { elo: number; matches: number }, b: { elo: number; matches: number }, score: number): [number, number] {
  const d = score - expectedScore(a.elo, b.elo);
  const k = (n: number) => (n < NEW_MATCHES ? K_NEW : K);
  return [a.elo + k(a.matches) * d, b.elo - k(b.matches) * d];
}
