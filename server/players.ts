import type { Database } from 'bun:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { moveTraining, revokeTraining } from './garage.ts';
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
  exists(id: string): boolean { return !!this.db.query('SELECT 1 FROM players WHERE id = ?').get(id); }
  rename(id: string, name: string) { this.db.query('UPDATE players SET name = ? WHERE id = ?').run(name, id); }
  /** Empty until someone who signed in without playing first has chosen one. */
  name(id: string): string { return (this.db.query('SELECT name FROM players WHERE id = ?').get(id) as { name: string }).name; }
  linked(id: string): ProviderId[] { return (this.db.query('SELECT DISTINCT provider FROM identities WHERE player_id = ? ORDER BY provider').all(id) as { provider: ProviderId }[]).map(r => r.provider); }

  /** Returns the secret for the cookie, or the key for an agent. A player has one agent key, so a new one replaces it. */
  signIn(player: string, agent = false): string {
    const t = randomBytes(32).toString('base64url');
    if (agent) {
      // The agent with the old key may know the code for training, which would outlive the key.
      if (this.db.query('DELETE FROM sessions WHERE player_id = ? AND agent = 1').run(player).changes) revokeTraining(this.db, player);
      // Something allowed before this key was made must not replace it.
      this.dropCodes(player);
    }
    this.db.query('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    this.db.query('INSERT INTO sessions (hash, player_id, expires_at, agent) VALUES (?, ?, ?, ?)').run(hash(t), player, Date.now() + SESSION_DAYS * DAY, +agent);
    return t;
  }
  /** Codes on their way from the player's browser to the agent kit. Lost in a restart, which costs one more click. */
  private codes = new Map<string, { player: string; challenge: string; until: number }>();
  private dropCodes(player: string) { for (const [k, c] of this.codes) if (c.player === player || c.until < Date.now()) this.codes.delete(k); }
  /** The player lets a program on their computer have their agent key. It can fetch it once, within a minute. */
  allow(player: string, challenge: string): string {
    this.dropCodes(player);
    const code = randomBytes(32).toString('base64url');
    this.codes.set(hash(code), { player, challenge, until: Date.now() + 60_000 });
    return code;
  }
  /** Only the program that asked knows the verifier behind the challenge. One try per code. */
  redeem(code: string, verifier: string): { player: Player; key: string } | null {
    const c = this.codes.get(hash(code));
    this.codes.delete(hash(code));
    if (!c || c.until < Date.now() || createHash('sha256').update(verifier).digest('base64url') !== c.challenge) return null;
    // Deleted meanwhile, or merged into another account.
    const player = this.db.query('SELECT id, name FROM players WHERE id = ?').get(c.player) as Player | null;
    return player && { player, key: this.signIn(player.id, true) };
  }
  signOut(t: string) { this.db.query('DELETE FROM sessions WHERE hash = ?').run(hash(t)); }
  /** A cookie is no agent key and the other way round: agents may do less. */
  who(t: string | undefined, agent = false): Player | null {
    return t ? this.db.query('SELECT p.id, p.name FROM sessions s JOIN players p ON p.id = s.player_id WHERE s.hash = ? AND s.expires_at > ? AND s.agent = ?').get(hash(t), Date.now(), +agent) as Player | null : null;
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
          // A player has one agent key. If both have one, the newer stays, as it would have replaced the other.
          const dropped = this.db.query(`DELETE FROM sessions WHERE agent = 1 AND player_id IN (?1, ?2) AND rowid NOT IN (
            SELECT rowid FROM sessions WHERE agent = 1 AND player_id IN (?1, ?2) ORDER BY expires_at DESC, rowid DESC LIMIT 1)`).run(known.player_id, guest.id).changes;
          this.db.query('UPDATE sessions SET player_id = ? WHERE player_id = ? AND agent = 1').run(known.player_id, guest.id);
          this.db.query('UPDATE apps SET player_id = ? WHERE player_id = ?').run(known.player_id, guest.id);
          // Of a robot that both have, the account's copy goes on.
          this.db.query('UPDATE OR IGNORE garage SET player_id = ? WHERE player_id = ?').run(known.player_id, guest.id);
          moveTraining(this.db, guest.id, known.player_id);
          if (dropped) revokeTraining(this.db, known.player_id);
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
