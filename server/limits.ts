/** Per player. `robots`: how many can be on the leaderboard at once. `near`: an opponent is drawn from this many of the nearest by Elo.
 * `garage`: how many the garage holds. `practicePerDay` is for agents that connect over /mcp. */
export const LIMITS = { robots: 5, fightsPerDay: 200, fightGapMs: 3000, near: 6, garage: 40, practicePerDay: 1000 };
/**
 * The fights the server runs by itself. `margin`: a rating is settled once its typical error is this small, or after `most`
 * fights that count. `glitches`: a robot whose fights broke the physics this often gets no more. `versionsPerDay`: how many new builds or trainings of a player get them in a day. `busy`: the share of one
 * processor core they may use. `upset`: one won against this much more Elo is shown to everyone, if the ratings are sure
 * enough to call it one.
 */
export const RATING = { margin: 40, most: 200, glitches: 50, versionsPerDay: 20, busy: 1 / 3, upset: 200 };
