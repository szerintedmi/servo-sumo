# Training through a learned world model, 2 January 2027

**Result: not adopted.** In fights, the game's own training won more in the same time. A world model may still be worth it for a
drill without an opponent, such as getting up after a fall.

## The method

[SuperMimic](https://arxiv.org/abs/2610.28480) learns the physics from logged play, then improves the brain by following gradients back
through short imagined rollouts. The game's own training only compares results: it tries many slightly different brains and moves towards
the winners. `scripts/world-model/` does SuperMimic's loop with our brains (32, 32), a model 512 wide and rollouts of 16 or 32 steps of 20 ms.
Sparring partners act with their real brains, so only the physics is learned.

## Fights

Crab, 3 minutes of training including start-up, on an Apple M5 Pro. Official fights won against the 12 robots it trained with / 4 it never
met, last brain of each run, about 480 fights each (about ±5 points). An untrained Crab wins 27 / 22%.

| Training | Seed 1 | Seed 2 |
|---|---:|---:|
| **The game's own** | **61 / 68%** | **51 / 40%** |
| World model, 16 steps (five identical runs) | 41–50 / 42–53% | |
| + a different amount of noise in each fight, .05 to .6 | 49 / 61% | 34 / 36% |
| + each rollout's gradient at most 10 times the median | 50 / 45% | |
| + both | 41 / 47% | |
| + both, 32 steps | 39 / 24% | |
| 1 minute of movement first, then 2 of fights | 27 / 23% | |

- **More time didn't help.** In a separate 8-minute run the world model levelled off after 3 minutes: 48 / 57%, then 42 / 49% at the end.
- **Seeds differ a lot**, and even the same seed gives other results, because playing and learning run side by side. The order of
  the two methods was the same with both seeds, but the size of the gap is uncertain.
- **Noise and gradient limits come from [our walking robots](https://github.com/szerintedmi/supermimic)**, where the method beats PPO at stairs
  and getting up. The gradients do have the problem: single fights reached 24 to over 100,000 times the median. Limiting them won no more fights.

The likely reason is contact. Moving a robot by 0.1 mm at the start changes where it is 32 steps later by 20 mm, and the learned physics
is off by about half of the distance Crab really moves in that time. The game's own training never has to predict physics.

## Movement

60 seconds of the movement drill, one seed, score in 480 episodes:

| Robot | The game's own | World model |
|---|---:|---:|
| Crab, 8 motors | 5.0 | 7.1 |
| Shovel, 4 motors | 6.7 | 6.8 |

Crab needed 8 model updates per brain update instead of 2, chosen on the same episodes, so its lead is flattered. With 2 it reached 6.2 and
fell to 2.5, because the brain learned to exploit the model's mistakes. Movement is only a small part of training, so there is little time to win.

## Also tried

- **Values from real fights, gradients from the model.** Won almost nothing (2 to 6%). The first version paid for lingering near the edge;
  after fixing that it still failed, and we don't know why.
- **Wider models, longer windows, slower learning.** All stayed about equally far off.
- **Not done:** a full PPO comparison (`ppo.py` only had a 40-second trial), other robots in fights, getting up after a fall, and movement from the
  world model followed by fights with the game's own training.

## Running it

Needs a Mac with Apple silicon and Python with `mlx` (0.33) and `numpy`, from the repository's root:

```sh
python scripts/world-model/check.py    # compares the Python copy of the game with the real one
python scripts/world-model/train.py --robot crab --drill spar --seconds 180 --horizon 16 --pretrain 40 --fits 8 --lr 1e-3 --plr 3e-4 --out /tmp/wm
bun scripts/world-model/es.ts --robot crab --drill spar --seconds 180 --out /tmp/wm
bun scripts/world-model/score.ts --robot crab --drill spar /tmp/wm/*.jsonl
```

`--spread .6 --noise .05` varies the noise, `--cap 10` limits the gradients and `--init` starts from another run's brain.
`model.py` copies what robots see and how brains act, so it has to follow changes to `src/core/arena.ts` and `policy.ts`.
