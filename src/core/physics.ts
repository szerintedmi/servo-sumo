import loadMujoco from '@mujoco/mujoco';

export type Mujoco = Awaited<ReturnType<typeof loadMujoco>>;
let loading: Promise<Mujoco> | null = null;
/** One physics engine per thread. */
export function loadPhysics(): Promise<Mujoco> { return (loading ??= loadMujoco()); }
