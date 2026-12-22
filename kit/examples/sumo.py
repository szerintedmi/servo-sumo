"""Talks to the Servo Sumo training ring. Used by the examples; needs only numpy."""
import json
import os
import shlex
import subprocess
from concurrent.futures import ThreadPoolExecutor

import numpy as np

COMMAND = shlex.split(os.environ.get("SERVO_SUMO", "servo-sumo"))


class Ring:
    """Several fights side by side in one process."""

    def __init__(self, robot, against=None, envs=1):
        cmd = [*COMMAND, "env", robot, "--envs", str(envs)] + (["--against", against] if against else [])
        self.process = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.about = self._read()

    def _read(self):
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("The training ring stopped. Its message is above.")
        answer = json.loads(line)
        if "error" in answer:
            raise RuntimeError(answer["error"])
        return answer

    def ask(self, **request):
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        return self._read()

    def close(self):
        self.process.stdin.close()
        self.process.wait()


class Rings:
    """One Ring per processor, used as if they were one. Everything is batched over all fights."""

    def __init__(self, robot, against=None, envs=1, processes=None):
        n = processes or max(1, (os.cpu_count() or 4) - 2)
        self.threads = ThreadPoolExecutor(n)
        self.rings = list(self.threads.map(lambda _: Ring(robot, against, envs), range(n)))
        self.about, self.envs = self.rings[0].about, envs * n

    def _all(self, requests):
        return list(self.threads.map(lambda x: x[0].ask(**x[1]), zip(self.rings, requests)))

    def reset(self):
        return np.concatenate([a["obs"] for a in self._all([{"reset": []}] * len(self.rings))]).astype(np.float32)

    def step(self, actions):
        parts = np.split(np.asarray(actions, dtype=float), len(self.rings))
        answers = self._all([{"step": p.tolist()} for p in parts])
        return np.concatenate([a["obs"] for a in answers]).astype(np.float32), [i for a in answers for i in a["info"]]

    def score(self, thetas, seeds, drill="spar"):
        parts = np.array_split(np.asarray(thetas), len(self.rings))
        answers = self._all([{"score": {"thetas": p.tolist(), "seeds": seeds, "drill": drill}} for p in parts])
        return np.array([s for a in answers for s in a["scores"]])

    def close(self):
        for r in self.rings:
            r.close()


def save(path, about, theta, net=None, rounds=0):
    """Writes a robot file that `import`, the website and the HTTP API accept."""
    robot = about["robot"]
    old = robot["brain"]
    brain = {"motors": about["motors"], "theta": [round(float(x), 5) for x in theta], "version": old["version"] + 1, "generations": old["generations"] + rounds}
    if net:
        brain["net"] = net
    with open(path, "w") as f:
        json.dump({**robot, "brain": brain}, f)
