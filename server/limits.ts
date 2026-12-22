/** Per player. `robots`: how many can be on the leaderboard at once. `near`: an opponent is drawn from this many of the nearest by Elo.
 * `garage` and `practicePerDay` are for agents that connect over /mcp. */
export const LIMITS = { robots: 5, fightsPerDay: 200, fightGapMs: 3000, near: 6, garage: 20, practicePerDay: 1000 };
