"""PPO in the real game with the reward, network, first brain and rivals of train.py: the paper's own comparison.
    python scripts/world-model/ppo.py --robot crab --seconds 600 --out <folder>
"""
import argparse, json, math, os, time

import mlx.core as mx
import numpy as np

from data import Collector
from model import *

p = argparse.ArgumentParser()
p.add_argument("--robot", default="crab"); p.add_argument("--seconds", type=float, default=60); p.add_argument("--out", required=True); p.add_argument("--name")
p.add_argument("--seed", type=int, default=1); p.add_argument("--hidden", default="32,32"); p.add_argument("--processes", type=int, default=14); p.add_argument("--envs", type=int, default=24)
p.add_argument("--steps", type=int, default=128); p.add_argument("--every", type=float, default=30); p.add_argument("--gamma", type=float, default=.995); p.add_argument("--lr", type=float, default=3e-4)
p.add_argument("--noise", type=float, default=.4)
a = p.parse_args()
os.makedirs(a.out, exist_ok=True); began = time.time(); np.random.seed(a.seed); mx.random.seed(a.seed)
hidden, T, G, LAM = [int(x) for x in a.hidden.split(",")], a.steps, a.gamma, .95
c = Collector(a.robot, "spar", a.envs, a.processes, a.hidden, a.seed)
m, E, foes = len(c.about["motors"]), c.envs, Foes(c.about["foe"])
k = 2 * SIDE
actor = {"theta": mx.array(np.array(c.about["theta"], np.float32))}
critic = mlp_init([FEATURES + foes.count + 5, 256, 256, 1], mx.random.key(a.seed), .1)
import mlx.optimizers as optim
opt = optim.Adam(a.lr, eps=1e-5)
params = {"actor": actor, "critic": critic}
opt.init(params)


@mx.compile
def read(r):
    x, y = parts(decode(r[..., :SIDE])), parts(decode(r[..., SIDE:k]))
    time, pa, id = r[..., k:k + 1], r[..., k + 1:k + 2], r[..., k + 3].astype(mx.int32)
    seen = mx.concatenate([features(x, y, mx.eye(foes.count)[id]), mx.sin(pa), mx.cos(pa), time / 20, radius(time), norm(x[P] - y[P])], -1)
    return observe(x, y, pa, time, m, foes.m[id])[..., :BASE + 2 * m], seen, potential(x, y)


def loss(params, o, seen, u, old, adv, ret, std):
    lp = -.5 * (((u - act(params["actor"]["theta"], o, m, hidden)) / std) ** 2).sum(-1)
    ratio = mx.exp(mx.clip(lp - old, -10, 10))
    adv = (adv - adv.mean()) / (mx.sqrt(adv.var()) + 1e-8)
    return -mx.minimum(ratio * adv, mx.clip(ratio, .8, 1.2) * adv).mean() + .5 * ((mlp(params["critic"], seen)[:, 0] - ret) ** 2).mean()


grad = mx.compile(mx.value_and_grad(loss))
log, steps, saved, results = open(f"{a.out}/{a.name or f'ppo-{a.robot}-spar-s{a.seed}'}.jsonl", "w"), 0, 0, []


def keep(t):
    log.write(json.dumps({"seconds": round(t, 1), "steps": steps, "motors": c.about["motors"], "net": c.about["net"], "theta": [round(float(x), 5) for x in np.array(params["actor"]["theta"])]}) + "\n"); log.flush()


keep(0)
while (t := time.time() - began) < a.seconds:
    left = 1 - t / a.seconds
    opt.learning_rate, std = a.lr * max(.05, left), a.noise * (.4 + .6 * left)
    r = mx.array(c.play(np.array(params["actor"]["theta"]).tolist(), T + 1, std, after=False)); steps += (T + 1) * E
    o, seen, pot = read(r)
    v, u = np.array(mlp(params["critic"], seen)[..., 0]), r[..., k + 6 + 2 * M:k + 6 + 2 * M + m]
    old = -.5 * (((u - act(params["actor"]["theta"], o, m, hidden)) / std) ** 2).sum(-1)
    raw, pot = np.array(r[..., k + 4:k + 6]), np.array(pot)
    end = raw[..., 0] > 0
    rew = np.where(end[:-1], 5 * raw[:-1, :, 1], pot[1:] - pot[:-1])
    results = (results + raw[end][:, 1].tolist())[-2000:]
    adv, g = np.zeros((T, E), np.float32), 0
    for i in reversed(range(T)):
        go = 1 - end[i]
        g = rew[i] + G * go * v[i + 1] - v[i] + G * LAM * go * g
        adv[i] = g
    flat = lambda x: x[:T].reshape(T * E, *x.shape[2:])
    o, seen, u, old, adv_, ret = flat(o), flat(seen), flat(u), flat(old), mx.array(adv.reshape(-1)), mx.array((adv + v[:T]).reshape(-1).astype(np.float32))
    for _ in range(5):
        order = mx.random.permutation(T * E)
        for i in range(8):
            j = order[i::8]
            _, gs = grad(params, o[j], seen[j], u[j], old[j], adv_[j], ret[j], mx.array(std))
            gs, _ = optim.clip_grad_norm(gs, .5)
            params = opt.apply_gradients(gs, params); mx.eval(params, opt.state)
    if t - saved > a.every:
        saved = t; keep(t); print(f"{t:.0f} s  {steps:,} steps  won {np.mean(np.array(results) > 0):.0%} with noise", flush=True)
keep(time.time() - began); c.close()
