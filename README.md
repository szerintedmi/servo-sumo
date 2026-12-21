# Servo Sumo

Build a robot from a parts kit, train it in your browser, and fight other robots in a sumo ring. First one out loses.

```sh
npm install
npm run dev        # then open the address it prints
```

Everything runs locally: MuJoCo (WebAssembly) for physics, evolution strategies in Web Workers for training, three.js for
the picture, IndexedDB for saved robots, fights and Elo.

## Rules

- 100 points of parts, at most 5 kg, 12 motors and 16 parts. Anything else goes.
- If your core leaves the ring, you lose.
- After 8 s the ring shrinks. At 20 s the robot nearer the centre wins.

The numbers live in `src/core/rules.ts` and the part costs in `src/core/design.ts`. Why they are what they are:
[docs/balance.md](docs/balance.md).

## How it fits together

| Path | What |
|---|---|
| `src/core/` | The game without a browser: parts, physics world, brains, training, Elo. Runs in Node, workers and the page. |
| `src/workers/` | Spreads training over Web Workers (or Node threads, for the scripts). |
| `src/store/` | Saved robots and fights behind a small async interface, so a server can replace IndexedDB. |
| `src/ui/` | Screens and 3D view. |
| `scripts/` | House robot training and balance experiments. |
| `public/house-brains.json` | Trained house robots, written by the scripts. |

**Brains** are small networks (16 hidden units) that act 50 times a second. They get exact positions, not simulated
sensors: own tilt and motion, motor angles, where the opponent is, and how near the edge is. Fights replay exactly from
their seed. That was checked in Chromium and Node on one machine, not across browsers or processors.

**Changing the physics or a brain's inputs** (`mjcf.ts`, `arena.ts`, `policy.ts`) makes trained brains worse or
unusable, so retrain the house robots afterwards.

## Tests and scripts

```sh
npm test                    # core unit tests, about 3 s
npm run test:e2e            # plays the built game in Chromium (npx playwright install chromium)
npm run tournament -- --n 40 [--rules simple] [--set '{"timeLimit":30}'] [--write]   # --write stores house Elo
npm run train:house -- --drill spar --gens 10     # one more round for the house robots; also --drill move, push
node scripts/counter.ts --target dozer            # can one robot be beaten on purpose?
node scripts/ablate.ts --robot dozer              # which part makes it win?
node scripts/explore.ts --seed 1 --count 6 --out runs.jsonl   # random builds; then --report runs.jsonl
```

## Before going online

- Run ranked fights on the server from uploaded designs and brains; the client's result can't be trusted.
  `validateDesign`, the brain checks in `src/store/transfer.ts` and `Match` already run without a page.
- Faster computers train more. Cap ranked training by rounds, or accept it.
- Sensors as parts (a forward eye, an edge detector) would add another way for builds to differ.
