# Balance notes, 22 December 2026

The aim: simple rules, many kinds of robots, and no part that everyone must have.

## The idea

| Plan | Wins by | Built-in robots |
|---|---|---|
| Push | Grip and weight | Dozer, Brick, Crab, Spider, Bully, Tank |
| Lift | Getting underneath | Shovel, Tosser, Centaur, Beetle |
| Break | Knocking parts off | Knocker, Boxer, Whirly, Twister, Mantis |

A robot loses when it leaves the ring or when its body is worn down (see Breakage). The ring shrinks from 8 s
and the robot nearer the centre wins at 20 s, because without that 13% of fights were draws.

## Breakage

A hit counts for the force above 40 newtons, times how long it lasts. A part breaks once that adds up to its toughness.

- **The body wears the same way** and has a toughness by size, but never comes off. The more it is worn, the weaker all
  motors get, down to 80%. Once worn down, the robot is destroyed and loses. Hits on other parts don't hurt it.
- **Weapons have a damage bonus** (hammer 15 times, fist 12, spinner 9). On force alone, shoving legs did more damage than
  hammers. The spinner had 12 too, until Twister won 53% of its fights by wrecking its rival.
- **Wheels, legs and spine segments are four times as tough as they were.** Robots lost a part they move with in about 42%
  of their fights and won under 30% of those. Now it is 18%. Losing one still mostly loses the fight.
- **The body is a little less than twice as tough as first tried** (50, 60 and 70 by size, after 28, 35 and 42). At first
  36% of the fights between newly trained robots ended in destruction, and some robots did little else.

With earlier brains, the stronger spinner and the second body trial (56, 70, 84), fights between newly trained robots went like this:

| Toughness of wheels, legs and spines | Lost a part they move with | Ended in destruction |
|---|---:|---:|
| as before | 46% | 20% |
| twice | 34% | 19% |
| three times | 27% | 21% |
| four times | 23% | 20% |
| five times | 19% | 20% |

**Training for lost parts was tried and kept out.** Practice with damage and mixed-in movement drills made robots with a part
missing move far better, at 10 to 12 cm/s instead of 4, but they won no more fights. Separate brains for whole and damaged
robots won fewer. A bigger brain (32, 32) was only tried on movement, for 200 rounds: 15 cm/s against 19 for the standard one,
both still improving. For fights see *Brain size* below.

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
strong builds to the league: Mantis, Twister and Tank now beat it.

**Never judge a counter against a rival that isn't learning.**

## Where it stands

Built-in robots, trained from nothing under these rules, 5,440 fights. The original twelve cost 81 to 104 points and are the
easier rivals. "Wrecks" is the share of all its fights that a robot wins by destroying the rival's body, "crippled" the share
in which it loses a part it moves with.

| Robot | Wins | Wrecks | Crippled | Robot | Wins | Wrecks | Crippled |
|---|---:|---:|---:|---|---:|---:|---:|
| Mantis | 91% | 39% | 3% | Shovel | 42% | 0% | 16% |
| Tank | 81% | 0% | 9% | Spider | 41% | 0% | 43% |
| Twister | 80% | 41% | 3% | Boxer | 36% | 1% | 17% |
| Bully | 76% | 2% | 3% | Whirly | 34% | 1% | 22% |
| Knocker | 61% | 40% | 25% | Tosser | 30% | 0% | 21% |
| Brick | 59% | 0% | 19% | Dozer | 28% | 0% | 23% |
| Crab | 53% | 0% | 36% | Centaur | 27% | 2% | 27% |
| Beetle | 51% | 0% | 13% | Noodle | 12% | 0% | 17% |
| Zippy | 48% | 24% | 6% | | | | |

Among the leaders (row beats column):

| | Mantis | Tank | Twister | Bully |
|---|---:|---:|---:|---:|
| Mantis | - | 65% | 80% | 90% |
| Tank | 35% | - | 38% | 100% |
| Twister | 20% | 62% | - | 80% |
| Bully | 10% | 0% | 20% | - |

These matchups are 40 fights each and shift from one training round to the next.

Random builds, 176 with equal training, against the built-in robots. They average 25%, and the best won 76%.
This was measured before the spinner's bonus went from 12 to 9, and not again since:

| Part | Win rate with it | In the best quarter |
|---|---:|---:|
| Spinner | 31% | 50% |
| Armour | 30% | 70% |
| Fist | 27% | 34% |
| Wheel | 26% | 68% |
| Hammer | 26% | 27% |
| Wedge | 26% | 39% |
| Leg | 24% | 52% |
| Skid | 24% | 75% |
| Frame | 23% | 48% |
| Spine segment | 22% | 23% |
| Flipper | 20% | 20% |

| Target | Result | |
|---|---|---|
| A part to move with lost in at most 20% of a robot's fights | 18% | met |
| 0.5 to 2 parts lost per fight | 1.4 | met |
| 15 to 30% of fights end in destruction, most by ring-out | 18%, and 81% ring-outs | met |
| No robot wrecks its rival in more than 45% of its fights | 41% (Twister) | met |
| Under 3% draws, under 5% decided by time | 0.3% and 1% | met |
| Few fights under 2 seconds | 8% | met |
| Break robots win 35 to 65% as a group | 60% | met |
| Every built-in robot wins 15 to 85% | Mantis 91%, Noodle 12% | missed |
| Best built-in robot loses to at least two others | none | missed |
| Any one tool in at most 50% of the best quarter | 50% (spinner, before the change) | met, at the limit |
| Every part wins 40 to 60% on average | none | missed: the field is stronger than random builds; parts are within 11 points of each other |
| Three ways of moving in the ten best builds | three | met |
| Under 10% of the time locked together | 13% | missed |
| Every wheeled robot reverses at least 5% of the time | four of thirteen | missed |

