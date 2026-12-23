/** Line icons on a 24 by 24 grid. They sit next to a label or inside a named control, so they are hidden from screen readers. */
const PATHS = {
  build: '<path d="M14.5 6.5a4.5 4.5 0 0 1 5.6-4.3l-2.9 2.9 1.7 1.7 2.9-2.9a4.5 4.5 0 0 1-6 5.4L7 18.1a2.2 2.2 0 1 1-3.1-3.1l8.8-8.8" transform="translate(-.6 1.6)"/>',
  garage: '<path d="M3 20V9l9-5 9 5v11M7 20v-8h10v8M7 16h10"/>',
  train: '<path d="M4 9v6M7 6.5v11M17 6.5v11M20 9v6M7 12h10"/>',
  fight: '<path d="M4 4l11 11M20 4L9 15M4 16l4 4M20 16l-4 4M6.500 17.500l3-3M17.500 17.500l-3-3"/>',
  trophy: '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 5H4c0 3 1 5 3.400 5M17 5h3c0 3-1 5-3.400 5M12 14v4M8 20h8"/>',
  dots: '<g fill="currentColor" stroke="none"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></g>',
  check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  next: '<path d="M5 12h13M13 6l6 6-6 6"/>',
  play: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>',
  stop: '<path d="M7 7h10v10H7z" fill="currentColor"/>',
  undo: '<path d="M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10H9"/>',
  repeat: '<path d="M4 11a8 8 0 0 1 14-4.500M20 13a8 8 0 0 1-14 4.500M18 3v4h-4M6 21v-4h4"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  move: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
  push: '<path d="M12 6h8v12h-8zM12 6l8 12M2 12h7M6 8.500L9.500 12 6 15.500"/>',
  auto: '<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.300h16M4 14.700h16M9.300 4v16M14.700 4v16"/>',
  out: '<path d="M14 4.500A8 8 0 1 0 14 19.500M10 12h11M17.500 8.500L21 12l-3.500 3.500"/>',
  shrink: '<circle cx="12" cy="12" r="3.500"/><path d="M4 4l4 4M20 4l-4 4M4 20l4-4M20 20l-4-4"/>',
  clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>',
  crack: '<path d="M13 3l-5 8h4l-3 10 8-12h-4.500L17 3z"/>',
} as const;
export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const e = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  e.setAttribute('viewBox', '0 0 24 24'); e.setAttribute('class', 'icon'); e.setAttribute('aria-hidden', 'true');
  e.innerHTML = PATHS[name];
  return e;
}
