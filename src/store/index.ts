import { IdbStore } from './idb.ts';
import type { RobotStore } from './types.ts';

export type * from './types.ts';
/** The one place that decides where robots live. */
export const store: RobotStore = new IdbStore();
