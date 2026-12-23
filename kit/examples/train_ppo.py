"""PPO with a two-layer network, stepping through fights with a reward of its own.

    sumo build Pippo --like zippy --fresh
    python train_ppo.py Pippo --out pippo.json

Shows how to train a PyTorch model and write it as a brain: see `to_theta`.
The wins it prints include the random noise PPO explores with. Without it, a brain that has trained only briefly often does
worse, so judge the result with `sumo practice`.
"""
import argparse
import time

import numpy as np
import torch
from torch import nn

from sumo import Rings, save

p = argparse.ArgumentParser()
p.add_argument("robot")
p.add_argument("--out", default="ppo.json")
p.add_argument("--name", help="name in the file; default: the name you gave as robot")
p.add_argument("--against", help="opponents, with commas; default: all built-in robots")
p.add_argument("--steps", type=int, default=3_000_000, help="control steps in total, 50 are one second")
p.add_argument("--units", type=int, default=64)
p.add_argument("--envs", type=int, default=8, help="fights per process")
p.add_argument("--processes", type=int)
a = p.parse_args()

HORIZON, GAMMA, LAMBDA, CLIP, EPOCHS, BATCHES = 256, 0.995, 0.95, 0.2, 5, 8
torch.manual_seed(0)
torch.set_num_threads(4)
ring = Rings(a.robot, a.against, a.envs, a.processes)
ring.about["robot"]["name"] = a.name or a.robot
N, M, E = ring.about["obs"], len(ring.about["motors"]), ring.envs


class Actor(nn.Module):
    """The game's network: no bias where the game has none (the first input is always 1), and a direct path."""

    def __init__(self):
        super().__init__()
        self.w1 = nn.Linear(N, a.units, bias=False)
        self.w2 = nn.Linear(a.units, a.units)
        self.v = nn.Linear(a.units, M, bias=False)
        self.d = nn.Linear(N, M, bias=False)
        self.log_std = nn.Parameter(torch.full((M,), -0.5))
        with torch.no_grad():
            self.v.weight *= 0.01
            self.d.weight.zero_()

    def forward(self, x):
        h = torch.tanh(self.w2(torch.tanh(self.w1(x))))
        # The game applies tanh to this. Noise is added before it, so the mean is exactly what the brain will do.
        return torch.distributions.Normal(self.v(h) + self.d(x), self.log_std.exp())

    def to_theta(self):
        second = torch.cat([self.w2.bias[:, None], self.w2.weight], 1)
        parts = [self.w1.weight, second, self.v.weight, self.d.weight, torch.zeros(1)]
        return torch.cat([x.reshape(-1) for x in parts]).detach().numpy()


NET = {"hidden": [a.units, a.units], "activation": "tanh", "memory": 0}
actor = Actor()
critic = nn.Sequential(nn.Linear(N, 128), nn.Tanh(), nn.Linear(128, 128), nn.Tanh(), nn.Linear(128, 1))
optimizer = torch.optim.Adam([*actor.parameters(), *critic.parameters()], lr=3e-4, eps=1e-5)


def potential(i):
    """How good a position looks: close to the opponent, me near the centre, them near the edge."""
    (x, y, *_), (fx, fy, *_) = i["me"], i["foe"]
    return -np.hypot(x - fx, y - fy) - np.hypot(x, y) + 2 * np.hypot(fx, fy)


def rewards(info, before):
    """The result counts most. On the way there, progress in the potential."""
    r, after = np.zeros(E, np.float32), np.zeros(E, np.float32)
    for k, i in enumerate(info):
        after[k] = potential(i)
        r[k] = 0 if np.isnan(before[k]) else after[k] - before[k]
        if i["done"]:
            r[k] += 5 * i["result"]
            after[k] = np.nan  # A new fight starts: nothing to compare with yet.
    return r, after


obs, before = ring.reset(), np.full(E, np.nan, np.float32)
steps, results, start, total = 0, [], time.time(), max(1, a.steps // (HORIZON * E))
for update in range(1, total + 1):
    for g in optimizer.param_groups:
        g["lr"] = 3e-4 * (1 - (update - 1) / total)
    O, U, L, R, D, V = (np.zeros((HORIZON, E, *s), np.float32) for s in [(N,), (M,), (), (), (), ()])
    for t in range(HORIZON):
        with torch.no_grad():
            x = torch.from_numpy(obs)
            pi = actor(x)
            u = pi.sample()
            O[t], U[t], L[t], V[t] = obs, u, pi.log_prob(u).sum(-1), critic(x)[:, 0]
        obs, info = ring.step(torch.tanh(u).numpy())
        R[t], before = rewards(info, before)
        D[t] = [i["done"] for i in info]
        results += [i["result"] for i in info if i["done"]]
    steps += HORIZON * E

    with torch.no_grad():
        value = critic(torch.from_numpy(obs))[:, 0].numpy()
    advantage, gain = np.zeros_like(R), np.zeros(E, np.float32)
    for t in reversed(range(HORIZON)):
        delta = R[t] + GAMMA * value * (1 - D[t]) - V[t]
        gain = delta + GAMMA * LAMBDA * (1 - D[t]) * gain
        advantage[t], value = gain, V[t]
    o, u, l, adv, ret = (torch.from_numpy(x.reshape(HORIZON * E, *x.shape[2:])) for x in (O, U, L, advantage, advantage + V))
    for _ in range(EPOCHS):
        for b in torch.randperm(len(o)).chunk(BATCHES):
            pi, w = actor(o[b]), (adv[b] - adv[b].mean()) / (adv[b].std() + 1e-8)
            ratio = (pi.log_prob(u[b]).sum(-1) - l[b]).exp()
            loss = -torch.min(ratio * w, ratio.clamp(1 - CLIP, 1 + CLIP) * w).mean() + 0.5 * (critic(o[b])[:, 0] - ret[b]).pow(2).mean() - 0.001 * pi.entropy().sum(-1).mean()
            optimizer.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_([*actor.parameters(), *critic.parameters()], 0.5)
            optimizer.step()

    if update % 10 == 0 or update == total:
        r = np.array(results[-500:] or [0])
        print(f"{steps:,} steps  won {np.mean(r > 0):.0%}  lost {np.mean(r < 0):.0%} of the last {len(r)}  {time.time() - start:.0f} s", flush=True)
        save(a.out, ring.about, actor.to_theta(), NET, update)
ring.close()
print(f"Saved {a.out}")
