# Balance notes, 21 December 2026

Question: is "anything goes, first out of the ring loses" enough, and does it reward different kinds of robots?

**Short answer:** nearly. It needed an ending for stalemates. Part balance matters more than rules for variety.

## The rule

Ten house robots, round robin, same trained brains, 1,800 fights each way:

| | Simple rule, 30 s, else a draw | Ring shrinks from 8 s, centre wins at 20 s |
|---|---:|---:|
| Draws | 13% | under 1% |
| Decided by a ring-out | 87% | 98% |
| Rock-paper-scissors loops (A beats B beats C beats A) | 7 | 12 |

Under the simple rule draws tended to rise as robots trained (6% at first, 13% after six rounds), because not losing is
easier to learn than winning. After retraining under the final rules and parts: 2% draws, 94% ring-outs, median 9.6 s,
no physics glitches. Loop counts swing between 0 and 13 from one training round to the next, so don't read much into one.

## The parts

- **Legs started behind.** Random builds on wheels won 69% against the house robots, builds on legs 41% (4 and 3 builds).
  Turning was the hard part to learn. Brains now get "stride times direction" as an input, and untrained legs and spines
  start with a clumsy walk.
- **Grip is the main lever.** Feet 1.5, bellies 1.1, wheels 0.6 / 0.8 / 0.95 by size. Small wheels had been cheapest,
  lowest and as grippy as the rest.
- **Costs:** legs and spine segments down, wheels and wedges up.

Random builds with the final parts (20 builds, about 33 rounds of training each): wheels average 53%, wheels and legs 47%,
legs 38%. The best of each kind reach 72%, 59% and 70%. These groups are small (6, 2 and 10), so treat the averages as a hint.

## Where it stands

| Robot | Wins | Elo |
|---|---:|---:|
| Dozer (4 small wheels, wedge) | 90% | 1403 |
| Centaur (legs and wheels) | 69% | 1177 |
| Tosser (4 wheels, flipper) | 65% | 1141 |
| Crab (4 legs) | 57% | 1064 |
| Brick (heavy) | 56% | 987 |
| Whirly (spinner) | 51% | 1006 |
| Spider (6 legs) | 34% | 892 |
| Zippy (2 big wheels) | 33% | 871 |
| Bulldog (2 legs, flipper) | 25% | 844 |
| Noodle (snake) | 19% | 650 |

**Dozer is on top but beatable.** After 14 rounds against Dozer alone (40 test fights each), Zippy went from 3% to 75% and
Centaur from 20% to 53%. New builds starting from nothing reached 46% (small four-wheeler on medium tyres) and 40% (four
legs and a flipper). Six of the other house robots stayed at 28% or less. So training for an opponent pays off, for some bodies.

## Watch next

- Dozer is still too strong for the all-round field. More training for the others may be enough; if not, raise the
  price of a fourth wheel.
- Snakes are for show. They need a better way to push.
- Weight seems to help: builds with a weight average 55%, all builds 41%. A lower mass limit is the simple fix.
- Results depend on training luck. One seed per robot was used.
