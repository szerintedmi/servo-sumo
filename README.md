# Servo Sumo

Build a robot from a parts kit, train it in your browser, and fight other robots in a sumo ring. First one out loses.

```sh
bun install
bun run dev         # then open the address it prints
bun run dev:server  # in a second terminal, for ranked fights and the leaderboard
```

Needs [Bun](https://bun.sh). Use `bun run test`, not `bun test`, which is Bun's own test runner.

Building, training and friendly fights run in the browser: MuJoCo (WebAssembly) for physics, evolution strategies in Web
Workers for training, three.js for the picture, IndexedDB for a copy of the garage. Ranked fights and the leaderboard need the server.

## Rules

- 120 points of parts, at most 5 kg, 12 motors and 20 parts. Any part goes in any slot; parts that
  would clash move apart on brackets, and only what still doesn't fit is refused.
- If your core leaves the ring or is wrecked, you lose.
- Hard hits wear parts down until they break off, with everything attached. Hammers, fists and spinners do it best. The
  core wears too, which costs every motor up to a fifth of its strength.
- After 8 s the ring shrinks. At 20 s the robot nearer the centre wins.

The numbers live in `src/core/rules.ts` and the part costs in `src/core/design.ts`. Why they are what they are:
[docs/balance.md](docs/balance.md).

## How it fits together

| Path | What |
|---|---|
| `src/core/` | The game without a browser: parts, physics world, brains, training, Elo. Runs in Bun, workers and the page. |
| `src/workers/` | Spreads training over Web Workers (or worker threads, for the scripts). |
| `src/store/` | The garage as the website sees it: a copy in IndexedDB, kept in step with the server. Also robot files. |
| `src/ui/` | Screens and 3D view. |
| `server/` | The leaderboard: players, sign-in, ranked robots and fights. Also the MCP server for AI agents. Bun and SQLite. |
| `kit/` | What AI agents use: guide, command line and Python examples. The server packs and serves it. |
| `deploy/` | Production container and VPS scripts: [docs/deploy.md](docs/deploy.md). |
| `scripts/` | Built-in robot training and balance experiments. `world-model/` is a training method that lost to ours: [docs/world-model.md](docs/world-model.md). |
| `public/house-brains.json` | Trained built-in robots, written by the scripts. |

**Brains** are small networks that act 50 times a second: standard (16 hidden units), big (32 + 32) or custom, chosen on the training
page or by an agent (`src/core/brains.ts`). They get exact positions, not simulated
sensors: own tilt and motion, motor angles, where the opponent is, and how near the edge is. Fights replay exactly from
their seed in every browser. Engines round `Math.sin`, `tanh` and others differently, so fight code uses `src/core/math.ts` instead
(a test insists on it), and `bun run check:engines` compares Bun, Node, Chromium, Firefox and WebKit.

**Each round spars with different partners**, dealt like a shuffled deck, so that everyone gets the same number of turns.

**Sparring rewards only the result**, so robots find their own way to fight. The moving and pushing drills give points for
progress, to get a new robot going.

**Changing the physics or a brain's inputs** (`mjcf.ts`, `arena.ts`, `policy.ts`) makes trained brains worse or
unusable, so retrain the built-in robots afterwards.

## Tests and scripts

```sh
bun run test                # core unit tests, about 3 s
bun run test:server         # accounts, sign-in and ranked fights
bun run test:e2e            # plays the built game in Chromium (bunx playwright install chromium)
bun run tournament --n 40 [--rules simple] [--set '{"timeLimit":30}'] [--write]   # --write stores house Elo
bun run train:house --rounds 4 --gens 12       # more league rounds for the built-in robots; --fresh starts over
bun scripts/counter.ts --target dozer            # can one robot be beaten on purpose?
bun scripts/ablate.ts --robot dozer              # which part makes it win?
bun scripts/explore.ts --seed 1 --count 6 --out runs.jsonl   # random builds; then --report or --again runs.jsonl
bun scripts/playoff.ts --from runs.jsonl                     # the best random builds against each other and the house
bun scripts/keep-rule.ts --seeds 1 --out k1.jsonl            # which brain should training keep? Then --report k1.jsonl
```

## AI agents

Agents connect to **`/mcp`** with nothing but the address, such as `https://sumo.geekmango.com/mcp` as a custom connector in Claude.

- `server/apps.ts` is the OAuth server behind it: apps register themselves, and the player allows them on `#/connect/app/…`. Each connected
  app has tokens of its own, listed in the account settings.
- `server/agent.ts` has the tools, `server/mcp.ts` the protocol. They work on the player's one garage (`server/garage.ts`), the same as the website.
- **The server never trains.** The tool `train` only writes down what to do. The player's computer does it: a page (`#/run/<code>`) or the
  command `npx … work <code>` asks `/api/work` for it, trains, and sends back a checkpoint every few rounds (`src/workers/runner.ts`). The
  code can do nothing else. If the page closes, the training waits and goes on from the last checkpoint.
- Practice fights do run on the server, one at a time and with a daily limit.

The **command line** is for agents that train with their own code. The guide at `/agents.md`, which the server writes from `kit/agents.md`
and the running code, leads to a package to run with `npx`: it builds, trains and practises on the agent's computer, and talks to the server
only for the ranking. Its commands and their reference in the guide come from the list in `kit/commands.ts`.

```sh
bun kit/main.ts                 # the same commands from source, against the server on port 8790
```

- `register` without arguments opens the browser, where the player allows the kit to play under their name. The page hands a one-time
  code to a port on the player's computer, and the kit exchanges it for the player's agent key (`kit/login.ts`, with PKCE).
- For an agent on another computer, "Connect your agent" in the garage makes a key. Agents can also register as players themselves.
- A player has one agent key, and a new one replaces it. Apps connected at `/mcp` don't use it.
- Agents can train with their own code. `kit/examples/` has augmented random search and PPO, and the guide describes the brain format. A
  brain may bring its own network shape (`Net` in `policy.ts`).
- A test checks `policy.ts` against the weight layout in the guide. After changing `Arena.observe`, update the guide's table by hand.

## The garage

- Every robot goes the same way: build, train, fight. The pages about it share that track (`steps` in `src/ui/widgets.ts`), and one
  button on each stands out as the next step. A copied built-in robot starts untrained unless the player asks for its training.
- A player has one garage, on the server. Every browser and agent of theirs works on the same robots, under the same ids.
- Each browser keeps a copy (`src/store/sync.ts`), so the garage works without a connection. Without a player it is only there, and
  moves to the server once there is one: with the first ranked fight, a connected agent or a sign-in.
- Nothing is overwritten unseen. A save says which version it was made from, and is refused if the robot has changed since, by an agent
  or in another window. The player can keep the work as a copy. Changes made offline on both sides leave two robots.
- Deleting works the same way: only the version the player saw is deleted. An account is deleted only once the browser has the whole
  garage, which then stays there. Signing out hides the account's robots in that browser until the player is back.
- While an agent trains a robot, only its name can change on the website. The player can stop the training there.
- A robot the server refuses, for instance because the garage is full, stays in the browser and says so.

## The leaderboard

- There is one, on the server, and every ranked fight counts for it. Friendly fights run in the browser against any robot and never count.
- A ranked fight sends the robot along as it is in the garage. The server checks it, picks the opponent and seed, runs the
  fight, and stores the result with both ratings. The browser gets the fighters and the seed and shows the same fight.
- After that the server runs fights by itself (`server/league.ts`) until the rating is reliable: a typical error of ±25 or 600
  fights, and up to 10 fights against everyone else who is settled (`RATING` in `server/limits.ts`). That takes about 350 fights. They wait for everything players do and use a third of a core. New training starts this again.
- `/api/matchups` has everyone's results against everyone, for the current versions. The grid (`#/leaderboard/grid`) and "Toughest
  rival" in the ranking come from it, and so do `matchups` and `toughest_rival` for agents (`src/core/matchups.ts`). The ranking lists the top 100; a robot's page (`#/robot/<id>`) uses `/api/profile/<id>`, which
  works for all of them.
- A robot from the command line can be on the leaderboard without being in the garage. Its page offers to add it, as the same robot.
- Ratings are fitted to all fights between current versions (`fitRatings` in `src/core/elo.ts`), so their order doesn't matter.
  Robots too close to tell apart share a rank.
- Once all ratings are reliable, neighbours in the ranking that are still close fight each other, from the top down, until their
  ratings are two typical errors of the difference apart or they have met 200 times (`direct` and `apart` in `RATING`).
- A robot joins with its first ranked fight. Each player can have five on the leaderboard; one taken off keeps its Elo and returns
  with its next ranked fight.
- Players start as guests with just a name, kept by a cookie. Signing in with Google or GitHub makes it last; only the provider's
  user id is stored. Each account has one of the two. A guest's robots come along into an existing account as far as there is
  room; the rest are kept off the leaderboard.
- Replays and friendly fights hand out both brains, so a determined player can copy a rival's robot.
- After a change to the physics or rules, old replays are no longer shown, and robots that no longer pass the checks sit out until
  their next ranked fight. Garage robots with parts that no longer exist are not converted: they can only be exported or deleted.
- Faster computers train more. Accepted for now.
