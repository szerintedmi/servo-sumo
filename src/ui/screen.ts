/** One page of the app. `dispose` must free physics worlds, workers and 3D resources. */
export interface Screen {
  el: HTMLElement;
  title: string;
  nav?: 'garage' | 'arena' | 'leaderboard';
  /** The address to show instead of the one that led here. */
  address?: string;
  dispose?(): void;
  /** Unsaved work: resolves false to stay on this page. */
  canLeave?(): Promise<boolean>;
  dirty?(): boolean;
}
export type Mount = (params: string[]) => Promise<Screen>;
export const go = (hash: string) => { location.hash = hash; };
