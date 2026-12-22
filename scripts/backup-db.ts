/** Copies the database while the server runs: bun scripts/backup-db.ts <to.db>. Written beside the target and renamed, so it is never half done. */
import { Database } from 'bun:sqlite';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const to = process.argv[2], from = join(process.env.DATA_DIR || 'data', 'servo-sumo.db');
if (!to) throw new Error('usage: bun scripts/backup-db.ts <to.db>');
if (!existsSync(from)) { console.log(`No database at ${from} yet.`); process.exit(0); }
rmSync(`${to}.tmp`, { force: true });
// Not read-only: a WAL database needs a side file that such a connection can't make.
const db = new Database(from, { readwrite: true, create: false });
try { db.run('PRAGMA busy_timeout = 5000'); db.run('VACUUM INTO ?', [`${to}.tmp`]); } finally { db.close(); }
renameSync(`${to}.tmp`, to);
console.log(`Backed up to ${to}`);
