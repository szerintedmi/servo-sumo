"""Trains a brain the way SuperMimic does (arXiv 2610.28480): learn the physics from logged fights, then improve the brain by
backpropagation through short imagined ones.
    python scripts/world-model/train.py --robot crab --drill spar --seconds 600 --out <folder>
Writes <out>/<name>.jsonl, one brain per line, for score.ts.
"""
import argparse
import json
import os
import time

import mlx.core as mx
import numpy as np

from data import Buffer, Collector, Stream
from model import *

p = argparse.ArgumentParser()
p.add_argument("--robot", default="crab"); p.add_argument("--drill", default="spar"); p.add_argument("--seconds", type=float, default=60)
p.add_argument("--out", required=True); p.add_argument("--name"); p.add_argument("--seed", type=int, default=1); p.add_argument("--hidden", default="32,32")
p.add_argument("--horizon", type=int, default=32); p.add_argument("--window", type=int, default=8); p.add_argument("--batch", type=int, default=1024)
p.add_argument("--width", type=int, default=512); p.add_argument("--lr", type=float, default=3e-4); p.add_argument("--plr", type=float, default=1e-3)
p.add_argument("--fits", type=int, default=2, help="model updates for each brain update"); p.add_argument("--gamma", type=float, default=.99)
p.add_argument("--noise", type=float, default=.15); p.add_argument("--rate", type=float, default=25000); p.add_argument("--processes", type=int, default=4)
p.add_argument("--spread", type=float, default=0, help="highest noise: each fight gets its own level, evenly from --noise up to this")
p.add_argument("--cap", type=float, default=0, help="limit each imagined rollout's gradient to this many times the median rollout's")
p.add_argument("--init", help="a .jsonl of this script: start from its last brain")
p.add_argument("--pretrain", type=float, default=0, help="seconds to learn only the physics first")
p.add_argument("--real", action="store_true", help="play the rollouts in the real game, and use the model only for the gradients (as DMO does, reference 23 of the paper)")
p.add_argument("--no-critic", action="store_true"); p.add_argument("--every", type=float, default=10)
a = p.parse_args()
os.makedirs(a.out, exist_ok=True)
name = a.name or f"wm-{a.robot}-{a.drill}-s{a.seed}"
noise = (a.noise, a.spread) if a.spread else a.noise
mx.random.seed(a.seed); np.random.seed(a.seed)
hidden, H, K, B, G, LAM = [int(x) for x in a.hidden.split(",")], a.horizon, a.window, a.batch, a.gamma, .95
began = time.time()
c = Collector(a.robot, a.drill, processes=a.processes, hidden=a.hidden, seed=a.seed)
if a.init:
    first = json.loads(open(a.init).read().strip().split("\n")[-1])
    assert first["motors"] == c.about["motors"] and first["net"] == c.about["net"], "--init has other motors or another network"
    c.about["theta"] = first["theta"]
