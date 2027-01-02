"""The game in differentiable form: what a robot sees, how brains act, the reward, and a learned model of the physics (MLX).

A state is one row per robot: place (2) and heading (cos, sin) in the ring, the world's up direction seen from the body (3),
height, velocity in the heading frame (3), turning speed (3), wear, hammer beat, joints (14), joint speeds (14), lost motors (12).
"""
import math

import mlx.core as mx
import numpy as np

DT, NJ, M, BASE = 0.02, 14, 12, 32
P, HD, UP, Z, V, W, WORN, BEAT, Q, QD, OFF = range(11)
CUTS = [2, 4, 7, 8, 11, 14, 15, 16, 30, 44]
DIM = 56
SIDE = 15 + 2 * NJ + M  # raw record per robot, see collect.ts
REC = 2 * SIDE + 6 + 3 * M


def parts(s):
    """States are used in pieces: slicing the row again and again makes the way back many times slower."""
    return mx.split(s, CUTS, -1)


def norm(x, eps=1e-12):
    return mx.sqrt((x * x).sum(-1, keepdims=True) + eps)


def decode(raw):
    """A robot's part of a record of collect.ts, as a state."""
    w, x, y, z = (raw[..., i:i + 1] for i in range(3, 7))
    h = mx.concatenate([1 - 2 * (y * y + z * z), 2 * (x * y + w * z)], -1)
    h = h / norm(h)
    c, s, vx, vy = h[..., :1], h[..., 1:], raw[..., 7:8], raw[..., 8:9]
    up = mx.concatenate([2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], -1)
    return mx.concatenate([raw[..., :2], h, up, raw[..., 2:3], c * vx + s * vy, c * vy - s * vx, raw[..., 9:]], -1)


def turn(h, v):
    """From the heading frame h to the ring's."""
    (c, s), (x, y) = mx.split(h, 2, -1), mx.split(v, 2, -1)
    return mx.concatenate([c * x - s * y, s * x + c * y], -1)


def local(h, v):
    (c, s), (x, y) = mx.split(h, 2, -1), mx.split(v, 2, -1)
    return mx.concatenate([c * x + s * y, c * y - s * x], -1)


def radius(time):
    return 0.9 + (0.3 - 0.9) * mx.clip((time - 8) / 12, 0, 1)


def observe(a, b, phase, time, ma, mb):
    """Arena.observe for robot a against b. `ma` and `mb`: how many motors they have. Always as wide as the biggest robot."""
    h = a[HD]
    rel = local(h, b[P] - a[P])
    dist = norm(rel) + 1e-6
    d = rel / dist
    rv = local(h, turn(b[HD], b[V][..., :2])) - a[V][..., :2]
    sn, cs, off = mx.sin(phase), mx.cos(phase), a[OFF]
    q, qd = mx.where(off > .5, 3.0, a[Q][..., :M]), mx.where(off > .5, 0.0, a[QD][..., :M])
    base = mx.concatenate([
        mx.ones_like(dist), a[UP], a[Z] * 5, a[V] * mx.array([2., 2., 1.]), a[W] * .2, d, mx.minimum(dist, 2),
        mx.clip(4 * mx.arctan2(d[..., 1:], d[..., :1]) / math.pi, -1, 1), rv, b[UP][..., 2:], local(h, -a[P]),
        mx.maximum(0, 1 - 4 * (radius(time) - norm(a[P]))), sn, cs, mx.sin(2 * phase), sn * d, cs * d,
        off.sum(-1, keepdims=True) / ma, b[OFF].sum(-1, keepdims=True) / mb, a[WORN], b[WORN]], -1)
    joints = mx.stack([q, qd], -1).reshape(*q.shape[:-1], 2 * M)
    return mx.clip(mx.concatenate([base, joints], -1), -5, 5)


