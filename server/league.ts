import { RATING } from './limits.ts';
import type { Ranked } from './ranked.ts';

const IDLE = 60_000;

/** Runs fights in the background until every rating is settled, then waits for something to change. */
export class League {
  private stopped = false;
  private wake = () => {};
  /** Something changed before the loop got to wait for it. */
  private news = false;
  constructor(private ranked: Pick<Ranked, 'rate' | 'onChange'>, private idle = IDLE) {}

  async run() {
    this.ranked.onChange = () => { this.news = true; this.wake(); };
    while (!this.stopped) {
      const start = performance.now();
      let fought = false;
      this.news = false;
      try { fought = await this.ranked.rate(); } catch (e) { console.error('background fight failed', e); }
      // The rest between fights leaves the processor to others.
      if (fought) await Bun.sleep(Math.min(5000, (performance.now() - start) * (1 / RATING.busy - 1)));
      else if (!this.news && !this.stopped) await new Promise<void>(ok => { const t = setTimeout(ok, this.idle); this.wake = () => { clearTimeout(t); ok(); }; });
    }
  }
  stop() { this.stopped = true; this.wake(); }
}
