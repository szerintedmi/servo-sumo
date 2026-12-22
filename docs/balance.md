# Balance notes, 22 December 2026

The aim: simple rules, many kinds of robots, and no part that everyone must have.

## The idea

| Plan | Wins by | House robots |
|---|---|---|
| Push | Grip and weight | Dozer, Brick, Crab, Spider, Bully, Tank |
| Lift | Getting underneath | Shovel, Tosser, Centaur, Beetle |
| Break | Knocking parts off | Knocker, Boxer, Whirly, Twister, Mantis |

Leaving the ring is the only way to lose. The ring shrinks from 8 s and the robot nearer the centre wins at 20 s, because
without that 13% of fights were draws.

## Breakage

A hit counts for the force above 40 newtons, times how long it lasts. A part breaks once that adds up to its toughness.

- **Weapons have a damage bonus (12 to 15 times).** On force alone, shoving legs did more damage than hammers.
- With these numbers and the same brains, the three weapon robots broke the most, at about one part per fight each.

## Room for parts

Any part goes in any slot. A robot's own parts never collide in the physics, so `src/core/fit.ts` keeps them apart instead:

- A part that would clash moves outward on a bracket, up to 7 cm. Brackets are only for show: no weight, no contact.
- If that isn't enough, the workshop names the two parts and the robot can't fight. That blocked 39 of 216 random builds.
- Only parts at rest and turning wheels and spinners count. A swinging leg, hammer or flipper may still brush its own robot.

Overlapping never won fights: builds with overlaps won 37% and builds without 38%.

## What was tuned, and why

- **Wedge smaller and dearer.** The same robot won 82% with a large wedge, 70% with a medium one, 52% with a small one and
  36% with none.
- **Flipper stronger and cheaper, legs tougher and cheaper.** Not tested on their own.
- **Large wheels slower, all wheels closer in grip.** Large ones were both fastest and grippiest. Three robots on them won
  91% of the fights that ended within 2 seconds. Those fell from 20% to 12% of all fights.
- **Hammer at the front edge, on a longer handle.** From the middle of the roof it could not reach a rival, and spent 91% of
  the time inside its own body.
- **Hammers strike by themselves while the brain pulls the trigger.** Robots rarely found the rhythm on their own.
- **Gentle hammer motor.** A strong one tipped the robot over with every swing: hammering cost Knocker wins (35% to 22%), so
  it learned not to. With a gentle one hammering gained wins (35% to about 50%).

## Bully

The best of the first random builds won 94% and lost to nobody. Its secret is weight behind the drive wheels, which gives
them grip while a low nose does the pushing. Lighter armour, less grip or no wedge did not stop it. Robots trained against it
while its brain stood still seemed to beat it, but lost again once it could learn too. What helped was adding it and other
strong builds to the league: Tank and Twister now beat it.

**Never judge a counter against a rival that isn't learning.**

## Where it stands

House robots, 2,720 fights. The original twelve cost 81 to 104 points and are the easier rivals.

| Robot | Wins | Robot | Wins |
|---|---:|---|---:|
| Bully | 88% | Whirly | 42% |
| Tank | 84% | Boxer | 42% |
| Twister | 83% | Shovel | 39% |
| Mantis | 75% | Dozer | 37% |
| Beetle | 74% | Tosser | 36% |
| Brick | 50% | Zippy | 29% |
| Spider | 45% | Noodle | 27% |
| Knocker | 44% | Centaur | 13% |
| Crab | 43% | | |

Among the leaders (row beats column):

| | Bully | Tank | Twister | Mantis |
|---|---:|---:|---:|---:|
| Bully | - | 15% | 35% | 80% |
| Tank | 85% | - | 25% | 45% |
| Twister | 65% | 75% | - | 60% |
| Mantis | 20% | 55% | 40% | - |

These matchups are 20 fights each and shift from one training round to the next.

Random builds, 108 with equal training, against the house robots. They average 31%, and the best won 83%:

| Part | Win rate with it | In the best quarter |
|---|---:|---:|
| Spinner | 35% | 48% |
| Armour | 34% | 59% |
| Wheel | 32% | 78% |
| Fist | 32% | 26% |
| Hammer | 31% | 33% |
| Wedge | 30% | 30% |
| Leg | 30% | 52% |
| Frame | 29% | 56% |
| Spine segment | 29% | 37% |
| Skid | 28% | 59% |
| Flipper | 27% | 22% |

| Target | Result | |
|---|---|---|
| Any one tool in at most 50% of the best quarter | 48% (spinner) | met, barely |
| Best house robot loses to at least two others | two | met |
| At least 85% ring-outs | 98% | met |
| Few fights under 2 seconds | 10% | met |
| Best house robot wins at most 70% | 88% | missed: it meets cheaper robots |
| Every part wins 40 to 60% on average | none | missed: the field got stronger; parts are within 8 points of each other |
| 0.5 to 2 parts lost per fight | 2.1 | missed, barely |
| Three ways of moving in the ten best builds | two | missed; the two sets before had three |
| Under 10% of the time locked together | 11% | missed, barely |
| Every wheeled robot reverses at least 5% of the time | six of thirteen | missed |

## Learning

- **Legs need longer to learn.** With three times the sparring, the ten best leg builds went from 49% to 61%, and the ten
  best wheel builds from 83% to 78%.
- **Sparring scores only the result.** On three robots this did as well as or slightly better than rewarding every push.
- **Memory did not help.** Neither moving averages nor learned memory won more, before or after breakage. They are not in
  the game.
- **Luck matters.** The same build went from 97% to 66% with only the training seed changed. Judge parts by averages over
  many builds, never by one winner.

## Watch next

- Spinners: 30%, 52% and 48% of the best quarter in the last three sets. Raise their price first if they pass 50% again.
- Centaur is weak, and the hammer has not helped it.
- Flippers are still the weakest tool.
