"""Compares model.py with the game: observations, brains, motion built into the model."""
import sys, time
import mlx.core as mx, numpy as np
from data import Buffer, Collector
from model import *
for robot, drill in (("crab", "spar"), ("shovel", "move")):
    c = Collector(robot, drill, 32, 2); m = len(c.about["motors"]); f = Foes(c.about["foe"])
    theta = mx.array(np.array(c.about["theta"], np.float32))
    t = time.time(); x = c.play(c.about["theta"], 600, .0, obs=True); dt = time.time() - t
    r = mx.array(x.reshape(-1, x.shape[-1])); a, b = parts(decode(r[:, :SIDE])), parts(decode(r[:, SIDE:2*SIDE]))
    tm, pa, pb, id = (r[:, 2*SIDE+i:2*SIDE+i+1] for i in range(4)); id = id[:, 0].astype(mx.int32)
    A, B = r[:, 2*SIDE+6:2*SIDE+6+M], r[:, 2*SIDE+6+M:2*SIDE+6+2*M]
    oa = observe(a, b, pa, tm, m, f.m[id]); n = 32 + 2*m
    e = mx.abs(oa[:, :n] - r[:, REC:REC+n]); print(robot, drill, "steps/s", int(len(r)/dt), "my obs: max error", e.max().item(), "at", e.max(0).argmax().item())
    print("  my action: max error", mx.abs(mx.tanh(act(theta, oa, m, [32, 32])) - A[:, :m]).max().item())
    if drill == "spar":
        ob = observe(b, a, pb, tm, f.m[id], m); e = mx.abs(ob - r[:, REC+56:REC+112]); used = mx.arange(56) < 32 + 2*f.m[id]
        print("  foe obs", (e*used).max().item(), " foe action", mx.abs(f.act(id, ob) - B).max().item())
        print("  ends", np.unique(x[..., 2*SIDE+4], return_counts=True), "results", np.unique(x[..., 2*SIDE+5][x[..., 2*SIDE+4] > 0], return_counts=True))
        w = Buffer(600, 64); w.add(x[..., :REC]); w = mx.array(w.windows(4096, 1)); s0, s1 = decode(w[0, :, :SIDE]), decode(w[1, :, :SIDE])
        g = mx.concatenate(move(parts(s0), mx.concatenate([mx.zeros((4096, 7)), (turn(local(s0[:, 2:4], s1[:, 2:4]), s1[:, 8:10]) - s0[:, 8:10]), s1[:, 10:11]-s0[:, 10:11], s1[:, 11:14]-s0[:, 11:14], mx.zeros((4096, 2+2*NJ))], 1)), 1)
        for name, sl in (("place", slice(0, 2)), ("heading", slice(2, 4)), ("up", slice(4, 7)), ("height", slice(7, 8)), ("speed", slice(8, 11))): print("  built-in motion, rms error", name, mx.sqrt(((g-s1)[:, sl]**2).mean()).item(), "of change", mx.sqrt(((s1-s0)[:, sl]**2).mean()).item())
    c.close()
