import type { Drill } from '../core/training.ts';
import { h } from './dom.ts';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
const LESSON: Record<Drill, string> = { move: 'Move', push: 'Push', spar: 'Spar' };
/** Left and right space around the plot. The timeline slider in style.css uses the same numbers. */
const H = 130, L = 38, R = 11, B = 22, TOP = 20;

/** From this many scores on, a lesson's average is worth drawing. */
const SETTLED = 5;

/** `round`: the brain that got the score, by the rounds behind it. `error`: standard error of the average. */
interface Point { round: number; score: number; avg: number; error: number; settled: boolean; drill: Drill; lesson: number }

/** Score over the whole session: faint dots are single rounds, the line is their running average within a lesson, and the band how far off that may be. */
export class ScoreChart {
  readonly el: HTMLElement;
  private plot = svg('svg', { role: 'img', 'aria-label': 'Score per training round' }) as SVGSVGElement;
  private tip = h('p', { class: 'readout' });
  private pts: Point[] = [];
  private lesson = 0; private first: number;
  private marks: number[] = []; private at: number | null = null; private kept: number | null = null;
  private hover: number | null = null;
  private watch = new ResizeObserver(() => this.draw());
  /** `first` is the number of rounds the robot had behind it when the page opened. */
  constructor(first: number) {
    this.first = first;
    this.el = h('figure', { class: 'chart' }, this.plot, this.tip);
    this.watch.observe(this.el);
    this.plot.addEventListener('pointermove', e => {
      const n = this.pts.length; if (!n) return;
      const r = this.plot.getBoundingClientRect(), f = (e.clientX - r.left - L) / (r.width - L - R);
      const round = this.first + f * (this.end() - this.first);
      this.hover = this.pts.reduce((b, p, i) => (Math.abs(p.round - round) < Math.abs(this.pts[b].round - round) ? i : b), 0); this.draw();
    });
    this.plot.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
  }
  /** Lessons are scored differently, so each gets its own line. */
  startLesson() { this.lesson++; }
  push(round: number, drill: Drill, score: number, avg: { value: number; error: number }) {
    const settled = this.pts.filter(p => p.lesson === this.lesson).length + 1 >= SETTLED;
    this.pts.push({ round, drill, score, avg: avg.value, error: avg.error, settled, lesson: this.lesson });
  }
  /** Goes back to the brain of a round, which will get a new score if training goes on from there. */
  cut(round: number) { this.pts = this.pts.filter(p => p.round < round); this.hover = null; }
  /** For another brain, which has nothing to do with the scores so far. */
  restart(first: number) { this.first = first; this.pts = []; this.hover = null; }
  /** Rounds that can be played back, the one being watched if it isn't the current one, and the one that was kept if it isn't the newest. */
  show(marks: number[], at: number | null, kept: number | null) { this.marks = marks; this.at = at; this.kept = kept; this.draw(); }
  private end() { return Math.max(this.marks.at(-1) ?? 0, this.pts.at(-1)?.round ?? 0, this.first + 1); }
  dispose() { this.watch.disconnect(); }

  private draw() {
    if (document.hidden) return;
    const W = this.el.clientWidth || 300, n = this.pts.length;
    this.plot.setAttribute('viewBox', `0 0 ${W} ${H}`); this.plot.replaceChildren();
    if (!n) { this.tip.textContent = 'Scores appear here once training starts.'; this.plot.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'axis' })); return; }
    // A few wild rounds shouldn't flatten the rest of the line.
    const s = this.pts.map(p => p.score).sort((a, b) => a - b), avgs = this.pts.filter(p => p.settled).map(p => p.avg);
    const lo0 = avgs.reduce((a, b) => Math.min(a, b), s[Math.floor(n * .03)]), hi0 = avgs.reduce((a, b) => Math.max(a, b), s[Math.ceil(n * .97) - 1]);
    const pad = Math.max(.5, (hi0 - lo0) * .12), lo = lo0 - pad, hi = hi0 + pad, end = this.end();
    const x = (round: number) => L + (round - this.first) / Math.max(1, end - this.first) * (W - L - R);
    const y = (v: number) => TOP + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (H - B - TOP);
    const text = (t: string, px: number, py: number, anchor: string, cls = '') => { const e = svg('text', { x: px, y: py, 'text-anchor': anchor, class: cls }); e.textContent = t; this.plot.append(e); };
    const step = nice((hi - lo) / 3);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) { this.plot.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' })); text(String(+v.toFixed(2)), L - 6, y(v) + 4, 'end'); }
    text(`Round ${this.first}`, L, H - 5, 'start'); text(String(end), W - R, H - 5, 'end');
    this.plot.append(svg('path', { d: this.marks.map(m => `M${x(m).toFixed(1)} ${H - B}v5`).join(''), class: 'marks' }));
    this.plot.append(svg('path', { d: this.pts.map(p => `M${x(p.round).toFixed(1)} ${y(p.score).toFixed(1)}h0`).join(''), class: 'raw' }));
    let labelled = -Infinity;
    for (let i = 0; i < n;) {
      let j = i; while (j < n && this.pts[j].lesson === this.pts[i].lesson) j++;
      const part = this.pts.slice(i, j), from = x(part[0].round), line = part.filter(p => p.settled);
      if (i) this.plot.append(svg('line', { x1: from, x2: from, y1: 4, y2: H - B, class: 'cross' }));
      if (from > labelled) { text(LESSON[part[0].drill], from + 5, 14, 'start', 'lesson'); labelled = from + 44; }
      const edge = (p: Point, side: number) => `${x(p.round).toFixed(1)} ${y(p.avg + side * 2 * p.error).toFixed(1)}`;
      if (line.length > 1) this.plot.append(svg('path', { d: `M${[...line.map(p => edge(p, 1)), ...line.toReversed().map(p => edge(p, -1))].join('L')}Z`, class: 'band' }));
      this.plot.append(svg('path', { d: line.map((p, k) => `${k ? 'L' : 'M'}${x(p.round).toFixed(1)} ${y(p.avg).toFixed(1)}`).join(''), class: 'avg' }));
      i = j;
    }
    if (this.kept !== null) { this.plot.append(svg('line', { x1: x(this.kept), x2: x(this.kept), y1: 4, y2: H - B, class: 'kept' })); const left = x(this.kept) > W / 2; text('Kept', x(this.kept) + (left ? -5 : 5), H - B - 5, left ? 'end' : 'start', 'lesson'); }
    if (this.at !== null) this.plot.append(svg('line', { x1: x(this.at), x2: x(this.at), y1: 4, y2: H - B, class: 'watching' }));
    const p = this.pts[this.hover ?? n - 1];
    if (this.hover !== null) this.plot.append(svg('line', { x1: x(p.round), x2: x(p.round), y1: TOP, y2: H - B, class: 'cross' }));
    this.plot.append(svg('circle', { cx: x(p.round), cy: y(p.settled ? p.avg : p.score), r: 4.5, class: 'dot' }));
    this.tip.textContent = `Round ${p.round}: ${p.settled ? `average ${p.avg.toFixed(1)} ± ${(2 * p.error).toFixed(1)}, ` : ''}this round ${p.score.toFixed(1)}. Higher is better within one lesson.`;
  }
}
function nice(x: number) { const p = 10 ** Math.floor(Math.log10(x)), f = x / p; return p * (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10); }
