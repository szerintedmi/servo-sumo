# Servo Sumo

Build a robot from a parts kit, train it in your browser, and fight other robots in a sumo ring. First one out loses.

```sh
bun install
bun run dev         # then open the address it prints
bun run dev:server  # in a second terminal, for the online ranking
```

Needs [Bun](https://bun.sh). Use `bun run test`, not `bun test`, which is Bun's own test runner.

Everything runs locally: MuJoCo (WebAssembly) for physics, evolution strategies in Web Workers for training, three.js for
the picture, IndexedDB for saved robots, fights and Elo.

## Rules

- 120 points of parts, at most 5 kg, 12 motors and 20 parts. Any part goes in any slot; parts that
  would clash move apart on brackets, and only what still doesn't fit is refused.
- If your core leaves the ring, you lose.
- Hard hits wear parts down until they break off, with everything attached. Hammers, fists and spinners do it best. The
  core never breaks.
- After 8 s the ring shrinks. At 20 s the robot nearer the centre wins.

The numbers live in `src/core/rules.ts` and the part costs in `src/core/design.ts`. Why they are what they are:
[docs/balance.md](docs/balance.md).

## How it fits together

| Path | What |
|---|---|
| `src/core/` | The game without a browser: parts, physics world, brains, training, Elo. Runs in Bun, workers and the page. |
| `src/workers/` | Spreads training over Web Workers (or worker threads, for the scripts). |
| `src/store/` | Saved robots and fights behind a small async interface, so a server can replace IndexedDB. |
| `src/ui/` | Screens and 3D view. |
| `server/` | The online ranking: players, sign-in, entered robots, fights. Bun and SQLite. |
| `deploy/` | Production container and VPS scripts: [docs/deploy.md](docs/deploy.md). |
| `scripts/` | House robot training and balance experiments. |
| `public/house-brains.json` | Trained house robots, written by the scripts. |

**Brains** are small networks (16 hidden units) that act 50 times a second. They get exact positions, not simulated
sensors: own tilt and motion, motor angles, where the opponent is, and how near the edge is. Fights replay exactly from
their seed in every browser. Engines round `Math.sin`, `tanh` and others differently, so fight code uses `src/core/math.ts` instead
(a test insists on it), and `bun run check:engines` compares Bun, Node, Chromium, Firefox and WebKit.

**Sparring rewards only the result**, so robots find their own way to fight. The moving and pushing drills give points for
progress, to get a new robot going.

**Changing the physics or a brain's inputs** (`mjcf.ts`, `arena.ts`, `policy.ts`) makes trained brains worse or
unusable, so retrain the house robots afterwards.

## Tests and scripts

```sh
bun run test                # core unit tests, about 3 s
bun run test:server         # accounts, sign-in and ranked fights
bun run test:e2e            # plays the built game in Chromium (bunx playwright install chromium)
bun run tournament --n 40 [--rules simple] [--set '{"timeLimit":30}'] [--write]   # --write stores house Elo
bun run train:house --rounds 4 --gens 12       # more league rounds for the house robots; --fresh starts over
bun scripts/counter.ts --target dozer            # can one robot be beaten on purpose?
bun scripts/ablate.ts --robot dozer              # which part makes it win?
bun scripts/explore.ts --seed 1 --count 6 --out runs.jsonl   # random builds; then --report or --again runs.jsonl
bun scripts/playoff.ts --from runs.jsonl                     # the best random builds against each other and the house
```

## The online ranking

- Training runs in the player's browser. They enter a copy of a robot; the server checks it, picks the opponent and seed, runs the
  fight, and stores the result with both ratings. The browser gets the fighters and the seed and shows the same fight.
- Players start with just a name, kept by a cookie. Google or GitHub sign-in makes it last; only the provider's user id is stored.
- A replay contains both brains, so a determined player can copy a rival's robot.
- After a change to the physics or rules, old replays are no longer shown, and robots that no longer pass the checks sit out until
  they are updated.
- Faster computers train more. Accepted for now.
