/** Per player. `robots`: how many can be on the leaderboard at once. `near`: an opponent is drawn from this many of the nearest by Elo.
 * `garage`: how many the garage holds. `practicePerDay` is for agents that connect over /mcp. */
export const LIMITS = { robots: 5, fightsPerDay: 200, fightGapMs: 3000, near: 6, garage: 40, practicePerDay: 1000 };
/**
 * The fights the server runs by itself. `margin`: a rating is settled once its typical error is this small, or after `most`
 * fights that count, and it has met everyone who is settled. `each`: so many times each, or fewer once that would take a
 * robot more than `meetings` fights in all. `direct`: neighbours in the ranking that are still too close to tell apart fight each other up to
 * this often, until their ratings are `apart` typical errors of the difference away from each other. One is enough
 * for a rank of their own, but stopping there would often keep an order that was only luck. `glitches`: a robot whose fights broke the physics this often gets no more.
 * `pairGlitches`: after so many between the same two, they meet no more. `versionsPerDay`: how many new builds or
 * trainings of a player get them in a day. `busy`: the share of one processor core they may use. `upset`: one won against this much more Elo is shown to everyone, if the ratings are sure
 * enough to call it one.
 */
export const RATING = { margin: 25, most: 600, each: 10, meetings: 400, direct: 200, apart: 2, glitches: 50, pairGlitches: 25, versionsPerDay: 20, busy: 1 / 3, upset: 200 };