## Learning

- **Legs need longer to learn.** With three times the sparring, the ten best leg builds went from 49% to 61%, and the ten
  best wheel builds from 83% to 78%.
- **Sparring scores only the result.** On three robots this did as well as or slightly better than rewarding every push.
- **Memory did not help.** Neither moving averages nor learned memory won more, before or after breakage. They are not in
  the game.
- **Luck matters.** The same build went from 97% to 66% with only the training seed changed. Judge parts by averages over
  many builds, never by one winner.

## Brain size

`scripts/brain-size.ts` trained new robots with 24 pairs a round and measured them in separate fights. Win rates of each run's
best brain, averaged over two seeds. In mixed training they met 12 house robots, 8 different ones each round, for 2000 rounds:

| Robot | Brain | The 12 it trained with | 4 it never met | Duel, same body |
|---|---|---:|---:|---:|
| Crab, 8 motors | 16 | 57% | 58% | 21% |
| Crab | 32, 32 | 72% | 69% | 79% |
| Shovel, 4 motors | 16 | 58% | 26% | 41% |
| Shovel | 32, 32 | 57% | 26% | 59% |

- **Big helped Crab with both seeds, and Shovel not at all.** It may be the number of motors, but two robots don't prove that.
- **Big was ahead from about round 200 on.** It gained little after 1000. The standard brain mostly levelled off by 600.
- **The game advises 2000 rounds for bigger brains to be safe.** That is how long these ran. Other robots may need them more than Crab did.
- **Not compared yet:** a brain without hidden layers, memory, random search (ARS), and equal time instead of equal rounds. Rounds took
  about as long with either brain. An older test found that memory did not help.
- **Sparring with only three rivals teaches tricks for those three.** After 1000 rounds Crab won 13 to 56% against them, and only
  16 to 23% against everyone else, with either brain. There the standard brain learned faster.

## Which brain training keeps

Training used to go back to an older brain when its running average fell. That average began at the first round's score, so
a lucky first round could bring back the starting brain. `scripts/keep-rule.ts` compared other rules on the same 18 runs: six
cases, three training seeds each, stopped after 25, 50 and 100 rounds. Average win rates of the brain each rule keeps, in 640
separate fights a brain (about ±4 points for one brain):

| Rule | Trained (Dozer, Mantis) | New fist (Dozer) | New (Knocker) | Steps far too big (Dozer) | 5+ points worse than at the start |
|---|---:|---:|---:|---:|---:|
| Old rule | 57.3 | 32.8 | 44.3 | 20.6 | 3 of 54 |
| Always the newest | 58.1 | 33.1 | 45.9 | 14.0 | 8 of 54 |
| Repaired running average | 58.3 | 33.1 | 45.5 | 15.3 | 8 of 54 |
| **Newest, unless clearly worse than the start in equal fights** | 58.1 | 33.1 | 45.9 | 22.9 | 0 of 54 |
| The same, or back to the halfway brain | 58.1 | 33.1 | 45.9 | 22.7 | 0 of 54 |
| Best of start, half and newest in 160 fights | 57.9 | 32.8 | 45.4 | 22.9 | 0 of 54 |
| Average of the last 10 brains | 57.8 | 33.7 | 46.6 | 14.1 | 6 of 54 |

- **The game keeps the newest, and checks it when training ends** (`src/core/keep.ts`). Both brains play the same 160 fights, and
  160 more if the newest is behind. It goes back only if the newest is 2.33 standard errors worse. Sparring is judged
  by wins, draws counting half, as players are told. Judging by the scores, where fast wins count more, did no better.
- **The old rule went back in 25 of 54 cases.** On average that cost little, but it threw away up to 8 points.
- **Going back to the halfway brain as well gained nothing here.** So a long training that goes wrong late is only compared with its start.
- **A check of 320 fights for each of both brains takes about 2 rounds of sparring,** and half of that if the newest isn't behind.
- **Move and push are checked by their own scores,** because the player chose to practise that. Fifty rounds of moving did not
  clearly change how Dozer fights. This is the only robot tried, and the check by its own score was not part of the comparison.
- **Averaging the last brains looks promising** for new robots and new parts, by about a point. That is within the noise.
- Stops of one run are not independent, and nothing was run for longer than 100 rounds.

## Watch next

- **Wrecking can grow with training.** With the stronger spinner, five more league rounds took Twister from wrecking its rival
  in 41% of its fights to 53%. With the weaker one, six more rounds left it at 41%.
- Mantis beats every other built-in robot. It carries two spinners and a fist.
- Spinners: 52%, 48% and 50% of the best quarter in the last three sets, all with the stronger bonus. Raise their price first
  if they pass 50% again.
- Spider and Crab still lose legs in 43% and 36% of their fights.
- Noodle is weak.
- Flippers are still the weakest tool.
