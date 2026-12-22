# Servo Sumo

Build a robot from a parts kit, train it in your browser, and fight other robots in a sumo ring. First one out loses.

```sh
bun install
bun run dev         # then open the address it prints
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
| `scripts/` | House robot training and balance experiments. |
| `public/house-brains.json` | Trained house robots, written by the scripts. |

**Brains** are small networks (16 hidden units) that act 50 times a second. They get exact positions, not simulated
sensors: own tilt and motion, motor angles, where the opponent is, and how near the edge is. Fights replay exactly from
their seed within one JavaScript engine. Node (Chrome's engine) and Bun (Safari's) round `Math.sin` and `Math.tanh`
differently and fights amplify it, so the same seed can end differently there. Expect the same between Chrome and Safari.

**Sparring rewards only the result**, so robots find their own way to fight. The moving and pushing drills give points for
progress, to get a new robot going.

**Changing the physics or a brain's inputs** (`mjcf.ts`, `arena.ts`, `policy.ts`) makes trained brains worse or
unusable, so retrain the house robots afterwards.

## Tests and scripts

```sh
bun run test                # core unit tests, about 3 s
bun run test:e2e            # plays the built game in Chromium (bunx playwright install chromium)
bun run tournament --n 40 [--rules simple] [--set '{"timeLimit":30}'] [--write]   # --write stores house Elo
bun run train:house --rounds 4 --gens 12       # more league rounds for the house robots; --fresh starts over
bun scripts/counter.ts --target dozer            # can one robot be beaten on purpose?
bun scripts/ablate.ts --robot dozer              # which part makes it win?
bun scripts/explore.ts --seed 1 --count 6 --out runs.jsonl   # random builds; then --report or --again runs.jsonl
bun scripts/playoff.ts --from runs.jsonl                     # the best random builds against each other and the house
```

## Before going online

- Run ranked fights on the server from uploaded designs and brains; the client's result can't be trusted. Send back
  recorded poses, not just the seed: a Bun server and a Chrome page would replay the same seed differently.
  `validateDesign`, the brain checks in `src/store/transfer.ts` and `Match` already run without a page.
- Faster computers train more. Cap ranked training by rounds, or accept it.
- Sensors as parts (a forward eye, an edge detector) would add another way for builds to differ.
