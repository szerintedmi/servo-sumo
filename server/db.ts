import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Applied in order, once each. Never edit one that has been deployed: add another. */
const MIGRATIONS = [`
CREATE TABLE players (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
-- Only the provider's own id for the person. No email address, no picture.
CREATE TABLE identities (
  provider TEXT NOT NULL, subject TEXT NOT NULL, player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)) STRICT;
CREATE INDEX identities_player ON identities(player_id);
-- The cookie's hash, so a leaked database can't be used to sign in.
CREATE TABLE sessions (hash TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL) STRICT;
CREATE INDEX sessions_player ON sessions(player_id);
-- player_id is null for built-in robots. ready: its current version may fight under the current game.
CREATE TABLE robots (
  id TEXT PRIMARY KEY, player_id TEXT REFERENCES players(id) ON DELETE CASCADE, name TEXT NOT NULL, version_id TEXT NOT NULL,
  elo REAL NOT NULL, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0, matches INTEGER NOT NULL DEFAULT 0,
  ready INTEGER NOT NULL DEFAULT 1, retired INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;
CREATE INDEX robots_player ON robots(player_id);
CREATE INDEX robots_elo ON robots(elo) WHERE ready = 1 AND retired = 0;
-- A design with its brain. Never changed, so old fights can still be shown.
CREATE TABLE versions (id TEXT PRIMARY KEY, robot_id TEXT NOT NULL REFERENCES robots(id) ON DELETE CASCADE, design TEXT NOT NULL, brain TEXT NOT NULL, game TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE INDEX versions_robot ON versions(robot_id);
-- Names are copied in, so results read the same after a rename. player_id: who asked for the fight.
CREATE TABLE fights (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, game TEXT NOT NULL, seed INTEGER NOT NULL, player_id TEXT,
  a_robot TEXT NOT NULL, a_version TEXT NOT NULL, a_name TEXT NOT NULL, a_before REAL NOT NULL, a_after REAL NOT NULL,
  b_robot TEXT NOT NULL, b_version TEXT NOT NULL, b_name TEXT NOT NULL, b_before REAL NOT NULL, b_after REAL NOT NULL,
  winner INTEGER, reason TEXT NOT NULL, time REAL NOT NULL) STRICT;
CREATE INDEX fights_at ON fights(at);
CREATE INDEX fights_a ON fights(a_robot, at);
CREATE INDEX fights_b ON fights(b_robot, at);
CREATE INDEX fights_player ON fights(player_id, at);
`, `
-- One leaderboard: a robot now enters by fighting, and source is its id in the player's garage. Older entries can't be
-- matched to a garage robot, so the leaderboard starts over. Accounts stay.
DELETE FROM fights;
DELETE FROM robots;
ALTER TABLE robots ADD COLUMN source TEXT;
CREATE INDEX robots_source ON robots(player_id, source);
`, `
-- One entry per player and garage robot. A row without a source is kept only for the fights it was in.
UPDATE robots SET source = NULL, retired = 1 WHERE source IS NOT NULL AND EXISTS (
  SELECT 1 FROM robots o WHERE o.player_id = robots.player_id AND o.source = robots.source
    AND (o.retired, o.created_at, o.rowid) < (robots.retired, robots.created_at, robots.rowid));
DROP INDEX robots_source;
CREATE UNIQUE INDEX robots_source ON robots(player_id, source);
`, `
-- 1: the key of a player's agent, sent as a bearer token. 0: a browser's cookie.
ALTER TABLE sessions ADD COLUMN agent INTEGER NOT NULL DEFAULT 0;
`, `
-- Ratings are now fitted to all fights of a robot's current version. margin: the typical error of elo. prior, spread: what
-- was believed before that version fought, and how far off it may be. settled: needs no more fights for now.
ALTER TABLE robots ADD COLUMN margin REAL NOT NULL DEFAULT 300;
ALTER TABLE robots ADD COLUMN prior REAL NOT NULL DEFAULT 1000;
ALTER TABLE robots ADD COLUMN spread REAL NOT NULL DEFAULT 300;
ALTER TABLE robots ADD COLUMN settled INTEGER NOT NULL DEFAULT 0;
-- 1: the server ran it only for the ratings, so it is left out of everyone's recent fights.
ALTER TABLE fights ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
CREATE INDEX fights_shown ON fights(at) WHERE quiet = 0;
CREATE INDEX fights_a_version ON fights(a_version, at);
CREATE INDEX fights_b_version ON fights(b_version, at);
CREATE INDEX versions_robot_at ON versions(robot_id, created_at);
DROP INDEX versions_robot;
-- The record is the current version's too.
UPDATE robots SET
  wins = (SELECT count(*) FROM fights WHERE reason != 'glitch' AND (a_version = version_id AND winner = 0 OR b_version = version_id AND winner = 1)),
  losses = (SELECT count(*) FROM fights WHERE reason != 'glitch' AND (a_version = version_id AND winner = 1 OR b_version = version_id AND winner = 0)),
  draws = (SELECT count(*) FROM fights WHERE reason != 'glitch' AND winner IS NULL AND (a_version = version_id OR b_version = version_id));
UPDATE robots SET matches = wins + losses + draws;
`, `
-- Apps that may act for a player at /mcp. Tokens are kept as hashes. previous: the refresh token before this one.
CREATE TABLE apps (
  id TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, client TEXT NOT NULL, name TEXT NOT NULL, host TEXT NOT NULL,
  access TEXT NOT NULL UNIQUE, access_until INTEGER NOT NULL, refresh TEXT NOT NULL UNIQUE, previous TEXT, created_at INTEGER NOT NULL, refreshed_at INTEGER NOT NULL) STRICT;
CREATE INDEX apps_player ON apps(player_id);
CREATE INDEX apps_previous ON apps(previous);
-- Robots that a player's agent builds. id is the robot's source in the ranking.
CREATE TABLE garage (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE, id TEXT NOT NULL, name TEXT NOT NULL, design TEXT NOT NULL, brain TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (player_id, id)) STRICT;
-- The training a player's agent asked for last. Their own computer does it. token: lets a computer do it, and nothing else. saved: rounds that are in the garage.
CREATE TABLE trainings (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE, seen_at INTEGER NOT NULL, id TEXT NOT NULL, robot TEXT NOT NULL, course TEXT NOT NULL, lesson TEXT NOT NULL,
  "of" INTEGER NOT NULL, round INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0, drill TEXT NOT NULL, score REAL, average REAL, seconds INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL, error TEXT, runner TEXT, beat_at INTEGER NOT NULL) STRICT;
`, `
-- The garage is now the player's only one: browsers keep a copy. rev: new with every change, so a copy can tell that it is out of date.
-- brain can be the JSON null: a robot from the website that was never trained.
ALTER TABLE garage ADD COLUMN rev TEXT NOT NULL DEFAULT '';
UPDATE garage SET rev = lower(hex(randomblob(16)));
`, `
-- Counted before every fight in the background.
CREATE INDEX fights_glitch ON fights(game, a_version, b_version) WHERE reason = 'glitch';
`, `
-- Which brain a training kept in the end, and why, in words.
ALTER TABLE trainings ADD COLUMN result TEXT;
`, `
-- When it was asked to stop. It then has a little time to finish its round and check what it learned.
ALTER TABLE trainings ADD COLUMN stopped_at INTEGER NOT NULL DEFAULT 0;
`, `
-- 1: whoever trains knows how to finish up when asked to stop. Pages and commands from before that don't.
ALTER TABLE trainings ADD COLUMN finishes INTEGER NOT NULL DEFAULT 0;
`];

export function openDb(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  // Waits out a backup's brief locks. WAL without a sync per commit: a crash loses nothing, a power cut at most the last fights.
  for (const p of ['busy_timeout = 5000', 'journal_mode = WAL', 'synchronous = NORMAL', 'foreign_keys = ON']) db.run(`PRAGMA ${p}`);
  const { user_version: from } = db.query('PRAGMA user_version').get() as { user_version: number };
  if (from > MIGRATIONS.length) throw new Error(`The database is from a newer release (schema ${from}, this one knows ${MIGRATIONS.length}).`);
  for (let i = from; i < MIGRATIONS.length; i++) db.transaction(() => { db.run(MIGRATIONS[i]); db.run(`PRAGMA user_version = ${i + 1}`); })();
  return db;
}
