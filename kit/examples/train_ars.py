"""Augmented random search (Mania et al., 2018): simple, and good with linear brains.

    sumo build Linny --like zippy --fresh --net '{"hidden": [], "memory": 4}'
    python train_ars.py Linny --out linny.json

It only asks for scores, so it works with whatever network the robot was built with, recurrent ones too.
"""
import argparse
import time

import numpy as np

from sumo import Rings, save

p = argparse.ArgumentParser()
p.add_argument("robot")
p.add_argument("--out", default="ars.json")
p.add_argument("--name", help="name in the file; default: the name you gave as robot")
p.add_argument("--against", help="sparring partners, with commas; default: all built-in robots")
p.add_argument("--move", type=int, default=60, help="rounds of chasing a mark, before sparring")
p.add_argument("--push", type=int, default=40, help="rounds of pushing a crate")
p.add_argument("--spar", type=int, default=150, help="rounds of sparring")
p.add_argument("--directions", type=int, default=32)
p.add_argument("--best", type=int, default=16, help="only the best directions count")
p.add_argument("--noise", type=float, default=0.06)
p.add_argument("--step", type=float, default=0.03)
p.add_argument("--processes", type=int)
a = p.parse_args()

rng = np.random.default_rng(0)
ring = Rings(a.robot, a.against, processes=a.processes)
ring.about["robot"]["name"] = a.name or a.robot
theta = np.array(ring.about["theta"], dtype=float)
print(f"{len(theta)} weights, network {ring.about['net'] or 'standard'}")

start = time.time()
for drill, rounds, fights in [("move", a.move, 3), ("push", a.push, 4), ("spar", a.spar, 8)]:
    for r in range(1, rounds + 1):
        d = rng.standard_normal((a.directions, len(theta)))
        # Every brain of a round gets the same fights, so their scores can be compared.
        seeds = rng.integers(2**31, size=fights).tolist()
        scores = ring.score(np.concatenate([theta + a.noise * d, theta - a.noise * d, [theta]]), seeds, drill)
        plus, minus, now = scores[: a.directions], scores[a.directions : -1], scores[-1]
        top = np.argsort(-np.maximum(plus, minus))[: a.best]
        spread = np.concatenate([plus[top], minus[top]]).std() + 1e-6
        theta += a.step / (a.best * spread) * (plus[top] - minus[top]) @ d[top]
        if r % 10 == 0 or r == rounds:
            print(f"{drill} {r}/{rounds}  score {now:.2f}  all {scores.mean():.2f}  {time.time() - start:.0f} s", flush=True)
            save(a.out, ring.about, theta, ring.about["net"], a.move + a.push + a.spar)
ring.close()
print(f"Saved {a.out}")