m, foes, alone = len(c.about["motors"]), Foes(c.about["foe"]), a.drill == "move"
hots = mx.eye(foes.count)
theta = mx.array(np.array(c.about["theta"], np.float32))
buffer = Buffer(1_500_000 // c.envs, c.envs)
# The first records come from the untrained brain with a lot of noise, so that the model sees more than one way to move.
buffer.add(c.play(c.about["theta"], 300, .5))


def unpack(r):
    k = 2 * SIDE
    return parts(decode(r[..., :SIDE])), parts(decode(r[..., SIDE:k])), r[..., k:k + 1], r[..., k + 1:k + 2], r[..., k + 2:k + 3], r[..., k + 6:k + 6 + M], r[..., k + 6 + M:k + 6 + 2 * M]


# How much each number changes in a step: the unit of the model's output and of its errors.
s0, s1 = (mx.concatenate([decode(x[:, :SIDE]), decode(x[:, SIDE:2 * SIDE])], -1) for x in mx.array(buffer.windows(20000, 1)))
# Robots that tip over and hard hits make a few huge changes, which must not set the scale.
change = np.abs(np.array(s1 - s0))
unit = mx.array(np.sqrt((np.minimum(change, np.percentile(change, 98, axis=0)) ** 2).mean(0)).astype(np.float32))
live = (unit > 1e-5).astype(mx.float32); unit = mx.maximum(unit, 1e-3)
ONE = np.r_[np.arange(0, 2), 0, np.arange(4, 44)]
scale = [unit[i * DIM:(i + 1) * DIM][mx.array(ONE)] * live[i * DIM:(i + 1) * DIM][mx.array(ONE)] for i in range(2)]
scale = [mx.concatenate([s[:2] * .3, mx.array([.03]) * (s[3:4] > 0), s[3:]]) for s in scale]
scale = mx.concatenate(scale)
goal = mx.concatenate([live[:44], mx.zeros(12), live[DIM:DIM + 44] * (0 if alone else 1), mx.zeros(12)])

key = mx.random.key(a.seed)
k1, k2 = mx.random.split(key)
F = FEATURES + foes.count
world = mlp_init([F + 2 * M, a.width, a.width, a.width, 2 * OUT], k1, .01)
critic = mlp_init([F + 7, 256, 256, 1], k2, .1)


def tree(f, *t):
    if isinstance(t[0], dict): return {k: tree(f, *(x[k] for x in t)) for k in t[0]}
    if isinstance(t[0], list): return [tree(f, *x) for x in zip(*t)]
    return f(*t)


def leaves(t):
    return [y for x in (t.values() if isinstance(t, dict) else t) for y in leaves(x)] if isinstance(t, (dict, list)) else [t]


def adam_state(ps): return [tree(mx.zeros_like, ps), tree(mx.zeros_like, ps), mx.array(0.)]


def adam(ps, gs, st, lr, clip=1.0, b2=.999, each=None):
    size = mx.sqrt(sum((g * g).sum() for g in leaves(gs)))
    f = mx.minimum(1, clip / (size + 1e-8)); f = mx.where(mx.isfinite(size), f, 0.)
    gs = tree(lambda g: mx.nan_to_num(g * f, 0, 0, 0), gs)
    if each: gs = tree(lambda g: mx.clip(g, -each, each), gs)
    t = st[2] + 1
    mu, nu = tree(lambda o, g: .9 * o + .1 * g, st[0], gs), tree(lambda o, g: b2 * o + (1 - b2) * g * g, st[1], gs)
    ps = tree(lambda w, x, y: w - lr * (x / (1 - .9 ** t)) / (mx.sqrt(y / (1 - b2 ** t)) + 1e-8), ps, mu, nu)
    return ps, [mu, nu, t], size


def model_loss(world, w):
    ua, ub = unpack(w)[5:]
    real = mx.concatenate([decode(w[..., :SIDE]), decode(w[..., SIDE:2 * SIDE])], -1)
    hot = hots[w[0, :, 2 * SIDE + 3].astype(mx.int32)]
    x, y, total = parts(real[0, :, :DIM]), parts(real[0, :, DIM:]), 0
    for t in range(K):
        x, y = physics(world, scale, x, y, ua[t], ub[t], hot, alone)
        e = (mx.concatenate([*x, *y], -1) - real[t + 1]) / unit * goal
        z = mx.abs(e)
        total = total + mx.where(z < 2, .5 * z * z, 2 * z - 2).sum(-1).mean() / goal.sum()
    return total / K, norm(x[P] - real[K, :, :2]).mean()


@mx.compile
def fit(world, st, w, lr):
    (l, far), g = mx.value_and_grad(model_loss)(world, w)
    world, st, _ = adam(world, g, st, lr)
    return world, st, l, far


def look(x, y, hot, pa, time):
    """What the critic knows."""
    return mx.concatenate([features(x, y, hot), mx.sin(pa), mx.cos(pa), time / 20, radius(time) if not alone else 0 * time, mx.maximum(0, 1 - 4 * (radius(time) - norm(x[P]))), mx.maximum(0, 1 - 4 * (radius(time) - norm(y[P]))), norm(x[P] - y[P])], -1)


def tick(theta, now, world, clock, hot, mb, fr, key, da=0, dr=0):
    """One imagined step. `now` is what gradients pass through: both robots, both gait clocks, and the chance that the fight still goes on.
    `da` and `dr` are zeros added to the action (before the tanh) and to the gait clock's setting, to get a gradient per fight."""
    x, y, pa, pb, alive = now
    ua = pad(mx.tanh(act(theta, observe(x, y, pa, clock, m, mb), m, hidden) + da))
    ub = mx.zeros((B, M)) if alone else foes.think(hot, observe(y, x, pb, clock, mb, m))
    x2, y2 = physics(world, scale, x, y, ua, ub, hot, alone)
    pa, pb, clock = pa + rate(theta[-1] + dr), pb + fr, clock + DT
    if alone:
        r, end, hit = move_reward(x, y, x2, ua[:, :m], clock)
        k1, k2 = mx.random.split(key)
        t, q = mx.random.uniform(0, 2 * math.pi, (B, 1), key=k1), .72 * mx.sqrt(mx.random.uniform(shape=(B, 1), key=k2))
        y2 = [mx.where(hit[:, None], mx.concatenate([q * mx.cos(t), q * mx.sin(t)], -1), y[P]), *y[1:]]
    else:
        r, end = spar_reward(x, y, x2, y2, clock)
    return [x2, y2, pa, pb, alive * (1 - end)], alive * r, r, end


@mx.compile
def forth(theta, now, world, clock, *fixed):
    then, _, r, end = tick(theta, now, world, clock, *fixed)
    return then, r, end, look(then[0], then[1], fixed[0], then[2], clock + DT)


@mx.compile
def back(theta, now, slope, weight, world, clock, *fixed):
    """The way back through one step: from the gradient with respect to what comes after it, to the one before it. Doing this by hand
    needs only one step compiled; compiling a whole rollout takes far too long."""
    def f(theta, now):
        then, r = tick(theta, now, world, clock, *fixed)[:2]
        return weight * r.mean() + sum((mx.stop_gradient(g) * t).sum() for g, t in zip(leaves(slope), leaves(then)))
    return mx.grad(f, argnums=(0, 1))(theta, now)


@mx.compile
def back_each(theta, now, slope, weight, world, clock, *fixed):
    """Like `back`, but stops at the actions: how much each fight's outcome depends on each of them, later reactions included."""
    def f(now, da, dr):
        then, r = tick(theta, now, world, clock, *fixed, da, dr)[:2]
        return weight * r.mean() + sum((mx.stop_gradient(g) * t).sum() for g, t in zip(leaves(slope), leaves(then)))
    return mx.grad(f, argnums=(0, 1, 2))(now, mx.zeros((B, m)), mx.zeros((B, 1)))


@mx.compile
def limit(ga, gr):
    """Shrinks the fights whose gradient is more than --cap times the median one. Also says how much bigger the biggest is, and how many were shrunk."""
    size = mx.sqrt((ga * ga).sum((0, 2))); middle = mx.median(size)
    f = mx.minimum(1, a.cap * middle / mx.maximum(size, 1e-12)); f = mx.where(mx.isfinite(size), f, 0.)[:, None]
    return mx.nan_to_num(ga * f, 0, 0, 0), mx.nan_to_num(gr * f, 0, 0, 0), size.max() / middle, (f < 1).mean()


@mx.compile
def pull(theta, now, clock, mb, ga, gr):
    """From the actions of one step to the brain's weights."""
    x, y, pa = now[:3]
    obs = observe(x, y, pa, clock, m, mb)
    return mx.grad(lambda theta: (ga * act(theta, obs, m, hidden)).sum() + theta[-1] * gr.sum())(theta)


def follow(theta, now, world, clock, hot, mb, fr, did, then, won, over):
    """One step that was really played: values come from the game, slopes from the model. `did`: my logged motor commands, `then`: the
    next state in the game, `won`: 1, 0 or -1, `over`: whether the fight ended, in which case only the model can say where."""
    x, y, pa, pb, alive = now
    swap = lambda value, slope: mx.stop_gradient(value - slope) + slope
    ua = swap(did, pad(mx.tanh(act(theta, observe(x, y, pa, clock, m, mb), m, hidden))))
    x2, y2 = physics(world, scale, x, y, ua, foes.think(hot, observe(y, x, pb, clock, mb, m)), hot, False)
    x2, y2 = ([mx.where(over, q, swap(r, q)) for q, r in zip(s, t)] for s, t in ((x2, y2), then))
    r, end = spar_reward(x, y, x2, y2, clock + DT)
    # The game has the last word on whether it is over and who won; near the edge the chance of it still gives a slope.
    # Paying out that chance itself would reward a robot for every step that its rival spends at the edge.
    r = swap(mx.where(over[:, 0], 5 * won[:, 0], potential(*then) - potential(x, y)), r)
    end = swap(over[:, 0].astype(mx.float32), end)
    return [x2, y2, pa + rate(theta[-1]), pb + fr, alive * (1 - end)], alive * r, r, end


@mx.compile
def forth_real(theta, now, world, clock, *fixed):
    _, _, r, end = follow(theta, now, world, clock, *fixed)
    return r, mx.maximum(end, 0)


@mx.compile
def back_real(theta, now, slope, weight, world, clock, *fixed):
    # After the end the records go on with the next fight, which this one must not learn from.
    on = 1 - fixed[-1].astype(mx.float32)
    slope = tree(lambda g: g * (on if g.ndim == 2 else on[:, 0]), slope)
    def f(theta, now):
        then, r = follow(theta, now, world, clock, *fixed)[:2]
        return weight * r.mean() + sum((mx.stop_gradient(g) * t).sum() for g, t in zip(leaves(slope), leaves(then)))
    return mx.grad(f, argnums=(0, 1))(theta, now)


def improve_real(theta, st, world, critic, w, lr):
    x, y, clock, pa, pb, ua, _ = unpack(w)
    id = w[0, :, 2 * SIDE + 3].astype(mx.int32)
    hot, over = hots[id], w[..., 2 * SIDE + 4:2 * SIDE + 5] > 0
    alive, rs, ds, seen, path, total = mx.ones(B), [], [], [], [], 0
    at = lambda t: [[q[t] for q in x], [q[t] for q in y]]
    for t in range(H):
        now = [*at(t), pa[t], pb[t], alive]
        fixed = (hot, foes.m[id], foes.rate[id], ua[t], at(t + 1), w[t, :, 2 * SIDE + 5:2 * SIDE + 6], over[t])
        r, d = forth_real(theta, now, world, clock[t], *fixed)
        path.append((now, clock[t], fixed)); seen.append(look(*at(t), hot, pa[t], clock[t]))
        total = total + G ** t * (alive * r).mean()
        rs.append(r); ds.append(d); alive = alive * (1 - over[t][:, 0])
    seen.append(look(*at(H), hot, pa[H], clock[H]))
    end, slope = beyond(critic, [*at(H), pa[H], pb[H], alive], hot, clock[H])
    total, g = total + end, mx.zeros_like(theta)
    for t in reversed(range(H)):
        now, c_, fixed = path[t]
        dg, slope = back_real(theta, now, slope, mx.array(G ** t), world, c_, *fixed)
        g = g + dg
    rs, ds = mx.stack(rs), mx.stack(ds)
    theta, st, size, sx, sy = update(theta, st, g, mx.stack(seen), rs, ds, critic, lr)
    return theta, st, total, size, sx, sy, rs.sum(0).mean()


@mx.compile
def beyond(critic, now, hot, clock):
    f = lambda now: G ** H * (now[4] * mlp(critic, look(now[0], now[1], hot, now[2], clock))[:, 0]).mean()
    return mx.value_and_grad(f)(now)


@mx.compile
def update(theta, st, g, seen, rs, ds, critic, lr):
    theta, st, size = adam(theta, tree(lambda x: -x, g), st, lr, b2=.95, each=.1)
    v = mlp(critic, seen)[..., 0]
    after, out = v[H], []
    for t in reversed(range(H)):
        after = rs[t] + G * (1 - ds[t]) * ((1 - LAM) * v[t + 1] + LAM * after)
        out.append(after)
    return theta, st, size, seen[:H].reshape(H * B, -1), mx.stack(out[::-1]).reshape(-1)


spikes = []  # from the last `limit`, for the log


def improve(theta, st, world, critic, r, key, lr):
    x, y, clock, pa, pb, _, _ = unpack(r)
    id = r[:, 2 * SIDE + 3].astype(mx.int32)
    hot = hots[id]
    now, path, seen, rs, ds = [x, y, pa, pb, mx.ones(B)], [], [look(x, y, hot, pa, clock)], [], []
    for t, k in enumerate(mx.random.split(key, H)):
        path.append((now, clock, k))
        now, r_, d, s = forth(theta, now, world, clock, hot, foes.m[id], foes.rate[id], k)
        clock = clock + DT
        rs.append(r_); ds.append(d); seen.append(s)
    end, slope = beyond(critic, now, hot, clock)
    each = [[] for _ in range(H)]
    if a.no_critic: end, slope = 0 * end, tree(mx.zeros_like, slope)
    total, g = end + sum(G ** t * (p[0][4] * r_).mean() for t, (p, r_) in enumerate(zip(path, rs))), mx.zeros_like(theta)
    for t in reversed(range(H)):
        now, clock, k = path[t]
        if a.cap:
            slope, *each[t] = back_each(theta, now, slope, mx.array(G ** t), world, clock, hot, foes.m[id], foes.rate[id], k)
        else:
            dg, slope = back(theta, now, slope, mx.array(G ** t), world, clock, hot, foes.m[id], foes.rate[id], k)
            g = g + dg
    if a.cap:
        ga, gr, *spikes[:] = limit(mx.stack([q[0] for q in each]), mx.stack([q[1] for q in each]))
        for t, (now, clock, _) in enumerate(path): g = g + pull(theta, now, clock, foes.m[id], ga[t], gr[t])
    if lr is None: return total, g
    rs, ds = mx.stack(rs), mx.stack(ds)
    theta, st, size, x, y = update(theta, st, g, mx.stack(seen), rs, ds, critic, lr)
    return theta, st, total, size, x, y, rs.sum(0).mean()


@mx.compile
def value(critic, st, x, y, lr):
    l, g = mx.value_and_grad(lambda c: ((mlp(c, x)[:, 0] - y) ** 2).mean())(critic)
    critic, st, _ = adam(critic, g, st, lr)
    return critic, st, l


ws, ts, cs = adam_state(world), adam_state(theta), adam_state(critic)
log = open(f"{a.out}/{name}.jsonl", "w")
stream = Stream(c, buffer, c.about["theta"], noise, a.rate); stream.start()


def accuracy():
    """How far off the model is on new fights, in mm, and how far the robot really went."""
    fresh = Buffer(96, c.envs); fresh.add(c.play(np.array(theta).tolist(), 96, a.noise))
    w = mx.array(fresh.windows(4096, 32)); real, (ua, ub), out = decode(w[..., :SIDE]), unpack(w)[5:], []
    x, y, hot = parts(real[0]), parts(decode(w[0, :, SIDE:2 * SIDE])), hots[w[0, :, 2 * SIDE + 3].astype(mx.int32)]
    for t in range(32):
        x, y = physics(world, scale, x, y, ua[t], ub[t], hot, alone); mx.eval(x, y)
        if t in (7, 15, 31): out.append(f"{t + 1} steps: {1000 * norm(x[P] - real[t + 1, :, :2]).mean().item():.1f} of {1000 * norm(real[t + 1, :, :2] - real[0, :, :2]).mean().item():.0f}")
    return "off by " + ", ".join(out)


def keep(t, extra):
    log.write(json.dumps({"seconds": round(t, 1), "steps": stream.steps, "imagined": n * H * B, "motors": c.about["motors"], "net": c.about["net"], "theta": [round(float(x), 5) for x in np.array(theta)], **extra}) + "\n"); log.flush()


n, saved, extra = 0, 0, {}
# A model that knows nothing would teach nonsense.
for _ in range(300):
    world, ws, l, far = fit(world, ws, mx.array(buffer.windows(B, K)), mx.array(a.lr)); mx.eval(world, ws)
if a.pretrain:
    # Fights of the untrained brain, some with a lot of noise.
    s = time.time(); i = 0
    while time.time() - s < a.pretrain:
        q = (time.time() - s) / a.pretrain
        world, ws, l, far = fit(world, ws, mx.array(buffer.windows(B, K)), mx.array(a.lr * (1 - .7 * q))); mx.eval(world, ws); i += 1
        stream.noise = noise if i % 100 < 50 else .5
    stream.noise = noise
    stream.on = False; stream.join()
    print(f"{i} fits, {stream.steps:,} steps;", accuracy(), flush=True)
    stream = Stream(c, buffer, c.about["theta"], noise, a.rate); stream.start()
print(f"ready after {time.time() - began:.0f} s, model error {l.item():.3f}, {1000 * far.item():.1f} mm after {K} steps", flush=True)
keep(0, {})
while (t := time.time() - began) < a.seconds:
    if stream.error: raise stream.error
    if n == 60 and os.environ.get('PROFILE'):
        def clock(what, f):
            s = time.time()
            for _ in range(8): f()
            print(what, f'{(time.time() - s) / 8 * 1000:.1f} ms')
        w8, w1, kk = mx.array(buffer.windows(B, K)), mx.array(buffer.windows(B, 1)[0]), mx.random.key(0)
        g = improve(theta, ts, world, critic, w1, kk, None)[1]
        if a.cap:
            keep_, a.cap = a.cap, 0; h_ = improve(theta, ts, world, critic, w1, kk, None)[1]; a.cap = keep_
            print('per fight against direct: relative difference', f'{(norm(g - h_) / norm(h_)).item():.5f}')
        for i in range(4):
            v = g / norm(g) if i == 0 else mx.random.normal(theta.shape); h = .003 / norm(v)
            up, down = (improve(theta + e * h * v, ts, world, critic, w1, kk, None)[0].item() for e in (1, -1))
            print('slope by hand', f'{(g * v).sum().item():.4f}', 'by differences', f'{(up - down) / (2 * h.item()):.4f}')
        clock('sample', lambda: buffer.windows(B, K)); clock('fit', lambda: mx.eval(fit(world, ws, w8, mx.array(1e-4)))); clock('improve', lambda: mx.eval(improve(theta, ts, world, critic, w1, kk, mx.array(1e-4)))); clock('value', lambda: mx.eval(value(critic, cs, x[:B * H // 4], y[:B * H // 4], mx.array(1e-4))))
    f = max(.05, .5 + .5 * math.cos(math.pi * t / a.seconds))
    lr = mx.array(a.lr * f)  # As an array: a changing number would compile everything again.
    for _ in range(a.fits):
        world, ws, l, far = fit(world, ws, mx.array(buffer.windows(B, K)), lr)
    key, k = mx.random.split(key)
    if a.real:
        theta, ts, ret, size, x, y, plain = improve_real(theta, ts, world, critic, mx.array(buffer.newest(B, H, 4 * H)), mx.array(a.plr * f))
    else:
        theta, ts, ret, size, x, y, plain = improve(theta, ts, world, critic, mx.array(buffer.windows(B, 1)[0]), k, mx.array(a.plr * f))
    order = mx.random.permutation(H * B)
    for i in range(4):
        j = order[i::4]
        critic, cs, vl = value(critic, cs, x[j], y[j], lr)
    mx.eval(world, ws, theta, ts, critic, cs, l, far, ret, size, vl, plain)
    n += 1
    if n % 5 == 0: stream.theta = np.array(theta).tolist()
    if t - saved > a.every:
        saved = t
        extra = {"model": l.item(), "mm": 1000 * far.item(), "return": ret.item(), "reward": plain.item(), "critic": vl.item(), "grad": size.item(), "updates": n, **dict(zip(("spike", "capped"), (q.item() for q in spikes)))}
        won = np.mean(np.array(stream.results[-300:] or [0]) > 0)
        print(f"{t:.0f} s  {n} updates  {stream.steps:,} steps  model {l.item():.3f} ({1000 * far.item():.1f} mm)  imagined {ret.item():.2f}  reward {plain.item():.3f}  critic {vl.item():.3f}  grad {size.item():.2f}" + (f"  biggest {extra['spike']:.0f}x the median, {extra['capped']:.1%} capped" if a.cap else "") + ("" if alone else f"  won {won:.0%} with noise"), flush=True)
        keep(t, extra)
if os.environ.get("DIAGNOSE"):
    # Logged actions through the model for a whole horizon, and how well gradients from different batches agree.
    w = mx.array(buffer.windows(4096, H)); real = [parts(decode(w[..., i:i + SIDE])) for i in (0, SIDE)]
    ua, ub = unpack(w)[5:]; hot = hots[w[0, :, 2 * SIDE + 3].astype(mx.int32)]
    x, y = ([q[0] for q in r] for r in real)
    gap = np.array(mx.stack([norm(real[0][P][t] - real[1][P][t])[:, 0] for t in range(H)])).min(0)
    for t in range(H):
        x, y = physics(world, scale, x, y, ua[t], ub[t], hot, alone); mx.eval(x, y)
        if t + 1 in (1, 8, 16, H):
            far = [np.array(norm(s[P] - r[P][t + 1])[:, 0]) * 1000 for s, r in ((x, real[0]), (y, real[1]))]
            went = np.array(norm(real[0][P][t + 1] - real[0][P][0])[:, 0]) * 1000
            for what, i in (("touching", gap < .3), ("apart", gap > .5)): print(f"after {t + 1} steps, {what} ({i.mean():.0%}): me {far[0][i].mean():.1f} mm off, rival {far[1][i].mean():.1f}; I really moved {went[i].mean():.1f}")
    pool_ = buffer.windows(16 * B, 1)[0]; near = np.hypot(*(pool_[:, :2] - pool_[:, SIDE:SIDE + 2]).T)
    for what, i in (("touching", near < .3), ("apart", near > .5)):
        some, gs = pool_[i], []
        for j in range(6): gs.append(np.array(improve(theta, ts, world, critic, mx.array(some[np.random.randint(0, len(some), B)]), mx.random.key(j), None)[1]))
        u = [g / np.linalg.norm(g) for g in gs]
        print(f"gradient {what}: size {np.mean([np.linalg.norm(g) for g in gs]):.3f}, agreement between batches {np.mean([u[i] @ u[j] for i in range(6) for j in range(i)]):.2f} (1 is perfect)")
keep(time.time() - began, extra)
stream.on = False; stream.join()
print(name, accuracy())
c.close()
