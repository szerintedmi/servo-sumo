import { h } from './dom.ts';

/** Props that give an element a tooltip. Only for what a player can do without: the text is also its description for screen readers. */
export const tip = (text: string) => ({ 'data-tip': text, 'aria-description': text });

/** A small "i" that says more on hover, focus or tap. For what is worth knowing, but not every time. */
export const info = (label: string, text: string) => h('button', { type: 'button', class: 'info', 'aria-label': label, ...tip(text) }, 'i');

/**
 * One tooltip for the whole page, so redrawing a list never leaves one behind. Placed by hand, because Firefox has no anchor
 * positioning and Safari no interest invokers. Stays while the pointer is on it, and Escape closes it.
 */
export function startTips() {
  const box = h('div', { class: 'tip', role: 'tooltip', popover: 'manual' });
  let on: HTMLElement | null = null, timer = 0;
  document.body.append(box);
  const hide = () => { clearTimeout(timer); on = null; if (box.matches(':popover-open')) box.hidePopover(); };
  function show(el: HTMLElement) {
    clearTimeout(timer);
    if (el === on || !el.isConnected) return;
    hide(); on = el; box.textContent = el.dataset.tip!;
    // The newest popover is on top, also of an open dialog.
    box.showPopover();
    const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(innerWidth - b.width - 8, a.left + (a.width - b.width) / 2))}px`;
    box.style.top = `${a.top - b.height - 6 < 8 ? a.bottom + 6 : a.top - b.height - 6}px`;
  }
  const of = (e: Event) => (e.target as Element | null)?.closest?.<HTMLElement>('[data-tip]') ?? null;
  document.addEventListener('pointerover', e => {
    if (e.target === box) { clearTimeout(timer); return; }
    const el = of(e);
    clearTimeout(timer);
    if (el && el !== on) timer = window.setTimeout(() => show(el), on || e.pointerType !== 'mouse' ? 0 : 250);
    else if (!el && on) timer = window.setTimeout(hide, 120);
  });
  document.addEventListener('focusin', e => { const el = of(e); if (el?.matches(':focus-visible')) show(el); else if (!el) hide(); });
  document.addEventListener('focusout', hide);
  // A tap has nothing else to show it with, unless it already does something.
  document.addEventListener('click', e => { const el = of(e); if (el && (el.matches('.info') || !el.closest('a, button, label, summary'))) show(el); else hide(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && on) hide(); });
  addEventListener('scroll', hide, { capture: true, passive: true });
  addEventListener('hashchange', hide);
}
