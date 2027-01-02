"""Runs collect.ts in several processes and keeps the newest records."""
import json
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from model import M, OFF, REC, SIDE


class Collector:
    def __init__(self, robot, drill, envs=32, processes=4, hidden="32,32", seed=1):
        def start(i):
            p = subprocess.Popen(["bun", "scripts/world-model/collect.ts", "--robot", robot, "--drill", drill, "--envs", str(envs), "--hidden", hidden, "--init", str(seed), "--seed", str(1000 * seed + i)],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            return p, json.loads(p.stdout.readline())
        self.pool, self.envs, self.each = ThreadPoolExecutor(processes), envs * processes, envs
        started = list(self.pool.map(start, range(processes)))
        self.processes, self.about = [p for p, _ in started], started[0][1]
        assert self.about["rec"] == REC and self.about["side"] == SIDE

    def play(self, theta, steps, noise=.1, after=True, obs=False):
        """[steps, fights, record]. `noise` is one level for all, or (lowest, highest) for a different one in each fight."""
        levels = np.linspace(*noise, self.envs) if isinstance(noise, tuple) else np.full(self.envs, noise)
        theta = [float(x) for x in theta]
        width = REC + (2 * (32 + 2 * M) if obs else 0)

        def one(i):
            p = self.processes[i]
            # Every len(processes)-th level, so that no process gets only the wild ones.
            ask = (json.dumps({"theta": theta, "steps": steps, "noise": levels[i::len(self.processes)].tolist(), "after": after, "obs": obs}) + "\n").encode()
            p.stdin.write(ask); p.stdin.flush()
            n = steps * self.each * width * 4
            b = p.stdout.read(n)
            if len(b) != n:
                raise RuntimeError("a collector stopped")
            return np.frombuffer(b, np.float32).reshape(steps, self.each, width)
        return np.concatenate(list(self.pool.map(one, range(len(self.processes)))), 1)

    def close(self):
        for p in self.processes:
            p.kill()


class Buffer:
    def __init__(self, steps, envs):
        self.x, self.size, self.at, self.n, self.rng = np.zeros((steps, envs, REC), np.float32), steps, 0, 0, np.random.default_rng(0)
        self.lock = threading.Lock()

    def add(self, block):
        with self.lock:
            i = (self.at + np.arange(len(block))) % self.size
            self.x[i] = block
            self.at, self.n = (self.at + len(block)) % self.size, min(self.size, self.n + len(block))

    def windows(self, count, k):
        """`count` stretches of k + 1 records in a row from one fight, without a part breaking off: [k + 1, count, record]."""
        with self.lock:
            got, need = [], count
            while need > 0:
                n = int(need * 1.4) + 16
                t0, e = self.rng.integers(0, self.n - k, n), self.rng.integers(0, self.x.shape[1], n)
                t = (self.at - self.n + t0 + np.arange(k + 1)[:, None]) % self.size
                w = self.x[t, e]
                off = np.concatenate([w[..., SIDE - M:SIDE], w[..., 2 * SIDE - M:2 * SIDE]], -1)
                ok = (w[:-1, :, 2 * SIDE + 4] == 0).all(0) & (off[0] == off[-1]).all(-1)
                w = w[:, ok][:, :need]
                got.append(w); need -= w.shape[1]
            return np.concatenate(got, 1)


    def newest(self, count, k, recent):
        """Like `windows`, but only from the last `recent` steps, and fights may end or lose parts on the way."""
        with self.lock:
            t0, e = self.rng.integers(self.n - min(self.n, recent), self.n - k, count), self.rng.integers(0, self.x.shape[1], count)
            return self.x[(self.at - self.n + t0 + np.arange(k + 1)[:, None]) % self.size, e]


class Stream(threading.Thread):
    """Plays in the background with the newest brain, at most `rate` steps a second."""

    def __init__(self, collector, buffer, theta, noise, rate, block=16):
        super().__init__(daemon=True)
        self.c, self.b, self.theta, self.noise, self.rate, self.block = collector, buffer, theta, noise, rate, block
        self.steps, self.on, self.results, self.error = 0, True, [], None

    def run(self):
        try:
            while self.on:
                t = time.time()
                x = self.c.play(self.theta, self.block, self.noise)
                self.b.add(x)
                self.steps += self.block * self.c.envs
                ends = x[x[..., 2 * SIDE + 4] == 1]
                self.results = (self.results + ends[:, 2 * SIDE + 5].tolist())[-1000:]
                time.sleep(max(0, self.block * self.c.envs / self.rate - (time.time() - t)))
        except Exception as e:
            self.error = e