def split(theta, m, hidden):
    """The matrices in a brain's weights, laid out as policy.ts says."""
    n, k, out = BASE + 2 * m, 0, []
    below = n
    for i, u in enumerate(hidden):
        w = below + (1 if i else 0)
        out.append(theta[k:k + u * w].reshape(u, w)); k += u * w; below = u
    out.append(theta[k:k + m * below].reshape(m, below)); k += m * below
    out.append(theta[k:k + m * n].reshape(m, n)); k += m * n
    return out, theta[k]


def rate(c):
    return 2 * math.pi * 1.8 * mx.exp(mx.clip(c, -1.2, 1)) * DT


def act(theta, obs, m, hidden):
    (ws, x) = split(theta, m, hidden)[0], obs[..., :BASE + 2 * m]
    h = mx.tanh(x @ ws[0].T)
    for w in ws[1:-2]:
        h = mx.tanh(h @ w[:, 1:].T + w[:, 0])
    return h @ ws[-2].T + x @ ws[-1].T  # before the tanh


def pad(a):
    return mx.concatenate([a, mx.zeros((*a.shape[:-1], M - a.shape[-1]))], -1)


class Foes:
    """The brains of all sparring partners at once. They are known, so only the physics has to be learned."""

    def __init__(self, foes):
        n = BASE + 2 * M
        self.count = max(1, len(foes))
        w1, v, d = np.zeros((self.count, 16, n)), np.zeros((self.count, M, 16)), np.zeros((self.count, M, n))
        self.m, r = np.ones((self.count, 1)), np.zeros((self.count, 1))
        for i, f in enumerate(foes):
            assert f["net"] is None, "only standard brains"
            (a, b, c), clock = split(np.array(f["theta"]), f["m"], [16])
            k = BASE + 2 * f["m"]
            w1[i, :, :k], v[i, :f["m"]], d[i, :f["m"], :k], self.m[i], r[i] = a, b, c, f["m"], 2 * math.pi * 1.8 * math.exp(max(-1.2, min(1, clock))) * DT
        self.w1, self.v, self.d, self.m, self.rate = (mx.array(x.astype(np.float32)) for x in (w1, v, d, self.m, r))

    def think(self, hot, obs):
        """`hot` says which rival each row is. All of them think, because one big product is much faster than one matrix per row."""
        pick = lambda x: (x.reshape(-1, self.count, x.shape[-1] // self.count) * hot[..., None]).sum(1)
        flat = lambda w: w.reshape(-1, w.shape[-1]).T
        return mx.tanh(pick(mx.tanh(pick(obs @ flat(self.w1))) @ flat(self.v)) + pick(obs @ flat(self.d)))

    def act(self, id, obs):
        return self.think(mx.eye(self.count)[id], obs)


def mlp_init(sizes, key, last=1.0):
    out = []
    for i, (a, b) in enumerate(zip(sizes, sizes[1:])):
        key, k = mx.random.split(key)
        end = i == len(sizes) - 2
        layer = {"w": mx.random.normal((a, b), key=k) * ((last if end else 1.4) / math.sqrt(a)), "b": mx.zeros((b,))}
        if not end:
            layer["g"] = mx.ones((b,))
        out.append(layer)
    return out


def mlp(ps, x):
    for p in ps[:-1]:
        x = x @ p["w"] + p["b"]
        x = mx.fast.layer_norm(x, p["g"], None, 1e-5)
        x = x * mx.sigmoid(x)
    return x @ ps[-1]["w"] + ps[-1]["b"]


def features(a, b, hot):
    """What the model and the critic read: both robots, and how they stand to each other and the ring. Nothing depends on where north is."""
    def own(s, o):
        h = s[HD]
        rel = local(h, o[P] - s[P])
        return [s[UP], s[Z] * 5, s[V], s[W] * .2, s[WORN], s[BEAT] * 3, s[Q], mx.clip(s[QD], -4, 4), s[OFF],
                rel * 2, mx.clip(rel * 8, -3, 3), local(h, o[HD]), local(h, turn(o[HD], o[V][..., :2])), local(h, -s[P]), norm(s[P])]
    return mx.concatenate([*own(a, b), *own(b, a), hot], -1)


FEATURES = 2 * (3 + 1 + 3 + 3 + 1 + 1 + NJ + NJ + M + 2 + 2 + 2 + 2 + 2 + 1)
OUT = 2 + 1 + 3 + 1 + 3 + 3 + 1 + 1 + NJ + NJ  # per robot


def move(s, d):
    """Applies what the network predicts for one robot. Known motion is built in, so that it only has to learn the forces."""
    dp, dyaw, du, dz, dv, dw, dworn, dbeat, dq, dqd = mx.split(d, [2, 3, 6, 7, 10, 13, 14, 15, 15 + NJ], -1)
    h, up, w = s[HD], s[UP], mx.clip(s[W] + dw, -40, 40)
    v = mx.clip(s[V] + dv, -5, 5)
    yaw = DT * (up * w).sum(-1, keepdims=True) + dyaw
    r = mx.concatenate([mx.cos(yaw), mx.sin(yaw)], -1)
    u = up + DT * mx.linalg.cross(up, w) + du
    keep = 1 - mx.concatenate([s[OFF], mx.zeros((*s[P].shape[:-1], NJ - M))], -1)
    return [
        s[P] + turn(h, DT * v[..., :2] + dp), turn(h, r), u / norm(u), mx.clip(s[Z] + DT * v[..., 2:] + dz, -.3, 1),
        mx.concatenate([local(r, v[..., :2]), v[..., 2:]], -1), w, mx.clip(s[WORN] + mx.maximum(0, dworn), 0, 1.2), mx.clip(s[BEAT] + dbeat, 0, 1),
        mx.clip(s[Q] + dq, -3, 3) * keep, mx.clip(s[QD] + dqd, -6, 6) * keep, s[OFF]]


def physics(net, scale, a, b, ua, ub, hot, alone):
    d = mlp(net, mx.concatenate([features(a, b, hot), ua, ub], -1)) * scale
    return move(a, d[..., :OUT]), b if alone else move(b, d[..., OUT:])


def potential(a, b):
    """How good a position looks, as in kit/examples/train_ppo.py."""
    return (-norm(a[P] - b[P]) - norm(a[P]) + 2 * norm(b[P]))[..., 0]


def outside(s, time, soft=.004):
    return mx.sigmoid((norm(s[P]) - radius(time) - soft) / soft)[..., 0]


def spar_reward(a, b, a2, b2, time):
    """Reward and chance that the fight ends, for a step that arrives at a2, b2 at `time`."""
    dead = lambda s: 1 - (1 - outside(s, time)) * (1 - mx.sigmoid((s[WORN][..., 0] - 1) / .02))
    me, foe, late = dead(a2), dead(b2), (time[..., 0] >= 20 - 1e-4)
    end = 1 - (1 - me) * (1 - foe)
    nearer = mx.tanh((norm(b2[P]) - norm(a2[P]))[..., 0] / .05)
    r = (1 - end) * (potential(a2, b2) - potential(a, b)) + 5 * (foe * (1 - me) - me * (1 - foe)) + 5 * (1 - end) * late * nearer
    return r, mx.where(late, 1.0, end)


def move_reward(a, b, a2, u, time):
    """Evaluator.episode in training.ts for the move drill, with b as the mark."""
    away = lambda s: norm(s[P] - b[P])[..., 0]
    out, hit = outside(a2, mx.zeros_like(time)), away(a2) < .14
    r = 2 * (away(a) - away(a2)) + .5 * hit - DT * (.25 * (a2[P] ** 2).sum(-1) / .81 + .5 * (1 - a2[UP][..., 2]) + .03 * (u * u).mean(-1))
    return r - out * 5, out, hit
