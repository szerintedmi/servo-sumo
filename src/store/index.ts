import { online } from '../ui/online.ts';
import { loadHouse } from './house-robots.ts';
import { IdbLocal } from './idb.ts';
import { SyncedStore } from './sync.ts';
import type { RobotStore } from './types.ts';

export * from './types.ts';
/** The one place that decides where robots live. */
export const store: RobotStore = new SyncedStore(new IdbLocal(), online.garage, loadHouse());
