import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Problem } from './commands.ts';

const PATIENCE = 5000, OLD = 2000;

/**
 * Lets one program at a time change the garage. Only for work without a pause in it, which takes milliseconds: waiting
 * blocks this program too.
 */
export class Lock {
  private file: string; private depth = 0;
  constructor(file: string) { this.file = file; }

  run<T>(work: () => T): T {
    if (!this.depth) this.take();
    this.depth++;
    try { return work(); } finally { if (!--this.depth) rmSync(this.file, { force: true }); }
  }
  private take() {
    for (const until = Date.now() + PATIENCE; ;) {
      try { writeFileSync(this.file, String(process.pid), { flag: 'wx' }); return; } catch (e) {
        // Windows answers EPERM while the file is being deleted.
        if (!['EEXIST', 'EPERM'].includes((e as NodeJS.ErrnoException).code!)) throw e;
        this.clear();
        if (Date.now() > until) throw new Problem(`Another program is using your garage. If none is running, delete ${this.file} and ${this.file}.old.`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 10);
    }
  }
  /** Left behind by a program that was killed. */
  private stale(): boolean {
    try {
      if (Date.now() - statSync(this.file).mtimeMs < OLD) return false;
      const pid = Number(readFileSync(this.file, 'utf8'));
      if (!pid) return true;
      try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; }
    } catch { return false; }
  }
  private clear() {
    if (!this.stale()) return;
    // One at a time, and looking again: otherwise two could find it stale, and the slower one delete the other's new lock.
    try { writeFileSync(`${this.file}.old`, '', { flag: 'wx' }); } catch { return; }
    try { if (this.stale()) rmSync(this.file, { force: true }); } finally { rmSync(`${this.file}.old`, { force: true }); }
  }
}
