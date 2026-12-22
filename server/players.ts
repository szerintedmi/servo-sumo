import type { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { LIMITS } from './limits.ts';
import type { ProviderId } from './oauth.ts';

export interface Player { id: string; name: string }
export const SESSION_DAYS = 400; // The longest browsers keep a cookie.
const DAY = 86_400_000, hash = (t: string) => createHash('sha256').update(t).digest('hex');

export class Players {
  constructor(private db: Database) {}

  create(name: string): Player {
    const p = { id: randomUUID(), name };
    this.db.query('INSERT INTO players (id, name, created_at) VALUES (?, ?, ?)').run(p.id, name, Date.now());
    return p;
  }
  rename(id: string, name: string) { this.db.query('UPDATE players SET name = ? WHERE id = ?').run(name, id); }
  /** Empty until someone who signed in without playing first has chosen one. */
  name(id: string): string { return (this.db.query('SELECT name FROM players WHERE id = ?').get(id) as { name: string }).name; }
  linked(id: string): ProviderId[] { return (this.db.query('SELECT DISTINCT provider FROM identities WHERE player_id = ? ORDER BY provider').all(id) as { provider: ProviderId }[]).map(r => r.provider); }

  /** Returns the secret for the cookie. */
  signIn(player: string): string {
    const t = randomBytes(32).toString('base64url');
    this.db.query('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    this.db.query('INSERT INTO sessions (hash, player_id, expires_at) VALUES (?, ?, ?)').run(hash(t), player, Date.now() + SESSION_DAYS * DAY);
    return t;
  }
  signOut(t: string) { this.db.query('DELETE FROM sessions WHERE hash = ?').run(hash(t)); }
  who(t: string | undefined): Player | null {
    return t ? this.db.query('SELECT p.id, p.name FROM sessions s JOIN players p ON p.id = s.player_id WHERE s.hash = ? AND s.expires_at > ?').get(hash(t), Date.now()) as Player | null : null;
  }

  /**
   * Someone proved who they are at a provider. Known: that account, and a guest's robots come along. New: a guest's
   * account becomes theirs, anyone else gets a fresh one, which has no name until they choose it.
   */
  arrive(provider: ProviderId, subject: string, now: Player | null): string {
    // One with its own sign-in belongs to somebody, so it is neither folded in nor given a second one.
    const guest = now && !this.linked(now.id).length ? now : null;
    return this.db.transaction(() => {
      const known = this.db.query('SELECT player_id FROM identities WHERE provider = ? AND subject = ?').get(provider, subject) as { player_id: string } | null;
      if (known) {
        if (guest && guest.id !== known.player_id) {
          this.makeRoom(known.player_id, guest.id);
          this.db.query('UPDATE robots SET player_id = ? WHERE player_id = ?').run(known.player_id, guest.id);
          this.db.query('UPDATE fights SET player_id = ? WHERE player_id = ?').run(known.player_id, guest.id);
          this.db.query('DELETE FROM players WHERE id = ?').run(guest.id);
        }
        return known.player_id;
      }
      const id = guest?.id ?? this.create('').id;
      this.db.query('INSERT INTO identities (provider, subject, player_id, created_at) VALUES (?, ?, ?, ?)').run(provider, subject, id, Date.now());
      return id;
    })();
  }
  /**
   * Makes a guest's robots fit into an account. For a garage robot that both have ranked, the account's entry goes on and
   * the guest's is kept only for its fights. Of the rest, the best stay on the leaderboard as far as there is room.
   */
  private makeRoom(account: string, guest: string) {
    this.db.query('UPDATE robots SET source = NULL, retired = 1 WHERE player_id = ? AND source IN (SELECT source FROM robots WHERE player_id = ?)').run(guest, account);
    const { n } = this.db.query('SELECT count(*) AS n FROM robots WHERE player_id = ? AND retired = 0').get(account) as { n: number };
    this.db.query(`UPDATE robots SET retired = 1 WHERE player_id = ?1 AND retired = 0
      AND id NOT IN (SELECT id FROM robots WHERE player_id = ?1 AND retired = 0 ORDER BY elo DESC, created_at LIMIT ?2)`).run(guest, Math.max(0, LIMITS.robots - n));
  }
  /** Removes the person and their robots. Results of past fights stay, without their id. */
  forget(id: string) {
    this.db.transaction(() => {
      this.db.query('UPDATE fights SET player_id = NULL WHERE player_id = ?').run(id);
      this.db.query('DELETE FROM players WHERE id = ?').run(id);
    })();
  }
}
