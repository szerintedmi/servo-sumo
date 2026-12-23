/** How a robot did against one other. */
export interface Rival { id: string; name: string; won: number; drawn: number; lost: number }
/** As the server sends them. `pairs`: places in `ids`, then the first one's wins, draws and losses. A pair comes once. */
export interface Results { ids: string[]; names: string[]; pairs: [number, number, number, number, number][] }
/** Everyone's results against everyone they met, by robot. */
export type Matchups = Map<string, Map<string, Rival>>;

export function matchups({ ids, names, pairs }: Results): Matchups {
  const all: Matchups = new Map(ids.map(id => [id, new Map()]));
  for (const [a, b, won, drawn, lost] of pairs) {
    all.get(ids[a])!.set(ids[b], { id: ids[b], name: names[b], won, drawn, lost });
    all.get(ids[b])!.set(ids[a], { id: ids[a], name: names[a], won: lost, drawn, lost: won });
  }
  return all;
}
type Score = Pick<Rival, 'won' | 'drawn' | 'lost'>;
/** The points a rival took: a loss is one, a draw half. */
const cost = (r: Score) => r.lost + r.drawn / 2, share = (r: Score) => cost(r) / (r.won + r.drawn + r.lost);
/** Sorts the rivals that took the most points first. */
export const hardest = (a: Score, b: Score) => cost(b) - cost(a) || share(b) - share(a);
/** The rival that cost a robot the most points. */
export function toughest(m: Matchups, id: string): Rival | null {
  return [...m.get(id)?.values() ?? []].filter(cost).sort(hardest)[0] ?? null;
}

/** The grid for agents. `results` is in the order of the robots: wins-losses-draws of this one against each, null for itself and those it has not met. */
export function grid(board: { id: string; name: string; rank: number | null }[], met: Matchups) {
  return { robots: board.map(a => ({ rank: a.rank, id: a.id, name: a.name, results: board.map(b => { const r = met.get(a.id)?.get(b.id); return r ? `${r.won}-${r.lost}-${r.drawn}` : null; }) })) };
}
/** One robot's results for agents, the toughest rivals first. */
export function headToHead({ robot, rivals }: { robot: { id: string; name: string }; rivals: (Rival & { elo: number })[] }) {
  return { id: robot.id, name: robot.name, rivals: [...rivals].sort(hardest).map(r => ({ id: r.id, name: r.name, elo: Math.round(r.elo), won: r.won, lost: r.lost, drawn: r.drawn })) };
}
