import type { Drill } from '../core/training.ts';

/** A robot's brain as it was after some round, and the lesson it was in. */
export interface Snapshot { round: number; drill: Drill; theta: Float32Array }

/** Remembers brains across a session, thinning older ones evenly. The first and the newest are always there. */
export class Snapshots {
  list: Snapshot[] = [];
  private every = 1;
  private max: number;
  constructor(max = 60) { this.max = max; }
  get newest(): Snapshot | undefined { return this.list.at(-1); }

  add(round: number, drill: Drill, theta: ArrayLike<number>) {
    const last = this.newest;
    // The newest is only a placeholder until a later one arrives, unless it falls on the grid.
    if (last && (last.round === round || (this.list.length > 1 && last.round % this.every))) this.list.pop();
    this.list.push({ round, drill, theta: Float32Array.from(theta) });
    while (this.list.length > this.max) {
      this.every *= 2;
      this.list = this.list.filter((s, i, a) => i === 0 || i === a.length - 1 || s.round % this.every === 0);
    }
  }
  /** Makes sure that a round is there, also if it was thinned out. */
  put(s: Snapshot) {
    const i = this.list.findIndex(x => x.round >= s.round);
    this.list.splice(i < 0 ? this.list.length : i, this.list[i]?.round === s.round ? 1 : 0, s);
  }
  /** Forgets everything, for another brain. */
  restart() { this.list = []; this.every = 1; }
  /** Forgets everything after a round. */
  cut(round: number) { this.list = this.list.filter(s => s.round <= round); }
  /** Index of the snapshot closest to a round. */
  nearest(round: number): number {
    let best = 0;
    this.list.forEach((s, i) => { if (Math.abs(s.round - round) < Math.abs(this.list[best].round - round)) best = i; });
    return best;
  }
}
