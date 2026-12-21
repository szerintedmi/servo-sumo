import { h } from './dom.ts';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };

/** Live score line for one lesson: faint dots are single rounds, the line is their running average. */
export class ScoreChart {
  readonly el: HTMLElement;
  private plot = svg('svg', { role: 'img', 'aria-label': 'Score per training round' }) as SVGSVGElement;
  private tip = h('p', { class: 'readout' }, 'Scores appear here once training starts.');
  private raw: number[] = []; private avg: number[] = [];
  private hover: number | null = null;
  private watch = new ResizeObserver(() => this.draw());
  constructor() {
    this.el = h('figure', { class: 'chart' }, this.plot, this.tip);
    this.watch.observe(this.el);
    this.plot.addEventListener('pointermove', e => {
      const n = this.raw.length; if (!n) return;
      const r = this.plot.getBoundingClientRect(), f = (e.clientX - r.left - L) / (r.width - L - 10);
      this.hover = Math.max(0, Math.min(n - 1, Math.round(f * (Math.max(n, MIN) - 1)))); this.draw();
    });
    this.plot.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
  }
  clear() { this.raw = []; this.avg = []; this.hover = null; this.draw(); }
  push(score: number, smooth: number) { this.raw.push(score); this.avg.push(smooth); this.draw(); }
  dispose() { this.watch.disconnect(); }
  private draw() {
    const W = this.el.clientWidth || 300, n = this.raw.length;
    this.plot.setAttribute('viewBox', `0 0 ${W} ${H}`); this.plot.replaceChildren();
    if (!n) { this.tip.textContent = 'Scores appear here once training starts.'; this.plot.append(svg('line', { x1: L, x2: W - 10, y1: H - B, y2: H - B, class: 'axis' })); return; }
    // A few wild rounds shouldn't flatten the rest of the line.
    const s = [...this.raw].sort((a, b) => a - b), lo0 = Math.min(s[Math.floor(n * .03)], ...this.avg), hi0 = Math.max(s[Math.ceil(n * .97) - 1], ...this.avg);
    const pad = Math.max(.5, (hi0 - lo0) * .12), lo = lo0 - pad, hi = hi0 + pad, span = Math.max(n, MIN) - 1;
    const x = (i: number) => L + (i / span) * (W - L - 10), y = (v: number) => 8 + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (H - B - 8);
    const step = nice((hi - lo) / 3);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const t = svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }); t.textContent = String(+v.toFixed(2));
      this.plot.append(svg('line', { x1: L, x2: W - 10, y1: y(v), y2: y(v), class: 'grid' }), t);
    }
    for (const [i, anchor] of [[0, 'start'], [span, 'end']] as const) { const t = svg('text', { x: x(i), y: H - 4, 'text-anchor': anchor }); t.textContent = i ? String(i + 1) : 'Round 1'; this.plot.append(t); }
    this.raw.forEach((v, i) => this.plot.append(svg('circle', { cx: x(i), cy: y(v), r: n > 150 ? 1.2 : 2, class: 'raw' })));
    this.plot.append(svg('polyline', { points: this.avg.map((v, i) => `${x(i)},${y(v)}`).join(' '), class: 'avg' }));
    const at = this.hover ?? n - 1;
    if (this.hover !== null) this.plot.append(svg('line', { x1: x(at), x2: x(at), y1: 8, y2: H - B, class: 'cross' }));
    this.plot.append(svg('circle', { cx: x(at), cy: y(this.avg[at]), r: 4.5, class: 'dot' }));
    this.tip.textContent = `Round ${at + 1}: average ${this.avg[at].toFixed(1)}, this round ${this.raw[at].toFixed(1)}. Higher is better.`;
  }
}
const H = 170, L = 38, B = 22, MIN = 12;
function nice(x: number) { const p = 10 ** Math.floor(Math.log10(x)), f = x / p; return p * (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10); }
